import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
import {z} from 'zod';
import {id,now} from './db.js';
import {localClock} from './core.js';
import {UserFacingError} from './errors.js';
import {SIGNUP_TERMS} from './lgpd-texts.js';

// LGPD tools (consent log, signup acceptance, export and erasure of a data subject, retention).
// EVERYTHING here is behind one flag, LGPD_TOOLS, read through enabled(): with the flag off no route answers, nothing is written
// (the tables exist only because the schema is additive) and no text changes. The constants below are read only with the flag on.
//
// RESTORE OF AN OLD BACKUP: restoring a backup taken before an erasure or a retention run brings back the personal data that was erased.
// After any restore, lgpd_requests (workshop database) and lgpd_tenant_requests / lgpd_tenant_erasures (master database), taken from the
// current database BEFORE the restore, must be reapplied (erase again every subject and company listed there). The procedure is to be
// defined by the owner [A DEFINIR]; nothing here does it automatically.

export const DEFAULT_ERASE_GRACE_DAYS=30;
// The grace period before a company erasure can never be shorter than this (a value of 0 in the environment would cancel the safety net).
export const MIN_ERASE_GRACE_DAYS=7;
// What a consent record may keep about the device. IPv4 is cut to /24 and IPv6 to /48; the browser string is not kept unless the owner decides so.
export const CONSENT_META_POLICY={ipv4Prefix:24,ipv6Prefix:48,userAgent:false};
// Retention: 0/null = off; any other value must be inside these limits (the recommended values are [A DEFINIR pelo dono/advogado]).
export const RETENTION_MIN_DAYS=30,RETENTION_MAX_DAYS=3650,RETENTION_INTERVAL_MS=60*60*1000;
export const RETENTION_KEYS=['retentionMessagesDays','retentionMediaDays','retentionInactiveCustomersDays','retentionAuditDays'];
// Guards of a real run (M3): a purge above maxShare of a table (only for tables with at least minRowsForShare rows) or above `absolute`
// rows of one kind needs {confirmLargePurge:true} in the manual run, and the automatic job never executes it. Also: the clock must be
// plausible (CLOCK_MIN_YEAR..CLOCK_MAX_YEAR) and not behind the newest message/audit row by more than CLOCK_TOLERANCE_MS.
export const PURGE_LIMITS={maxShare:0.5,minRowsForShare:20,absolute:5000};
export const CLOCK_MIN_YEAR=2024,CLOCK_MAX_YEAR=2100,CLOCK_TOLERANCE_MS=86400000;
// Audit retention (M2) removes ONLY these operational events (technical failures and diagnostics). Everything else — payments, quotes, orders,
// consent, LGPD, settings, users, billing, anything new or unknown — is kept: an action that is not listed here is never purged.
export const RETENTION_AUDIT_PURGEABLE=[
  'ai_reply_failed','assistant_internal_error','media_receive_failed',
  'whatsapp_receive_failed','whatsapp_init_failed','whatsapp_start_failed','whatsapp_restore_failed','whatsapp_message_id_unresolved','whatsapp_phone_unresolved','whatsapp_contact_fallback',
  'gcal_pull_rejected','gcal_pull_window_limited','google_sync_failed','scheduler_failed'
];
const daysField=z.union([z.literal(0),z.number().int().min(RETENTION_MIN_DAYS).max(RETENTION_MAX_DAYS)]).nullable();
export const RETENTION_FIELDS={retentionMessagesDays:daysField,retentionMediaDays:daysField,retentionInactiveCustomersDays:daysField,retentionAuditDays:daysField,retentionEnforce:z.boolean()};
// Audit codes written by these tools. They are referenced through this table (never as literals at the call site) and listed here so that
// the screen that shows the trail can give each one a plain-language label.
export const AUDIT={
  export:'lgpd_export',erase:'lgpd_erase',eraseForced:'lgpd_erase_forced',
  tenantExport:'lgpd_tenant_export',tenantEraseScheduled:'lgpd_tenant_erase_scheduled',tenantEraseCancelled:'lgpd_tenant_erase_cancelled',tenantErased:'lgpd_tenant_erased',tenantEraseFailed:'lgpd_tenant_erase_failed',
  retentionRun:'lgpd_retention_run',retentionFailed:'lgpd_retention_failed'
};
export const LGPD_AUDIT_CODES=Object.values(AUDIT);

// `extra` carries machine-readable detail for the caller (code, plan): it never holds personal data.
export class LgpdError extends UserFacingError{constructor(status,message,extra={}){super(message);this.name='LgpdError';this.status=status;Object.assign(this,extra);}}

export const enabled=(env=process.env)=>['1','true'].includes(String(env?.LGPD_TOOLS??'').trim().toLowerCase());
// The grace period of a company erasure: never below MIN_ERASE_GRACE_DAYS. The ONLY way to get less (tests) is the explicit `override`
// passed by code to createPlatform({lgpdGraceDays}); no environment variable can shorten it.
export function eraseGraceDays(env=process.env,{override}={}){
  if(Number.isInteger(override)&&override>=0)return override;
  const raw=String(env?.LGPD_ERASE_GRACE_DAYS??'').trim();
  return Math.max(MIN_ERASE_GRACE_DAYS,/^\d{1,4}$/.test(raw)?Number(raw):DEFAULT_ERASE_GRACE_DAYS);
}
export const sha256=text=>createHash('sha256').update(String(text)).digest('hex');
const safeJson=(text,fallback={})=>{try{const value=JSON.parse(text);return value&&typeof value==='object'?value:fallback;}catch{return fallback;}};
const tableExists=(store,name)=>!!store.one("SELECT name FROM sqlite_master WHERE type='table' AND name=?",name);
const marks=list=>list.map(()=>'?').join(',');
function chunks(list,size=400){const out=[];for(let i=0;i<list.length;i+=size)out.push(list.slice(i,i+size));return out;}

