import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WEEKDAYS, parseRange } from './hours.mjs';

export const DEFAULT_BUSINESSES_DIR = fileURLToPath(new URL('../businesses/', import.meta.url));

const FLOWS = ['orders', 'appointments'];

/** Returns a list of problems in Spanish, so the owner of the file can fix it without reading code. */
export function validateBusiness(business, source = business?.id ?? 'negocio') {
  const problems = [];
  const need = (condition, message) => {
    if (!condition) problems.push(`${source}: ${message}`);
  };

  need(/^[a-z0-9-]+$/.test(business.id ?? ''), '"id" debe usar minúsculas, números o guiones');
  need(typeof business.name === 'string' && business.name, 'falta "name"');
  need(FLOWS.includes(business.flow), `"flow" debe ser uno de: ${FLOWS.join(', ')}`);
  need(typeof business.currency === 'string', 'falta "currency" (por ejemplo "L")');
  need(
    typeof business.timezone === 'string',
    'falta "timezone" (por ejemplo "America/Tegucigalpa")',
  );
  need(
    typeof business.staffName === 'string',
    'falta "staffName" (quién atiende cuando el bot deriva)',
  );
  need(business.hours && typeof business.hours === 'object', 'falta "hours"');
  for (const day of WEEKDAYS) {
    const value = business.hours?.[day];
    need(
      value === null || parseRange(value) !== null,
      `"hours.${day}" debe ser "HH:MM-HH:MM" o null si cierra`,
    );
  }

  need(Array.isArray(business.catalog) && business.catalog.length > 0, '"catalog" está vacío');
  const ids = new Set();
  for (const [index, item] of (business.catalog ?? []).entries()) {
    need(
      typeof item.id === 'string' && !ids.has(item.id),
      `catalog[${index}] necesita un "id" único`,
    );
    ids.add(item.id);
    need(typeof item.name === 'string', `catalog[${index}] necesita "name"`);
    need(
      Number.isFinite(item.price) && item.price >= 0,
      `catalog[${index}] necesita "price" numérico`,
    );
  }

  for (const [index, faq] of (business.faqs ?? []).entries()) {
    need(
      Array.isArray(faq.keywords) && faq.keywords.length > 0 && typeof faq.answer === 'string',
      `faqs[${index}] necesita "keywords" y "answer"`,
    );
  }
  need(
    Array.isArray(business.handoffKeywords) && business.handoffKeywords.length > 0,
    'faltan "handoffKeywords" (palabras que pasan el chat a una persona)',
  );

  if (business.flow === 'appointments') {
    need(
      Number.isInteger(business.appointments?.slotMinutes) && business.appointments.slotMinutes > 0,
      '"appointments.slotMinutes" debe ser un entero positivo',
    );
    need(
      Number.isInteger(business.appointments?.daysAhead) && business.appointments.daysAhead > 0,
      '"appointments.daysAhead" debe ser un entero positivo',
    );
  }
  return problems;
}

export function loadBusinesses(dir = DEFAULT_BUSINESSES_DIR) {
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort();
  const businesses = files.map((file) => ({
    file,
    business: JSON.parse(readFileSync(join(dir, file), 'utf8')),
  }));

  const problems = businesses.flatMap(({ file, business }) => validateBusiness(business, file));
  const seen = new Set();
  for (const { file, business } of businesses) {
    if (seen.has(business.id)) problems.push(`${file}: el id "${business.id}" está repetido`);
    seen.add(business.id);
  }
  if (problems.length > 0) {
    throw new Error(`Configuración de negocio inválida:\n- ${problems.join('\n- ')}`);
  }
  return new Map(businesses.map(({ business }) => [business.id, business]));
}
