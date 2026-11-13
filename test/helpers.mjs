import { createBot } from '../src/bot.mjs';
import { loadBusinesses } from '../src/config.mjs';
import { createStore } from '../src/store.mjs';

/** Tuesday 17 Nov 2026, 10:00 a. m. in Tegucigalpa: both example businesses are open. */
export const TUESDAY_10AM = new Date('2026-11-17T16:00:00Z');

export function setup({ now = TUESDAY_10AM } = {}) {
  const store = createStore();
  const bot = createBot({ businesses: loadBusinesses(), store, now: () => now });
  return { bot, store };
}

export function chat(bot, businessId, conversationId = 'cliente-1') {
  return (text) =>
    bot
      .handleIncoming({ businessId, conversationId, text, channel: 'simulador' })
      .replies.join('\n---\n');
}
