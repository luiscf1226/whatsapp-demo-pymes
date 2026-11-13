import { describeHours, formatMinutes, isOpenAt, localParts, upcomingSlotDays } from './hours.mjs';
import {
  findCatalogMentions,
  formatMoney,
  hasAnyKeyword,
  hasKeyword,
  normalize,
  parseChoice,
} from './text.mjs';

// In Honduras "cancelar" also means "to pay", so only a bare "cancelar (el pedido)" cancels.
const CANCEL_VERBS = new Set(['cancelar', 'cancela', 'cancelo', 'anular', 'anula']);
const CANCEL_EXTRA = new Set([
  'quiero',
  'quisiera',
  'necesito',
  'deseo',
  'voy',
  'a',
  'ya',
  'no',
  'el',
  'la',
  'mi',
  'todo',
  'eso',
  'pedido',
  'orden',
  'cita',
  'mejor',
  'por',
  'favor',
  'porfa',
]);
// "persona", "persona por favor" or "pásame con alguien" ask for a person, even without a configured phrase.
const HANDOFF_ALONE = new Set(['persona', 'humano', 'asesor', 'agente', 'alguien']);
const HANDOFF_POLITE = new Set([
  'una',
  'un',
  'con',
  'por',
  'favor',
  'porfa',
  'pasame',
  'paseme',
  'comunicame',
  'quiero',
  'necesito',
  'me',
  'hablar',
]);
const MAX_QUANTITY = 50;