// ---------------------------------------------------------------------------------------------------------------------
// IP truncation and consent metadata
// ---------------------------------------------------------------------------------------------------------------------
export function truncateIp(value,policy=CONSENT_META_POLICY){
  const raw=String(value??'').trim().split('%')[0],mapped=/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(raw),text=mapped?mapped[1]:raw,family=isIP(text);
  if(family===4){
    const [a,b,c,d]=text.split('.').map(Number),bits=policy.ipv4Prefix,mask=bits<=0?0:(0xFFFFFFFF<<(32-bits))>>>0,masked=((((a*2**24)+(b*2**16)+(c*2**8)+d)&mask)>>>0);
    return [masked>>>24,(masked>>>16)&255,(masked>>>8)&255,masked&255].join('.')+'/'+bits;
  }
  if(family===6&&!text.includes('.')){
    const [head,tail]=text.includes('::')?text.split('::'):[text,null],left=head?head.split(':'):[],right=tail?tail.split(':'):[];
    const groups=(tail===null?left:[...left,...Array(8-left.length-right.length).fill('0'),...right]).map(group=>parseInt(group,16));
    const keep=Math.floor(policy.ipv6Prefix/16),cut=groups.map((group,index)=>index<keep?group:0);
    let best={start:-1,length:0},current={start:-1,length:0};
    cut.forEach((group,index)=>{if(group===0){current=current.start<0?{start:index,length:1}:{...current,length:current.length+1};if(current.length>best.length)best=current;}else current={start:-1,length:0};});
    const hex=cut.map(group=>group.toString(16));
    if(best.length<2)return hex.join(':')+'/'+policy.ipv6Prefix;
    return `${hex.slice(0,best.start).join(':')}::${hex.slice(best.start+best.length).join(':')}/${policy.ipv6Prefix}`;
  }
  return null;
}
export function consentMeta({ip,ua,via}={}){
  const meta={},network=truncateIp(ip);
  if(network)meta.ip=network;
  if(CONSENT_META_POLICY.userAgent&&typeof ua==='string'&&ua)meta.ua=ua.slice(0,120);
  if(typeof via==='string'&&via)meta.via=via.slice(0,60);
  return meta;
}

// ---------------------------------------------------------------------------------------------------------------------
// M2 — append-only consent log (the triggers of lgpd-schema.js block UPDATE and DELETE)
// ---------------------------------------------------------------------------------------------------------------------
const SCOPES=['atendimento','memoria','pre_cadastro','marketing','termos_saas','privacidade'],SUBJECT_TYPES=['customer','user','workshop'],CHANNELS=['whatsapp','web','painel'],META_KEYS=['ip','ua','via','user_id','workshop_id'];
export function createConsentLog(store,{env=process.env}={}){
  const on=()=>enabled(env);
  const view=(row,withText)=>({id:row.id,scope:row.scope,subject_type:row.subject_type,subject_id:row.subject_id,text_version:row.text_version,text_sha256:row.text_sha256,channel:row.channel,granted:row.granted===1,created_at:row.created_at,meta:safeJson(row.meta),...(withText?{text_copy:row.text_copy}:{})});
  // Records one decision. With the flag off it does nothing (returns null), so callers never need to check the flag.
  function record({scope,subjectType,subjectId,textVersion,text,channel,granted,meta={}}){
    if(!on())return null;
    if(!SCOPES.includes(scope)||!SUBJECT_TYPES.includes(subjectType)||!CHANNELS.includes(channel))throw Error('Registro de consentimento inválido.');
    if(typeof subjectId!=='string'||!subjectId||typeof textVersion!=='string'||!textVersion||typeof text!=='string'||!text)throw Error('Registro de consentimento incompleto.');
    const clean=Object.fromEntries(Object.entries(meta||{}).filter(([key,value])=>META_KEYS.includes(key)&&typeof value==='string'&&value).map(([key,value])=>[key,value.slice(0,120)])),key=id();
    store.run('INSERT INTO consents(id,scope,subject_type,subject_id,text_version,text_sha256,text_copy,channel,granted,created_at,meta) VALUES(?,?,?,?,?,?,?,?,?,?,?)',key,scope,subjectType,subjectId,textVersion,sha256(text),text,channel,granted?1:0,now(),JSON.stringify(clean));
    return key;
  }
  function list({subjectType='customer',subjectId,includeText=false,limit=500}={}){
    return store.all('SELECT * FROM consents WHERE subject_type=? AND subject_id=? ORDER BY rowid LIMIT ?',subjectType,subjectId,Math.min(Math.max(Number(limit)||500,1),2000)).map(row=>view(row,includeText));
  }
  // The latest decision of each purpose.
  const current=rows=>{const out={};for(const row of rows)out[row.scope]=row.granted;return out;};
  return {enabled:on,record,list,current};
}

// ---------------------------------------------------------------------------------------------------------------------
// M1 — acceptance of the terms at the open signup
// ---------------------------------------------------------------------------------------------------------------------
export const signupTermsView=()=>({version:SIGNUP_TERMS.version,label:SIGNUP_TERMS.checkboxLabel});
export function checkSignupAcceptance(body){
  const raw=body?.acceptTerms,accepted=raw===true||['true','on','1'].includes(String(raw??'').trim().toLowerCase());
  if(!accepted)return {error:'Para criar a conta, aceite os Termos de Uso e a Política de Privacidade.'};
  if(String(body?.termsVersion??'')!==SIGNUP_TERMS.version)return {error:'Os termos foram atualizados. Releia e aceite novamente.'};
  return {error:null};
}
// Two records (terms of use and privacy policy) for the new company; only the truncated network and ids are kept, never the e-mail or the name.
export function recordSignupAcceptance(store,{workshopId,userId,ip,ua,env=process.env}){
  const log=createConsentLog(store,{env}),meta={...consentMeta({ip,ua}),user_id:userId};
  for(const scope of ['termos_saas','privacidade'])log.record({scope,subjectType:'workshop',subjectId:workshopId,textVersion:SIGNUP_TERMS.version,text:SIGNUP_TERMS.texts[scope],channel:'web',granted:true,meta});
}

