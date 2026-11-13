import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { normalize, findCatalogMentions } from '../src/text.mjs';
import { loadBusinesses } from '../src/config.mjs';
import { TUESDAY_10AM, chat, setup } from './helpers.mjs';

describe('pedido completo en el comedor', () => {
  it('toma un pedido a domicilio de principio a fin y lo deja en el panel', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');

    assert.match(send('Hola'), /Bienvenido a \*Comedor La Esquina\*[\s\S]*1️⃣ Ver menú/);
    assert.match(send('¿Tienen delivery?'), /El envío cuesta L 40/);

    const cart = send('2 baleadas sencillas y 1 horchata');
    assert.match(cart, /2 × Baleada sencilla — L 50/);
    assert.match(cart, /1 × Horchata — L 25/);
    assert.match(cart, /Subtotal: \*L 75\*/);

    assert.match(send('listo'), /Entrega a domicilio \(\+L 40/);
    assert.match(send('1'), /¿A qué dirección/);
    assert.match(send('Col. Kennedy, casa azul frente a la pulpería'), /¿A nombre de quién/);

    const summary = send('Luis');
    assert.match(summary, /Envío — L 40/);
    assert.match(summary, /\*Total: L 115\*/);
    assert.match(summary, /Entrega en: Col\. Kennedy, casa azul frente a la pulpería/);

    assert.match(
      send('confirmar'),
      /Pedido \*P-0001\* confirmado! Estará listo en unos 40 minutos/,
    );

    const [order] = store.snapshot('comedor').orders;
    assert.equal(order.number, 'P-0001');
    assert.equal(order.total, 115);
    assert.equal(order.customerName, 'Luis');
    assert.equal(order.fulfillment, 'domicilio');
    assert.deepEqual(
      order.items.map((line) => [line.itemId, line.quantity]),
      [
        ['baleada-sencilla', 2],
        ['horchata', 1],
      ],
    );
  });

  it('para recoger no pide dirección ni cobra envío', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    send('quiero una baleada con todo');
    send('listo');
    assert.match(send('paso a recogerlo'), /¿A nombre de quién/);
    assert.match(send('Marta'), /\*Total: L 45\*[\s\S]*Pasa a recogerlo al local/);
    send('sí, confirmo');
    assert.equal(store.snapshot('comedor').orders[0].deliveryFee, 0);
  });

  it('cancelar a media orden no guarda nada', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    send('2 horchatas');
    assert.match(send('cancelar'), /Listo, lo cancelé/);
    assert.equal(store.snapshot('comedor').orders.length, 0);
  });
});

describe('derivación a una persona', () => {
  it('pasa el chat a una persona, el bot se calla y vuelve cuando lo devuelven', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    send('Hola');
    send('2 pastelitos');

    assert.match(send('Quiero hablar con una persona'), /Te paso con Doña Marta/);
    const [handoff] = store.snapshot('comedor').handoffs;
    assert.equal(handoff.status, 'abierto');
    assert.equal(handoff.lastMessage, 'Quiero hablar con una persona');
    assert.deepEqual(handoff.pendingCart, ['2 × Orden de pastelitos de carne — L 120']);

    assert.equal(send('¿hola?'), '', 'el bot no contesta mientras atiende una persona');

    bot.agentReply({
      businessId: 'comedor',
      conversationId: 'cliente-1',
      text: 'Hola, soy Marta. ¿En qué te ayudo?',
    });
    const resumed = bot.resumeBot({ businessId: 'comedor', conversationId: 'cliente-1' });
    assert.match(resumed.replies[0], /Sigo yo por aquí/);
    assert.equal(store.snapshot('comedor').handoffs[0].status, 'cerrado');
    assert.match(send('¿a qué hora abren?'), /Horario[\s\S]*Domingo: cerrado/);
  });

  it('deriva sola cuando no entiende dos mensajes seguidos', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    send('Hola');
    assert.match(send('asdf qwerty'), /no entendí/);
    assert.match(send('zzzz'), /Te paso con Doña Marta/);
    assert.equal(
      store.snapshot('comedor').handoffs[0].reason,
      'El asistente no entendió dos mensajes seguidos',
    );
  });
});

describe('citas en la barbería', () => {
  it('agenda una cita en un horario libre y no deja apartar el mismo dos veces', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'barberia');
    assert.match(send('Hola'), /2️⃣ Agendar una cita/);
    assert.match(send('¿Tienen parqueo?'), /parqueo gratis/);

    const days = send('Quiero cita para corte');
    assert.match(
      days,
      /\*Corte de cabello\*[\s\S]*1️⃣ Hoy, martes 17\/11[\s\S]*2️⃣ Mañana, miércoles 18\/11/,
    );
    assert.match(send('2'), /1️⃣ 9:00 a\. m\./);
    assert.match(send('1'), /¿A nombre de quién/);
    assert.match(send('Luis'), /Día: Mañana, miércoles 18\/11[\s\S]*Hora: 9:00 a\. m\./);
    assert.match(send('confirmar'), /Cita \*C-0001\* confirmada/);

    const [appointment] = store.snapshot('barberia').appointments;
    assert.equal(appointment.dateKey, '2026-11-18');
    assert.equal(appointment.timeLabel, '9:00 a. m.');

    const other = chat(bot, 'barberia', 'cliente-2');
    other('cita');
    other('1');
    assert.doesNotMatch(other('2'), /1️⃣ 9:00 a\. m\./, 'el horario apartado ya no se ofrece');
  });

  it('hoy solo ofrece horarios que todavía no pasaron', () => {
    const { bot } = setup();
    const send = chat(bot, 'barberia');
    send('cita para barba');
    const slots = send('hoy');
    assert.doesNotMatch(slots, /10:00 a\. m\./);
    assert.match(slots, /1️⃣ 11:00 a\. m\./);
  });
});

describe('lectura de mensajes', () => {
  it('entiende cantidades en número o palabra, plurales y tildes', () => {
    const { catalog } = loadBusinesses().get('comedor');
    const mentions = findCatalogMentions(
      normalize('Una baleada con todo y DOS horchatas, porfa'),
      catalog,
    );
    assert.deepEqual(
      mentions.map(({ item, quantity }) => [item.id, quantity]),
      [
        ['baleada-con-todo', 1],
        ['horchata', 2],
      ],
    );
  });

  it('el reloj de prueba cae en martes por la mañana en Honduras', () => {
    assert.equal(
      TUESDAY_10AM.toLocaleString('en-US', {
        timeZone: 'America/Tegucigalpa',
        weekday: 'long',
        hour: 'numeric',
      }),
      'Tuesday 10 AM',
    );
  });
});
