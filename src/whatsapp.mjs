import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_GRAPH_VERSION = 'v23.0';
const MAX_REMEMBERED_MESSAGE_IDS = 5000;

/** Reads the WhatsApp settings from the environment. Values are never logged. */
export function whatsappConfigFromEnv(env = process.env) {
  const config = {
    verifyToken: env.WHATSAPP_VERIFY_TOKEN || null,
    appSecret: env.WHATSAPP_APP_SECRET || null,
    accessToken: env.WHATSAPP_ACCESS_TOKEN || null,
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID || null,
    graphVersion: env.WHATSAPP_GRAPH_VERSION || DEFAULT_GRAPH_VERSION,
    businessId: env.WHATSAPP_BUSINESS_ID || null,
  };
  config.canSend = Boolean(config.accessToken && config.phoneNumberId);
  return config;
}

/** GET /webhook: Meta calls this once when you save the callback URL in the app dashboard. */
export function verifySubscription(searchParams, verifyToken) {
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');
  if (!verifyToken) return { status: 503, body: 'WHATSAPP_VERIFY_TOKEN no está configurado' };
  if (mode === 'subscribe' && token === verifyToken && challenge) {
    return { status: 200, body: challenge };
  }
  return { status: 403, body: 'Token de verificación inválido' };
}

export function signPayload(rawBody, appSecret) {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}

/** Checks Meta's X-Hub-Signature-256 header against the raw request body. */
export function isValidSignature(rawBody, signatureHeader, appSecret) {
  if (!signatureHeader || !appSecret) return false;
  const expected = Buffer.from(signPayload(rawBody, appSecret));
  const received = Buffer.from(String(signatureHeader));
  return expected.length === received.length && timingSafeEqual(expected, received);
}

// Reactions and system notices are not something the customer expects an answer to.
const SILENT_TYPES = new Set(['reaction', 'system']);
const asArray = (value) => (Array.isArray(value) ? value : []);

function messageText(message) {
  switch (message.type) {
    case 'text':
      return message.text?.body ?? '';
    case 'interactive':
      return (
        message.interactive?.button_reply?.title ?? message.interactive?.list_reply?.title ?? null
      );
    case 'button':
      return message.button?.text ?? null;
    default:
      return null;
  }
}

/**
 * Flattens a webhook payload into the customer messages it carries.
 * Delivery and read receipts ("statuses") carry no customer message and are dropped.
 */
export function extractIncomingMessages(payload) {
  if (payload?.object !== 'whatsapp_business_account') return [];
  const incoming = [];
  for (const entry of asArray(payload.entry)) {
    for (const change of asArray(entry?.changes)) {
      if (change?.field !== 'messages') continue;
      const value = change.value ?? {};
      const names = new Map(
        asArray(value.contacts).map((contact) => [contact?.wa_id, contact?.profile?.name]),
      );
      for (const message of asArray(value.messages)) {
        if (typeof message?.id !== 'string' || typeof message.from !== 'string') continue;
        if (SILENT_TYPES.has(message.type)) continue;
        const text = messageText(message);
        const profileName = names.get(message.from);
        incoming.push({
          id: message.id,
          from: message.from,
          profileName: typeof profileName === 'string' ? profileName : null,
          phoneNumberId: value.metadata?.phone_number_id ?? null,
          text: typeof text === 'string' ? text : '',
          unsupported: typeof text !== 'string',
        });
      }
    }
  }
  return incoming;
}

/** Sends replies through the WhatsApp Cloud API. */
export function createCloudApiSender({
  accessToken,
  phoneNumberId,
  graphVersion,
  fetchImpl = fetch,
}) {
  return {
    mode: 'cloud-api',
    async sendText({ to, body, fromPhoneNumberId }) {
      const url = `https://graph.facebook.com/${graphVersion}/${fromPhoneNumberId ?? phoneNumberId}/messages`;
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to,
          type: 'text',
          text: { preview_url: false, body },
        }),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`WhatsApp Cloud API respondió ${response.status}: ${detail.slice(0, 300)}`);
      }
    },
  };
}

/** Keeps replies in memory and prints them, for local runs without Meta credentials. */
export function createDryRunSender({ log = console.log } = {}) {
  const outbox = [];
  return {
    mode: 'dry-run',
    outbox,
    async sendText(message) {
      outbox.push(message);
      log(`[whatsapp dry-run] → ${message.to}: ${message.body.split('\n')[0]}`);
    },
  };
}

/**
 * POST /webhook. Verifies the signature, runs each new customer message through the bot
 * and sends the replies back. Answers 200 even when a send fails, so Meta does not
 * retry the same message forever; the failure is logged instead.
 */
export async function handleWebhookPost({
  rawBody,
  signatureHeader,
  config,
  bot,
  businessId,
  sender,
  seenMessageIds,
  log = console,
}) {
  if (config.appSecret) {
    if (!isValidSignature(rawBody, signatureHeader, config.appSecret)) {
      return { status: 401, body: 'Firma inválida' };
    }
  } else if (config.canSend) {
    log.error(
      'WHATSAPP_APP_SECRET falta: se rechazan webhooks sin firma cuando el envío real está activo.',
    );
    return { status: 500, body: 'Falta WHATSAPP_APP_SECRET' };
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: 'JSON inválido' };
  }

  let handled = 0;
  for (const message of extractIncomingMessages(payload)) {
    if (seenMessageIds.has(message.id)) continue;

    let replies;
    try {
      ({ replies } = bot.handleIncoming({
        businessId,
        conversationId: message.from,
        text: message.text,
        unsupported: message.unsupported,
        channel: 'whatsapp',
        profileName: message.profileName,
      }));
    } catch (error) {
      log.error(`No se pudo procesar el mensaje ${message.id}: ${error.message}`);
      continue;
    }
    seenMessageIds.add(message.id);
    if (seenMessageIds.size > MAX_REMEMBERED_MESSAGE_IDS) {
      seenMessageIds.delete(seenMessageIds.values().next().value);
    }
    handled += 1;
    for (const body of replies) {
      try {
        await sender.sendText({ to: message.from, body, fromPhoneNumberId: message.phoneNumberId });
      } catch (error) {
        log.error(`No se pudo enviar la respuesta a ${message.from}: ${error.message}`);
      }
    }
  }
  return { status: 200, body: 'EVENT_RECEIVED', handled };
}