// ---------------------------------------------------------------------------------------------------------------------
// Replacing personal data inside free text that has to stay (notes of an appointment, description of a quote...)
// ---------------------------------------------------------------------------------------------------------------------
const NAME_STOPWORDS=new Set(['de','da','do','das','dos','di','du','del','van','von','and']);
const SENTINEL='\uE000';
const fold=text=>String(text).normalize('NFD').replace(/[\u0300-\u036f]/g,'');
const escapeRegex=text=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const letters=word=>[...fold(word)].map(ch=>escapeRegex(ch)+'[\\u0300-\\u036f]*').join('');
const phrase=text=>fold(text).split(/\s+/).filter(Boolean).map(letters).join('\\s+');
// Limit of the automatic scrub (documented, not a promise): it recognizes the customer's FULL name, phone numbers, plates, e-mail addresses
// and CPF/CNPJ-shaped numbers. In structured quote lines only full name, phone and plate are replaced (a lone word such as "Silva" would
// corrupt part names). A first name alone, a nickname or a misspelling in free text is NOT detected: the owner reviews the kept records.
const EMAIL=/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const CNPJ=/(?<!\d)\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?!\d)/g;
const CPF=/(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)/g;
const IDENTIFIER_KEYS=new Set(['name','sku','code','partid','part_id','kind','id']);
export function makeScrubber({name,phone,plates=[],label}){
  const full=String(name||'').trim(),fullName=[],plateRules=[],phoneRules=[],words=[];
  if(full.length>=2)fullName.push([new RegExp(`(?<![\\p{L}\\p{N}])${phrase(full)}(?![\\p{L}\\p{N}])`,'giu'),SENTINEL]);
  for(const plate of plates){
    const value=String(plate||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
    if(value.length>=5)plateRules.push([new RegExp(`(?<![A-Za-z0-9])${escapeRegex(value.slice(0,3))}[\\s-]?${escapeRegex(value.slice(3))}(?![A-Za-z0-9])`,'gi'),'[placa removida]']);
  }
  const digits=String(phone||'').replace(/\D/g,'');
  for(const variant of new Set([digits,digits.length>11?digits.slice(-11):'',digits.length>10?digits.slice(-10):''].filter(v=>v.length>=8)))
    phoneRules.push([new RegExp(`(?<!\\d)${variant.split('').join('[\\s().+-]*')}(?!\\d)`,'g'),'[telefone removido]']);
  for(const word of new Set(full.split(/\s+/).filter(w=>w.length>=3&&!NAME_STOPWORDS.has(fold(w).toLowerCase()))))
    words.push([new RegExp(`(?<![\\p{L}\\p{N}])${letters(word)}(?![\\p{L}\\p{N}])`,'giu'),'[nome removido]']);
  const strictRules=[...fullName,...plateRules,...phoneRules];
  const freeRules=[...fullName,...plateRules,[EMAIL,'[e-mail removido]'],[CNPJ,'[documento removido]'],...phoneRules,[CPF,'[documento removido]'],...words];
  const apply=(rules,value)=>{let out=String(value??'').normalize('NFD');for(const [pattern,replacement] of rules)out=out.replace(pattern,replacement);return out.normalize('NFC').replaceAll(SENTINEL,label);};
  const text=value=>apply(freeRules,value);
  const deep=value=>typeof value==='string'?text(value):Array.isArray(value)?value.map(deep):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,deep(item)])):value;
  // Structured lines (lines_json): strict rules only, and never on the identifier fields of a part (name, sku, code...).
  const lines=value=>typeof value==='string'?apply(strictRules,value):Array.isArray(value)?value.map(lines):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,IDENTIFIER_KEYS.has(key.toLowerCase())?item:lines(item)])):value;
  return {text,deep,lines};
}

// ---------------------------------------------------------------------------------------------------------------------
// M6 — retention settings and plan (pure reading; nothing here deletes)
// ---------------------------------------------------------------------------------------------------------------------
export function retentionSettings(settings={}){
  const days=value=>Number.isInteger(value)&&value>=RETENTION_MIN_DAYS&&value<=RETENTION_MAX_DAYS?value:null;
  return {messagesDays:days(settings.retentionMessagesDays),mediaDays:days(settings.retentionMediaDays),inactiveCustomersDays:days(settings.retentionInactiveCustomersDays),auditDays:days(settings.retentionAuditDays),enforce:settings.retentionEnforce===true};
}
export const retentionView=settings=>({...Object.fromEntries(RETENTION_KEYS.map(key=>[key,settings[key]??null])),retentionEnforce:settings.retentionEnforce===true});
const isAnonymized=customer=>customer.name.startsWith('Cliente removido #')&&customer.phone.startsWith('removido:');
const cutoffOf=(at,days)=>days===null?null:new Date(at.getTime()-days*86400000).toISOString();
const asTime=value=>{const t=Date.parse(value);return Number.isNaN(t)?0:t;};
// Where a customer's latest activity is read from (the same columns serve the plan and the recheck right before an erasure; `c` is the customer).
const ACTIVITY_COLUMNS=`c.created_at created,
      (SELECT MAX(m.created_at) FROM messages m JOIN conversations k ON k.id=m.conversation_id WHERE k.customer_id=c.id) msg,
      (SELECT MAX(k.updated_at) FROM conversations k WHERE k.customer_id=c.id) conv,
      (SELECT MAX(created_at) FROM appointments WHERE customer_id=c.id) appt,
      (SELECT MAX(day) FROM appointments WHERE customer_id=c.id) appt_day,
      (SELECT MAX(created_at) FROM quotes WHERE customer_id=c.id) quote,
      (SELECT MAX(updated_at) FROM orders WHERE customer_id=c.id) ord,
      (SELECT MAX(created_at) FROM reservations WHERE customer_id=c.id) res`;
const lastActivityOf=(row,oilAt)=>Math.max(asTime(row.created),asTime(row.msg),asTime(row.conv),asTime(row.appt),row.appt_day?asTime(row.appt_day+'T23:59:59Z'):0,asTime(row.quote),asTime(row.ord),asTime(row.res),asTime(oilAt));
// M1: records that may still be owed to the workshop: an order not paid or not delivered yet, or an approved quote that has not become an order.
const OPEN_RECORDS=ref=>`((SELECT COUNT(*) FROM orders WHERE customer_id=${ref} AND (paid=0 OR status<>'delivered'))+(SELECT COUNT(*) FROM quotes q WHERE q.customer_id=${ref} AND q.status='approved' AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.quote_id=q.id)))`;

