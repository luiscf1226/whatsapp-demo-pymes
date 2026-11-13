export const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];

export const WEEKDAY_LABELS = {
  domingo: 'Domingo',
  lunes: 'Lunes',
  martes: 'Martes',
  miercoles: 'Miércoles',
  jueves: 'Jueves',
  viernes: 'Viernes',
  sabado: 'Sábado',
};

const DISPLAY_ORDER = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const DAY_MS = 24 * 60 * 60 * 1000;

export function parseRange(range) {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(range ?? '');
  if (!match) return null;
  const [, oh, om, ch, cm] = match.map(Number);
  return { open: oh * 60 + om, close: ch * 60 + cm };
}

export function formatMinutes(minutes) {
  const h24 = Math.floor(minutes / 60);
  const m = minutes % 60;
  const suffix = h24 < 12 ? 'a. m.' : 'p. m.';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** Calendar date, weekday and minute of day as seen in the business's time zone. */
export function localParts(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  const weekdayIndex = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    dayMonth: `${parts.day}/${parts.month}`,
    weekday: WEEKDAYS[weekdayIndex],
    minuteOfDay: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

export function isOpenAt(business, date) {
  const local = localParts(date, business.timezone);
  const range = parseRange(business.hours[local.weekday]);
  return Boolean(range && local.minuteOfDay >= range.open && local.minuteOfDay < range.close);
}

export function describeHours(business) {
  return DISPLAY_ORDER.map((day) => {
    const range = parseRange(business.hours[day]);
    const label = WEEKDAY_LABELS[day];
    return range
      ? `${label}: ${formatMinutes(range.open)} a ${formatMinutes(range.close)}`
      : `${label}: cerrado`;
  }).join('\n');
}

/**
 * Open days starting today, each with the appointment slots that are still in the future.
 * Days with no remaining slot are skipped, so "today" disappears after closing time.
 */
export function upcomingSlotDays(business, now, slotMinutes, daysAhead) {
  const days = [];
  for (let offset = 0; offset < 14 && days.length < daysAhead; offset += 1) {
    const local = localParts(new Date(now.getTime() + offset * DAY_MS), business.timezone);
    const range = parseRange(business.hours[local.weekday]);
    if (!range) continue;

    const earliest = offset === 0 ? local.minuteOfDay + 30 : 0;
    const slots = [];
    for (let start = range.open; start + slotMinutes <= range.close; start += slotMinutes) {
      if (start >= earliest) slots.push(start);
    }
    if (slots.length === 0) continue;

    const dayName = WEEKDAY_LABELS[local.weekday];
    const prefix = offset === 0 ? 'Hoy, ' : offset === 1 ? 'Mañana, ' : '';
    days.push({
      dateKey: local.dateKey,
      weekday: local.weekday,
      label: `${prefix}${offset < 2 ? dayName.toLowerCase() : dayName} ${local.dayMonth}`,
      slots,
    });
  }
  return days;
}
