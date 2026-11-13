import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';

import { startServer } from '../src/server.mjs';
import { createCloudApiSender, signPayload, whatsappConfigFromEnv } from '../src/whatsapp.mjs';
import { TUESDAY_10AM } from './helpers.mjs';

const APP_SECRET = 'secreto-de-prueba';
const VERIFY_TOKEN = 'token-de-verificacion-de-prueba';
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const textMessage = fixture('whatsapp-text-message.json');
const statusUpdate = fixture('whatsapp-status-update.json');
const quietLog = { log() {}, error() {} };
const PANEL_TOKEN = 'clave-del-panel';
const basicAuth = (password) => ({
  Authorization: `Basic ${Buffer.from(`luis:${password}`).toString('base64')}`,
});
const panel = basicAuth(PANEL_TOKEN);

function recordingSender() {
  const sent = [];
  return {
    mode: 'test',
    sent,
    async sendText(message) {
      sent.push(message);
    },
  };
}

describe('webhook de WhatsApp Cloud API', () => {
  let server;
  let baseUrl;
  let sender;

  before(async () => {
    sender = recordingSender();
    const started = await startServer({
      port: 0,
      now: () => TUESDAY_10AM,
      whatsapp: whatsappConfigFromEnv({
        WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN,
        WHATSAPP_APP_SECRET: APP_SECRET,
        WHATSAPP_BUSINESS_ID: 'comedor',
      }),
      panelToken: PANEL_TOKEN,
      sender,
      log: quietLog,
    });
    server = started.server;
    baseUrl = `http://localhost:${started.port}`;
  });

  after(() => server.close());
  beforeEach(() => sender.sent.splice(0));

  const post = (body, signature = signPayload(body, APP_SECRET)) =>
    fetch(`${baseUrl}/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(signature ? { 'X-Hub-Signature-256': signature } : {}),
      },
      body,
    });

  it('responde el challenge cuando Meta verifica la URL con el token correcto', async () => {
    const ok = await fetch(
      `${baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1158201444`,
    );
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), '1158201444');

    const wrong = await fetch(
      `${baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=1`,
    );
    assert.equal(wrong.status, 403);
  });

  it('procesa el payload de ejemplo y contesta al cliente por WhatsApp', async () => {
    const response = await post(textMessage);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'EVENT_RECEIVED');

    assert.equal(sender.sent.length, 1);
    const [reply] = sender.sent;
    assert.equal(reply.to, '50499990000');
    assert.equal(reply.fromPhoneNumberId, '106540352242922');
    assert.match(
      reply.body,
      /2 × Baleada sencilla — L 50[\s\S]*1 × Horchata — L 25[\s\S]*Subtotal: \*L 75\*/,
    );

    const state = await (
      await fetch(`${baseUrl}/api/state?business=comedor`, { headers: panel })
    ).json();
    const conversation = state.conversations.find((c) => c.id === '50499990000');
    assert.equal(conversation.channel, 'whatsapp');
    assert.equal(conversation.profileName, 'Ana Prueba');
  });

  it('ignora el mismo mensaje si Meta lo reintenta', async () => {
    const response = await post(textMessage);
    assert.equal(response.status, 200);
    assert.equal(sender.sent.length, 0);
  });

  it('rechaza un payload con firma inválida o sin firma', async () => {
    assert.equal((await post(textMessage, 'sha256=deadbeef')).status, 401);
    assert.equal((await post(textMessage, null)).status, 401);
    assert.equal(sender.sent.length, 0);
  });

  it('acepta avisos de entrega sin contestar nada', async () => {
    const response = await post(statusUpdate);
    assert.equal(response.status, 200);
    assert.equal(sender.sent.length, 0);
  });

  it('a una foto o audio contesta que solo lee texto', async () => {
    const payload = JSON.parse(textMessage);
    const message = payload.entry[0].changes[0].value.messages[0];
    message.id = 'wamid.imagen-de-prueba';
    message.type = 'image';
    delete message.text;
    message.image = { id: '1', mime_type: 'image/jpeg' };
    await post(Buffer.from(JSON.stringify(payload)));
    assert.match(sender.sent[0].body, /solo puedo leer mensajes de texto/);
  });

  it('no contesta a reacciones con emoji', async () => {
    const payload = JSON.parse(textMessage);
    const message = payload.entry[0].changes[0].value.messages[0];
    message.id = 'wamid.reaccion-de-prueba';
    message.type = 'reaction';
    delete message.text;
    message.reaction = { message_id: 'wamid.otro', emoji: '👍' };
    assert.equal((await post(Buffer.from(JSON.stringify(payload)))).status, 200);
    assert.equal(sender.sent.length, 0);
  });

  it('un payload con forma rara no tumba el servidor', async () => {
    for (const odd of [
      { object: 'whatsapp_business_account', entry: 'x' },
      {
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ field: 'messages', value: { messages: [null] } }] }],
      },
    ]) {
      assert.equal((await post(Buffer.from(JSON.stringify(odd)))).status, 200);
    }
    assert.equal(sender.sent.length, 0);
  });

  it('la API del simulador solo acepta JSON', async () => {
    const response = await fetch(`${baseUrl}/api/simulator/message`, {
      method: 'POST',
      headers: { ...panel, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ business: 'comedor', conversationId: 'x', text: 'hola' }),
    });
    assert.equal(response.status, 415);
    const nullBody = await fetch(`${baseUrl}/api/simulator/message`, {
      method: 'POST',
      headers: { ...panel, 'Content-Type': 'application/json' },
      body: 'null',
    });
    assert.equal(nullBody.status, 400);
  });

  it('la respuesta de una persona desde el panel sale por WhatsApp', async () => {
    const payload = JSON.parse(textMessage);
    const message = payload.entry[0].changes[0].value.messages[0];
    message.id = 'wamid.persona-de-prueba';
    message.text.body = 'Quiero hablar con una persona';
    await post(Buffer.from(JSON.stringify(payload)));
    assert.match(sender.sent.at(-1).body, /Te paso con Doña Marta/);

    const reply = await fetch(`${baseUrl}/api/agent/reply`, {
      method: 'POST',
      headers: { ...panel, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        business: 'comedor',
        conversationId: '50499990000',
        text: 'Hola Ana, soy Marta.',
      }),
    });
    assert.equal(reply.status, 200);
    assert.deepEqual(sender.sent.at(-1), { to: '50499990000', body: 'Hola Ana, soy Marta.' });
  });
});

describe('configuración de WhatsApp', () => {
  it('con WhatsApp conectado no arranca sin clave secreta de la app ni contraseña del panel', async () => {
    await assert.rejects(
      startServer({
        port: 0,
        whatsapp: whatsappConfigFromEnv({ WHATSAPP_VERIFY_TOKEN: 'v', WHATSAPP_APP_SECRET: 's' }),
        panelToken: null,
        log: quietLog,
      }),
      /PANEL_TOKEN/,
    );
    const env = { WHATSAPP_ACCESS_TOKEN: 'x', WHATSAPP_PHONE_NUMBER_ID: '1' };
    await assert.rejects(
      startServer({
        port: 0,
        whatsapp: whatsappConfigFromEnv(env),
        panelToken: 'p',
        log: quietLog,
      }),
      /WHATSAPP_APP_SECRET/,
    );
    await assert.rejects(
      startServer({
        port: 0,
        whatsapp: whatsappConfigFromEnv({ ...env, WHATSAPP_APP_SECRET: 's' }),
        panelToken: null,
        log: quietLog,
      }),
      /PANEL_TOKEN/,
    );
  });

  it('con PANEL_TOKEN el panel pide contraseña pero el webhook sigue abierto para Meta', async () => {
    const { server, port } = await startServer({
      port: 0,
      whatsapp: whatsappConfigFromEnv({
        WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN,
        WHATSAPP_APP_SECRET: APP_SECRET,
      }),
      panelToken: PANEL_TOKEN,
      sender: recordingSender(),
      log: quietLog,
    });
    const base = `http://localhost:${port}`;
    try {
      assert.equal((await fetch(`${base}/api/state?business=comedor`)).status, 401);
      assert.equal((await fetch(`${base}/`, { headers: basicAuth('otra') })).status, 401);
      assert.equal(
        (await fetch(`${base}/api/state?business=comedor`, { headers: panel })).status,
        200,
      );
      const verify = await fetch(
        `${base}/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=42`,
      );
      assert.equal(await verify.text(), '42');
      assert.equal((await fetch(`${base}/health`)).status, 200);
    } finally {
      server.close();
    }
  });

  it('arma la llamada a Graph API con el número, el token y el texto', async () => {
    const calls = [];
    const sender = createCloudApiSender({
      accessToken: 'token-falso',
      phoneNumberId: '106540352242922',
      graphVersion: 'v23.0',
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return new Response('{}', { status: 200 });
      },
    });
    await sender.sendText({ to: '50499990000', body: 'Hola' });
    assert.equal(calls[0].url, 'https://graph.facebook.com/v23.0/106540352242922/messages');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer token-falso');
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '50499990000',
      type: 'text',
      text: { preview_url: false, body: 'Hola' },
    });
  });
});
