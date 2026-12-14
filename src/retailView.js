// Pure view helpers for the drogaria screens: phone/hours formatting and the
// Loja / Demonstração / Tudo scope filter. Kept free of React so the rules
// are unit-tested directly (tests/visual-fixes.test.js).

const digits = value => String(value || '').replace(/\D/g, '');

// 5561999999999 -> +55 61 99999-9999 · 550000000093 -> +55 00 0000-0093
// 61999999999 -> (61) 99999-9999 · 6133334444 -> (61) 3333-4444 · resto sai como veio.
export function formatPhone(value) {
  const d = digits(value);
  const split = rest => (rest.length === 9 || rest.length === 8 ? `${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}` : rest);
  if ((d.length === 13 || d.length === 12) && d.startsWith('55')) return `+55 ${d.slice(2, 4)} ${split(d.slice(4))}`;
  if (d.length === 11 || d.length === 10) return `(${d.slice(0, 2)}) ${split(d.slice(2))}`;
  return String(value || '—');
}

// --- Opening hours -------------------------------------------------------
// Server shape (business-hours.js): businessHours is 7 entries
// {day: 0..6 (0 = domingo), open, opening/closing/lunchStart/lunchEnd in
// minutes}; older settings carry global opening/closing minutes plus
// workingDays as weekday numbers. Both render as "Segunda-feira — 08:00 às
// 18:00" / "Domingo — Fechado", never raw minutes or weekday numbers.
const DAY_NAMES = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const DAY_ALIASES = {sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6};
const norm = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function clockLabel(value) {
  if (typeof value === 'string' && /^\d{1,2}:\d{2}$/.test(value.trim())) {
    const [h, m] = value.trim().split(':').map(Number);
    if (h <= 24 && m <= 59 && (h < 24 || m === 0)) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    return '';
  }
  const minute = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isInteger(minute) || minute < 0 || minute > 1440) return '';
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

function dayIndex(day) {
  if (Number.isInteger(day) && day >= 0 && day <= 6) return day;
  if (typeof day === 'string' && /^[0-6]$/.test(day.trim())) return Number(day);
  const alias = DAY_ALIASES[norm(day).replace(/-feira$/, '')];
  return alias === undefined ? null : alias;
}

export function hoursLines(settings) {
  const days = Array.isArray(settings?.businessHours) ? settings.businessHours : [];
  if (days.length) {
    return days
      .map(entry => ({index: dayIndex(entry?.day), entry}))
      .filter(({index}) => index !== null)
      .sort((a, b) => ((a.index + 6) % 7) - ((b.index + 6) % 7))
      .map(({index, entry}) => {
        const opening = clockLabel(entry.opening), closing = clockLabel(entry.closing);
        if (!entry.open || !opening || !closing) return [DAY_NAMES[index], 'Fechado'];
        const lunchStart = clockLabel(entry.lunchStart), lunchEnd = clockLabel(entry.lunchEnd);
        const lunch = lunchStart && lunchEnd && lunchStart !== lunchEnd ? ` · almoço ${lunchStart}–${lunchEnd}` : '';
        return [DAY_NAMES[index], `${opening} às ${closing}${lunch}`];
      });
  }
  const opening = clockLabel(settings?.opening), closing = clockLabel(settings?.closing);
  if (opening && closing) {
    const working = (Array.isArray(settings.workingDays) ? settings.workingDays : [])
      .map(dayIndex).filter(index => index !== null)
      .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
      .map(index => DAY_NAMES[index]);
    return [[working.length ? working.join(', ') : 'Dias de funcionamento', `${opening} às ${closing}`]];
  }
  return [];
}

// --- Loja / Demonstração / Tudo ------------------------------------------
// mode: 'real' (Loja) | 'demo' (Demonstração) | 'all' (Tudo).
export function scopeRows(mode, rows, isDemo = row => !!row?.is_demo) {
  const list = Array.isArray(rows) ? rows : [];
  if (mode === 'all') return list;
  const wantDemo = mode === 'demo';
  return list.filter(row => !!isDemo(row) === wantDemo);
}

// A retail order has no is_demo column of its own: it belongs to the scope of
// its customer. The server now sends is_demo on the order; the customer list
// is the fallback for older payloads.
export function orderIsDemo(order, customersById) {
  if (order?.is_demo !== undefined && order?.is_demo !== null) return !!order.is_demo;
  return !!customersById?.get(order?.customer_id)?.is_demo;
}

// Everything the drogaria screens count or list, already scoped. Products are
// the shared store catalogue (no demo flag exists for them), so they are not
// scoped here.
export function scopedRetail(data, mode) {
  const customers = Array.isArray(data?.customers) ? data.customers : [];
  const byId = new Map(customers.map(customer => [customer.id, customer]));
  return {
    customers: scopeRows(mode, customers),
    orders: scopeRows(mode, data?.retailOrders, order => orderIsDemo(order, byId)),
    conversations: scopeRows(mode, data?.conversations)
  };
}