const WORDS = {
  restart: ['inicio', 'menu principal', 'empezar', 'reiniciar'],
  done: [
    'listo',
    'eso es todo',
    'es todo',
    'nada mas',
    'seria todo',
    'solo eso',
    'continuar',
    'ya',
  ],
  yes: ['si', 'confirmar', 'confirmo', 'dale', 'ok', 'correcto', 'listo', 'va', 'de acuerdo'],
  delivery: ['domicilio', 'delivery', 'envio', 'enviar', 'casa', 'entrega'],
  pickup: ['recoger', 'paso', 'pasar', 'llevar', 'local', 'retirar'],
  // Not "vale" or "sale": in Honduras "sale pues, 2 baleadas" means "OK", not a price question.
  priceQuestion: ['cuanto', 'precio', 'cuesta'],
  hours: [
    'horario',
    'hora',
    'abren',
    'abre',
    'abierto',
    'cierran',
    'cierra',
    'ubicacion',
    'ubicado',
    'donde',
    'direccion',
  ],
  catalog: [
    'menu',
    'carta',
    'catalogo',
    'precio',
    'venden',
    'servicio',
    'producto',
    'comida',
    'ofrecen',
  ],
  order: [
    'pedido',
    'pedir',
    'ordenar',
    'orden',
    'comprar',
    'encargar',
    'quiero',
    'quisiera',
    'me da',
    'regalame',
  ],
  appointment: [
    'cita',
    'agendar',
    'reservar',
    'reserva',
    'turno',
    'apartar',
    'espacio',
    'disponible',
    'disponibilidad',
  ],
  greeting: ['hola', 'ola', 'buena', 'bueno', 'buen dia', 'saludo', 'hey', 'que tal'],
  thanks: ['gracia', 'muy amable', 'excelente'],
  today: ['hoy'],
  tomorrow: ['manana'],
  dayAfterTomorrow: ['pasado manana'],
  // "ya no quiero nada" contains "ya", which otherwise means "done".
  refuse: ['ya no', 'no quiero', 'mejor no'],
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** "no confirmo" or "así no va" contain yes-words but mean no. */
const ZERO_QUANTITY_TEXT =
  'La cantidad tiene que ser 1 o más. Escribe, por ejemplo, *2 horchatas*.';

function hasZeroQuantity(mentions) {
  return mentions.some(({ quantity }) => quantity < 1);
}

function confirms(text) {
  return hasAnyKeyword(text, WORDS.yes) && !hasKeyword(text, 'no');
}

const MAX_MISSES_BEFORE_HANDOFF = 2;

function asksForPersonAlone(text) {
  const core = text.split(' ').filter((token) => !HANDOFF_POLITE.has(token));
  return core.length === 1 && HANDOFF_ALONE.has(core[0]);
}

function isCancelCommand(text) {
  const tokens = text.split(' ');
  return (
    tokens.some((token) => CANCEL_VERBS.has(token)) &&
    tokens.every((token) => CANCEL_VERBS.has(token) || CANCEL_EXTRA.has(token))
  );
}

export function createBot({ businesses, store, now = () => new Date() }) {
  function business(businessId) {
    const found = businesses.get(businessId);
    if (!found) throw new Error(`Negocio desconocido: ${businessId}`);
    return found;
  }

  const money = (biz, amount) => formatMoney(amount, biz.currency);
  const isOrders = (biz) => biz.flow === 'orders';

  function mainMenu(biz) {
    return [
      '¿En qué te ayudo? Responde con un número:',
      `1️⃣ Ver ${biz.catalogTitle.toLowerCase()}`,
      `2️⃣ ${isOrders(biz) ? 'Hacer un pedido' : 'Agendar una cita'}`,
      '3️⃣ Horario y ubicación',
      '4️⃣ Hablar con una persona',
    ].join('\n');
  }

  function greeting(biz, conversation) {
    const firstName = conversation.profileName?.split(' ')[0];
    const open = isOpenAt(biz, now());
    return [
      `¡Hola${firstName ? ` ${firstName}` : ''}! 👋 Bienvenido a *${biz.name}*. Soy el asistente virtual.`,
      open
        ? ''
        : `Ahorita estamos cerrados, pero igual te ${isOrders(biz) ? 'tomo el pedido para cuando abramos' : 'agendo la cita'}.`,
      mainMenu(biz),
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  function catalogText(biz) {
    const lines = biz.catalog.map(
      (item, index) =>
        `${index + 1}. *${item.name}* — ${money(biz, item.price)}${item.description ? `\n    _${item.description}_` : ''}`,
    );
    const hint = isOrders(biz)
      ? 'Para pedir, escribe por ejemplo: *2 baleadas sencillas y 1 horchata*'
      : 'Para agendar, escribe *cita* o el nombre del servicio.';
    return `*${biz.catalogTitle}* (precios de ejemplo)\n\n${lines.join('\n')}\n\n${hint}`;
  }

  function hoursText(biz) {
    const status = isOpenAt(biz, now())
      ? '🟢 Ahorita estamos abiertos.'
      : '🔴 Ahorita estamos cerrados.';
    return `🕒 *Horario*\n${describeHours(biz)}\n\n${status}\n📍 ${biz.location}`;
  }

  function faqAnswer(biz, text) {
    return biz.faqs?.find((faq) => hasAnyKeyword(text, faq.keywords))?.answer ?? null;
  }

  // ---------- Handoff ----------

  function handOff(biz, conversation, reason, lastMessage) {
    const flow = conversation.flow;
    store.openHandoff({
      businessId: biz.id,
      conversationId: conversation.id,
      channel: conversation.channel,
      customer: conversation.profileName ?? conversation.id,
      reason,
      lastMessage,
      pendingCart:
        flow?.type === 'order' && flow.cart.length > 0 ? cartLines(biz, flow.cart) : null,
      openedAt: now().toISOString(),
    });
    conversation.mode = 'human';
    conversation.flow = null;
    conversation.misses = 0;
    const when = isOpenAt(biz, now())
      ? 'Te responde en unos minutos por este mismo chat.'
      : 'Ahorita estamos cerrados; te responde apenas abramos.';
    return [`Te paso con ${biz.staffName} 🙋. ${when}`];
  }

  // ---------- Orders ----------

  function cartLines(biz, cart) {
    return cart.map(
      (line) => `${line.quantity} × ${line.name} — ${money(biz, line.price * line.quantity)}`,
    );
  }

  function subtotal(cart) {
    return cart.reduce((sum, line) => sum + line.price * line.quantity, 0);
  }

  function addToCart(flow, mentions) {
    for (const { item, quantity } of mentions) {
      const existing = flow.cart.find((line) => line.itemId === item.id);
      if (existing) existing.quantity += quantity;
      else flow.cart.push({ itemId: item.id, name: item.name, price: item.price, quantity });
    }
  }

  function cartText(biz, cart) {
    return `🧾 *Tu pedido*\n${cartLines(biz, cart).join('\n')}\nSubtotal: *${money(biz, subtotal(cart))}*`;
  }

  function tooMany(mentions) {
    return mentions.some(({ quantity }) => quantity > MAX_QUANTITY);
  }

  function tooManyText(biz) {
    return `Para más de ${MAX_QUANTITY} unidades mejor te atiende ${biz.staffName} y te confirma disponibilidad. Escribe *persona*, o dime una cantidad menor.`;
  }

  /** "¿Tienen horchata?" asks about an item; "2 horchatas" or "quiero horchata" orders it. */
  function isQuestion(conversation, mentions) {
    return conversation.lastRawText.includes('?') && !mentions.some((m) => m.explicitQuantity);
  }

  function itemInfo(biz, mentions, text) {
    const lines = mentions.map(
      ({ item }) =>
        `*${item.name}* — ${money(biz, item.price)}${item.description ? `\n_${item.description}_` : ''}`,
    );
    const next = isOrders(biz)
      ? `Si lo quieres, escríbeme la cantidad, por ejemplo *1 ${mentions[0].item.name.toLowerCase()}*.`
      : 'Si quieres agendar, escribe *cita*.';
    const opener = hasAnyKeyword(text, WORDS.priceQuestion) ? '' : 'Sí, lo tenemos 👍\n';
    return `${opener}${lines.join('\n')}\n\n${next}`;
  }

  function startOrder(biz, conversation, mentions) {
    if (tooMany(mentions)) return [tooManyText(biz)];
    conversation.flow = { type: 'order', step: 'items', cart: [] };
    if (hasZeroQuantity(mentions)) return [ZERO_QUANTITY_TEXT];
    if (mentions.length === 0) {
      return [`¡Con gusto! 🙌 ¿Qué te gustaría pedir?\n\n${catalogText(biz)}`];
    }
    addToCart(conversation.flow, mentions);
    return [
      `${cartText(biz, conversation.flow.cart)}\n\n¿Algo más? Escribe otro producto o *listo* para continuar.`,
    ];
  }

  function askFulfillment(biz, flow) {
    if (!biz.delivery?.enabled) {
      flow.fulfillment = 'recoger';
      flow.step = 'name';
      return ['Perfecto. ¿A nombre de quién va el pedido?'];
    }
    flow.step = 'fulfillment';
    return [
      `¿Cómo lo quieres?\n1️⃣ Entrega a domicilio (+${money(biz, biz.delivery.fee)}, ~${biz.delivery.etaMinutes} min)\n2️⃣ Paso a recogerlo (~${biz.pickupEtaMinutes} min)`,
    ];
  }

  function orderSummary(biz, flow) {
    const fee = flow.fulfillment === 'domicilio' ? biz.delivery.fee : 0;
    const lines = [
      '📋 *Resumen del pedido*',
      ...cartLines(biz, flow.cart),
      fee ? `Envío — ${money(biz, fee)}` : null,
      `*Total: ${money(biz, subtotal(flow.cart) + fee)}*`,
      '',
      `Nombre: ${flow.customerName}`,
      flow.fulfillment === 'domicilio'
        ? `Entrega en: ${flow.address}`
        : 'Pasa a recogerlo al local',
      biz.paymentInfo ?? null,
      '',
      'Responde *confirmar* para enviarlo a cocina o *cancelar* para empezar de nuevo.',
    ];
    return lines.filter((line) => line !== null).join('\n');
  }

  function handleOrderStep(biz, conversation, text) {
    const flow = conversation.flow;
    const choice = parseChoice(text);

    switch (flow.step) {
      case 'items': {
        const mentions = findCatalogMentions(text, biz.catalog);
        const byNumber = choice && biz.catalog[choice - 1];
        if (mentions.length > 0 && isQuestion(conversation, mentions)) {
          return [itemInfo(biz, mentions, text)];
        }
        if (mentions.length > 0 || byNumber) {
          const picked = mentions.length > 0 ? mentions : [{ item: byNumber, quantity: 1 }];
          if (hasZeroQuantity(picked)) return [ZERO_QUANTITY_TEXT];
          const inCart = (item) => flow.cart.find((line) => line.itemId === item.id)?.quantity ?? 0;
          const combined = picked.map(({ item, quantity }) => ({
            item,
            quantity: quantity + inCart(item),
          }));
          if (tooMany(combined)) return [tooManyText(biz)];
          addToCart(flow, picked);
          if (hasAnyKeyword(text, WORDS.done) && !hasAnyKeyword(text, WORDS.refuse)) {
            return [cartText(biz, flow.cart), ...askFulfillment(biz, flow)];
          }
          return [
            `${cartText(biz, flow.cart)}\n\n¿Algo más? Escribe otro producto o *listo* para continuar.`,
          ];
        }
        if (hasAnyKeyword(text, WORDS.refuse)) {
          return [
            'Entendido. Si quieres anular el pedido escribe *cancelar*; si quieres seguir, escribe otro producto o *listo*.',
          ];
        }
        if (hasAnyKeyword(text, WORDS.done)) {
          if (flow.cart.length === 0)
            return [
              'Todavía no has elegido nada. Escribe un producto del menú, por ejemplo *1 horchata*.',
            ];
          return askFulfillment(biz, flow);
        }
        const faq = faqAnswer(biz, text);
        if (faq) return [faq, 'Seguimos con tu pedido: escribe otro producto o *listo*.'];
        return [
          `No encontré ese producto 🤔. Escribe el número o el nombre tal como aparece:\n\n${catalogText(biz)}`,
        ];
      }
      case 'fulfillment': {
        if (choice === 1 || (!choice && hasAnyKeyword(text, WORDS.delivery))) {
          flow.fulfillment = 'domicilio';
          flow.step = 'address';
          return [
            `¿A qué dirección lo llevamos? Entregamos en ${biz.delivery.area}. Incluye una referencia 🏠`,
          ];
        }
        if (choice === 2 || (!choice && hasAnyKeyword(text, WORDS.pickup))) {
          flow.fulfillment = 'recoger';
          flow.step = 'name';
          return ['Perfecto. ¿A nombre de quién va el pedido?'];
        }
        return ['Responde *1* para entrega a domicilio o *2* para pasar a recogerlo.'];
      }
      case 'address': {
        if (text.length < 6)
          return [
            'Necesito la dirección con una referencia, por ejemplo: *Col. Kennedy, casa azul frente a la pulpería*.',
          ];
        flow.address = conversation.lastRawText;
        flow.step = 'name';
        return ['Gracias. ¿A nombre de quién va el pedido?'];
      }
      case 'name': {
        flow.customerName = conversation.lastRawText.trim().slice(0, 60);
        flow.step = 'confirm';
        return [orderSummary(biz, flow)];
      }
      case 'confirm': {
        if (!confirms(text)) {
          const ask =
            'Responde *confirmar* para enviar el pedido o *cancelar* para empezar de nuevo.';
          const faq = faqAnswer(biz, text);
          return faq ? [faq, ask] : [ask];
        }
        const fee = flow.fulfillment === 'domicilio' ? biz.delivery.fee : 0;
        const order = store.addOrder({
          businessId: biz.id,
          conversationId: conversation.id,
          channel: conversation.channel,
          customerName: flow.customerName,
          items: flow.cart,
          fulfillment: flow.fulfillment,
          address: flow.address ?? null,
          deliveryFee: fee,
          total: subtotal(flow.cart) + fee,
          createdAt: now().toISOString(),
        });
        conversation.flow = null;
        const eta =
          flow.fulfillment === 'domicilio' ? biz.delivery.etaMinutes : biz.pickupEtaMinutes;
        const openNote = isOpenAt(biz, now())
          ? `Estará listo en unos ${eta} minutos.`
          : 'Lo preparamos apenas abramos y te avisamos por aquí.';
        return [
          `✅ ¡Pedido *${order.number}* confirmado! ${openNote}\n\n¡Gracias por tu compra, ${order.customerName}! Si necesitas algo más, escribe *inicio*.`,
        ];
      }
      default:
        conversation.flow = null;
        return [mainMenu(biz)];
    }
  }

  // ---------- Appointments ----------

  function availableDays(biz) {
    const { slotMinutes, daysAhead } = biz.appointments;
    return upcomingSlotDays(biz, now(), slotMinutes, daysAhead + 2)
      .map((day) => ({
        ...day,
        slots: day.slots.filter((minute) => !store.isSlotTaken(biz.id, day.dateKey, minute)),
      }))
      .filter((day) => day.slots.length > 0)
      .slice(0, daysAhead);
  }

  function serviceList(biz) {
    return biz.catalog
      .map((item, index) => `${index + 1}️⃣ ${item.name} — ${money(biz, item.price)}`)
      .join('\n');
  }

  function askDay(biz, flow) {
    flow.days = availableDays(biz);
    if (flow.days.length === 0) {
      flow.step = 'service';
      return [
        'No me quedan espacios libres en los próximos días 😕. Escribe *persona* y te buscamos un hueco.',
      ];
    }
    flow.step = 'day';
    const service = biz.catalog.find((item) => item.id === flow.serviceId);
    const options = flow.days.map((day, index) => `${index + 1}️⃣ ${day.label}`).join('\n');
    return [`Perfecto, *${service.name}*. ¿Qué día te queda bien?\n${options}`];
  }

  function askSlot(flow) {
    flow.step = 'slot';
    const options = flow.day.slots
      .map((minute, index) => `${index + 1}. ${formatMinutes(minute)}`)
      .join('\n');
    return [`Horarios libres para *${flow.day.label}*:\n${options}\n\nResponde con el número.`];
  }

  function startAppointment(biz, conversation, mentions) {
    conversation.flow = { type: 'appointment', step: 'service' };
    if (mentions.length > 0) {
      conversation.flow.serviceId = mentions[0].item.id;
      return askDay(biz, conversation.flow);
    }
    return [`¡Claro! ¿Qué servicio quieres?\n${serviceList(biz)}`];
  }

  function handleAppointmentStep(biz, conversation, text) {
    const flow = conversation.flow;
    const choice = parseChoice(text);

    switch (flow.step) {
      case 'service': {
        const service =
          (choice && biz.catalog[choice - 1]) || findCatalogMentions(text, biz.catalog)[0]?.item;
        if (!service) {
          const faq = faqAnswer(biz, text);
          return faq
            ? [faq, `¿Qué servicio quieres?\n${serviceList(biz)}`]
            : [`Elige un servicio con su número:\n${serviceList(biz)}`];
        }
        flow.serviceId = service.id;
        return askDay(biz, flow);
      }
      case 'day': {
        let day = choice ? flow.days[choice - 1] : null;
        const dayAfterTomorrow = hasAnyKeyword(text, WORDS.dayAfterTomorrow);
        if (!day && dayAfterTomorrow) {
          const target = localParts(new Date(now().getTime() + 2 * DAY_MS), biz.timezone).dateKey;
          day = flow.days.find((d) => d.dateKey === target);
        }
        if (!day && hasAnyKeyword(text, WORDS.today))
          day = flow.days.find((d) => d.label.startsWith('Hoy'));
        if (!day && !dayAfterTomorrow && hasAnyKeyword(text, WORDS.tomorrow))
          day = flow.days.find((d) => d.label.startsWith('Mañana'));
        if (!day) day = flow.days.find((d) => hasKeyword(text, d.weekday));
        if (!day)
          return [
            `Responde con el número del día:\n${flow.days.map((d, i) => `${i + 1}️⃣ ${d.label}`).join('\n')}`,
          ];
        flow.day = day;
        return askSlot(flow);
      }
      case 'slot': {
        const minute = choice ? flow.day.slots[choice - 1] : undefined;
        if (minute === undefined) return askSlot(flow);
        flow.minute = minute;
        flow.step = 'name';
        return ['¿A nombre de quién agendo la cita?'];
      }
      case 'name': {
        flow.customerName = conversation.lastRawText.trim().slice(0, 60);
        flow.step = 'confirm';
        const service = biz.catalog.find((item) => item.id === flow.serviceId);
        return [
          [
            '📋 *Resumen de tu cita*',
            `Servicio: ${service.name} — ${money(biz, service.price)}`,
            `Día: ${flow.day.label}`,
            `Hora: ${formatMinutes(flow.minute)}`,
            `Nombre: ${flow.customerName}`,
            biz.paymentInfo ?? null,
            '',
            'Responde *confirmar* para apartarla o *cancelar*.',
          ]
            .filter((line) => line !== null)
            .join('\n'),
        ];
      }
      case 'confirm': {
        if (!confirms(text)) {
          const ask = 'Responde *confirmar* para apartar la cita o *cancelar*.';
          const faq = faqAnswer(biz, text);
          return faq ? [faq, ask] : [ask];
        }
        // Check again now: someone else may have taken the slot, or its time may have passed.
        // This also refreshes "Hoy"/"Mañana" when the chat crosses midnight.
        const freshDay = availableDays(biz).find((day) => day.dateKey === flow.day.dateKey);
        if (!freshDay) {
          return ['Uy, ese día ya no tiene espacios libres 😅.', ...askDay(biz, flow)];
        }
        flow.day = freshDay;
        if (!freshDay.slots.includes(flow.minute)) {
          return ['Uy, ese horario ya no está disponible 😅. Elige otro:', ...askSlot(flow)];
        }
        const service = biz.catalog.find((item) => item.id === flow.serviceId);
        const appointment = store.addAppointment({
          businessId: biz.id,
          conversationId: conversation.id,
          channel: conversation.channel,
          customerName: flow.customerName,
          serviceId: service.id,
          serviceName: service.name,
          price: service.price,
          dateKey: flow.day.dateKey,
          dayLabel: flow.day.label,
          minute: flow.minute,
          timeLabel: formatMinutes(flow.minute),
          createdAt: now().toISOString(),
        });
        conversation.flow = null;
        return [
          `✅ ¡Cita *${appointment.number}* confirmada! ${service.name}, ${appointment.dayLabel} a las ${appointment.timeLabel}\n📍 ${biz.location}\n\nSi no puedes llegar, escríbenos por aquí. ¡Te esperamos, ${appointment.customerName}!`,
        ];
      }
      default:
        conversation.flow = null;
        return [mainMenu(biz)];
    }
  }

  // ---------- Router ----------

  function startPrimaryFlow(biz, conversation, mentions) {
    return isOrders(biz)
      ? startOrder(biz, conversation, mentions)
      : startAppointment(biz, conversation, mentions);
  }

  function route(biz, conversation, text) {
    if (asksForPersonAlone(text) || hasAnyKeyword(text, biz.handoffKeywords)) {
      return handOff(
        biz,
        conversation,
        'El cliente pidió hablar con una persona',
        conversation.lastRawText,
      );
    }
    if (isCancelCommand(text)) {
      if (conversation.flow) {
        conversation.flow = null;
        return [`Listo, lo cancelé. ${mainMenu(biz)}`];
      }
      // Nothing in progress: they mean something already confirmed, which a person handles.
      return handOff(
        biz,
        conversation,
        `El cliente quiere cancelar ${isOrders(biz) ? 'un pedido' : 'una cita'} ya confirmado`,
        conversation.lastRawText,
      );
    }
    if (text === '0' || hasAnyKeyword(text, WORDS.restart)) {
      conversation.flow = null;
      return [mainMenu(biz)];
    }

    if (conversation.flow?.type === 'order') return handleOrderStep(biz, conversation, text);
    if (conversation.flow?.type === 'appointment')
      return handleAppointmentStep(biz, conversation, text);

    const choice = parseChoice(text);
    if (choice !== null) {
      if (choice === 1) return [catalogText(biz)];
      if (choice === 2) return startPrimaryFlow(biz, conversation, []);
      if (choice === 3) return [hoursText(biz)];
      if (choice === 4)
        return handOff(
          biz,
          conversation,
          'El cliente pidió hablar con una persona',
          conversation.lastRawText,
        );
      return null;
    }

    const mentions = findCatalogMentions(text, biz.catalog);
    if (mentions.length > 0) {
      const intentWords = isOrders(biz) ? WORDS.order : [...WORDS.appointment, ...WORDS.order];
      const wantsIt = mentions.some((m) => m.explicitQuantity) || hasAnyKeyword(text, intentWords);
      // "¿tienen cita para corte?" has an intent word, so it books; "¿tienen horchata?" only asks.
      if (!wantsIt || hasAnyKeyword(text, WORDS.priceQuestion)) {
        return [itemInfo(biz, mentions, text)];
      }
      return startPrimaryFlow(biz, conversation, mentions);
    }

    const faq = faqAnswer(biz, text);
    if (faq) return [faq];
    if (hasAnyKeyword(text, WORDS.hours)) return [hoursText(biz)];
    if (hasAnyKeyword(text, WORDS.catalog)) return [catalogText(biz)];
    if (isOrders(biz) && hasAnyKeyword(text, WORDS.order)) return startOrder(biz, conversation, []);
    if (!isOrders(biz) && hasAnyKeyword(text, [...WORDS.appointment, ...WORDS.order]))
      return startAppointment(biz, conversation, []);
    if (hasAnyKeyword(text, WORDS.greeting)) return [greeting(biz, conversation)];
    if (hasAnyKeyword(text, WORDS.thanks))
      return ['¡Con mucho gusto! 😊 Si necesitas algo más, escribe *inicio*.'];
    return null;
  }

  function reply(conversation, replies) {
    for (const text of replies) store.addMessage(conversation, 'bot', text, now());
    return { replies, conversation };
  }

  return {
    /**
     * Handles one customer message and returns the bot's replies.
     * Returns no replies while a person is handling the conversation.
     */
    handleIncoming({
      businessId,
      conversationId,
      text,
      channel,
      profileName,
      unsupported = false,
    }) {
      const biz = business(businessId);
      const conversation = store.conversation(businessId, conversationId, { channel, profileName });
      const rawText = unsupported
        ? '[mensaje no compatible: foto, audio u otro]'
        : String(text ?? '').slice(0, 1000);
      store.addMessage(conversation, 'cliente', rawText, now());

      if (conversation.mode === 'human') return { replies: [], conversation };
      if (unsupported) {
        return reply(conversation, [
          'Por ahora solo puedo leer mensajes de texto 🙏. Escríbeme lo que necesitas o escribe *persona* para hablar con alguien.',
        ]);
      }

      conversation.lastRawText = rawText;
      const normalized = normalize(rawText);
      const isFirstMessage = conversation.messages.length === 1;
      const routed = route(biz, conversation, normalized);
      if (routed) {
        conversation.misses = 0;
        const withGreeting =
          isFirstMessage &&
          !hasAnyKeyword(normalized, WORDS.greeting) &&
          conversation.mode === 'bot'
            ? [`¡Hola! 👋 Gracias por escribir a *${biz.name}*.`, ...routed]
            : routed;
        return reply(conversation, withGreeting);
      }

      if (isFirstMessage) return reply(conversation, [greeting(biz, conversation)]);
      conversation.misses += 1;
      if (conversation.misses >= MAX_MISSES_BEFORE_HANDOFF) {
        return reply(conversation, [
          'Creo que no te estoy entendiendo bien 🙏.',
          ...handOff(biz, conversation, 'El asistente no entendió dos mensajes seguidos', rawText),
        ]);
      }
      return reply(conversation, [`Perdón, no entendí 🙏.\n\n${mainMenu(biz)}`]);
    },

    /** A person from the business writes to the customer; the bot stays quiet until resumeBot. */
    agentReply({ businessId, conversationId, text }) {
      business(businessId);
      const conversation = store.findConversation(businessId, conversationId);
      if (!conversation) throw new Error('Conversación no encontrada');
      store.addMessage(conversation, 'agente', String(text).slice(0, 1000), now());
      conversation.mode = 'human';
      conversation.flow = null;
      return { conversation };
    },

    /** Closes the handoff and gives the conversation back to the bot. */
    resumeBot({ businessId, conversationId }) {
      business(businessId);
      const conversation = store.findConversation(businessId, conversationId);
      if (!conversation) throw new Error('Conversación no encontrada');
      store.closeHandoffs(businessId, conversationId, now());
      conversation.mode = 'bot';
      conversation.misses = 0;
      return reply(conversation, [`Sigo yo por aquí 🤖. Si necesitas algo más, escribe *inicio*.`]);
    },
  };
}
