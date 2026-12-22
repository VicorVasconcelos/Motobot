import { id, now } from './db.js';

// Importação de contatos (CSV/vCard) para a base de clientes do tenant.
// Função genérica da plataforma: vale para qualquer segmento. Contato importado
// entra marcado com origem 'importado' e SEM aceite de marketing; campanha só
// alcança quem já comprou, já conversou ou autorizou (server/growth.js).

export const MAX_IMPORT_ROWS = 5000;

export function ensureContactOriginSchema(db) {
  const cols = db.prepare('PRAGMA table_info(customers)').all().map(c => c.name);
  if (!cols.includes('origin')) db.exec("ALTER TABLE customers ADD COLUMN origin TEXT NOT NULL DEFAULT 'cadastro'");
  if (!cols.includes('imported_at')) db.exec('ALTER TABLE customers ADD COLUMN imported_at TEXT');
}

// Normaliza telefone brasileiro para 55 + DDD + número. Aceita +55, DDD,
// espaços, parênteses, hífen e zero de tronco. Retorna null se inválido.
export function normalizeBrazilianPhone(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('0055')) digits = digits.slice(2);
  if (digits.startsWith('0') && digits.length >= 11) digits = digits.replace(/^0+/, '');
  if (digits.length === 10 || digits.length === 11) digits = '55' + digits;
  if (!/^55\d{10,11}$/.test(digits)) return null;
  const ddd = digits.slice(2, 4), subscriber = digits.slice(4);
  if (!/^[1-9]\d$/.test(ddd)) return null;
  if (subscriber.length === 9 && !subscriber.startsWith('9')) return null;
  if (subscriber.length === 8 && !/^[2-9]/.test(subscriber)) return null;
  return digits;
}

const fold = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const NAME_HEADERS = ['nome', 'name', 'cliente', 'contato', 'nome completo', 'razao social'];
const PHONE_HEADERS = ['telefone', 'celular', 'whatsapp', 'fone', 'phone', 'numero', 'contato whatsapp', 'telefone celular', 'mobile'];

function splitCsvLine(line, delimiter) {
  const cells = []; let cell = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { cells.push(cell); cell = ''; }
    else cell += ch;
  }
  cells.push(cell);
  return cells.map(c => c.trim());
}

