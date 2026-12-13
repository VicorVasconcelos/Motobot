// LGPD tools: additive schema (CREATE ... IF NOT EXISTS only; no existing table or column is touched).
// The tables are created whether or not the LGPD_TOOLS flag is on, so switching the flag never needs a migration;
// with the flag off nothing ever writes to them.

// Every store (each company database and the master database).
export const LGPD_SCHEMA=`
CREATE TABLE IF NOT EXISTS consents(id TEXT PRIMARY KEY,scope TEXT NOT NULL CHECK(scope IN('atendimento','memoria','pre_cadastro','marketing','termos_saas','privacidade')),subject_type TEXT NOT NULL CHECK(subject_type IN('customer','user','workshop')),subject_id TEXT NOT NULL,text_version TEXT NOT NULL,text_sha256 TEXT NOT NULL,text_copy TEXT NOT NULL,channel TEXT NOT NULL CHECK(channel IN('whatsapp','web','painel')),granted INTEGER NOT NULL CHECK(granted IN(0,1)),created_at TEXT NOT NULL,meta TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS consents_subject ON consents(subject_type,subject_id,created_at);
CREATE TABLE IF NOT EXISTS lgpd_gate(token TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS consents_no_delete BEFORE DELETE ON consents BEGIN SELECT RAISE(ABORT,'consents é append-only: exclusão bloqueada'); END;
CREATE TRIGGER IF NOT EXISTS consents_no_update BEFORE UPDATE ON consents
WHEN NOT EXISTS(SELECT 1 FROM lgpd_gate) OR NEW.id IS NOT OLD.id OR NEW.scope IS NOT OLD.scope OR NEW.subject_type IS NOT OLD.subject_type OR NEW.subject_id IS NOT OLD.subject_id OR NEW.text_version IS NOT OLD.text_version OR NEW.text_sha256 IS NOT OLD.text_sha256 OR NEW.text_copy IS NOT OLD.text_copy OR NEW.channel IS NOT OLD.channel OR NEW.granted IS NOT OLD.granted OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT,'consents é append-only: só o campo meta pode ser anonimizado, e apenas por um apagamento autorizado'); END;
CREATE TABLE IF NOT EXISTS lgpd_requests(id TEXT PRIMARY KEY,type TEXT NOT NULL,subject TEXT NOT NULL,requester TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,done_at TEXT,details TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS lgpd_requests_subject ON lgpd_requests(subject,type);
`;

// Master database only: scheduled company erasures and the immutable minimal record kept after one is executed.
export const LGPD_MASTER_SCHEMA=`
CREATE TABLE IF NOT EXISTS lgpd_tenant_requests(id TEXT PRIMARY KEY,workshop_id TEXT NOT NULL,slug TEXT NOT NULL,requested_by TEXT NOT NULL,requester_email TEXT,status TEXT NOT NULL CHECK(status IN('scheduled','cancelled','executing','executed','failed')),erase_after TEXT NOT NULL,created_at TEXT NOT NULL,cancelled_at TEXT,cancelled_by TEXT,executed_at TEXT,executed_by TEXT,details TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS lgpd_tenant_requests_workshop ON lgpd_tenant_requests(workshop_id,status);
CREATE TABLE IF NOT EXISTS lgpd_tenant_erasures(id TEXT PRIMARY KEY,request_id TEXT NOT NULL,workshop_id TEXT NOT NULL,slug TEXT NOT NULL,requested_by TEXT NOT NULL,requester_email_sha256 TEXT NOT NULL,requested_at TEXT NOT NULL,erase_after TEXT NOT NULL,executed_at TEXT NOT NULL,executed_by TEXT NOT NULL,inventory_sha256 TEXT NOT NULL,categories_json TEXT NOT NULL,fiscal_json TEXT NOT NULL,manual_pending_json TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS lgpd_tenant_erasures_no_update BEFORE UPDATE ON lgpd_tenant_erasures BEGIN SELECT RAISE(ABORT,'lgpd_tenant_erasures é imutável'); END;
CREATE TRIGGER IF NOT EXISTS lgpd_tenant_erasures_no_delete BEFORE DELETE ON lgpd_tenant_erasures BEGIN SELECT RAISE(ABORT,'lgpd_tenant_erasures é imutável'); END;
`;

// A master database created before the "executing" status existed keeps the older CHECK (CREATE ... IF NOT EXISTS does not change it):
// rebuild lgpd_tenant_requests once, in place, keeping every row and the index. A no-op on a table that already accepts it.
export function upgradeMasterSchema(db){
  const row=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='lgpd_tenant_requests'").get();
  if(!row||String(row.sql).includes("'executing'"))return;
  db.exec('BEGIN');
  try{
    db.exec('DROP INDEX IF EXISTS lgpd_tenant_requests_workshop;ALTER TABLE lgpd_tenant_requests RENAME TO lgpd_tenant_requests_old');
    db.exec(LGPD_MASTER_SCHEMA);
    db.exec('INSERT INTO lgpd_tenant_requests SELECT id,workshop_id,slug,requested_by,requester_email,status,erase_after,created_at,cancelled_at,cancelled_by,executed_at,executed_by,details FROM lgpd_tenant_requests_old;DROP TABLE lgpd_tenant_requests_old');
    db.exec('COMMIT');
  }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}
}
