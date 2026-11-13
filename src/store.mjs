const MAX_MESSAGES_PER_CONVERSATION = 200;

/**
 * In-memory state for the demo: conversations, orders, appointments and handoffs.
 * Everything resets when the server restarts, which is what a sales demo wants.
 */
export function createStore() {
  const conversations = new Map();
  const orders = [];
  const appointments = [];
  const handoffs = [];
  let orderCount = 0;
  let appointmentCount = 0;
  let handoffCount = 0;

  const key = (businessId, conversationId) => `${businessId}:${conversationId}`;

  return {
    conversation(businessId, conversationId, { channel = 'simulador', profileName } = {}) {
      const id = key(businessId, conversationId);
      let conversation = conversations.get(id);
      if (!conversation) {
        conversation = {
          businessId,
          id: conversationId,
          channel,
          profileName: profileName ?? null,
          mode: 'bot',
          flow: null,
          misses: 0,
          messages: [],
        };
        conversations.set(id, conversation);
      }
      if (profileName) conversation.profileName = profileName;
      return conversation;
    },

    findConversation(businessId, conversationId) {
      return conversations.get(key(businessId, conversationId)) ?? null;
    },

    addMessage(conversation, from, text, at) {
      conversation.messages.push({ from, text, at: at.toISOString() });
      if (conversation.messages.length > MAX_MESSAGES_PER_CONVERSATION) {
        conversation.messages.splice(
          0,
          conversation.messages.length - MAX_MESSAGES_PER_CONVERSATION,
        );
      }
      conversation.updatedAt = at.toISOString();
    },

    resetConversation(businessId, conversationId) {
      conversations.delete(key(businessId, conversationId));
      for (const handoff of handoffs) {
        if (handoff.businessId === businessId && handoff.conversationId === conversationId) {
          handoff.status = 'cerrado';
        }
      }
    },

    addOrder(order) {
      orderCount += 1;
      const saved = { ...order, number: `P-${String(orderCount).padStart(4, '0')}` };
      orders.push(saved);
      return saved;
    },

    isSlotTaken(businessId, dateKey, minute) {
      return appointments.some(
        (appointment) =>
          appointment.businessId === businessId &&
          appointment.dateKey === dateKey &&
          appointment.minute === minute,
      );
    },

    addAppointment(appointment) {
      appointmentCount += 1;
      const saved = { ...appointment, number: `C-${String(appointmentCount).padStart(4, '0')}` };
      appointments.push(saved);
      return saved;
    },

    openHandoff(handoff) {
      handoffCount += 1;
      const saved = {
        ...handoff,
        number: `H-${String(handoffCount).padStart(4, '0')}`,
        status: 'abierto',
      };
      handoffs.push(saved);
      return saved;
    },

    closeHandoffs(businessId, conversationId, at) {
      for (const handoff of handoffs) {
        if (
          handoff.businessId === businessId &&
          handoff.conversationId === conversationId &&
          handoff.status === 'abierto'
        ) {
          handoff.status = 'cerrado';
          handoff.closedAt = at.toISOString();
        }
      }
    },

    snapshot(businessId) {
      const mine = (record) => record.businessId === businessId;
      return {
        orders: orders.filter(mine).reverse(),
        appointments: appointments.filter(mine).reverse(),
        handoffs: handoffs.filter(mine).reverse(),
        conversations: [...conversations.values()]
          .filter(mine)
          .map(({ id, channel, profileName, mode, messages, updatedAt }) => ({
            id,
            channel,
            profileName,
            mode,
            updatedAt,
            lastMessage: messages.at(-1) ?? null,
          }))
          .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
      };
    },
  };
}
