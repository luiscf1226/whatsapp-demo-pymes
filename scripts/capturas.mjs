// Drives the simulator in a real browser: completes an order, a handoff with a reply from
// the business, and an appointment, then saves screenshots to docs/capturas/.
// Uses the playwright package installed at the repo root (npm ci in the repo root first).
// CHROME_PATH points it at a local Chrome/Chromium when Playwright's own browser is missing.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { startServer } from '../src/server.mjs';

const OUT_DIR = fileURLToPath(new URL('../docs/capturas/', import.meta.url));
mkdirSync(OUT_DIR, { recursive: true });

const quietLog = { log() {}, error: console.error };
const { server, port } = await startServer({ port: 0, log: quietLog });
const baseUrl = `http://localhost:${port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });

async function sendChip(page, text) {
  const before = await page.locator('.bubble').count();
  await page.locator('#chips').getByRole('button', { name: text, exact: true }).click();
  await page.waitForFunction(
    (count) => document.querySelectorAll('.bubble').length > count,
    before,
  );
}

async function capture(page, path, options = {}) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path, ...options });
}

async function openBusiness(page, id) {
  await page.selectOption('#business-select', id);
  await page.waitForFunction(() => document.querySelectorAll('.chip').length > 0);
  await page.click('#reset-button');
  await page.waitForSelector('.chat-empty');
}

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(baseUrl);
  await openBusiness(page, 'comedor');

  for (const phrase of [
    'Hola',
    '¿Tienen delivery?',
    '2 baleadas sencillas y 1 horchata',
    'listo',
    '1',
    'Col. Kennedy, casa azul frente a la pulpería',
    'Luis',
    'confirmar',
  ]) {
    await sendChip(page, phrase);
  }
  await page.waitForSelector('#records .item');
  await capture(page, `${OUT_DIR}01-pedido-confirmado.png`);

  await sendChip(page, 'Quiero hablar con una persona');
  await page.waitForSelector('.agent-form input');
  await page.fill('.agent-form input', '¡Hola! Soy Marta. Con gusto te ayudo, ¿qué necesitas?');
  await page.click('.agent-form button[type="submit"]');
  await page.waitForSelector('.bubble-agente');
  await capture(page, `${OUT_DIR}02-derivacion-a-persona.png`);

  await openBusiness(page, 'barberia');
  for (const phrase of ['Hola', 'Quiero cita para corte', '1', '2', 'Luis', 'confirmar']) {
    await sendChip(page, phrase);
  }
  await page.waitForSelector('#records .item');
  await capture(page, `${OUT_DIR}03-cita-agendada.png`);

  await page.goto(`${baseUrl}/oferta`);
  await capture(page, `${OUT_DIR}04-oferta.png`, { fullPage: true });

  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  await phone.goto(baseUrl);
  await openBusiness(phone, 'comedor');
  for (const phrase of ['Hola', '2 baleadas sencillas y 1 horchata']) {
    await sendChip(phone, phrase);
  }
  await capture(phone, `${OUT_DIR}05-movil.png`);

  console.log(`Capturas guardadas en ${OUT_DIR}`);
} finally {
  await browser.close();
  server.close();
}
