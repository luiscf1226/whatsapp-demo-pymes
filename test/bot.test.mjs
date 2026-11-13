import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createBot } from '../src/bot.mjs';
import { loadBusinesses } from '../src/config.mjs';
import { localParts } from '../src/hours.mjs';
import { createStore } from '../src/store.mjs';
import { findCatalogMentions, normalize } from '../src/text.mjs';
import { TUESDAY_10AM, chat, setup } from './helpers.mjs';

const HOUR_MS = 60 * 60 * 1000;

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

describe('frases que no deben descarrilar la demo', () => {
  it('"para 3 personas" o "sin problema" no pasan el chat a una persona', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    assert.match(send('quiero pollo con tajadas para 3 personas'), /1 × Pollo con tajadas/);
    send('listo');
    send('2');
    send('Luis');
    assert.match(send('sin problema, confirmo'), /Pedido \*P-0001\* confirmado/);
    assert.equal(store.snapshot('comedor').handoffs.length, 0);
  });

  it('"cancelar con transferencia" es pagar, no cancelar el pedido', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    send('2 horchatas');
    send('listo');
    send('2');
    send('Luis');
    const answer = send('¿Puedo cancelar con transferencia?');
    assert.match(answer, /Aceptamos efectivo y transferencia/);
    assert.match(answer, /Responde \*confirmar\*/);
    assert.match(send('confirmar'), /P-0001/);
    assert.equal(store.snapshot('comedor').orders.length, 1);
  });

  it('preguntar por un producto no lo agrega al pedido', () => {
    const { bot } = setup();
    const send = chat(bot, 'comedor');
    send('Hola');
    const answer = send('¿Tienen horchata?');
    assert.match(answer, /Sí, lo tenemos[\s\S]*\*Horchata\* — L 25/);
    assert.doesNotMatch(answer, /Tu pedido/);
  });

  it('no acepta cantidades absurdas', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    assert.match(send('1500 horchatas'), /Para más de 50 unidades/);
    assert.equal(store.snapshot('comedor').conversations[0].mode, 'bot');
  });

  it('"persona", "persona por favor" o "pásame con alguien" piden hablar con alguien', () => {
    for (const phrase of ['persona', 'persona por favor', 'Pásame con alguien']) {
      const { bot } = setup();
      const send = chat(bot, 'comedor');
      send('Hola');
      assert.match(send(phrase), /Te paso con Doña Marta/, phrase);
    }
  });

  it('el límite de 50 cuenta lo que ya está en el pedido', () => {
    const { bot } = setup();
    const send = chat(bot, 'comedor');
    send('40 horchatas');
    assert.match(send('40 horchatas'), /Para más de 50 unidades/);
  });

  it('"quiero cancelar mi pedido" después de confirmar pasa a una persona', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    send('1 horchata');
    send('listo');
    send('2');
    send('Luis');
    send('confirmar');
    assert.match(send('quiero cancelar mi pedido'), /Te paso con Doña Marta/);
    assert.match(store.snapshot('comedor').handoffs[0].reason, /cancelar un pedido/);
  });

  it('"quiero cancelar" a media orden cancela', () => {
    const { bot } = setup();
    const send = chat(bot, 'comedor');
    send('2 horchatas');
    assert.match(send('quiero cancelar'), /Listo, lo cancelé/);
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
    assert.match(send('2'), /1\. 9:00 a\. m\./);
    assert.match(send('1'), /¿A nombre de quién/);
    assert.match(send('Luis'), /Día: Mañana, miércoles 18\/11[\s\S]*Hora: 9:00 a\. m\./);
    assert.match(send('confirmar'), /Cita \*C-0001\* confirmada/);

    const [appointment] = store.snapshot('barberia').appointments;
    assert.equal(appointment.dateKey, '2026-11-18');
    assert.equal(appointment.timeLabel, '9:00 a. m.');

    const other = chat(bot, 'barberia', 'cliente-2');
    other('cita');
    other('1');
    assert.doesNotMatch(other('2'), /1\. 9:00 a\. m\./, 'el horario apartado ya no se ofrece');
  });

  it('una pregunta con "cita" empieza a agendar', () => {
    const { bot } = setup();
    const send = chat(bot, 'barberia');
    send('Hola');
    assert.match(
      send('¿Tienen cita para corte hoy?'),
      /\*Corte de cabello\*\. ¿Qué día te queda bien\?/,
    );
  });

  it('entiende el nombre del día y ofrece todos los horarios del sábado', () => {
    const { bot } = setup();
    const send = chat(bot, 'barberia');
    send('quiero cita para combo');
    const slots = send('el jueves');
    assert.match(slots, /Horarios libres para \*Jueves 19\/11\*/);
    const { bot: other } = setup({ now: new Date('2026-11-20T23:00:00Z') });
    const sendFriday = chat(other, 'barberia');
    sendFriday('cita para corte');
    const saturday = sendFriday('mañana');
    assert.match(saturday, /11\. 6:00 p\. m\./);
    assert.match(sendFriday('11'), /¿A nombre de quién/);
  });

  it('hoy solo ofrece horarios que todavía no pasaron', () => {
    const { bot } = setup();
    const send = chat(bot, 'barberia');
    send('cita para barba');
    const slots = send('hoy');
    assert.doesNotMatch(slots, /10:00 a\. m\./);
    assert.match(slots, /1\. 11:00 a\. m\./);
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

  it('el reloj de prueba cae en martes a las 10 a. m. en Honduras', () => {
    const local = localParts(TUESDAY_10AM, 'America/Tegucigalpa');
    assert.equal(local.weekday, 'martes');
    assert.equal(local.minuteOfDay, 10 * 60);
  });

  it('lee cantidades con palabras de por medio', () => {
    const { catalog } = loadBusinesses().get('comedor');
    const read = (text) =>
      findCatalogMentions(normalize(text), catalog).map(({ item, quantity }) => [
        item.id,
        quantity,
      ]);
    assert.deepEqual(read('2 órdenes de pastelitos'), [['pastelitos', 2]]);
    assert.deepEqual(read('una docena de baleadas sencillas'), [['baleada-sencilla', 12]]);
    assert.deepEqual(read('media docena de sencillas'), [['baleada-sencilla', 6]]);
    assert.deepEqual(read('2 docenas de pastelitos'), [['pastelitos', 24]]);
    assert.deepEqual(read('1/2 docena de pastelitos'), [['pastelitos', 6]]);
    assert.deepEqual(read('doce baleadas sencillas'), [['baleada-sencilla', 12]]);
    assert.deepEqual(read('horchata x 3'), [['horchata', 3]]);
    assert.deepEqual(read('horchata x3'), [['horchata', 3]]);
  });
});