function computePlan(store,at){
  const settings=retentionSettings(store.settings()),cutoffs={messages:cutoffOf(at,settings.messagesDays),media:cutoffOf(at,settings.mediaDays),inactiveCustomers:cutoffOf(at,settings.inactiveCustomersDays),audit:cutoffOf(at,settings.auditDays)};
  const plan={settings,cutoffs,active:[settings.messagesDays,settings.mediaDays,settings.inactiveCustomersDays,settings.auditDays].some(v=>v!==null),messages:0,media:[],customers:{delete:[],anonymize:[]},audit:0,skippedOpenRecords:0};
  // Customers of demonstration hold no real personal data: retention ignores their messages, media and the customers themselves.
  if(cutoffs.messages)plan.messages=store.one('SELECT COUNT(*) n FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN customers x ON x.id=c.customer_id WHERE x.is_demo=0 AND m.created_at<?',cutoffs.messages).n;
  if(cutoffs.media)plan.media=store.all('SELECT m.id,m.storage_name,m.size FROM media m JOIN customers x ON x.id=m.customer_id WHERE x.is_demo=0 AND m.created_at<? ORDER BY m.rowid',cutoffs.media);
  if(cutoffs.inactiveCustomers){
    const oil=new Map(tableExists(store,'oil_changes')?store.all('SELECT customer_id,MAX(created_at) t FROM oil_changes GROUP BY customer_id').map(r=>[r.customer_id,r.t]):[]);
    const rows=store.all(`SELECT c.id,c.name,c.phone,${ACTIVITY_COLUMNS},${OPEN_RECORDS('c.id')} open_records,
      (SELECT COUNT(*) FROM appointments WHERE customer_id=c.id)+(SELECT COUNT(*) FROM quotes WHERE customer_id=c.id)+(SELECT COUNT(*) FROM orders WHERE customer_id=c.id) records
      FROM customers c WHERE c.is_demo=0 ORDER BY c.rowid`);
    const limit=Date.parse(cutoffs.inactiveCustomers);
    for(const row of rows){
      if(isAnonymized(row))continue;
      if(lastActivityOf(row,oil.get(row.id))>=limit)continue;
      // M1: who may still owe the workshop (unpaid/open order, approved quote in progress) is never processed by retention.
      if(row.open_records>0){plan.skippedOpenRecords++;continue;}
      (row.records>0?plan.customers.anonymize:plan.customers.delete).push(row.id);
    }
  }
  if(cutoffs.audit)plan.audit=store.one(`SELECT COUNT(*) n FROM audit WHERE created_at<? AND action IN (${marks(RETENTION_AUDIT_PURGEABLE)})`,cutoffs.audit,...RETENTION_AUDIT_PURGEABLE).n;
  return plan;
}
const planCounts=plan=>({messages:plan.messages,media:plan.media.length,mediaBytes:plan.media.reduce((sum,row)=>sum+(Number(row.size)||0),0),inactiveCustomers:{delete:plan.customers.delete.length,anonymize:plan.customers.anonymize.length},audit:plan.audit});
// Simulation: what the retention rules would remove at `now`, as counts. It never deletes and never names anybody.
export function purgePlan(store,{now:at=new Date()}={}){
  const plan=computePlan(store,at instanceof Date?at:new Date(at));
  return {dryRun:true,generatedAt:new Date().toISOString(),active:plan.active,settings:plan.settings,cutoffs:plan.cutoffs,counts:planCounts(plan),skipped_open_records:plan.skippedOpenRecords};
}

