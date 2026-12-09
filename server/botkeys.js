import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {id,now} from './db.js';
import {isNonChatModel} from './ai.js';

export const PROVIDERS=['nvidia','anthropic','google','openai'];
export const hashKey=key=>createHash('sha256').update(String(key)).digest('hex');
const newKey=()=>'mbk_'+randomBytes(32).toString('base64url');
const sameHash=(a,b)=>{const x=Buffer.from(a,'hex'),y=Buffer.from(b,'hex');return x.length===y.length&&timingSafeEqual(x,y);};

const botSchema=z.object({
  name:z.string().trim().min(2).max(80),
  provider:z.enum(PROVIDERS),
  model:z.string().regex(/^[a-zA-Z0-9_.\/-]*$/).max(200).default(''),
  personality:z.string().max(3000).default(''),
  ai_enabled:z.boolean().default(false),
  auto_reply:z.boolean().default(false),
  reply_scope:z.enum(['test','all']).default('test'),
  test_phone:z.string().regex(/^\d{10,15}$|^$/).default('')
});

// Bots and their API keys live only in the master database. A key is shown once, when it is
// created; afterwards only its prefix and last characters. Only the SHA-256 hash is stored.
export function createBots({masterStore,getTenantStore,planLimits}){
  const {one,all,run}=masterStore;
  masterStore.db.exec(`CREATE TABLE IF NOT EXISTS bots(id TEXT PRIMARY KEY,workshop_id TEXT NOT NULL REFERENCES workshops(id),name TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',personality TEXT NOT NULL DEFAULT '',ai_enabled INTEGER NOT NULL DEFAULT 0,auto_reply INTEGER NOT NULL DEFAULT 0,reply_scope TEXT NOT NULL DEFAULT 'test',test_phone TEXT NOT NULL DEFAULT '',is_primary INTEGER NOT NULL DEFAULT 0,created_by TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bot_keys(id TEXT PRIMARY KEY,bot_id TEXT NOT NULL REFERENCES bots(id),workshop_id TEXT NOT NULL REFERENCES workshops(id),prefix TEXT NOT NULL,last4 TEXT NOT NULL,key_hash TEXT NOT NULL UNIQUE,status TEXT NOT NULL DEFAULT 'active',created_by TEXT NOT NULL,created_at TEXT NOT NULL,last_used_at TEXT,revoked_at TEXT,revoked_by TEXT);
    CREATE INDEX IF NOT EXISTS bot_keys_bot ON bot_keys(bot_id);`);

  const actorName=actor=>one('SELECT name FROM users WHERE id=?',actor)?.name||'Sistema';
  const keyView=k=>({id:k.id,masked:`${k.prefix}…${k.last4}`,status:k.status,created_at:k.created_at,created_by:actorName(k.created_by),last_used_at:k.last_used_at,revoked_at:k.revoked_at});
  const botView=b=>({id:b.id,workshop_id:b.workshop_id,name:b.name,provider:b.provider,model:b.model,personality:b.personality,ai_enabled:!!b.ai_enabled,auto_reply:!!b.auto_reply,reply_scope:b.reply_scope,test_phone:b.test_phone,is_primary:!!b.is_primary,created_at:b.created_at,created_by:actorName(b.created_by),
    keys:all('SELECT * FROM bot_keys WHERE bot_id=? ORDER BY created_at DESC',b.id).map(keyView)});

  // The primary bot mirrors the attendant that really answers on the workshop's WhatsApp: its
  // settings live in the tenant store, so they are read from there and never invented.
  function ensurePrimary(workshopId,actor='system'){
    const tenant=getTenantStore(workshopId).settings(),existing=one('SELECT * FROM bots WHERE workshop_id=? AND is_primary=1',workshopId),stamp=now();
    const fields=[tenant.aiProvider||'nvidia',tenant.aiModel||'',tenant.personality||'',tenant.aiEnabled?1:0,tenant.autoReply?1:0,tenant.replyScope||'test',tenant.testPhone||''];
    if(existing){run('UPDATE bots SET provider=?,model=?,personality=?,ai_enabled=?,auto_reply=?,reply_scope=?,test_phone=?,updated_at=? WHERE id=?',...fields,stamp,existing.id);return existing.id;}
    const key=id();
    run('INSERT INTO bots(id,workshop_id,name,provider,model,personality,ai_enabled,auto_reply,reply_scope,test_phone,is_primary,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?)',key,workshopId,'Assistente principal',...fields,actor,stamp,stamp);
    return key;
  }

  function list(workshopId,actor){ensurePrimary(workshopId,actor);return all('SELECT * FROM bots WHERE workshop_id=? ORDER BY is_primary DESC,created_at',workshopId).map(botView);}
  const required=(workshopId,botId)=>{const b=one('SELECT * FROM bots WHERE id=? AND workshop_id=?',botId,workshopId);if(!b)throw Error('Bot não encontrado nesta empresa.');return b;};
  const get=(workshopId,botId)=>botView(required(workshopId,botId));

  function create(workshopId,input,actor){
    const p=botSchema.parse(input),limit=planLimits(workshopId).bots;
    ensurePrimary(workshopId,actor);
    if(limit!=null&&one('SELECT COUNT(*) n FROM bots WHERE workshop_id=?',workshopId).n>=limit)throw Error(`O plano permite até ${limit} ${limit===1?'bot':'bots'} por empresa.`);
    const key=id(),stamp=now();
    run('INSERT INTO bots(id,workshop_id,name,provider,model,personality,ai_enabled,auto_reply,reply_scope,test_phone,is_primary,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,0,?,?,?)',key,workshopId,p.name,p.provider,p.model,p.personality,0,0,p.reply_scope,p.test_phone,actor,stamp,stamp);
    return get(workshopId,key);
  }

  // `providerKey` is the provider's own secret (e.g. Anthropic). It is encrypted by the tenant
  // store and never returned: only whether one exists.
  function update(workshopId,botId,input,providerKey,actor){
    const current=required(workshopId,botId),p=botSchema.parse({...botView(current),...input}),tenantStore=getTenantStore(workshopId);
    const typedKey=typeof providerKey==='string'?providerKey.trim():'';
    if(current.is_primary){
      const tenant=tenantStore.settings(),providerChanged=p.provider!==tenant.aiProvider;
      if(providerChanged&&!typedKey)throw Error('Informe uma nova chave para o provedor selecionado.');
      const aiKey=typedKey||tenant.aiKey;
      if(p.ai_enabled&&(!aiKey||!p.model))throw Error('Cadastre a chave e o modelo antes de ativar a IA.');
      if(p.ai_enabled&&isNonChatModel(p.model))throw Error('O modelo selecionado não é de conversa. Escolha um modelo de chat.');
      if(p.auto_reply&&p.reply_scope==='test'&&!p.test_phone)throw Error('Informe o telefone de teste com DDI e DDD.');
      tenantStore.saveSettings({aiProvider:p.provider,aiModel:p.model,personality:p.personality,aiEnabled:p.ai_enabled,autoReply:p.auto_reply,replyScope:p.reply_scope,testPhone:p.test_phone,aiKey});
      tenantStore.audit(actor,'bot_settings_changed_by_master');
    }
    run('UPDATE bots SET name=?,provider=?,model=?,personality=?,ai_enabled=?,auto_reply=?,reply_scope=?,test_phone=?,updated_at=? WHERE id=?',p.name,p.provider,p.model,p.personality,p.ai_enabled?1:0,p.auto_reply?1:0,p.reply_scope,p.test_phone,now(),botId);
    return {...get(workshopId,botId),has_provider_key:!!tenantStore.settings().aiKey&&!!current.is_primary};
  }

  // Generates a key and, when `rotate` is set, revokes every previous active key of the bot in
  // the same transaction. The plain key is returned here once and is not recoverable later.
  function issueKey(workshopId,botId,actor,{rotate=false}={}){
    required(workshopId,botId);
    const plain=newKey(),keyId=id();
    masterStore.transaction(()=>{
      const had=one("SELECT COUNT(*) n FROM bot_keys WHERE bot_id=? AND status='active'",botId).n;
      if(rotate)run("UPDATE bot_keys SET status='revoked',revoked_at=?,revoked_by=? WHERE bot_id=? AND status='active'",now(),actor,botId);
      else if(had>=3)throw Error('Este bot já tem 3 chaves ativas. Revogue uma antes de gerar outra.');
      run('INSERT INTO bot_keys(id,bot_id,workshop_id,prefix,last4,key_hash,status,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)',keyId,botId,workshopId,plain.slice(0,8),plain.slice(-4),hashKey(plain),'active',actor,now());
      masterStore.audit(actor,rotate?'bot_key_rotated':'bot_key_created',botId);
    });
    return {key:plain,created:keyView(one('SELECT * FROM bot_keys WHERE id=?',keyId))};
  }

  function revokeKey(workshopId,botId,keyId,actor){
    required(workshopId,botId);
    const k=one('SELECT * FROM bot_keys WHERE id=? AND bot_id=? AND workshop_id=?',keyId,botId,workshopId);
    if(!k)throw Error('Chave não encontrada.');
    if(k.status==='revoked')return keyView(k);
    run("UPDATE bot_keys SET status='revoked',revoked_at=?,revoked_by=? WHERE id=?",now(),actor,keyId);
    masterStore.audit(actor,'bot_key_revoked',botId);
    return keyView(one('SELECT * FROM bot_keys WHERE id=?',keyId));
  }

  // A key authenticates only for the exact workshop and bot it was issued to.
  function verify(workshopId,botId,plain){
    if(typeof plain!=='string'||!/^mbk_[A-Za-z0-9_-]{43}$/.test(plain))return null;
    const hash=hashKey(plain),k=one("SELECT * FROM bot_keys WHERE key_hash=? AND status='active'",hash);
    if(!k||k.workshop_id!==workshopId||k.bot_id!==botId||!sameHash(k.key_hash,hash))return null;
    run('UPDATE bot_keys SET last_used_at=? WHERE id=?',now(),k.id);
    return one('SELECT * FROM bots WHERE id=?',botId);
  }

  return {botSchema,list,get,create,update,issueKey,revokeKey,verify};
}