export function parseCsvContacts(content) {
  const text = String(content ?? '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r\n|\r|\n/).filter(l => l.trim());
  if (!lines.length) return [];
  const delimiter = [';', ',', '\t'].sort((a, b) =>
    splitCsvLine(lines[0], b).length - splitCsvLine(lines[0], a).length)[0];
  const rows = lines.map(l => splitCsvLine(l, delimiter));
  const header = rows[0].map(fold);
  const nameIdx = header.findIndex(h => NAME_HEADERS.includes(h));
  const phoneIdx = header.findIndex(h => PHONE_HEADERS.includes(h));
  const hasHeader = nameIdx >= 0 || phoneIdx >= 0;
  const body = hasHeader ? rows.slice(1) : rows;
  return body.map((cells, i) => {
    let name = '', phone = '';
    if (hasHeader) {
      name = nameIdx >= 0 ? cells[nameIdx] || '' : '';
      phone = phoneIdx >= 0 ? cells[phoneIdx] || '' : '';
      if (!phone) phone = cells.find(c => normalizeBrazilianPhone(c)) || '';
      if (!name) name = cells.find(c => c && c !== phone && !normalizeBrazilianPhone(c)) || '';
    } else {
      phone = cells.find(c => normalizeBrazilianPhone(c)) || cells[1] || cells[0] || '';
      name = cells.find(c => c && c !== phone) || '';
    }
    return { line: i + (hasHeader ? 2 : 1), name: String(name).trim(), phone: String(phone).trim() };
  });
}

export function parseVCardContacts(content) {
  const text = String(content ?? '').replace(/^\uFEFF/, '').replace(/\r\n[ \t]|\r[ \t]|\n[ \t]/g, '');
  const cards = text.split(/BEGIN:VCARD/i).slice(1);
  const contacts = [];
  cards.forEach((card, index) => {
    let name = '';
    const phones = [];
    for (const rawLine of card.split(/\r\n|\r|\n/)) {
      const match = /^([^;:]+)(?:;[^:]*)?:(.*)$/.exec(rawLine.trim());
      if (!match) continue;
      const key = match[1].toUpperCase().replace(/^item\d+\./i, ''), value = match[2].trim();
      if (key === 'FN' && value) name = value;
      else if (key === 'N' && !name) name = value.split(';').filter(Boolean).reverse().join(' ').trim();
      else if (key === 'TEL' && value) phones.push(value.replace(/^tel:/i, ''));
    }
    if (!phones.length) contacts.push({ line: index + 1, name: name.trim(), phone: '' });
    for (const phone of phones) contacts.push({ line: index + 1, name: name.trim(), phone: phone.trim() });
  });
  return contacts;
}

export function parseContacts(content, format) {
  const kind = format === 'vcard' || /BEGIN:VCARD/i.test(String(content ?? '')) ? 'vcard' : 'csv';
  const rows = kind === 'vcard' ? parseVCardContacts(content) : parseCsvContacts(content);
  if (rows.length > MAX_IMPORT_ROWS) throw Error(`O arquivo tem mais de ${MAX_IMPORT_ROWS} contatos. Divida em partes menores.`);
  return rows;
}

// Classifica cada linha: válido, duplicado (no arquivo ou na base) ou inválido com motivo.
export function previewContactImport(store, rows) {
  ensureContactOriginSchema(store.db);
  const existing = new Map(store.all('SELECT id,name,phone FROM customers').map(c => [c.phone, c]));
  const seen = new Map();
  const valid = [], duplicates = [], invalid = [];
  for (const row of rows) {
    const name = String(row.name ?? '').trim().slice(0, 200);
    const phone = normalizeBrazilianPhone(row.phone);
    if (!name) { invalid.push({ ...row, reason: 'Sem nome.' }); continue; }
    if (!phone) { invalid.push({ ...row, reason: 'Telefone inválido ou sem DDD.' }); continue; }
    if (seen.has(phone)) { duplicates.push({ line: row.line, name, phone, reason: 'Repetido no arquivo.' }); continue; }
    seen.set(phone, row.line);
    const inBase = existing.get(phone);
    if (inBase) { duplicates.push({ line: row.line, name, phone, reason: `Já está na base (${inBase.name}).` }); continue; }
    valid.push({ line: row.line, name, phone });
  }
  return { valid, duplicates, invalid, counts: { total: rows.length, valid: valid.length, duplicates: duplicates.length, invalid: invalid.length } };
}

// Grava só os válidos, com origem 'importado', data e marketing desligado.
export function commitContactImport(store, rows) {
  const preview = previewContactImport(store, rows);
  const importedAt = now();
  store.db.exec('CREATE TABLE IF NOT EXISTS contact_preferences(customer_id TEXT PRIMARY KEY REFERENCES customers(id),marketing INTEGER NOT NULL DEFAULT 0,service_reminders INTEGER NOT NULL DEFAULT 1,source TEXT NOT NULL,updated_at TEXT NOT NULL)');
  store.transaction(() => {
    for (const contact of preview.valid) {
      const customerId = id();
      store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at,origin,imported_at) VALUES(?,?,?,?,0,?,?,?)',
        customerId, contact.name, contact.phone, '', importedAt, 'importado', importedAt);
      // Sem aceite de marketing: importação não é autorização de disparo.
      store.run("INSERT OR IGNORE INTO contact_preferences(customer_id,marketing,service_reminders,source,updated_at) VALUES(?,0,1,'importado',?)",
        customerId, importedAt);
    }
  });
  return { imported: preview.valid.length, duplicates: preview.duplicates.length, invalid: preview.invalid.length, importedAt };
}
