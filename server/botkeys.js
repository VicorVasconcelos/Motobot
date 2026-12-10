import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {id,now} from './db.js';
import {isNonChatModel} from './ai.js';
import {MAX_BOTS_PER_WORKSHOP} from './plans.js';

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
  const quoted=values=>values.map(v=>`'${v}'`).join(',');
  // The CHECKs below exist only in databases created by this version: CREATE TABLE IF NOT EXISTS never alters an older table,
  // so botSchema (above) is the validation that always applies, including on tables created before the CHECKs.
  masterStore.db.exec(`CREATE TABLE IF NOT EXISTS bots(id TEXT PRIMARY KEY,workshop_id TEXT NOT NULL REFERENCES workshops(id),name TEXT NOT NULL,provider TEXT NOT NULL CHECK(provider IN(${quoted(PROVIDERS)})),model TEXT NOT NULL DEFAULT '',personality TEXT NOT NULL DEFAULT '',ai_enabled INTEGER NOT NULL DEFAULT 0 CHECK(ai_enabled IN(0,1)),auto_reply INTEGER NOT NULL DEFAULT 0 CHECK(auto_reply IN(0,1)),reply_scope TEXT NOT NULL DEFAULT 'test' CHECK(reply_scope IN('test','all')),test_phone TEXT NOT NULL DEFAULT '',is_primary INTEGER NOT NULL DEFAULT 0 CHECK(is_primary IN(0,1)),created_by TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bot_keys(id TEXT PRIMARY KEY,bot_id TEXT NOT NULL REFERENCES bots(id),workshop_id TEXT NOT NULL REFERENCES workshops(id),prefix TEXT NOT NULL,last4 TEXT NOT NULL,key_hash TEXT NOT NULL UNIQUE,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN('active','revoked')),created_by TEXT NOT NULL,created_at TEXT NOT NULL,last_used_at TEXT,revoked_at TEXT,revoked_by TEXT);
    CREATE INDEX IF NOT EXISTS bot_keys_bot ON bot_keys(bot_id);
    CREATE INDEX IF NOT EXISTS bot_keys_workshop ON bot_keys(workshop_id);
    CREATE INDEX IF NOT EXISTS bot_keys_bot_active ON bot_keys(bot_id) WHERE status='active';
    CREATE INDEX IF NOT EXISTS bots_workshop ON bots(workshop_id,is_primary DESC,created_at);
    UPDATE bots SET is_primary=0 WHERE is_primary=1 AND rowid NOT IN(SELECT MIN(rowid) FROM bots WHERE is_primary=1 GROUP BY workshop_id);
    CREATE UNIQUE INDEX IF NOT EXISTS bots_one_primary ON bots(workshop_id) WHERE is_primary=1;`);

  const actorName=actor=>one('SELECT name FROM users WHERE id=?',actor)?.name||'Sistema';
  // What the tenant's own settings say about its attendant, in the column order of the primary bot row.
  const primaryFields=tenant=>[PROVIDERS.includes(tenant.aiProvider)?tenant.aiProvider:'nvidia',tenant.aiModel||'',tenant.personality||'',tenant.aiEnabled?1:0,tenant.autoReply?1:0,['test','all'].includes(tenant.replyScope)?tenant.replyScope:'test',tenant.testPhone||''];
  const keyView=k=>({id:k.id,masked:`${k.prefix}…${k.last4}`,status:k.status,created_at:k.created_at,created_by:actorName(k.created_by),last_used_at:k.last_used_at,revoked_at:k.revoked_at});
  const botView=b=>({id:b.id,workshop_id:b.workshop_id,name:b.name,provider:b.provider,model:b.model,personality:b.personality,ai_enabled:!!b.ai_enabled,auto_reply:!!b.auto_reply,reply_scope:b.reply_scope,test_phone:b.test_phone,is_primary:!!b.is_primary,created_at:b.created_at,created_by:actorName(b.created_by),
    keys:all('SELECT * FROM bot_keys WHERE bot_id=? ORDER BY created_at DESC',b.id).map(keyView)});

  // The primary bot mirrors the attendant that really answers on the workshop's WhatsApp: its
  // settings live in the tenant store, so they are read from there and never invented.
  function ensurePrimary(workshopId,actor='system'){
    const fields=primaryFields(getTenantStore(workshopId).settings()),found=one('SELECT * FROM bots WHERE workshop_id=? AND is_primary=1',workshopId);
    const differs=row=>[row.provider,row.model,row.personality,row.ai_enabled,row.auto_reply,row.reply_scope,row.test_phone].some((v,i)=>v!==fields[i]);
    if(found&&!differs(found))return found.id;
    // Re-read inside the write lock: two processes can both see "no primary" and the unique index lets only one insert win.
    return masterStore.transaction(()=>{
      const key=id(),stamp=now();
      run('INSERT INTO bots(id,workshop_id,name,provider,model,personality,ai_enabled,auto_reply,reply_scope,test_phone,is_primary,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT(workshop_id) WHERE is_primary=1 DO NOTHING',key,workshopId,'Assistente principal',...fields,actor,stamp,stamp);
      const primary=one('SELECT * FROM bots WHERE workshop_id=? AND is_primary=1',workshopId);
      if(primary.id!==key&&differs(primary))run('UPDATE bots SET provider=?,model=?,personality=?,ai_enabled=?,auto_reply=?,reply_scope=?,test_phone=?,updated_at=? WHERE id=?',...fields,stamp,primary.id);
      return primary.id;
    });
  }

  function list(workshopId,actor){ensurePrimary(workshopId,actor);return all('SELECT * FROM bots WHERE workshop_id=? ORDER BY is_primary DESC,created_at',workshopId).map(botView);}
  const required=(workshopId,botId)=>{const b=one('SELECT * FROM bots WHERE id=? AND workshop_id=?',botId,workshopId);if(!b)throw Error('Bot não encontrado nesta empresa.');return b;};
  const get=(workshopId,botId)=>botView(required(workshopId,botId));

  function create(workshopId,input,actor){
    const p=botSchema.parse(input);
    ensurePrimary(workshopId,actor);
    // The count and the insert share one write lock, so two requests cannot both pass the limit. A plan without a bot limit is still capped.
    const created=masterStore.transaction(()=>{
      const planLimit=planLimits(workshopId).bots,limit=planLimit==null?MAX_BOTS_PER_WORKSHOP:Math.min(planLimit,MAX_BOTS_PER_WORKSHOP);
      if(one('SELECT COUNT(*) n FROM bots WHERE workshop_id=?',workshopId).n>=limit)throw Error(planLimit==null?`O limite máximo é de ${limit} bots por empresa.`:`O plano permite até ${limit} ${limit===1?'bot':'bots'} por empresa.`);
      const key=id(),stamp=now();
      run('INSERT INTO bots(id,workshop_id,name,provider,model,personality,ai_enabled,auto_reply,reply_scope,test_phone,is_primary,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,0,?,?,?)',key,workshopId,p.name,p.provider,p.model,p.personality,0,0,p.reply_scope,p.test_phone,actor,stamp,stamp);
      return key;
    });
    return get(workshopId,created);
  }

  // `providerKey` is the provider's own secret (e.g. Anthropic). It is encrypted by the tenant
  // store and never returned: only whether one exists.
  function update(workshopId,botId,input,providerKey,actor){
    let current=required(workshopId,botId);
    const typedKey=typeof providerKey==='string'?providerKey.trim():'';
    if(!current.is_primary){
      // Only the primary bot answers on WhatsApp: refuse what would silently have no effect here.
      if(typedKey)throw Error('Só o bot principal usa a chave do provedor. Deixe o campo da chave em branco neste bot.');
      if((input?.ai_enabled!==undefined&&input.ai_enabled!==false)||(input?.auto_reply!==undefined&&input.auto_reply!==false))throw Error('Só o bot principal pode ativar a IA e a resposta automática.');
    }else{
      // The stored row can be older than the tenant's own settings: refresh it so the form values merge over what is really live.
      ensurePrimary(workshopId,actor);current=required(workshopId,botId);
    }
    const p=botSchema.parse({...botView(current),...input}),tenantStore=current.is_primary?getTenantStore(workshopId):null;
    let patch={},previous={};
    if(current.is_primary){
      const tenant=tenantStore.settings(),providerChanged=p.provider!==tenant.aiProvider;
      if(providerChanged&&!typedKey)throw Error('Informe uma nova chave para o provedor selecionado.');
      const aiKey=typedKey||tenant.aiKey;
      if(p.ai_enabled&&(!aiKey||!p.model))throw Error('Cadastre a chave e o modelo antes de ativar a IA.');
      if(p.ai_enabled&&isNonChatModel(p.model))throw Error('O modelo selecionado não é de conversa. Escolha um modelo de chat.');
      if(p.auto_reply&&p.reply_scope==='test'&&!p.test_phone)throw Error('Informe o telefone de teste com DDI e DDD.');
      // Only what changed goes to the tenant, so a field edited there meanwhile is never overwritten with an old value.
      patch=Object.fromEntries(Object.entries({aiProvider:p.provider,aiModel:p.model,personality:p.personality,aiEnabled:p.ai_enabled,autoReply:p.auto_reply,replyScope:p.reply_scope,testPhone:p.test_phone}).filter(([k,v])=>tenant[k]!==v));
      if(typedKey)patch.aiKey=typedKey;
      // Presentation mode (demoWhatsApp) only works while the bot answers just the test number: moving the scope away or clearing the phone is refused, not silently undone.
      if(tenant.demoWhatsApp&&(patch.replyScope!==undefined||patch.testPhone!==undefined)&&(p.reply_scope!=='test'||!p.test_phone))throw Error('A apresentação (modo demonstração) está ligada e exige alcance somente para o número de teste. Desligue a apresentação nas configurações da empresa antes de mudar o alcance ou o telefone de teste.');
      previous=Object.fromEntries(Object.keys(patch).map(k=>[k,tenant[k]]));
      if(Object.keys(patch).length)tenantStore.saveSettings(patch);
    }
    // Two databases cannot share a transaction: the tenant is written first and undone if the master write fails.
    try{run('UPDATE bots SET name=?,provider=?,model=?,personality=?,ai_enabled=?,auto_reply=?,reply_scope=?,test_phone=?,updated_at=? WHERE id=?',p.name,p.provider,p.model,p.personality,p.ai_enabled?1:0,p.auto_reply?1:0,p.reply_scope,p.test_phone,now(),botId);}
    catch(e){
      if(Object.keys(patch).length){try{tenantStore.saveSettings(previous);}catch{try{tenantStore.audit(actor,'bot_settings_revert_failed');}catch{}}}
      throw e;
    }
    if(Object.keys(patch).length)tenantStore.audit(actor,'bot_settings_changed_by_master');
    return {...get(workshopId,botId),has_provider_key:!!current.is_primary&&!!tenantStore.settings().aiKey};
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
    if(!k.last_used_at||k.last_used_at<new Date(Date.now()-60000).toISOString())run('UPDATE bot_keys SET last_used_at=? WHERE id=?',now(),k.id);
    return one('SELECT * FROM bots WHERE id=?',botId);
  }

  return {botSchema,list,get,create,update,issueKey,revokeKey,verify};
}
