// Pure view helpers for the confeitaria screens: Loja / Demonstração / Tudo
// scope, finance of the selected base and Dia / Semana / Mês order periods.
// Kept free of React so the rules are unit-tested directly.
import {scopeRows} from './retailView.js';

export function scopedConfeitaria(data, mode = 'real') {
  return {
    customers: scopeRows(mode, data?.customers),
    orders: scopeRows(mode, data?.confeitaria?.orders)
  };
}

export function confeitariaFinanceOf(orders) {
  const active = (Array.isArray(orders) ? orders : []).filter(o => o.status !== 'cancelada');
  return {
    encomendas: active.length,
    total: active.reduce((s, o) => s + Number(o.total || 0), 0),
    recebido: active.reduce((s, o) => s + Number(o.paid || 0), 0),
    aReceber: active.reduce((s, o) => s + Math.max(0, Number(o.total || 0) - Number(o.paid || 0)), 0),
    aguardandoSinal: active.filter(o => o.status === 'aguardando_sinal').length
  };
}

const DAY_MS = 86400000;
const parseDay = day => new Date(`${day}T12:00:00Z`);
const formatDay = date => date.toISOString().slice(0, 10);

export function addDays(day, amount) {
  return formatDay(new Date(parseDay(day).valueOf() + amount * DAY_MS));
}

export function addMonths(day, amount) {
  const date = parseDay(day);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + amount, 1, 12));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0, 12)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), last));
  return formatDay(target);
}

// Dia, semana (segunda a domingo) ou mês ao redor da data escolhida.
export function confeitariaPeriod(day, range = 'day') {
  if (range === 'week') {
    const from = addDays(day, -((parseDay(day).getUTCDay() + 6) % 7));
    return {from, to: addDays(from, 6)};
  }
  if (range === 'month') {
    const from = `${day.slice(0, 8)}01`;
    return {from, to: addDays(addMonths(from, 1), -1)};
  }
  return {from: day, to: day};
}

export function ordersInPeriod(orders, day, range = 'day') {
  const {from, to} = confeitariaPeriod(day, range);
  return (Array.isArray(orders) ? orders : [])
    .filter(o => o.day >= from && o.day <= to)
    .sort((a, b) => a.day.localeCompare(b.day) || String(a.time || '').localeCompare(String(b.time || '')) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
}

// Agrupa por data mantendo a ordem; capacidade conta só encomendas ativas
// da base já filtrada, então demonstração nunca ocupa a agenda da loja.
export function groupOrdersByDay(orders, capacity = 0) {
  const groups = new Map();
  for (const order of orders || []) {
    if (!groups.has(order.day)) groups.set(order.day, []);
    groups.get(order.day).push(order);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, rows]) => {
    const active = rows.filter(o => o.status !== 'cancelada').length;
    return {day, rows, active, capacity, full: capacity > 0 && active >= capacity};
  });
}
