import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import QRCode from 'qrcode';
import {id,now} from './db.js';
import {clearStaleBrowserLocks} from './profile-lock.js';
import {isUserFacing,reportInternalError} from './errors.js';
const require=createRequire(import.meta.url);

// Message identity is the CORE id, never the chat-qualified serialization:
// the same message can surface as false_<phone>@c.us_<core> in one place
// and false_<lid>@lid_<core> in another, and those must dedupe as one.
export function messageKey(message){
  const value=message?.id;
  if(typeof value?.id==='string'&&value.id)return 'wa:'+value.id;
  const serialized=typeof value==='string'?value:(typeof value?._serialized==='string'?value._serialized:null);
  if(serialized)return 'wa:'+serialized.split('_').pop();
  return null;
}
function legacyMessageKey(message){
  const value=message?.id;
  if(typeof value==='string'&&value)return value;
  if(typeof value?._serialized==='string'&&value._serialized)return value._serialized;
  if(typeof value?.id==='string'&&value.id&&typeof message.from==='string'&&message.from)return 'wa:'+message.from+':'+value.id;
  return null;
}
// Canonical chat identity: device suffixes are dropped and @lid chats are
// resolved to the phone chat whenever the mapping is known, so a snapshot
// taken under one form still matches events arriving under the other.
export function parseChatId(raw){
  if(typeof raw!=='string')return null;
  const match=raw.match(/^([^@:]+)(?::\d+)?@([\w.-]+)$/);
  return match?{user:match[1],server:match[2]}:null;
}
export async function customerPhone(client,message,contact){let value=contact.id?.server==='c.us'?contact.id.user:contact.number;if(message.from?.endsWith('@lid')){try{const mapping=await client.getContactLidAndPhone([message.from]);if(mapping?.[0]?.pn)value=mapping[0].pn.split('@')[0];else if(contact.id?.server!=='c.us')return null;}catch{if(contact.id?.server!=='c.us')return null;}}else value=value||message.from?.split('@')[0];const result=String(value||'').replace(/\D/g,'');return /^\d{10,15}$/.test(result)?result:null;}

// Only real customer content may start attendance. System/protocol/reaction
// events and empty non-media messages are recorded as seen and never create
// a customer, a conversation or a reply — in history or live. (Production
// 22/12/2026: a loaded no-text event was answered with the presentation and
// "Não recebi nenhum texto" because nothing filtered message.type.)
const SYSTEM_TYPES=new Set(['e2e_notification','protocol','gp2','revoked','reaction','call_log','notification_template','ciphertext','unknown','hsm','group_notification','broadcast_notification','poll_update','event_response','newsletter_notification','buttons_response','list_response','template_button_reply']);
const MEDIA_TYPES=new Set(['image','video','ptt','audio','document','sticker','location','contact_card','multi_vcard','order','product','poll_creation','gif']);
export function attendableMessage(message){
  const type=typeof message?.type==='string'?message.type:'chat';
  if(SYSTEM_TYPES.has(type))return {ok:false,reason:'system'};
  if(typeof message?.body==='string'&&message.body.trim())return {ok:true,reason:'text'};
  if(message?.hasMedia||MEDIA_TYPES.has(type))return {ok:true,reason:'media'};
  return {ok:false,reason:'no-text'};
}

