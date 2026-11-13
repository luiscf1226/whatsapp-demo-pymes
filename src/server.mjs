import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize as normalizePath } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBot } from './bot.mjs';
import { loadBusinesses } from './config.mjs';
import { createStore } from './store.mjs';
import {
  createCloudApiSender,
  createDryRunSender,
  handleWebhookPost,
  verifySubscription,
  whatsappConfigFromEnv,
} from './whatsapp.mjs';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const MAX_BODY_BYTES = 1024 * 1024;
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const PAGES = { '/': 'index.html', '/oferta': 'oferta.html' };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Mensaje demasiado grande');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request) {
  // Requiring application/json also stops other web pages from posting here with a plain form.
  if (!String(request.headers['content-type'] ?? '').startsWith('application/json')) {
    throw new HttpError(415, 'Se espera Content-Type: application/json');
  }
  let data;
  try {
    data = JSON.parse((await readBody(request)).toString('utf8') || '{}');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'JSON inválido');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(400, 'Se espera un objeto JSON');
  }
  return data;
}

/** HTTP Basic auth with any user name and PANEL_TOKEN as the password. */
function hasPanelAccess(request, panelToken) {
  const match = /^basic (.+)$/i.exec(request.headers.authorization ?? '');
  if (!match) return false;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const password = Buffer.from(decoded.slice(decoded.indexOf(':') + 1));
  const expected = Buffer.from(panelToken);
  return password.length === expected.length && timingSafeEqual(password, expected);
}

function send(response, status, body, type = 'text/plain; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  response.end(body);
}

function sendJson(response, status, data) {
  send(response, status, JSON.stringify(data), 'application/json; charset=utf-8');
}

function requireString(value, field, max = 1000) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    throw new HttpError(400, `"${field}" es obligatorio`);
  }
  return value;
}

