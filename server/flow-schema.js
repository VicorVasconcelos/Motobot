import {randomUUID} from 'node:crypto';

// Schema of the service flow (stock-check request -> booking -> service) and of its customer notifications.
// It lives here, and not only in service-flow.js, so that core.slots/core.book can read the provisional holds on any store (a hold is a row of service_flows).
// Everything is additive and idempotent: new columns are added once, codes are backfilled only for rows that have none.

// The columns added by the booking hold (Q-min + H2): the request code (PD-XXXXXXXX) and the provisional reservation of a time.
export const FLOW_HOLD_COLUMNS=[
  ['code','TEXT'],
  ['hold_day','TEXT'],['hold_start','INTEGER'],['hold_end','INTEGER'],['hold_resource_id','TEXT'],
  ['hold_until','TEXT'],['hold_state','TEXT'],['hold_notified_at','TEXT']
];
const LEGACY_COLUMNS=['timed_out_at','timeout_informed_at','wait_reply_at'];
export const OPEN_REQUEST_STATUSES=['stock_pending','awaiting_booking','stock_unavailable'];
export const DEFAULT_HOLD_MINUTES=120;

export const newRequestCode=()=>'PD-'+randomUUID().slice(0,8).toUpperCase();

export function holdMinutesOf(settings){
  const minutes=Math.trunc(Number(settings?.stockHoldMinutes));
  return Math.min(1440,Math.max(30,Number.isFinite(minutes)&&minutes>0?minutes:DEFAULT_HOLD_MINUTES));
}

export function ensureFlowSchema(db,{holdMinutes=()=>DEFAULT_HOLD_MINUTES}={}){
  db.exec(`CREATE TABLE IF NOT EXISTS service_flows(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id),customer_id TEXT NOT NULL REFERENCES customers(id),vehicle_id TEXT NOT NULL REFERENCES vehicles(id),service_id TEXT NOT NULL REFERENCES services(id),status TEXT NOT NULL DEFAULT 'stock_pending',requested_day TEXT,requested_time TEXT,review_result TEXT,review_notes TEXT NOT NULL DEFAULT '',reviewed_by TEXT,reviewed_at TEXT,service_name TEXT NOT NULL,service_price INTEGER NOT NULL,appointment_id TEXT REFERENCES appointments(id),order_id TEXT REFERENCES orders(id),eta_at TEXT,occurrence TEXT NOT NULL DEFAULT '',revision INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS flow_customer_idx ON service_flows(customer_id,status);
    CREATE TABLE IF NOT EXISTS flow_notifications(id TEXT PRIMARY KEY,flow_id TEXT NOT NULL REFERENCES service_flows(id),dedupe TEXT NOT NULL UNIQUE,body TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'queued',error TEXT,created_at TEXT NOT NULL);`);
  const have=new Set(db.prepare('PRAGMA table_info(service_flows)').all().map(column=>column.name));
  for(const name of LEGACY_COLUMNS)if(!have.has(name))db.exec(`ALTER TABLE service_flows ADD COLUMN ${name} TEXT`);
  for(const [name,type] of FLOW_HOLD_COLUMNS)if(!have.has(name))db.exec(`ALTER TABLE service_flows ADD COLUMN ${name} ${type}`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS flow_code_idx ON service_flows(code) WHERE code IS NOT NULL');
  backfill(db,holdMinutes);
}

function backfill(db,holdMinutes){
  const open=OPEN_REQUEST_STATUSES.map(status=>`'${status}'`).join(',');
  const needCode=db.prepare(`SELECT id FROM service_flows WHERE code IS NULL AND status IN (${open}) ORDER BY rowid`).all();
  // A request that was already waiting before the hold existed gets the waiting deadline (not a reserved time), so the customer is still warned when it passes.
  const needDeadline=db.prepare("SELECT id,created_at FROM service_flows WHERE status='stock_pending' AND hold_state IS NULL AND hold_until IS NULL").all();
  if(!needCode.length&&!needDeadline.length)return;
  const taken=db.prepare('SELECT 1 n FROM service_flows WHERE code=?'),setCode=db.prepare('UPDATE service_flows SET code=? WHERE id=?'),setDeadline=db.prepare("UPDATE service_flows SET hold_state='active',hold_until=? WHERE id=?");
  const minutes=holdMinutes();
  db.exec('BEGIN IMMEDIATE');
  try{
    for(const row of needCode){
      let code=newRequestCode();
      while(taken.get(code))code=newRequestCode();
      setCode.run(code,row.id);
    }
    for(const row of needDeadline){
      const base=Date.parse(row.created_at);
      if(!Number.isNaN(base))setDeadline.run(new Date(base+minutes*60000).toISOString(),row.id);
    }
    db.exec('COMMIT');
  }catch(error){
    db.exec('ROLLBACK');
    throw error;
  }
}