// ---------------------------------------------------------------------------------------------------------------------
// The workshop-side tools: export / erase a customer, retention run, routes
// ---------------------------------------------------------------------------------------------------------------------
export const SAFE_FILE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const CUSTOMER_ID=/^[A-Za-z0-9-]{1,64}$/;
// What the application cannot reach after erasing a customer: listed in every erasure answer so that a person finishes the job.
const CUSTOMER_MANUAL_PENDING=[
  'Backups da VPS e cópias do diretório de dados feitas antes deste apagamento ainda contêm os dados do cliente: apague-os ou deixe-os vencer conforme a política de backup [A DEFINIR].',
  'O perfil do WhatsApp Web (whatsapp/session-oficina, no diretório de dados) pode conservar o histórico da conversa em cache; ele só é limpo ao desconectar e reconectar o WhatsApp da oficina.',
  'O aparelho do dono (celular com o WhatsApp da oficina) mantém a conversa e o contato: apague-os manualmente no aparelho.'
];
export function createLgpd(store,{env=process.env,calendarRemove,clock=()=>new Date(),purgeLimits}={}){
  const on=()=>enabled(env),consents=createConsentLog(store,{env}),clockNow=()=>{const value=clock();return value instanceof Date?value:new Date(value);},limits={...PURGE_LIMITS,...(purgeLimits||{})};
  const optional=(table,sql,...params)=>tableExists(store,table)?store.all(sql,...params):[];

  function request(type,subject,requester,status,details){
    const key=id();
    store.run('INSERT INTO lgpd_requests(id,type,subject,requester,status,created_at,done_at,details) VALUES(?,?,?,?,?,?,?,?)',key,type,subject,requester,status,now(),status==='done'?now():null,JSON.stringify(details));
    return key;
  }

  // ----- M3: export -----
  function exportCustomer(customerId,{actor}){
    const customer=store.one('SELECT * FROM customers WHERE id=?',customerId);
    if(!customer)throw new LgpdError(404,'Cliente não encontrado.');
    const vehicles=store.all('SELECT * FROM vehicles WHERE customer_id=? ORDER BY rowid',customerId);
    const conversations=store.all('SELECT * FROM conversations WHERE customer_id=? ORDER BY rowid',customerId).map(({state_json,...conversation})=>({...conversation,state:safeJson(state_json),messages:store.all('SELECT id,external_id,direction,body,media_id,engine,status,created_at FROM messages WHERE conversation_id=? ORDER BY rowid',conversation.id)}));
    const media=store.all('SELECT id,conversation_id,quote_id,mime,filename,size,created_at FROM media WHERE customer_id=? ORDER BY rowid',customerId);
    const appointments=store.all('SELECT * FROM appointments WHERE customer_id=? ORDER BY day,start',customerId);
    const quotes=store.all('SELECT * FROM quotes WHERE customer_id=? ORDER BY rowid',customerId).map(({lines_json,...quote})=>({...quote,lines:safeJson(lines_json,[])}));
    const orders=store.all('SELECT * FROM orders WHERE customer_id=? ORDER BY rowid',customerId);
    const reservations=store.all('SELECT * FROM reservations WHERE customer_id=? ORDER BY rowid',customerId);
    const serviceFlows=optional('service_flows','SELECT * FROM service_flows WHERE customer_id=? ORDER BY rowid',customerId).map(flow=>({...flow,notifications:store.all('SELECT * FROM flow_notifications WHERE flow_id=? ORDER BY rowid',flow.id)}));
    const oilChanges=optional('oil_changes','SELECT * FROM oil_changes WHERE customer_id=? ORDER BY performed_on',customerId);
    const contactPreferences=tableExists(store,'contact_preferences')?store.one('SELECT * FROM contact_preferences WHERE customer_id=?',customerId)||null:null;
    const jobs=store.all('SELECT * FROM jobs WHERE customer_id=? ORDER BY rowid',customerId);
    const campaignRecipients=optional('campaign_recipients','SELECT r.id,r.campaign_id,c.title campaign,r.body,r.status,r.sent_at FROM campaign_recipients r JOIN campaigns c ON c.id=r.campaign_id WHERE r.customer_id=? ORDER BY r.rowid',customerId);
    const memory={memories:store.all('SELECT id,fact,status,approved_by,approved_at,created_at,updated_at FROM customer_memories WHERE customer_id=? ORDER BY rowid',customerId),candidates:store.all('SELECT id,fact,created_at FROM knowledge_candidates WHERE customer_id=? ORDER BY rowid',customerId),reviews:store.all('SELECT * FROM learning_reviews WHERE customer_id=? ORDER BY rowid',customerId)};
    // The token of the consent link (hash and cipher) is a credential: it is never part of a package.
    const consent=store.one('SELECT customer_id,status,terms_version,offered_at,accepted_at,memory_enabled,updated_at FROM customer_consents WHERE customer_id=?',customerId)||null;
    const consentLog=consents.list({subjectType:'customer',subjectId:customerId,includeText:true,limit:2000});
    const related=new Set([customerId,...[vehicles,conversations,media,appointments,quotes,orders,reservations,serviceFlows,oilChanges,jobs,campaignRecipients].flat().map(row=>row.id)]),trail=new Map();
    for(const part of chunks([...related]))for(const row of store.all(`SELECT id,actor,action,entity,created_at FROM audit WHERE entity IN (${marks(part)})`,...part))trail.set(row.id,row);
    for(const row of store.all('SELECT id,actor,action,entity,created_at FROM audit WHERE actor=?','customer:'+customerId))trail.set(row.id,row);
    const audit=[...trail.values()].sort((a,b)=>a.created_at<b.created_at?-1:a.created_at>b.created_at?1:0).slice(0,5000).map(row=>({...row,actor_type:row.actor.startsWith('customer:')?'customer':row.actor==='system'?'system':'staff'}));
    const counts={vehicles:vehicles.length,conversations:conversations.length,messages:conversations.reduce((sum,c)=>sum+c.messages.length,0),media:media.length,appointments:appointments.length,quotes:quotes.length,orders:orders.length,consents:consentLog.length,audit:audit.length};
    const protocol=store.transaction(()=>{const key=request('export',customerId,actor,'done',{counts});store.audit(actor,AUDIT.export,customerId);return key;});
    return {kind:'lgpd_customer_export',version:1,exportedAt:new Date().toISOString(),protocol,customer:{id:customer.id,name:customer.name,phone:customer.phone,notes:customer.notes,is_demo:customer.is_demo,created_at:customer.created_at},vehicles,conversations,media,appointments,quotes,orders,reservations,serviceFlows,oilChanges,contactPreferences,jobs,campaignRecipients,memory,registration:store.one('SELECT status,confirmed_at FROM customer_profiles WHERE customer_id=?',customerId)||null,consent,consentLog,audit};
  }

  // ----- M4: erase / anonymize -----
  const scrubDatabase=()=>{try{store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');store.db.exec('VACUUM');store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');return true;}catch{return false;}};
  // Files are removed only by a bare file name inside the company's own media folder: a name with a separator or a dot prefix is refused.
  function removeFiles(names){
    const mediaDir=path.resolve(store.dir,'media'),result={removed:0,missing:0,rejected:0,failed:0},failedNames=[],removedNames=[];
    for(const name of names){
      const target=path.resolve(mediaDir,String(name));
      if(!SAFE_FILE.test(String(name))||path.dirname(target)!==mediaDir){result.rejected++;continue;}
      try{fs.unlinkSync(target);result.removed++;removedNames.push(name);}catch(e){if(e.code==='ENOENT')result.missing++;else{result.failed++;failedNames.push(name);}}
    }
    return {result,failedNames,removedNames};
  }
  async function removeGoogleEvents(appointmentIds){
    if(!appointmentIds.length)return {removed:0,failed:[]};
    let outcome;
    if(typeof calendarRemove!=='function')outcome={removed:[],failed:[],skipped:true};
    else{try{outcome=await calendarRemove(appointmentIds);}catch{outcome={removed:[],failed:appointmentIds};}}
    const removed=new Set(Array.isArray(outcome?.removed)?outcome.removed:[]),done=outcome?.skipped===true?appointmentIds:appointmentIds.filter(key=>removed.has(key));
    for(const part of chunks(done))store.run(`DELETE FROM calendar_links WHERE appointment_id IN (${marks(part)})`,...part);
    return {removed:outcome?.skipped===true?0:done.length,failed:appointmentIds.filter(key=>!done.includes(key))};
  }
  async function finishExternal(requestId,details,{googleIds,fileNames}){
    const google=await removeGoogleEvents(googleIds),files=removeFiles(fileNames),pending=google.failed.length+files.failedNames.length>0;
    const next={...details,google_pending:google.failed,files_pending:files.failedNames,files_rejected:(details.files_rejected||0)+files.result.rejected};
    store.run('UPDATE lgpd_requests SET status=?,done_at=?,details=? WHERE id=?',pending?'pending_external':'done',pending?null:now(),JSON.stringify(next),requestId);
    return {status:pending?'pending_external':'done',google:{removed:google.removed,pending:google.failed.length},files:files.result};
  }

  async function eraseCustomer(customerId,{mode='anonymize',actor='system',scrub=true,force=false}={}){
    if(!['anonymize','delete'].includes(mode))throw new LgpdError(400,'Modo inválido. Use "anonymize" ou "delete".');
    const customer=store.one('SELECT * FROM customers WHERE id=?',customerId),previous=store.one("SELECT * FROM lgpd_requests WHERE type='erase' AND subject=? ORDER BY created_at DESC,rowid DESC LIMIT 1",customerId);
    if(!customer&&!previous)throw new LgpdError(404,'Cliente não encontrado.');
    const already=!customer||isAnonymized(customer);
    // Asking again is harmless: a finished erasure is only reported; one with pending outside work (Google, files) retries just that work.
    if(previous&&already&&(!customer||mode==='anonymize')){
      const details=safeJson(previous.details);
      if(previous.status==='done')return {protocol:previous.id,status:'done',mode:details.mode||mode,alreadyErased:true,cancelledAppointments:0,counts:details.counts||{},google:{removed:0,pending:0},files:{removed:0,missing:0,rejected:0,failed:0},manualPending:CUSTOMER_MANUAL_PENDING};
      const finished=await finishExternal(previous.id,details,{googleIds:details.google_pending||[],fileNames:details.files_pending||[]});
      return {protocol:previous.id,mode:details.mode||mode,alreadyErased:true,cancelledAppointments:0,counts:details.counts||{},...finished,manualPending:CUSTOMER_MANUAL_PENDING};
    }
    if(mode==='delete'&&store.one('SELECT (SELECT COUNT(*) FROM appointments WHERE customer_id=?)+(SELECT COUNT(*) FROM quotes WHERE customer_id=?)+(SELECT COUNT(*) FROM orders WHERE customer_id=?) n',customerId,customerId,customerId).n>0)
      throw new LgpdError(409,'Não é possível excluir por completo: há agendamento, orçamento ou ordem de serviço vinculados a este cliente. Use o modo "anonymize" para preservar esses registros sem os dados pessoais.');
    // M1: anonymizing destroys who owes what. With an unpaid/open order or an approved quote in progress it needs an explicit, audited force.
    const open=!already&&mode==='anonymize'?store.one('SELECT '+OPEN_RECORDS('?')+' n',customerId,customerId).n:0,forced=open>0&&force===true;
    if(open>0&&!forced)throw new LgpdError(409,'Há ordem de serviço em aberto ou não paga, ou orçamento aprovado em andamento, vinculados a este cliente: anonimizar apaga a identidade de quem pode dever à oficina. Quite ou conclua esses registros ou, se a decisão for anonimizar mesmo assim, envie "force": true (quem forçou fica registrado).',{code:'open_records'});
    const forcedDetails=forced?{forced:true,forced_by:actor}:{};
    const requestId=id(),label=`Cliente removido #${customerId.slice(0,8)}`,vehicles=store.all('SELECT id,plate FROM vehicles WHERE customer_id=?',customerId);
    const scrubber=makeScrubber({name:already?'':customer.name,phone:already?'':customer.phone,plates:vehicles.map(v=>v.plate),label});
    const googleIds=store.all('SELECT l.appointment_id id FROM calendar_links l JOIN appointments a ON a.id=l.appointment_id WHERE a.customer_id=?',customerId).map(row=>row.id);
    const fileNames=store.all('SELECT storage_name FROM media WHERE customer_id=?',customerId).map(row=>row.storage_name);
    const today=localClock().day,counts={},previousSecureDelete=Number(store.one('PRAGMA secure_delete').secure_delete);
    let cancelled=0;
    store.db.exec('PRAGMA secure_delete=ON');
    try{
      store.transaction(()=>{
        store.run('INSERT INTO lgpd_gate(token) VALUES(?)',requestId);
        const remove=(key,sql,...params)=>{counts[key]=Number(store.run(sql,...params).changes);};
        cancelled=Number(store.run("UPDATE appointments SET status='cancelled' WHERE customer_id=? AND status='confirmed' AND day>=?",customerId,today).changes);
        const flows=tableExists(store,'service_flows'),growth=tableExists(store,'contact_preferences');
        if(flows){
          store.run("UPDATE service_flows SET status='closed',revision=revision+1,updated_at=? WHERE customer_id=? AND status IN ('stock_pending','awaiting_booking','awaiting_arrival','stock_unavailable')",now(),customerId);
          store.run("UPDATE flow_notifications SET status='superseded' WHERE status='queued' AND flow_id IN (SELECT id FROM service_flows WHERE customer_id=?)",customerId);
        }
        remove('messages','DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE customer_id=?)',customerId);
        remove('media','DELETE FROM media WHERE customer_id=?',customerId);
        remove('memories','DELETE FROM customer_memories WHERE customer_id=?',customerId);
        remove('knowledge_candidates','DELETE FROM knowledge_candidates WHERE customer_id=?',customerId);
        remove('learning_reviews','DELETE FROM learning_reviews WHERE customer_id=?',customerId);
        remove('jobs','DELETE FROM jobs WHERE customer_id=?',customerId);
        if(growth){remove('campaign_recipients','DELETE FROM campaign_recipients WHERE customer_id=?',customerId);remove('contact_preferences','DELETE FROM contact_preferences WHERE customer_id=?',customerId);}
        remove('registration','DELETE FROM customer_profiles WHERE customer_id=?',customerId);
        remove('consent_status','DELETE FROM customer_consents WHERE customer_id=?',customerId);
        if(mode==='delete'){
          if(flows){remove('flow_notifications','DELETE FROM flow_notifications WHERE flow_id IN (SELECT id FROM service_flows WHERE customer_id=?)',customerId);remove('service_flows','DELETE FROM service_flows WHERE customer_id=?',customerId);}
          if(tableExists(store,'oil_changes'))remove('oil_changes','DELETE FROM oil_changes WHERE customer_id=?',customerId);
          remove('reservations','DELETE FROM reservations WHERE customer_id=?',customerId);
          remove('conversations','DELETE FROM conversations WHERE customer_id=?',customerId);
          remove('vehicles','DELETE FROM vehicles WHERE customer_id=?',customerId);
          remove('customers','DELETE FROM customers WHERE id=?',customerId);
        }else{
          // Records that must stay (agenda, quotes, orders, payments) keep their numbers; the personal data inside them is replaced.
          store.run("UPDATE conversations SET external_id=NULL,state_json='{}' WHERE customer_id=?",customerId);
          for(const row of store.all('SELECT id,notes FROM vehicles WHERE customer_id=?',customerId))store.run("UPDATE vehicles SET plate='',notes=? WHERE id=?",scrubber.text(row.notes),row.id);
          for(const row of store.all('SELECT id,notes FROM appointments WHERE customer_id=?',customerId))store.run('UPDATE appointments SET notes=? WHERE id=?',scrubber.text(row.notes),row.id);
          for(const row of store.all('SELECT id,description,lines_json FROM quotes WHERE customer_id=?',customerId))store.run('UPDATE quotes SET description=?,lines_json=? WHERE id=?',scrubber.text(row.description),JSON.stringify(scrubber.lines(safeJson(row.lines_json,[]))),row.id);
          for(const row of store.all('SELECT id,notes FROM orders WHERE customer_id=?',customerId))store.run('UPDATE orders SET notes=? WHERE id=?',scrubber.text(row.notes),row.id);
          if(flows){
            for(const row of store.all('SELECT id,review_notes,occurrence FROM service_flows WHERE customer_id=?',customerId))store.run('UPDATE service_flows SET review_notes=?,occurrence=? WHERE id=?',scrubber.text(row.review_notes),scrubber.text(row.occurrence),row.id);
            store.run("UPDATE flow_notifications SET body='' WHERE flow_id IN (SELECT id FROM service_flows WHERE customer_id=?)",customerId);
          }
          if(tableExists(store,'oil_changes'))for(const row of store.all('SELECT id,notes FROM oil_changes WHERE customer_id=?',customerId))store.run('UPDATE oil_changes SET notes=? WHERE id=?',scrubber.text(row.notes),row.id);
          store.run("UPDATE customers SET name=?,phone=?,notes='' WHERE id=?",label,'removido:'+customerId,customerId);
        }
        // The consent log is kept (hash, version, channel, ids); only its meta is anonymized, which the gate opened above allows.
        store.run("UPDATE consents SET meta='{\"anonymized\":true}' WHERE subject_type='customer' AND subject_id=?",customerId);
        store.run('DELETE FROM lgpd_gate WHERE token=?',requestId);
        const details={mode,counts,cancelled_appointments:cancelled,google_pending:googleIds,files_pending:fileNames,files_rejected:0,...forcedDetails};
        store.run('INSERT INTO lgpd_requests(id,type,subject,requester,status,created_at,done_at,details) VALUES(?,?,?,?,?,?,?,?)',requestId,'erase',customerId,actor,'pending_external',now(),null,JSON.stringify(details));
        store.audit(actor,AUDIT.erase,customerId);
        if(forced)store.audit(actor,AUDIT.eraseForced,customerId);
      });
    }finally{store.db.exec('PRAGMA secure_delete='+(previousSecureDelete?'ON':'OFF'));}
    const details={mode,counts,cancelled_appointments:cancelled,google_pending:googleIds,files_pending:fileNames,files_rejected:0,...forcedDetails};
    const finished=await finishExternal(requestId,details,{googleIds,fileNames});
    if(scrub)scrubDatabase();
    return {protocol:requestId,mode,alreadyErased:already,cancelledAppointments:cancelled,counts,...finished,manualPending:CUSTOMER_MANUAL_PENDING};
  }

  // ----- M6: retention -----
  let lastRetention=0,lastTickFailure='',lastPendingRetry=0;
  const retention={
    settings:()=>retentionSettings(store.settings()),
    plan:({now:at=clockNow()}={})=>purgePlan(store,{now:at}),
    // `automatic` is set only by the scheduler: it can never confirm a large purge. Manual runs confirm with confirmLargePurge:true (the boolean).
    async run({actor='system:retention',now:at=clockNow(),confirmLargePurge=false,automatic=false}={}){
      if(!on())throw new LgpdError(404,'Rota não encontrada.');
      const settings=retentionSettings(store.settings());
      if(!settings.enforce)throw new LgpdError(409,'A execução real da retenção está desligada para esta empresa. Peça à KodeX para ativar retentionEnforce no Painel mestre.');
      const problem=clockProblem(at);
      if(problem)throw problem;
      const plan=computePlan(store,at),counts={messages:0,media:0,mediaBytes:0,inactiveCustomers:{delete:0,anonymize:0},audit:0},over=largePurges(plan);
      if(over.length&&!(confirmLargePurge===true&&!automatic)){
        const wanted=planCounts(plan);
        throw new LgpdError(409,`Limpeza grande (${over.join(', ')}): o plano passa de ${Math.round(limits.maxShare*100)}% de uma tabela ou de ${limits.absolute} registros e não foi executado. Plano: ${wanted.messages} mensagens, ${wanted.media} mídias, ${wanted.inactiveCustomers.delete+wanted.inactiveCustomers.anonymize} clientes, ${wanted.audit} eventos de auditoria. Confira a data do servidor e os prazos e, se for mesmo o desejado, repita a execução manual com confirmLargePurge:true.`,{code:'large_purge',plan:wanted});
      }
      let failures=0,skippedOpen=plan.skippedOpenRecords,skippedRecent=0;
      // Order: messages, media, customers, audit. Appointments, quotes, orders and payments are never touched by message or media retention.
      if(plan.cutoffs.messages)counts.messages=Number(store.run('DELETE FROM messages WHERE id IN (SELECT m.id FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN customers x ON x.id=c.customer_id WHERE x.is_demo=0 AND m.created_at<?)',plan.cutoffs.messages).changes);
      if(plan.media.length){
        // Files first: only what really went is counted; a file that failed keeps its row (the next run tries again) and counts as mediaFailed.
        const outcome=removeFiles(plan.media.map(row=>row.storage_name)),failed=new Set(outcome.failedNames),removed=new Set(outcome.removedNames),settled=plan.media.filter(row=>!failed.has(row.storage_name));
        store.transaction(()=>{for(const part of chunks(settled.map(row=>row.id))){store.run(`UPDATE messages SET media_id=NULL WHERE media_id IN (${marks(part)})`,...part);store.run(`DELETE FROM media WHERE id IN (${marks(part)})`,...part);}});
        const gone=plan.media.filter(row=>removed.has(row.storage_name));
        counts.media=gone.length;counts.mediaBytes=gone.reduce((sum,row)=>sum+(Number(row.size)||0),0);
        if(failed.size)counts.mediaFailed=plan.media.length-settled.length;
      }
      const limit=plan.cutoffs.inactiveCustomers?Date.parse(plan.cutoffs.inactiveCustomers):0;
      for(const [mode,ids] of [['delete',plan.customers.delete],['anonymize',plan.customers.anonymize]])
        for(const customerId of ids){
          // M7: the plan may be old by now (erasing the previous customers takes time): look again right before each one.
          const state=eligibleNow(customerId,limit);
          if(state==='open'){skippedOpen++;continue;}
          if(state==='recent'){skippedRecent++;continue;}
          if(state==='gone')continue;
          try{await eraseCustomer(customerId,{mode,actor,scrub:false});counts.inactiveCustomers[mode]++;}catch{failures++;}
        }
      if(plan.cutoffs.audit)counts.audit=Number(store.run(`DELETE FROM audit WHERE created_at<? AND action IN (${marks(RETENTION_AUDIT_PURGEABLE)})`,plan.cutoffs.audit,...RETENTION_AUDIT_PURGEABLE).changes);
      const total=counts.messages+counts.media+counts.inactiveCustomers.delete+counts.inactiveCustomers.anonymize+counts.audit;
      let protocol=null;
      if(total>0||failures>0){
        scrubDatabase();
        protocol=store.transaction(()=>{const key=request('retention','retention',actor,failures?'done_with_failures':'done',{counts,cutoffs:plan.cutoffs,failures,skipped_open_records:skippedOpen,skipped_recent_activity:skippedRecent});store.audit(actor,AUDIT.retentionRun,`mensagens=${counts.messages} midias=${counts.media} clientes=${counts.inactiveCustomers.delete}+${counts.inactiveCustomers.anonymize} auditoria=${counts.audit}`);return key;});
      }
      return {dryRun:false,counts,settings,cutoffs:plan.cutoffs,protocol,skipped_open_records:skippedOpen,skipped_recent_activity:skippedRecent,...(failures?{failures}:{})};
    },
    // Called by the scheduler: runs only when the flag, the company switch (retentionEnforce) and the interval allow it.
    async tick(){
      if(!on()||!retentionSettings(store.settings()).enforce)return;
      const at=clockNow(),stamp=at.getTime();
      if(lastRetention&&stamp-lastRetention<RETENTION_INTERVAL_MS)return;
      lastRetention=stamp;
      try{await retention.run({actor:'system:retention',now:at,automatic:true});lastTickFailure='';}
      catch(e){
        // The same refusal is written once, not every hour.
        const code=String(typeof e?.code==='string'&&e.code?e.code:e?.name||'Error').slice(0,60);
        if(code!==lastTickFailure){lastTickFailure=code;try{store.audit('system:retention',AUDIT.retentionFailed,code);}catch{}}
      }
    }
  };
  // M3: refuse an implausible clock (the cutoffs are computed from it) or one behind the newest message/audit row already stored.
  function clockProblem(at){
    const time=at instanceof Date?at.getTime():NaN;
    if(Number.isNaN(time)||new Date(time).getUTCFullYear()<CLOCK_MIN_YEAR||new Date(time).getUTCFullYear()>CLOCK_MAX_YEAR)
      return new LgpdError(409,`O relógio do servidor está fora da faixa plausível (${CLOCK_MIN_YEAR} a ${CLOCK_MAX_YEAR}): a limpeza não foi executada. Corrija a data do servidor.`,{code:'clock_out_of_range'});
    const newest=Math.max(asTime(store.one('SELECT MAX(created_at) t FROM messages').t),asTime(store.one('SELECT MAX(created_at) t FROM audit').t));
    if(time<newest-CLOCK_TOLERANCE_MS)
      return new LgpdError(409,'O relógio do servidor está atrasado em relação ao registro mais recente (mensagem ou auditoria): a limpeza não foi executada. Corrija a data do servidor.',{code:'clock_behind'});
    return null;
  }
  // M3: which kinds of record the plan would remove in excess of the limits (share of the table, or an absolute number).
  function largePurges(plan){
    const kinds=[['mensagens',plan.messages,'messages'],['mídias',plan.media.length,'media'],['clientes',plan.customers.delete.length+plan.customers.anonymize.length,'customers'],['auditoria',plan.audit,'audit']],over=[];
    for(const [label,count,table] of kinds){
      if(!count)continue;
      const rows=Number(store.one(`SELECT COUNT(*) n FROM ${table}`).n);
      if(count>limits.absolute||(rows>=limits.minRowsForShare&&count>rows*limits.maxShare))over.push(label);
    }
    return over;
  }
  // M1+M7, looked at again right before erasing one customer: 'open' (owes records), 'recent' (activity after the cutoff), 'gone', or 'ok'.
  function eligibleNow(customerId,limit){
    const row=store.one(`SELECT c.name,c.phone,${ACTIVITY_COLUMNS},${OPEN_RECORDS('c.id')} open_records FROM customers c WHERE c.id=? AND c.is_demo=0`,customerId);
    if(!row||isAnonymized(row))return 'gone';
    if(row.open_records>0)return 'open';
    const oil=tableExists(store,'oil_changes')?store.one('SELECT MAX(created_at) t FROM oil_changes WHERE customer_id=?',customerId)?.t:null;
    return lastActivityOf(row,oil)>=limit?'recent':'ok';
  }
  // Erasures that ended 'pending_external' (Google or a file failed) are retried here, at most once an hour.
  async function retryPending(){
    if(!on())return;
    const stamp=clockNow().getTime();
    if(lastPendingRetry&&stamp-lastPendingRetry<RETENTION_INTERVAL_MS)return;
    lastPendingRetry=stamp;
    for(const row of store.all("SELECT subject,details FROM lgpd_requests WHERE type='erase' AND status='pending_external' ORDER BY created_at LIMIT 20")){
      try{await eraseCustomer(row.subject,{mode:safeJson(row.details).mode==='delete'?'delete':'anonymize',actor:'system:retry'});}catch{}
    }
  }
  async function tick(){await retryPending();await retention.tick();}

  // ----- routes (mounted by app.js; they answer only with the flag on, otherwise the request falls through to the usual 404) -----
  function mount(app,{guard,limiter}){
    const gate=(req,res,next)=>on()?next():next('route');
    const handle=fn=>async(req,res,next)=>{try{const value=await fn(req,res);if(!res.headersSent)res.json(value);}catch(e){if(e instanceof LgpdError)return res.status(e.status).json({error:e.message,...(e.plan?{plan:e.plan}:{})});next(e);}};
    const customerId=req=>{if(!CUSTOMER_ID.test(req.params.id))throw new LgpdError(404,'Cliente não encontrado.');return req.params.id;};
    const eraseBody=z.object({confirm:z.string().max(200),mode:z.enum(['anonymize','delete']).optional(),force:z.boolean().optional()}).strict();
    app.get('/api/lgpd/consents',gate,guard,handle(req=>{
      const subject=req.query.customer_id;
      if(typeof subject!=='string'||!CUSTOMER_ID.test(subject))throw new LgpdError(400,'Informe o cliente (customer_id).');
      const rows=consents.list({subjectType:'customer',subjectId:subject,includeText:req.query.include_text==='1'});
      return {customer_id:subject,consents:rows,current:consents.current(rows)};
    }));
    app.get('/api/lgpd/requests',gate,guard,handle(()=>({requests:store.all('SELECT * FROM lgpd_requests ORDER BY created_at DESC,rowid DESC LIMIT 200').map(row=>({...row,details:safeJson(row.details)}))})));
    app.get('/api/lgpd/customers/:id/export',gate,guard,limiter,handle((req,res)=>{
      const key=customerId(req),data=exportCustomer(key,{actor:req.user.id});
      res.attachment(`motobot-cliente-${key.slice(0,8)}.json`);
      return data;
    }));
    app.post('/api/lgpd/customers/:id/erase',gate,guard,limiter,handle(async req=>{
      const key=customerId(req),body=eraseBody.parse(req.body);
      if(body.confirm!=='APAGAR '+key)throw new LgpdError(400,'Confirmação inválida. Envie {"confirm":"APAGAR <id do cliente>"}.');
      return eraseCustomer(key,{mode:body.mode||'anonymize',actor:req.user.id,force:body.force===true});
    }));
  }

  return {enabled:on,consents,exportCustomer,eraseCustomer,retention,tick,mount};
}
