const DEMO_SCRIPTS = {
  orders: [
    'Hola',
    '¿Tienen delivery?',
    '2 baleadas sencillas y 1 horchata',
    'listo',
    '1',
    'Col. Kennedy, casa azul frente a la pulpería',
    'Luis',
    'confirmar',
    'Quiero hablar con una persona',
  ],
  appointments: [
    'Hola',
    '¿Tienen parqueo?',
    'Quiero cita para corte',
    '1',
    '2',
    'Luis',
    'confirmar',
    'Tengo una queja',
  ],
};

const POLL_MS = 1500;

const state = {
  businesses: [],
  businessId: null,
  conversationId: null,
  lastConversationJson: '',
  lastPanelJson: '',
  sending: false,
};

const $ = (selector) => document.querySelector(selector);

function readStorage(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // Storage can be blocked; the demo still works for this page load.
  }
}

function newConversationId() {
  return `sim-${Math.random().toString(36).slice(2, 10)}`;
}

function conversationIdFor(businessId) {
  const key = `evo-demo-conversation-${businessId}`;
  let id = readStorage(key);
  if (!id) {
    id = newConversationId();
    writeStorage(key, id);
  }
  return id;
}

async function api(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `Error ${response.status}`);
  return data;
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** Renders WhatsApp's own markup: *negrita* and _cursiva_. */
function formatWhatsApp(text) {
  return escapeHtml(text)
    .replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])_([^_\n]+)_/g, '$1<em>$2</em>')
    .replace(/\n/g, '<br>');
}

function timeLabel(iso) {
  return new Date(iso).toLocaleTimeString('es-HN', { hour: 'numeric', minute: '2-digit' });
}

function currentBusiness() {
  return state.businesses.find((business) => business.id === state.businessId);
}

function renderConversation(conversation) {
  const json = JSON.stringify(conversation);
  if (json === state.lastConversationJson) return;
  state.lastConversationJson = json;

  const body = $('#chat-body');
  const business = currentBusiness();
  if (conversation.messages.length === 0) {
    body.innerHTML = `<p class="chat-empty">Escribe <strong>Hola</strong> o toca una frase de prueba para empezar.</p>`;
  } else {
    body.innerHTML = conversation.messages
      .map((message) => {
        const label =
          message.from === 'agente'
            ? `<span class="bubble-label">${escapeHtml(business?.staffName ? `${business.staffName} · persona` : 'Persona del negocio')}</span>`
            : message.from === 'bot'
              ? '<span class="bubble-label">Asistente</span>'
              : '';
        return `<div class="bubble bubble-${message.from}">${label}<div>${formatWhatsApp(message.text)}</div><time>${timeLabel(message.at)}</time></div>`;
      })
      .join('');
  }
  body.scrollTop = body.scrollHeight;
  $('#chat-status').textContent =
    conversation.mode === 'human' ? 'te atiende una persona' : 'asistente virtual · en línea';
}

function renderChips() {
  const business = currentBusiness();
  const phrases = DEMO_SCRIPTS[business?.flow] ?? [];
  $('#chips').innerHTML = phrases
    .map((phrase) => `<button type="button" class="chip">${escapeHtml(phrase)}</button>`)
    .join('');
}

/** First line of a message without WhatsApp's *bold* and _italic_ markers. */
function plainPreview(text = '') {
  return text.split('\n')[0].replace(/[*_]/g, '').slice(0, 90);
}

function money(amount) {
  return `L ${amount.toLocaleString('es-HN')}`;
}

function captureDrafts() {
  const drafts = {};
  document.querySelectorAll('[data-draft]').forEach((input) => {
    drafts[input.dataset.draft] = input.value;
  });
  const focused = document.activeElement?.dataset?.draft ?? null;
  return { drafts, focused };
}

function restoreDrafts({ drafts, focused }) {
  document.querySelectorAll('[data-draft]').forEach((input) => {
    if (drafts[input.dataset.draft]) input.value = drafts[input.dataset.draft];
    if (input.dataset.draft === focused) input.focus();
  });
}