describe('respuestas negativas y casos de borde', () => {
  function orderUpToConfirm(send) {
    send('2 horchatas');
    send('listo');
    send('2');
    return send('Ana');
  }

  it('"no confirmo" o "así no va" no confirman el pedido', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    orderUpToConfirm(send);
    assert.match(send('no confirmo'), /Responde \*confirmar\*/);
    assert.match(send('así no va'), /Responde \*confirmar\*/);
    assert.equal(store.snapshot('comedor').orders.length, 0);
    assert.match(send('confirmar'), /Pedido \*P-0001\* confirmado/);
  });

  it('"ya no quiero nada" no pasa a pagar', () => {
    const { bot } = setup();
    const send = chat(bot, 'comedor');
    send('2 horchatas');
    const answer = send('ya no quiero nada');
    assert.doesNotMatch(answer, /¿Cómo lo quieres\?/);
    assert.match(answer, /\*cancelar\*/);
  });

  it('no acepta cantidad cero', () => {
    const { bot, store } = setup();
    const send = chat(bot, 'comedor');
    assert.match(send('0 horchatas'), /tiene que ser 1 o más/);
    assert.match(send('0 horchatas'), /tiene que ser 1 o más/);
    assert.match(send('listo'), /Todavía no has elegido nada/);
    assert.equal(store.snapshot('comedor').orders.length, 0);
  });

  it('"sale pues, 2 baleadas" es un pedido, no una pregunta de precio', () => {
    const { bot } = setup();
    const send = chat(bot, 'comedor');
    assert.match(send('Sale pues, 2 baleadas sencillas'), /2 × Baleada sencilla — L 50/);
  });

  it('"pasado mañana" no agenda para mañana', () => {
    const { bot } = setup();
    const send = chat(bot, 'barberia');
    send('cita para corte');
    assert.match(send('pasado mañana'), /Horarios libres para \*Jueves 19\/11\*/);
  });

  it('"corte de cabello y barba" agenda el combo', () => {
    const { bot } = setup();
    const send = chat(bot, 'barberia');
    assert.match(send('quiero cita para corte de cabello y barba'), /\*Corte \+ barba\*/);
  });

  it('no confirma una cita cuya hora ya pasó mientras el cliente escribía', () => {
    let clock = TUESDAY_10AM;
    const store = createStore();
    const bot = createBot({ businesses: loadBusinesses(), store, now: () => clock });
    const send = chat(bot, 'barberia');
    send('cita para corte');
    send('hoy');
    send('1');
    assert.match(send('Luis'), /Hora: 11:00 a\. m\./);
    clock = new Date(TUESDAY_10AM.getTime() + 4.5 * HOUR_MS);
    const answer = send('confirmar');
    assert.match(answer, /ya no está disponible/);
    assert.doesNotMatch(answer, /11:00 a\. m\./);
    assert.equal(store.snapshot('barberia').appointments.length, 0);
  });

  it('si la charla cruza la medianoche, "Mañana" se vuelve "Hoy" al confirmar', () => {
    let clock = new Date('2026-11-17T23:00:00Z'); // martes 5:00 p. m.
    const store = createStore();
    const bot = createBot({ businesses: loadBusinesses(), store, now: () => clock });
    const send = chat(bot, 'barberia');
    send('cita para corte');
    send('mañana');
    send('5'); // 1:00 p. m.
    send('Luis');
    clock = new Date('2026-11-18T15:00:00Z'); // miércoles 9:00 a. m.
    assert.match(
      send('confirmar'),
      /Cita \*C-0001\* confirmada! Corte de cabello, Hoy, miércoles 18\/11 a las 1:00 p\. m\./,
    );
  });
});