export function createApp({
  businesses = loadBusinesses(),
  store = createStore(),
  now = () => new Date(),
  whatsapp = whatsappConfigFromEnv(),
  panelToken = process.env.PANEL_TOKEN || null,
  sender,
  log = console,
} = {}) {
  // Once Meta can reach the webhook, the server is on a public URL: sign webhooks and lock the panel.
  const connected = whatsapp.canSend || Boolean(whatsapp.verifyToken);
  if (connected && !whatsapp.appSecret) {
    throw new Error(
      'Con WhatsApp conectado (token de verificación o de acceso) hace falta WHATSAPP_APP_SECRET.',
    );
  }
  if (connected && !panelToken) {
    throw new Error(
      'Con WhatsApp conectado (token de verificación o de acceso) hace falta PANEL_TOKEN, para que nadie más abra el panel.',
    );
  }
  const bot = createBot({ businesses, store, now });
  const whatsappBusinessId = whatsapp.businessId ?? businesses.keys().next().value;
  if (!businesses.has(whatsappBusinessId)) {
    throw new Error(`WHATSAPP_BUSINESS_ID="${whatsappBusinessId}" no existe en businesses/`);
  }
  const whatsappSender =
    sender ??
    (whatsapp.canSend ? createCloudApiSender(whatsapp) : createDryRunSender({ log: log.log }));
  const seenMessageIds = new Set();

  function businessParam(id) {
    if (!businesses.has(id)) throw new HttpError(404, 'Negocio no encontrado');
    return id;
  }

  async function deliverToWhatsApp(conversation, bodies) {
    if (conversation.channel !== 'whatsapp') return;
    for (const body of bodies) {
      try {
        await whatsappSender.sendText({ to: conversation.id, body });
      } catch (error) {
        log.error(`No se pudo enviar a ${conversation.id}: ${error.message}`);
      }
    }
  }

  const conversationView = (conversation) => ({
    id: conversation.id,
    mode: conversation.mode,
    messages: conversation.messages,
  });

  async function route(request, response, url) {
    const { pathname } = url;

    if (request.method === 'GET' && pathname === '/health') {
      return sendJson(response, 200, { ok: true, whatsappSender: whatsappSender.mode });
    }

    const isPublic = pathname === '/webhook' || pathname === '/health';
    if (panelToken && !isPublic && !hasPanelAccess(request, panelToken)) {
      response.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="Evo AI demo", charset="UTF-8"',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      return response.end('Escribe PANEL_TOKEN como contraseña (el usuario puede ser cualquiera).');
    }

    if (pathname === '/webhook') {
      if (request.method === 'GET') {
        const result = verifySubscription(url.searchParams, whatsapp.verifyToken);
        return send(response, result.status, result.body);
      }
      if (request.method === 'POST') {
        const result = await handleWebhookPost({
          rawBody: await readBody(request),
          signatureHeader: request.headers['x-hub-signature-256'],
          config: whatsapp,
          bot,
          businessId: whatsappBusinessId,
          sender: whatsappSender,
          seenMessageIds,
          log,
        });
        return send(response, result.status, result.body);
      }
    }

    if (request.method === 'GET' && pathname === '/api/businesses') {
      return sendJson(response, 200, {
        whatsappBusinessId,
        businesses: [...businesses.values()].map(({ id, name, tagline, flow, staffName }) => ({
          id,
          name,
          tagline,
          flow,
          staffName,
        })),
      });
    }

    if (request.method === 'GET' && pathname === '/api/state') {
      const businessId = businessParam(url.searchParams.get('business'));
      return sendJson(response, 200, store.snapshot(businessId));
    }

    if (request.method === 'GET' && pathname === '/api/conversation') {
      const businessId = businessParam(url.searchParams.get('business'));
      const conversation = store.findConversation(businessId, url.searchParams.get('id') ?? '');
      return sendJson(
        response,
        200,
        conversation ? conversationView(conversation) : { messages: [], mode: 'bot' },
      );
    }

    if (request.method === 'POST' && pathname === '/api/simulator/message') {
      const body = await readJson(request);
      const businessId = businessParam(body.business);
      const { conversation } = bot.handleIncoming({
        businessId,
        conversationId: requireString(body.conversationId, 'conversationId', 80),
        text: requireString(body.text, 'text'),
        channel: 'simulador',
        profileName:
          typeof body.profileName === 'string' ? body.profileName.slice(0, 60) : undefined,
      });
      return sendJson(response, 200, conversationView(conversation));
    }

    if (request.method === 'POST' && pathname === '/api/simulator/reset') {
      const body = await readJson(request);
      store.resetConversation(
        businessParam(body.business),
        requireString(body.conversationId, 'conversationId', 80),
      );
      return sendJson(response, 200, { ok: true });
    }

    if (request.method === 'POST' && pathname === '/api/agent/reply') {
      const body = await readJson(request);
      const text = requireString(body.text, 'text');
      try {
        const { conversation } = bot.agentReply({
          businessId: businessParam(body.business),
          conversationId: requireString(body.conversationId, 'conversationId', 80),
          text,
        });
        await deliverToWhatsApp(conversation, [text]);
        return sendJson(response, 200, conversationView(conversation));
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(404, error.message);
      }
    }

    if (request.method === 'POST' && pathname === '/api/agent/resume') {
      const body = await readJson(request);
      try {
        const { conversation, replies } = bot.resumeBot({
          businessId: businessParam(body.business),
          conversationId: requireString(body.conversationId, 'conversationId', 80),
        });
        await deliverToWhatsApp(conversation, replies);
        return sendJson(response, 200, conversationView(conversation));
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(404, error.message);
      }
    }

    if (request.method === 'GET') {
      const file =
        PAGES[pathname] ??
        (pathname.startsWith('/assets/') ? pathname.slice('/assets/'.length) : null);
      if (file) {
        const fullPath = normalizePath(join(PUBLIC_DIR, file));
        if (!fullPath.startsWith(PUBLIC_DIR)) throw new HttpError(404, 'No encontrado');
        try {
          const content = await readFile(fullPath);
          return send(
            response,
            200,
            content,
            CONTENT_TYPES[extname(fullPath)] ?? 'application/octet-stream',
          );
        } catch {
          throw new HttpError(404, 'No encontrado');
        }
      }
    }

    throw new HttpError(404, 'No encontrado');
  }

  const handler = async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    try {
      await route(request, response, url);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) log.error(error);
      if (!response.headersSent)
        sendJson(response, status, { error: status === 500 ? 'Error interno' : error.message });
    }
  };

  return { handler, bot, store, sender: whatsappSender, whatsappBusinessId };
}

export async function startServer({ port = Number(process.env.PORT) || 3100, ...options } = {}) {
  const app = createApp(options);
  const server = createServer(app.handler);
  return new Promise((resolve) => {
    server.listen(port, () => resolve({ server, app, port: server.address().port }));
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let started;
  try {
    started = await startServer();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  const { port, app } = started;
  const sending =
    app.sender.mode === 'cloud-api' ? 'real activo' : 'en modo prueba, no se manda nada a WhatsApp';
  console.log(`Evo AI · demo de WhatsApp lista en http://localhost:${port}`);
  console.log(`  Simulador: http://localhost:${port}/`);
  console.log(`  Oferta para pymes: http://localhost:${port}/oferta`);
  console.log(`  Webhook: /webhook (envío ${sending})`);
}