function renderPanel(snapshot) {
  const json = JSON.stringify(snapshot);
  if (json === state.lastPanelJson) return;
  state.lastPanelJson = json;
  const saved = captureDrafts();
  const business = currentBusiness();

  const openHandoffs = snapshot.handoffs.filter((handoff) => handoff.status === 'abierto');
  $('#handoff-count').textContent = String(openHandoffs.length);
  $('#handoffs').innerHTML =
    snapshot.handoffs.length === 0
      ? '<p class="empty">Nadie ha pedido hablar con una persona todavía.</p>'
      : snapshot.handoffs
          .map(
            (handoff) => `
        <div class="item ${handoff.status === 'abierto' ? 'item-alert' : ''}">
          <div class="item-row">
            <strong>${handoff.number} · ${escapeHtml(handoff.customer)}</strong>
            <span class="tag ${handoff.status === 'abierto' ? 'tag-alert' : ''}">${handoff.status}</span>
          </div>
          <p>${escapeHtml(handoff.reason)} · ${handoff.channel}</p>
          <p class="quote">“${escapeHtml(handoff.lastMessage ?? '')}”</p>
          ${handoff.pendingCart ? `<p class="muted">Pedido a medias: ${escapeHtml(handoff.pendingCart.join(', '))}</p>` : ''}
          ${
            handoff.status === 'abierto'
              ? `<form class="agent-form" data-conversation="${escapeHtml(handoff.conversationId)}">
                  <input type="text" data-draft="reply-${escapeHtml(handoff.number)}" placeholder="Responder como ${escapeHtml(business?.staffName ?? 'persona')}" aria-label="Respuesta" maxlength="500" />
                  <button type="submit" class="small-button">Responder</button>
                  <button type="button" class="small-button ghost" data-resume="${escapeHtml(handoff.conversationId)}">Devolver al bot</button>
                </form>`
              : ''
          }
        </div>`,
          )
          .join('');

  const isOrders = business?.flow === 'orders';
  const records = isOrders ? snapshot.orders : snapshot.appointments;
  $('#records-title').firstChild.textContent = isOrders ? 'Pedidos ' : 'Citas ';
  $('#records-count').textContent = String(records.length);
  $('#records').innerHTML =
    records.length === 0
      ? `<p class="empty">Todavía no hay ${isOrders ? 'pedidos' : 'citas'}.</p>`
      : records
          .map((record) =>
            isOrders
              ? `<div class="item">
                  <div class="item-row"><strong>${record.number} · ${escapeHtml(record.customerName)}</strong><span class="tag">${money(record.total)}</span></div>
                  <p>${record.items.map((line) => `${line.quantity} × ${escapeHtml(line.name)}`).join(', ')}</p>
                  <p class="muted">${record.fulfillment === 'domicilio' ? `Domicilio: ${escapeHtml(record.address ?? '')}` : 'Recoge en el local'} · ${record.channel}</p>
                </div>`
              : `<div class="item">
                  <div class="item-row"><strong>${record.number} · ${escapeHtml(record.customerName)}</strong><span class="tag">${money(record.price)}</span></div>
                  <p>${escapeHtml(record.serviceName)}</p>
                  <p class="muted">${escapeHtml(record.dayLabel)} a las ${escapeHtml(record.timeLabel)} · ${record.channel}</p>
                </div>`,
          )
          .join('');

  $('#conversation-count').textContent = String(snapshot.conversations.length);
  $('#conversations').innerHTML =
    snapshot.conversations.length === 0
      ? '<p class="empty">Sin conversaciones.</p>'
      : snapshot.conversations
          .map(
            (conversation) => `
        <div class="item compact">
          <div class="item-row">
            <strong>${escapeHtml(conversation.profileName ?? conversation.id)}</strong>
            <span class="tag ${conversation.mode === 'human' ? 'tag-alert' : ''}">${conversation.mode === 'human' ? 'persona' : 'bot'} · ${conversation.channel}</span>
          </div>
          <p class="muted">${escapeHtml(plainPreview(conversation.lastMessage?.text))}</p>
        </div>`,
          )
          .join('');

  restoreDrafts(saved);
}

async function refresh() {
  if (!state.businessId) return;
  const [conversation, snapshot] = await Promise.all([
    api(`/api/conversation?business=${state.businessId}&id=${state.conversationId}`),
    api(`/api/state?business=${state.businessId}`),
  ]);
  renderConversation(conversation);
  renderPanel(snapshot);
}

async function sendMessage(text) {
  const trimmed = text.trim();
  if (!trimmed || state.sending) return;
  state.sending = true;
  try {
    const conversation = await api('/api/simulator/message', {
      business: state.businessId,
      conversationId: state.conversationId,
      text: trimmed,
      profileName: 'Cliente de prueba',
    });
    renderConversation(conversation);
    await refresh();
  } finally {
    state.sending = false;
  }
}

function selectBusiness(businessId) {
  state.businessId = businessId;
  state.conversationId = conversationIdFor(businessId);
  state.lastConversationJson = '';
  state.lastPanelJson = '';
  const business = currentBusiness();
  $('#chat-name').textContent = business.name;
  $('#chat-avatar').textContent = business.name.charAt(0);
  writeStorage('evo-demo-business', businessId);
  renderChips();
  refresh();
}

async function init() {
  const { businesses } = await api('/api/businesses');
  state.businesses = businesses;
  const select = $('#business-select');
  select.innerHTML = businesses
    .map((business) => `<option value="${business.id}">${escapeHtml(business.name)}</option>`)
    .join('');
  const remembered = readStorage('evo-demo-business');
  const initial = businesses.some((business) => business.id === remembered)
    ? remembered
    : businesses[0].id;
  select.value = initial;
  select.addEventListener('change', () => selectBusiness(select.value));

  $('#composer').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = $('#composer-input');
    const text = input.value;
    input.value = '';
    sendMessage(text);
  });

  $('#chips').addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (!chip) return;
    chip.classList.add('chip-used');
    sendMessage(chip.textContent);
  });

  $('#reset-button').addEventListener('click', async () => {
    await api('/api/simulator/reset', {
      business: state.businessId,
      conversationId: state.conversationId,
    });
    state.conversationId = newConversationId();
    writeStorage(`evo-demo-conversation-${state.businessId}`, state.conversationId);
    state.lastConversationJson = '';
    renderChips();
    refresh();
  });

  $('#handoffs').addEventListener('submit', async (event) => {
    const form = event.target.closest('.agent-form');
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector('input');
    if (!input.value.trim()) return;
    const text = input.value;
    input.value = '';
    await api('/api/agent/reply', {
      business: state.businessId,
      conversationId: form.dataset.conversation,
      text,
    });
    refresh();
  });

  $('#handoffs').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-resume]');
    if (!button) return;
    await api('/api/agent/resume', {
      business: state.businessId,
      conversationId: button.dataset.resume,
    });
    refresh();
  });

  selectBusiness(initial);
  setInterval(() => refresh().catch(() => {}), POLL_MS);
}

init().catch((error) => {
  $('#chat-body').innerHTML =
    `<p class="chat-empty">No se pudo cargar la demo: ${escapeHtml(error.message)}</p>`;
});
