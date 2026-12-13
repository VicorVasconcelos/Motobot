import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { resolveProfile } from './segments.js';
import { LGPD_SCHEMA } from './lgpd-schema.js';
import { ensureFlowSchema, holdMinutesOf } from './flow-schema.js';

export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const defaultSettings = () => ({ name: 'Oficina MotoBot', phone: '', address: '', welcome: 'Olá! Sou o MotoBot, assistente da oficina. Como posso ajudar?',
  opening: 480, closing: 1080, lunchStart: 720, lunchEnd: 780, workingDays: [1,2,3,4,5,6], businessHours: null, closedDates: [],
  autoReply: false, replyScope: 'test', testPhone: '', demoWhatsApp: false, demoCustomerId: '', aiEnabled: false, aiProvider: 'nvidia', aiModel: '', aiKey: '',
  business: { segment: 'oficina' },
  personality: 'Seja cordial, objetivo e profissional. Responda em português do Brasil.', reminderHours: 24, followupDays: 3, automations: false, stockCheckTimeoutMinutes: 30, stockHoldMinutes: 120 });

export function createStore(directory) {
  const dir = path.resolve(directory);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const folder of ['media','whatsapp','backups']) fs.mkdirSync(path.join(dir, folder), { recursive: true, mode: 0o700 });
  const keyFile = path.join(dir, 'master.key');
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(32), { mode: 0o600, flag: 'wx' });
  const masterKey = fs.readFileSync(keyFile);
  const setupFile = path.join(dir, 'setup.key');
  if (!fs.existsSync(setupFile)) fs.writeFileSync(setupFile, process.env.SETUP_TOKEN || randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  const db = new DatabaseSync(path.join(dir, 'motobot.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS password_resets (hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id);
    CREATE TABLE IF NOT EXISTS calendar_links (appointment_id TEXT PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, remote_updated TEXT NOT NULL DEFAULT '', synced_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, notes TEXT NOT NULL DEFAULT '', is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS vehicles (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), model TEXT NOT NULL, plate TEXT NOT NULL DEFAULT '', year TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_profiles (customer_id TEXT PRIMARY KEY REFERENCES customers(id), status TEXT NOT NULL CHECK(status IN ('offered','declined','confirmed')), confirmed_at TEXT);
    CREATE TABLE IF NOT EXISTS resources (id TEXT PRIMARY KEY, name TEXT NOT NULL, capacity INTEGER NOT NULL CHECK(capacity>0));
    CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY, name TEXT NOT NULL, duration INTEGER NOT NULL CHECK(duration>0), price INTEGER NOT NULL CHECK(price>=0), resource_id TEXT NOT NULL REFERENCES resources(id), active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS appointments (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, customer_id TEXT NOT NULL REFERENCES customers(id), vehicle_id TEXT NOT NULL REFERENCES vehicles(id), service_id TEXT NOT NULL REFERENCES services(id), resource_id TEXT NOT NULL REFERENCES resources(id), day TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'confirmed', notes TEXT NOT NULL DEFAULT '', is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS appointment_resource_day ON appointments(resource_id,day,status);
    CREATE INDEX IF NOT EXISTS appointment_day ON appointments(day);
    CREATE TABLE IF NOT EXISTS parts (id TEXT PRIMARY KEY, name TEXT NOT NULL, sku TEXT NOT NULL UNIQUE, compatibility TEXT NOT NULL DEFAULT '', stock INTEGER NOT NULL CHECK(stock>=0), price INTEGER NOT NULL CHECK(price>=0), minimum INTEGER NOT NULL DEFAULT 2, is_demo INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS quotes (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, customer_id TEXT NOT NULL REFERENCES customers(id), vehicle_id TEXT REFERENCES vehicles(id), description TEXT NOT NULL, lines_json TEXT NOT NULL DEFAULT '[]', total INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'analysis', version INTEGER NOT NULL DEFAULT 1, approval_source TEXT, approved_at TEXT, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, quote_id TEXT NOT NULL UNIQUE REFERENCES quotes(id), customer_id TEXT NOT NULL REFERENCES customers(id), vehicle_id TEXT REFERENCES vehicles(id), status TEXT NOT NULL DEFAULT 'waiting', mechanic TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL, paid INTEGER NOT NULL DEFAULT 0, payment_method TEXT, paid_at TEXT, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reservations (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, part_id TEXT NOT NULL REFERENCES parts(id), customer_id TEXT NOT NULL REFERENCES customers(id), quantity INTEGER NOT NULL CHECK(quantity>0), expires_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS reservation_stock ON reservations(part_id,status,expires_at);
    CREATE TABLE IF NOT EXISTS stock_moves (id TEXT PRIMARY KEY, part_id TEXT NOT NULL REFERENCES parts(id), delta INTEGER NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), channel TEXT NOT NULL, external_id TEXT UNIQUE, human INTEGER NOT NULL DEFAULT 0, state_json TEXT NOT NULL DEFAULT '{}', unread INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS media (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), conversation_id TEXT REFERENCES conversations(id), quote_id TEXT REFERENCES quotes(id), mime TEXT NOT NULL, filename TEXT NOT NULL, size INTEGER NOT NULL, storage_name TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), external_id TEXT UNIQUE, direction TEXT NOT NULL, body TEXT NOT NULL, media_id TEXT REFERENCES media(id), engine TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id,created_at);
    CREATE TABLE IF NOT EXISTS customer_consents (customer_id TEXT PRIMARY KEY REFERENCES customers(id), status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined','revoked')), terms_version TEXT NOT NULL, token_hash TEXT, token_cipher TEXT, expires_at TEXT, offered_at TEXT NOT NULL, accepted_at TEXT, memory_enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_memories (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), fingerprint TEXT NOT NULL, fact TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(customer_id,fingerprint));
    CREATE TABLE IF NOT EXISTS knowledge_candidates (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES customers(id), fingerprint TEXT NOT NULL, fact TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(customer_id,fingerprint));
    CREATE TABLE IF NOT EXISTS workshop_knowledge (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, fact TEXT NOT NULL, approved_at TEXT NOT NULL, approved_by TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, dedupe TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, customer_id TEXT NOT NULL REFERENCES customers(id), body TEXT NOT NULL, due_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', error TEXT, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS learning_reviews (id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', customer_id TEXT, fingerprint TEXT NOT NULL, trigger_text TEXT NOT NULL DEFAULT '', reply_text TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', suggested_lesson TEXT NOT NULL DEFAULT '', lesson TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, reviewed_at TEXT, reviewed_by TEXT);
    CREATE INDEX IF NOT EXISTS learning_reviews_status ON learning_reviews(status,created_at);
  `);
  // LGPD tools: additive tables only (consents, lgpd_requests...); nothing writes to them unless LGPD_TOOLS is on.
  db.exec(LGPD_SCHEMA);
  // Individual memories now require human approval; rows saved earlier are held for review.
  if(!db.prepare('PRAGMA table_info(customer_memories)').all().some(c=>c.name==='status')){db.exec("ALTER TABLE customer_memories ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'");db.exec('ALTER TABLE customer_memories ADD COLUMN approved_by TEXT');db.exec('ALTER TABLE customer_memories ADD COLUMN approved_at TEXT');}
  if(!db.prepare('PRAGMA table_info(parts)').all().some(c=>c.name==='is_demo'))db.exec('ALTER TABLE parts ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0'); if(!db.prepare('PRAGMA table_info(services)').all().some(c=>c.name==='requires_stock_check')){db.exec('BEGIN IMMEDIATE');try{db.exec('ALTER TABLE services ADD COLUMN requires_stock_check INTEGER NOT NULL DEFAULT 0');db.exec("UPDATE services SET requires_stock_check=1 WHERE id NOT IN ('wash','estimate')");db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}
  if(!db.prepare('PRAGMA table_info(orders)').all().some(c=>c.name==='delivered_at')){db.exec('ALTER TABLE orders ADD COLUMN delivered_at TEXT');db.exec("UPDATE orders SET delivered_at=updated_at WHERE status='delivered'");}
  const one = (sql,...params) => db.prepare(sql).get(...params);
  const all = (sql,...params) => db.prepare(sql).all(...params);
  const run = (sql,...params) => db.prepare(sql).run(...params);
  let depth=0;
  function transaction(fn) { const nested=depth>0;const savepoint=`tx_${depth}`;db.exec(nested?`SAVEPOINT ${savepoint}`:'BEGIN IMMEDIATE');depth++;try { const value=fn();db.exec(nested?`RELEASE ${savepoint}`:'COMMIT');return value;} catch(e) { db.exec(nested?`ROLLBACK TO ${savepoint}`:'ROLLBACK');if(nested)db.exec(`RELEASE ${savepoint}`);throw e;}finally{depth--;} }
  function encrypt(value) { if (!value) return ''; const iv=randomBytes(12); const cipher=createCipheriv('aes-256-gcm',masterKey,iv); const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]); return [iv,cipher.getAuthTag(),data].map(x=>x.toString('base64')).join('.'); }
  function decrypt(value) { if (!value) return ''; const [iv,tag,data]=value.split('.').map(x=>Buffer.from(x,'base64')); const cipher=createDecipheriv('aes-256-gcm',masterKey,iv); cipher.setAuthTag(tag); return Buffer.concat([cipher.update(data),cipher.final()]).toString('utf8'); }
  function settings() { const row=one('SELECT value FROM settings WHERE key=?','workshop'); const value={...defaultSettings(), ...(row ? JSON.parse(row.value):{})}; value.aiKey=decrypt(value.aiKey); return value; }
  function saveSettings(value) { const current=settings(); const next={...current,...value}; const stored={...next,aiKey:encrypt(next.aiKey)}; run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value','workshop',JSON.stringify(stored)); return next; }
  function publicSettings() { const {aiKey,...value}=settings(); return {...value,hasApiKey:!!aiKey,profile:resolveProfile(value.business)}; }
  function audit(actor,action,entity='') { run('INSERT INTO audit VALUES(?,?,?,?,?)',id(),actor,action,entity,now()); }
  if (!one('SELECT id FROM resources LIMIT 1')) transaction(()=>{
    for (const row of [['mechanics','Bancadas de manutenção',2],['wash','Lavagem',1],['reception','Recepção / diagnóstico',1]]) run('INSERT INTO resources VALUES(?,?,?)',...row);
    for (const row of [['oil','Troca de óleo',60,8000,'mechanics',1],['review','Revisão',120,45000,'mechanics',1],['maintenance','Manutenção simples',60,15000,'mechanics',1],['complex','Manutenção complexa',180,35000,'mechanics',1],['wash','Lavagem',30,4500,'wash',0],['estimate','Avaliação para orçamento',30,8000,'reception',0],['tires','Troca de pneus',60,9000,'mechanics',1]]) run('INSERT INTO services(id,name,duration,price,resource_id,requires_stock_check) VALUES(?,?,?,?,?,?)',...row);
  });
  // The service flow (stock-check requests and their provisional holds) is read by core.slots/core.book, so its schema exists on every store.
  ensureFlowSchema(db, { holdMinutes: () => holdMinutesOf(settings()) });
  return {dir,db,one,all,run,transaction,settings,saveSettings,publicSettings,audit,encrypt,decrypt,setupToken:()=>fs.readFileSync(setupFile,'utf8').trim()};
}