// Connecting must never blast existing conversations.
//
// Confirmed in production three times (22/12/2026): while WhatsApp Web
// loads the chats after (re)connecting, whatsapp-web.js delivers old
// messages as fresh 'message' events, slowly and spaced out, carrying the
// LOADING time as timestamp. Timestamp guards, burst heuristics and a
// single getChats() snapshot at 'ready' all failed: the chat list itself
// is still loading at 'ready', so conversations that appear later were
// treated as brand-new customers, and a 20s silence can happen in the
// middle of a slow load. The protection is identity + proven stability +
// a human attestation the first time:
//
//  1. Repeated snapshots. During the sync quarantine the bot answers
//     nothing and re-reads getChats() on an interval, merging every chat
//     and known message id into the persisted baseline. EVERY event that
//     arrives while syncing (or while awaiting activation) is history:
//     recorded as seen, never answered, never a customer. There are no
//     "candidates" anymore.
//  2. Stability, not silence. Sync is only considered finished when the
//     chat fingerprint (chats + last message ids) is unchanged across
//     repeated snapshots for syncStableMs with no sync events. Any late
//     chat or event restarts that clock, including after stability was
//     reached but before activation.
//  3. Manual first activation. Until a person has activated attendance
//     once for this number (persisted baseline_complete), stability only
//     moves the bot to 'awaiting_activation': the panel shows "Ativar
//     atendimento" and activation re-snapshots before going live. After
//     that one attestation, reconnects of the same number activate
//     automatically once stable, so working WhatsApps keep working.
//     Disconnecting (logout) or connecting a different number requires
//     the manual attestation again. A failed/empty-suspicious snapshot
//     never auto-activates.
//  4. Circuit breaker (safety net, not the fix): shortly after activation,
//     replies to too many chats that were NOT in the baseline pause the
//     bot for a human check. Known-chat attendance never trips it.
export function createWhatsApp(store,core,bot,{clientFactory,syncSnapshotMs=15000,syncStableMs=60000,syncMaxMs=600000,breakerLimit=4,breakerWindowMs=300000,breakerArmMs=1800000,snapshotHistoryLimit=50}={}){
  let client=null,starting=false,stopping=false,epoch=0;
  let state={status:'disconnected',qr:null,number:null,name:null,error:null,syncingSince:null,activatedAt:null,pausedReason:null,baselineChats:0,baselineComplete:false,syncSnapshots:0,syncHeldExisting:0,syncStats:{seen:0,existing:0,system:0,noText:0,quarantine:0},syncError:null,heldMessages:0,updatedAt:now()};
  const queue=new Map();
  let syncTimer=null,syncStartedAt=0,lastSyncEventAt=0,stableSince=0,lastFingerprint=null,snapshotCount=0,snapshotOk=false,snapshotRunning=false;
  let snapshotChats=new Set(),activationChats=new Set(),historyFetched=new Set(),aliasByLid=new Map();
  let pausedHeld=[],pausedIds=new Set(),replyWindow=[],activatedAtMs=0,eventChain=Promise.resolve();
  const errorInfo=e=>JSON.stringify({stage:e?.motobotStage||'receive',name:e?.name||'Error',code:e?.code,at:e?.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600);
  function update(value){state={...state,...value,updatedAt:now()};}
  function withinReplyScope(phone,settings){return settings.replyScope==='all'||(settings.replyScope==='test'&&!!settings.testPhone&&phone===settings.testPhone);}
  function eligible(customer){const s=store.settings();return !!(!customer.is_demo&&s.autoReply&&withinReplyScope(customer.phone,s));}
  function bumpStat(name){state={...state,syncStats:{...state.syncStats,[name]:(state.syncStats[name]||0)+1}};}
  // Structured stdout log for `docker logs`: counts and reasons only,
  // never message text, never a full phone number or chat id. The audit
  // table alone was not reachable from the VPS shell in production.
  function logSync(event,fields={}){
    try{console.log(JSON.stringify({ts:now(),component:'whatsapp',event,status:state.status,chats:snapshotChats.size,snapshots:snapshotCount,stats:state.syncStats,...fields}));}catch{}
  }
  const DISCARD_LOG_AT=new Set([1,5,10,25,50,100,200,500,1000]);
  function logDiscard(reason){
    const total=state.syncStats.quarantine+state.syncStats.system+state.syncStats.noText+state.syncStats.seen;
    if(DISCARD_LOG_AT.has(total))logSync('discard',{reason,discarded:total});
  }

  // ---- persisted baseline / seen-message identity / sync meta ----
  const metaGet=key=>store.one('SELECT value FROM whatsapp_sync_meta WHERE key=?',key)?.value||null;
  const metaSet=(key,value)=>store.run('INSERT INTO whatsapp_sync_meta(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',key,String(value),now());
  const metaDelete=key=>store.run('DELETE FROM whatsapp_sync_meta WHERE key=?',key);
  function baselineCompleteFor(number){
    return !!number&&metaGet('baseline_complete')==='1'&&metaGet('baseline_complete_number')===String(number);
  }
  function loadAliases(){
    aliasByLid=new Map();
    for(const row of store.all("SELECT key,value FROM whatsapp_sync_meta WHERE key LIKE 'alias:%'"))aliasByLid.set(row.key.slice(6),row.value);
  }
  function canonicalChatId(raw){
    const parsed=parseChatId(raw);
    if(!parsed)return typeof raw==='string'&&raw?raw:null;
    if(parsed.server==='lid'){
      const phone=aliasByLid.get(parsed.user);
      return phone?phone+'@c.us':'lid:'+parsed.user;
    }
    return parsed.user+'@'+parsed.server;
  }
  async function resolveAliases(currentClient,rawChatIds){
    const lids=[...new Set(rawChatIds.map(raw=>parseChatId(raw)).filter(p=>p&&p.server==='lid'&&!aliasByLid.has(p.user)).map(p=>p.user+'@lid'))];
    if(!lids.length||typeof currentClient?.getContactLidAndPhone!=='function')return;
    try{
      const mapping=await currentClient.getContactLidAndPhone(lids);
      for(const entry of mapping||[]){
        const lid=parseChatId(entry?.lid||'')?.user||String(entry?.lid||'').split('@')[0];
        const phone=String(entry?.pn||'').split('@')[0].replace(/\D/g,'');
        if(lid&&/^\d{10,15}$/.test(phone)){aliasByLid.set(lid,phone);metaSet('alias:'+lid,phone);}
      }
    }catch{/* alias resolution is best-effort; lid identity still dedupes */}
  }
  const isSeenKey=key=>!!key&&!!(store.one('SELECT message_id FROM whatsapp_seen_messages WHERE message_id=?',key)||store.one('SELECT id FROM messages WHERE external_id=?',key));
  const isSeenMessage=message=>isSeenKey(messageKey(message))||isSeenKey(legacyMessageKey(message));
  function recordBaseline(chatId,lastMessageId){
    if(!chatId)return;
    store.run(`INSERT INTO whatsapp_chat_baseline(chat_id,last_message_id,updated_at) VALUES(?,?,?)
      ON CONFLICT(chat_id) DO UPDATE SET last_message_id=COALESCE(excluded.last_message_id,whatsapp_chat_baseline.last_message_id),updated_at=excluded.updated_at`,chatId,lastMessageId||null,now());
  }
  function recordSeen(key,chatId,disposition){
    if(!key||!chatId)return;
    store.run('INSERT OR IGNORE INTO whatsapp_seen_messages(message_id,chat_id,disposition,seen_at) VALUES(?,?,?,?)',key,chatId,disposition,now());
    recordBaseline(chatId,key);
  }
  function pruneSeen(){
    try{store.run(`DELETE FROM whatsapp_seen_messages WHERE seen_at<? AND message_id NOT IN (SELECT last_message_id FROM whatsapp_chat_baseline WHERE last_message_id IS NOT NULL)`,new Date(Date.now()-180*86400000).toISOString());}catch{}
  }

  // One snapshot merge. Returns {ok,chats,fingerprint}; never throws.
  async function snapshotOnce(current,currentClient){
    try{
      if(typeof currentClient.getChats!=='function')throw Error('getChats indisponível');
      const chats=await currentClient.getChats();
      if(current!==epoch)return {ok:false,chats:0,fingerprint:null};
      const rawIds=(chats||[]).map(chat=>chat.id?._serialized||(typeof chat.id==='string'?chat.id:null)).filter(Boolean);
      await resolveAliases(currentClient,rawIds);
      if(current!==epoch)return {ok:false,chats:0,fingerprint:null};
      let seenCount=0;const fingerprintParts=[];
      for(const chat of chats||[]){
        if(current!==epoch)return {ok:false,chats:0,fingerprint:null};
        const rawId=chat.id?._serialized||(typeof chat.id==='string'?chat.id:null);
        const chatId=canonicalChatId(rawId);
        if(!chatId||chat.isGroup||chatId.endsWith('@g.us')||chatId.includes('broadcast'))continue;
        const lastKey=chat.lastMessage?messageKey(chat.lastMessage):null;
        snapshotChats.add(chatId);
        recordBaseline(chatId,lastKey);
        if(lastKey){recordSeen(lastKey,chatId,'history');seenCount++;}
        fingerprintParts.push(chatId+'|'+(lastKey||''));
        // Recent history of unread chats, once per (chat,last message):
        // ids beyond this are still history if they arrive while syncing,
        // because every sync event is recorded, never answered.
        const historyMark=chatId+'|'+(lastKey||'');
        if(chat.unreadCount>0&&typeof chat.fetchMessages==='function'&&!historyFetched.has(historyMark)){
          historyFetched.add(historyMark);
          try{
            const history=await chat.fetchMessages({limit:snapshotHistoryLimit});
            for(const old of history||[]){const key=messageKey(old);if(key){recordSeen(key,chatId,'history');seenCount++;}}
          }catch{store.audit('system','whatsapp_sync_history_failed',JSON.stringify({chats:snapshotChats.size}));}
        }
      }
      fingerprintParts.sort();
      const fingerprint=createHash('sha256').update(fingerprintParts.join('\n')).digest('hex');
      snapshotOk=true;snapshotCount++;
      update({baselineChats:snapshotChats.size,syncSnapshots:snapshotCount,syncError:null});
      return {ok:true,chats:snapshotChats.size,seen:seenCount,fingerprint};
    }catch(e){
      if(current!==epoch)return {ok:false,chats:0,fingerprint:null};
      snapshotOk=false;
      update({syncError:'Não foi possível ler as conversas existentes. A Lara continua sem responder até a leitura funcionar.'});
      store.audit('system','whatsapp_sync_snapshot_failed',String(e?.name||'Error'));logSync('snapshot_failed',{error:String(e?.name||'Error')});
      return {ok:false,chats:0,fingerprint:null};
    }
  }

  function clearSyncTimer(){if(syncTimer){clearTimeout(syncTimer);syncTimer=null;}}
  function scheduleSnapshot(delay=syncSnapshotMs){
    clearSyncTimer();
    syncTimer=setTimeout(()=>{syncTick().catch(e=>store.audit('system','whatsapp_sync_tick_failed',errorInfo(e)));},delay);
    if(typeof syncTimer.unref==='function')syncTimer.unref();
  }
  async function syncTick(){
    if(state.status!=='syncing'||!client||snapshotRunning)return;
    const current=epoch,currentClient=client;
    snapshotRunning=true;
    const result=await snapshotOnce(current,currentClient);
    snapshotRunning=false;
    if(current!==epoch||state.status!=='syncing')return;
    const at=Date.now();
    if(result.ok){
      if(result.fingerprint!==lastFingerprint){lastFingerprint=result.fingerprint;stableSince=at;}
      const stableFor=at-stableSince,quietFor=at-lastSyncEventAt;
      if(snapshotCount>=3&&stableFor>=syncStableMs&&quietFor>=syncStableMs){
        await finishSync('stable');
        return;
      }
    }else{
      stableSince=at;lastFingerprint=null;
    }
    if(at-syncStartedAt>=syncMaxMs){
      // Never auto-activate on timeout: hand over to a person with the
      // reason visible. Manual activation re-snapshots before going live.
      update({status:'awaiting_activation',syncError:snapshotOk?'O carregamento das conversas está demorando mais que o normal. Confira no WhatsApp se terminou de carregar e só então ative o atendimento.':'Não foi possível ler as conversas existentes. Confira a conexão e tente ativar; a Lara só atende depois de ler as conversas.'});
      store.audit('system','whatsapp_sync_awaiting_activation',JSON.stringify({reason:'max',chats:snapshotChats.size,snapshots:snapshotCount,stats:state.syncStats}));
      logSync('awaiting_activation',{reason:'max',snapshotOk});
      return;
    }
    scheduleSnapshot();
  }
  async function finishSync(reason){
    store.audit('system','whatsapp_sync_baseline',JSON.stringify({chats:snapshotChats.size,snapshots:snapshotCount,stats:state.syncStats}));
    const complete=baselineCompleteFor(state.number);
    const suspiciousEmpty=snapshotChats.size===0&&store.one('SELECT COUNT(*) n FROM whatsapp_chat_baseline').n>0;
    if(complete&&!suspiciousEmpty){
      await activateInternal('auto');
      return;
    }
    update({status:'awaiting_activation',baselineComplete:complete,syncError:suspiciousEmpty?'A leitura das conversas voltou vazia, o que não é esperado neste número. Confira no WhatsApp e só então ative o atendimento.':null});
    store.audit('system','whatsapp_sync_awaiting_activation',JSON.stringify({reason,chats:snapshotChats.size,snapshots:snapshotCount,stats:state.syncStats}));
    logSync('awaiting_activation',{reason,suspiciousEmpty});
  }
  async function activateInternal(how){
    activationChats=new Set(snapshotChats);
    activatedAtMs=Date.now();replyWindow=[];
    update({status:'ready',syncingSince:null,activatedAt:now(),pausedReason:null,syncError:null,baselineComplete:baselineCompleteFor(state.number),heldMessages:0});
    store.audit('system','whatsapp_sync_activated',JSON.stringify({how,chats:snapshotChats.size,snapshots:snapshotCount,stats:state.syncStats}));
    logSync('activated',{how});
  }
  // Manual attestation from the panel (first activation for this number,
  // or after a long/failed sync). Always re-snapshots first: if the chat
  // list cannot be read, attendance does not start.
  async function activate(){
    if(!client||!['syncing','awaiting_activation'].includes(state.status))return state;
    const current=epoch;
    clearSyncTimer();
    const result=await snapshotOnce(current,client);
    if(current!==epoch)return state;
    if(!result.ok){
      update({status:'awaiting_activation'});
      throw Error('Não foi possível ler as conversas existentes agora. A Lara continua sem responder; confira a conexão e tente ativar de novo.');
    }
    if(state.number){metaSet('baseline_complete','1');metaSet('baseline_complete_number',state.number);}
    await activateInternal('manual');
    return state;
  }

  // ---- circuit breaker: unknown chats only ----
  function breakerTrips(chat){
    if(activationChats.has(chat))return false;
    const at=Date.now();
    if(at-activatedAtMs>breakerArmMs)return false;
    replyWindow=replyWindow.filter(entry=>at-entry.at<breakerWindowMs);
    if(replyWindow.some(entry=>entry.chat===chat))return false;
    if(new Set(replyWindow.map(entry=>entry.chat)).size>=breakerLimit)return true;
    replyWindow.push({chat,at});
    return false;
  }
  function pauseBot(reason){
    update({status:'paused',pausedReason:reason});
    store.audit('system','whatsapp_circuit_breaker',JSON.stringify({limit:breakerLimit,windowMs:breakerWindowMs,stats:state.syncStats}));
    logSync('paused_circuit_breaker',{limit:breakerLimit,windowMs:breakerWindowMs});
  }
  function holdPaused(message){
    const key=messageKey(message);
    if(!key||pausedIds.has(key)||isSeenMessage(message))return;
    if(pausedHeld.length>=200){store.audit('system','whatsapp_paused_overflow',JSON.stringify({held:pausedHeld.length}));return;}
    pausedHeld.push(message);pausedIds.add(key);
    update({heldMessages:pausedHeld.length});
  }
  function resume(){
    if(state.status!=='paused'||!client)return state;
    activatedAtMs=Date.now();replyWindow=[];
    const held=pausedHeld;pausedHeld=[];pausedIds=new Set();
    update({status:'ready',pausedReason:null,activatedAt:now(),heldMessages:0});
    store.audit('system','whatsapp_resumed',JSON.stringify({held:held.length}));
    logSync('resumed',{held:held.length});
    for(const message of held)intake(message);
    return state;
  }

  function enqueue(message){
    const previous=queue.get(message.from)||Promise.resolve();
    const task=previous.then(()=>receive(message)).catch(e=>store.audit('system','whatsapp_receive_failed',errorInfo(e))).finally(()=>{if(queue.get(message.from)===task)queue.delete(message.from);});
    queue.set(message.from,task);
  }
  function intake(message){
    const key=messageKey(message);
    if(!key){store.audit('system','whatsapp_message_id_unresolved',JSON.stringify({type:typeof message.id,keys:message.id&&typeof message.id==='object'?Object.keys(message.id).slice(0,12):[]}));return;}
    if(isSeenMessage(message)){bumpStat('seen');return;}
    if(state.status==='paused'){holdPaused(message);return;}
    if(breakerTrips(canonicalChatId(message.from))){
      pauseBot('A Lara foi pausada automaticamente: muitas conversas novas logo após conectar, o que pode ser carregamento de conversas antigas. Confira as conversas e reative o atendimento.');
      holdPaused(message);
      return;
    }
    recordSeen(key,canonicalChatId(message.from),'processed');
    snapshotChats.add(canonicalChatId(message.from));
    enqueue(message);
  }
  async function handleMessage(message){
    if(message.fromMe||message.id?.fromMe===true||(typeof message.id==='string'&&message.id.startsWith('true_'))||message.isStatus||message.broadcast||message.from?.endsWith('@g.us')||message.from?.includes('broadcast')||message.from==='status@broadcast')return;
    const key=messageKey(message);
    if(!key){store.audit('system','whatsapp_message_id_unresolved',JSON.stringify({type:typeof message.id,keys:message.id&&typeof message.id==='object'?Object.keys(message.id).slice(0,12):[]}));return;}
    if(isSeenMessage(message)||pausedIds.has(key)){bumpStat('seen');logDiscard('seen');return;}
    await resolveAliases(client,[message.from]);
    const chatId=canonicalChatId(message.from);
    const attendable=attendableMessage(message);
    if(state.status==='syncing'||state.status==='awaiting_activation'){
      // Everything that arrives before activation is history, including
      // chats that were not in the first snapshot and no-text events.
      // It also proves loading is still happening, so stability restarts.
      lastSyncEventAt=Date.now();stableSince=Date.now();lastFingerprint=null;
      const existed=snapshotChats.has(chatId);
      snapshotChats.add(chatId);
      recordSeen(key,chatId,'history');
      bumpStat('quarantine');
      if(existed)bumpStat('existing');
      if(!attendable.ok)bumpStat(attendable.reason==='system'?'system':'noText');
      update({baselineChats:snapshotChats.size,syncHeldExisting:state.syncStats.quarantine});
      logDiscard(attendable.ok?'quarantine':attendable.reason);
      if(state.status==='awaiting_activation'){
        update({status:'syncing',syncError:null});
        store.audit('system','whatsapp_sync_resumed_loading',JSON.stringify({chats:snapshotChats.size,stats:state.syncStats}));
        logSync('sync_resumed_loading');
        scheduleSnapshot(0);
      }
      return;
    }
    if(!attendable.ok){
      recordSeen(key,chatId,'ignored-'+attendable.reason);
      bumpStat(attendable.reason==='system'?'system':'noText');
      logDiscard(attendable.reason);
      return;
    }
    if(state.status==='paused'){holdPaused(message);return;}
    if(state.status!=='ready')return;
    intake(message);
  }
  function onMessage(message){
    eventChain=eventChain.then(()=>handleMessage(message)).catch(e=>store.audit('system','whatsapp_receive_failed',errorInfo(e)));
    return eventChain;
  }

  // Demo customers live only in the simulator: nothing of theirs ever goes through the real WhatsApp, in either direction.
  async function start(){if(process.env.ENABLE_WHATSAPP==='false'){update({error:'WhatsApp desativado pela variável ENABLE_WHATSAPP.'});return state;}if(starting||['ready','syncing','awaiting_activation','paused','qr'].includes(state.status))return state;starting=true;stopping=false;const current=++epoch;update({status:'starting',qr:null,error:null});
    try{clearStaleBrowserLocks(path.join(store.dir,'whatsapp','session-oficina'));const factory=clientFactory||((options)=>{const {Client}=require('whatsapp-web.js');return new Client(options);});const {LocalAuth}=require('whatsapp-web.js');
      client=factory({authStrategy:new LocalAuth({clientId:'oficina',dataPath:path.join(store.dir,'whatsapp')}),puppeteer:{headless:true,executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--no-first-run','--disable-gpu']},authTimeoutMs:120000,qrMaxRetries:0,deviceName:'MotoBot Oficina',browserName:'Chrome',webVersionCache:{type:'local',path:path.join(store.dir,'wa-cache')}});
      client.on('qr',async qr=>{if(current!==epoch)return;update({status:'qr',qr:await QRCode.toDataURL(qr,{width:320,margin:3,errorCorrectionLevel:'M'}),error:null});});
      client.on('authenticated',()=>{if(current===epoch)update({status:'authenticating',qr:null});});
      client.on('ready',()=>{
        if(current!==epoch)return;
        // Every connection path lands here and every one goes through the
        // sync quarantine: repeated snapshots, proven stability, and a
        // manual first activation before attendance starts.
        pruneSeen();loadAliases();
        pausedHeld=[];pausedIds=new Set();replyWindow=[];
        snapshotChats=new Set(store.all('SELECT chat_id FROM whatsapp_chat_baseline').map(row=>canonicalChatId(row.chat_id)).filter(Boolean));
        historyFetched=new Set();snapshotCount=0;snapshotOk=false;lastFingerprint=null;
        syncStartedAt=Date.now();lastSyncEventAt=Date.now();stableSince=Date.now();
        const number=client.info?.wid?.user||null;
        update({status:'syncing',qr:null,number,name:client.info?.pushname||null,error:null,syncingSince:now(),activatedAt:null,pausedReason:null,baselineChats:snapshotChats.size,baselineComplete:baselineCompleteFor(number),syncSnapshots:0,syncHeldExisting:0,syncStats:{seen:0,existing:0,system:0,noText:0,quarantine:0},syncError:null,heldMessages:0});
        starting=false;
        logSync('syncing_started',{baselineComplete:state.baselineComplete});
        scheduleSnapshot(0);
      });
      client.on('auth_failure',()=>{if(current===epoch){update({status:'error',qr:null,error:'Falha de autenticação. Gere outro QR code e tente novamente.'});starting=false;}});
      client.on('disconnected',()=>{if(current===epoch){clearSyncTimer();logSync('disconnected');update({status:'disconnected',qr:null,number:null,syncingSince:null,pausedReason:null});starting=false;if(!stopping){const old=client;client=null;old?.destroy().catch(()=>{});}}});
      client.on('message',onMessage);
      client.initialize().catch(async e=>{if(current===epoch){update({status:'error',qr:null,error:'Não foi possível iniciar o WhatsApp. Verifique a conexão e tente reconectar.'});starting=false;store.audit('system','whatsapp_start_failed',String(e.name||'Error'));try{await client?.destroy();}catch{}}});return state;
    }catch(e){starting=false;update({status:'error',qr:null,error:'Não foi possível iniciar o navegador do WhatsApp. Verifique o Chromium no servidor.'});store.audit('system','whatsapp_init_failed',e.name||'Error');return state;}
  }
  // stop(true) is the panel's "Desconectar WhatsApp": it unlinks this device
  // (logout), erases the saved session and clears the manual-activation
  // attestation, so the next connection syncs and waits for a person again.
  // Conversations, customers and orders are untouched; the phone's own
  // WhatsApp keeps working, only this connected device is removed. stop()
  // without logout is internal (plan/block/restart) and keeps both.
  async function stop(logout=false){stopping=true;epoch++;const old=client;client=null;starting=false;pausedHeld=[];pausedIds=new Set();clearSyncTimer();if(old){if(logout)await old.logout().catch(()=>{});await old.destroy().catch(()=>{});}if(logout){try{fs.rmSync(path.join(store.dir,'whatsapp','session-oficina'),{recursive:true,force:true});}catch{}metaDelete('baseline_complete');metaDelete('baseline_complete_number');}update({status:'disconnected',qr:null,number:null,name:null,error:null,syncingSince:null,pausedReason:null,baselineComplete:false,heldMessages:0});return state;}
  async function send(conversation,text,{automated=false,key,privacyNotice=false}={}){
    const customer=core.required('customers',conversation.customer_id);
    if(conversation.channel==='demo'||customer.is_demo){bot.message(conversation.id,'out',text,{engine:'demonstração'});return {demo:true};}
    if(automated){
      if(!eligible(customer))return {skipped:true};
      // Automated sends only happen with the attendance active: during the
      // sync quarantine or a circuit-breaker pause they wait, never blast.
      if(state.status!=='ready'||!client)return {skipped:true,reason:state.status};
      const chat=canonicalChatId(conversation.external_id||customer.phone+'@c.us');
      if(breakerTrips(chat)){pauseBot('A Lara foi pausada automaticamente: muitos envios para conversas novas logo após conectar. Confira as conversas e reative o atendimento.');return {skipped:true,reason:'paused'};}
    }else if(!client||!['syncing','awaiting_activation','ready','paused'].includes(state.status))throw Error('Conecte o WhatsApp antes de enviar.');
    if(typeof text!=='string'||!text.trim()||text.length>10000)throw Error('Mensagem inválida.');
    const sent=await client.sendMessage(conversation.external_id||customer.phone+'@c.us',text,{sendSeen:false});
    const sentKey=messageKey(sent||{});
    if(sentKey)recordSeen(sentKey,canonicalChatId(conversation.external_id||customer.phone+'@c.us'),'outbound');
    bot.message(conversation.id,'out',text,{externalId:sentKey,status:sent?'sent':'submitted',engine:privacyNotice?'privacidade':automated?'MotoBot':'equipe'});
    return {sent:true,confirmed:!!sent};
  }
  async function receive(message){let receiveStage='dedupe';try{const externalId=messageKey(message);if(!externalId){store.audit('system','whatsapp_message_id_unresolved',JSON.stringify({type:typeof message.id,keys:message.id&&typeof message.id==='object'?Object.keys(message.id).slice(0,12):[]}));return;}if(isSeenKey(externalId)&&store.one('SELECT id FROM messages WHERE external_id=?',externalId))return;if(store.one('SELECT id FROM messages WHERE external_id=?',externalId)||store.one('SELECT id FROM messages WHERE external_id=?',legacyMessageKey(message)))return;
    receiveStage='contact';let contact={};try{contact=(await message.getContact())||{};}catch{store.audit('system','whatsapp_contact_fallback');}
    receiveStage='phone';const number=await customerPhone(client,message,contact);if(!number){store.audit('system','whatsapp_phone_unresolved');return;}
    receiveStage='customer';const settings=store.settings();
    // No acceptance gate: the first normal message is already attended, like
    // in the simulator. A number without a record becomes a customer now;
    // a recorded consent state from the old gate (pending/declined/accepted)
    // never blocks or re-asks anything.
    let customer=store.one('SELECT * FROM customers WHERE phone=?',number);
    if(customer?.is_demo)return;
    if(!customer){
      if(!settings.autoReply||!withinReplyScope(number,settings))return;
      const name=String(contact.pushname||contact.name||'').trim().slice(0,200);
      customer=core.createCustomer({name:name||number,phone:number});
    }
    receiveStage='conversation';const c=bot.conversation(customer.id,'whatsapp',message.from);let mediaId=null;
    if(message.hasMedia){try{const media=await message.downloadMedia();const mime=media?.mimetype?.split(';')[0];const allowed={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','video/mp4':'mp4','video/webm':'webm','application/pdf':'pdf','audio/ogg':'ogg','audio/mpeg':'mp3'};if(media&&allowed[mime]&&media.data.length<18*1024*1024){const buffer=Buffer.from(media.data,'base64');if(buffer.length<=12*1024*1024){mediaId=id();const filename=mediaId+'.'+allowed[mime];fs.writeFileSync(path.join(store.dir,'media',filename),buffer,{mode:0o600});const pending=store.one("SELECT id FROM quotes WHERE customer_id=? AND status='analysis' ORDER BY created_at DESC LIMIT 1",customer.id);store.run('INSERT INTO media VALUES(?,?,?,?,?,?,?,?,?)',mediaId,customer.id,c.id,pending?.id||null,mime,String(media.filename||filename).slice(0,200),buffer.length,filename,now());}}}catch{store.audit('system','media_receive_failed',c.id);}}
    receiveStage='message';bot.message(c.id,'in',String(message.body||'').slice(0,12000)||(mediaId?'Arquivo recebido.':'Mensagem sem texto.'),{externalId,mediaId,engine:'whatsapp'});
    const preference=bot.preference?.(c,String(message.body||''));if(preference){if(eligible(customer))await send(c,preference,{automated:true});return;}
    if(!eligible(customer)||c.human)return;if(message.hasMedia&&!message.body){await send(c,mediaId?'Arquivo recebido e anexado ao atendimento. A equipe poderá avaliar.':'Não consegui salvar esse arquivo. Envie uma imagem, vídeo MP4 ou PDF de até 12 MB.',{automated:true});return;}
    receiveStage='bot';let response;try{response=await bot.respond(c.id,String(message.body||''));if(response&&typeof response.text!=='string')throw new TypeError('A resposta do atendimento não contém texto.');}catch(e){response={text:isUserFacing(e)?e.message:reportInternalError(store,bot.memory,c,e,{stage:'whatsapp_respond',text:String(message.body||'')}),engine:'fluxo · erro'};}if(response){receiveStage='send';await send(c,response.text,{automated:true,privacyNotice:response.engine==='privacidade'});}
    }catch(e){e.motobotStage=receiveStage;throw e;}
  }
  return {status:()=>({...state,syncStats:{...state.syncStats}}),start,stop,send,resume,activate,eligible};
}
