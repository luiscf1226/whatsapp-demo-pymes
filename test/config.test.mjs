import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { loadBusinesses, validateBusiness } from '../src/config.mjs';

describe('configuración por negocio', () => {
  it('los negocios de ejemplo son válidos', () => {
    const businesses = loadBusinesses();
    assert.deepEqual([...businesses.keys()].sort(), ['barberia', 'comedor']);
  });

  it('explica en español qué falta en un archivo mal escrito', () => {
    const problems = validateBusiness(
      {
        id: 'Mi Tienda',
        name: 'Mi tienda',
        flow: 'ventas',
        currency: 'L',
        timezone: 'America/Tegucigalpa',
        staffName: 'Ana',
        hours: { lunes: '8 a 5' },
        catalog: [],
        handoffKeywords: [],
      },
      'tienda.json',
    );
    assert.ok(problems.some((problem) => problem.includes('"id" debe usar minúsculas')));
    assert.ok(problems.some((problem) => problem.includes('"flow" debe ser uno de')));
    assert.ok(problems.some((problem) => problem.includes('"hours.lunes"')));
    assert.ok(problems.some((problem) => problem.includes('"catalog" está vacío')));
    assert.ok(problems.every((problem) => problem.startsWith('tienda.json: ')));
  });
});
