import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import QRCode from 'qrcode';
import {id,now} from './db.js';
import {clearStaleBrowserLocks} from './profile-lock.js';
import {createBaileysClient,baileysAuthDir} from './whatsapp-baileys.js';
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
// Confirmed in production (22/12/2026): while WhatsApp Web loads the chats
// after (re)connecting, whatsapp-web.js delivers old messages as fresh
// 'message' events, slowly and spaced out, carrying the LOADING time as
// timestamp. Reading the whole chat list to build a baseline also failed
// in production: getChats() serializes every chat and updates group
// metadata, which ProtocolError'd repeatedly on a large personal account
// and hammered the page. So sync detection is EVENT-DRIVEN and light
// (Victor's direction, 22/12 17:43):
//
//  1. Quarantine by silence. On 'ready' the bot answers nothing. Every
//     message event that arrives is loading history: recorded as seen
//     (message id + chat, persisted in batches), never answered, never a
//     customer, and it restarts the silence clock. Loading is considered
//     finished only by the conservative criterion in syncCriterion():
//     minimum sync time plus silence, longer silence once bursts are
//     proven, loading_screen progress as evidence when present. No
//     chat-list reading, no history fetching, nothing heavy to fail or
//     hammer the page.
//  2. Manual first activation. Silence only moves the bot to
//     'awaiting_activation': the panel shows "Ativar atendimento" and a
//     person who checked that loading finished activates. After that one
//     attestation (persisted per number), reconnects of the same number
//     run the same light 60s quarantine and then resume on their own.
//     Disconnecting (logout) or a different number requires the manual
//     attestation again. A 10-minute cap NEVER releases the quarantine by
//     itself (production 22/12: reason=max fired 19ms after an event and
//     annulled the silence rule): past the cap the bot stays syncing with
//     a long-loading warning, and only a person may explicitly force
//     activation from the panel, accepting the risk in writing on screen.
//     "Pronto para ativar" requires a real 60s without any sync event.
//  2b. The silence deadline is computed from the clock (last event + 60s)
//     and evaluated lazily on every status read, so a starved timer under
//     Chromium/CPU load cannot delay the transition for minutes
//     (production 22/12: quietMs=437872). Counters accumulate for the whole
//     connection session: WhatsApp Web reloads itself while loading and
//     whatsapp-web.js re-emits 'ready', which must neither zero the
//     counters nor lose the persisted baseline/seen ids.
//  3. Identity dedupe + circuit breaker. Seen message ids (core id,
//     lid/phone normalized) are never answered twice, and shortly after
//     activation replies to too many chats outside the known baseline
//     pause the bot for a human check.
// One lifecycle owner per saved session, process-wide. Production
// 23/12: logs interleaved a live client emitting QR every ~20s with a
// second start/retry cycle failing on Socket and overwriting the panel
// status to starting/error, hiding the QR. Whether the second cycle came
// from a duplicate runtime for the same tenant or a competing start, a
// session directory may have exactly one owner: concurrent starts from
// any instance coalesce into the owner and never create a second
// Chromium, never overwrite a live qr/ready status.
const sessionOwners=new Map();
export function createWhatsApp(store,core,bot,{clientFactory,transport=null,syncSnapshotMs=5000,syncStableMs=60000,syncMaxMs=600000,syncMinMs=null,syncQuietLongMs=null,syncBurstGapMs=null,seenFlushMs=100,seenFlushBatch=200,breakerLimit=4,breakerWindowMs=300000,breakerArmMs=1800000,snapshotHistoryLimit=20,startRetryDelaysMs=[5000,15000,45000],storeReadyTimeoutMs=15000,storeReadyPollMs=250,loginQrPollMs=1000,loginQrTimeoutMs=600000,qrIdleTimeoutMs=600000,reconcileMs=20000,reconcileWindowMs=900000,listenerSilenceMs=300000}={}){
  // Conservative ready criterion (production 23/12: "Pronto para ativar"
  // ~1 minute after the QR scan on a large personal account, while bursts
  // of old messages were still arriving minutes later, and 22/12 the phone
  // still showed "Sincronizando" when the panel said ready). 60s of silence
  // alone does not prove loading finished when history arrives in bursts
  // separated by pauses longer than 60s. Defaults scale with syncStableMs
  // so tests keep their compressed clock: production gets a 3-minute
  // minimum sync time and a 3-minute silence requirement once burst
  // evidence exists (a gap >=30s between sync events, a late event after
  // "pronto", or the long-loading cap). The library's loading_screen
  // percent (offline delivery progress) is real evidence when it exists:
  // below 100% it forces the conservative criterion; at 100% it is only
  // evidence and NEVER shortens the minimum sync time (production 23/12
  // ~10:00: loading at 100% released "pronto" in ~1 minute, then a late
  // burst resumed loading). The minimum is inegociable in every path.
  // its absence never blocks forever: the conservative clock criterion is
  // the fallback. There is no history-sync-complete event in the library.
  const syncMinRequiredMs=syncMinMs??syncStableMs*3;
  const syncQuietLongRequiredMs=syncQuietLongMs??syncStableMs*3;
  const syncBurstGapRequiredMs=syncBurstGapMs??Math.max(1,Math.floor(syncStableMs/2));
  const serverStartedAt=now();
  // Transport: Baileys is the new path (protocol-level history separation,
  // no Chromium per tenant); whatsapp-web.js stays available behind
  // WHATSAPP_TRANSPORT=webjs until validation on Victor's number passes.
  // An injected clientFactory (tests) always wins and reports 'custom'.
  const whatsappTransport=clientFactory?'custom':(transport||process.env.WHATSAPP_TRANSPORT||'baileys');
  let client=null,starting=false,stopping=false,epoch=0;
  let state={transport:whatsappTransport,status:'disconnected',qr:null,number:null,name:null,error:null,errorKind:null,sessionResetAvailable:false,startAttempt:0,startReason:null,syncingSince:null,activatedAt:null,pausedReason:null,baselineChats:0,baselineComplete:false,serverStartedAt,syncHeldExisting:0,syncStats:{seen:0,existing:0,system:0,noText:0,quarantine:0},syncError:null,syncLong:false,heldMessages:0,syncLoadingPercent:null,syncBursts:0,syncEvents:0,updatedAt:now()};
  const queue=new Map();
  let syncTimer=null,retryTimer=null,syncStartedAt=0,syncCycleStartedAt=0,lastSyncEventAt=0,readyCount=0,lastClientState=null,statsResetPending=true,lastCoalescedKey=null;
  let syncBurstEvidence=false,syncLoadingPercent=null,syncLoadingCompleteAt=0,syncEventTimes=[],syncHandleMsTotal=0,syncHandleMsMax=0,syncProgressLoggedAt=0,syncMinimumHoldLoggedAt=0,syncTimerExpectedAt=0,syncLoopLagMs=0,aliasAttempted=new Set();
  // Production 23/12 ~10:14: a legitimate "pronto" after 4m31s was knocked
  // down 5s later by ONE sparse system/no-text event, then a page reload
  // (client_ready_again) zeroed every clock again, with loadingPercent
  // stuck at 99. On a large account irrelevant pings can arrive forever,
  // so the user could never activate. Only RELEVANT history (unknown
  // text/media) restarts the silence clock; system/no-text/seen events are
  // recorded and counted, never reset minimum or silence. lastSyncEventAt
  // therefore tracks the last relevant event only.
  let syncIrrelevantEvents=0,readyAgainGuardUntil=0,readyAgainGuardArmed=false,lastSyncReset=null,knockdownAt=0,knockdownEvents=0,knockdownMinReset=false;
  let snapshotChats=new Set(),activationChats=new Set(),aliasByLid=new Map();
  let pausedHeld=[],pausedIds=new Set(),replyWindow=[],activatedAtMs=0,eventChain=Promise.resolve();
  // Messages arriving while a page reload re-enters quarantine AFTER
  // attendance was already active: held, never marked as history, so a
  // genuine message is delayed by the guard instead of being swallowed
  // as quarantine (production 23/12: activated, then genuine messages
  // got no reply and no log named why).
  let guardHeld=[],guardHeldIds=new Set(),resumeHeld=false,qrIdleTimer=null;
  // Reconciliation watchdog + listener health (production 23/12 11:27:
  // genuine message in an existing chat generated NO event at all, even
  // with the message_create reserve listener; panel never recorded it).
  let reconcileTimer=null,reconcileRunning=false,reconcileBackoffMs=0,lastEventAt=0,eventTimes=[],listenerSilenceLogged=false;
  let groupLogAgg={group:0,broadcast:0,lastLoggedAt:0};
  const errorInfo=e=>JSON.stringify({stage:e?.motobotStage||'receive',name:e?.name||'Error',code:e?.code,at:e?.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600);
  function update(value){state={...state,...value,updatedAt:now()};}
  function withinReplyScope(phone,settings){return settings.replyScope==='all'||(settings.replyScope==='test'&&!!settings.testPhone&&phone===settings.testPhone);}
  function eligible(customer){const s=store.settings();return !!(!customer.is_demo&&s.autoReply&&withinReplyScope(customer.phone,s));}
  // Truthful attendance state for panel/log: "Conectado" alone lied in
  // production when automatic replies were off or scoped to a test phone
  // in the master panel (defaults: autoReply=false, replyScope='test',
  // testPhone=''), so genuine messages were discarded silently. Reason
  // codes only; never the test number itself.
  function attendanceInfo(){
    let settings={};try{settings=store.settings()||{};}catch{}
    const guardRemainingMs=Math.max(0,readyAgainGuardUntil-Date.now());
    if(state.status==='paused')return {active:false,reason:'paused',guardRemainingMs};
    if(state.status==='syncing'&&resumeHeld)return {active:false,reason:'reload-guard',guardRemainingMs};
    if(state.status==='syncing')return {active:false,reason:'syncing',guardRemainingMs};
    if(state.status==='awaiting_activation')return {active:false,reason:'awaiting-activation',guardRemainingMs};
    if(state.status!=='ready')return {active:false,reason:state.status,guardRemainingMs};
    if(!settings.autoReply)return {active:false,reason:'auto-reply-off',guardRemainingMs:0};
    if(settings.replyScope==='test'&&!settings.testPhone)return {active:false,reason:'test-scope-empty',guardRemainingMs:0};
    if(settings.replyScope==='test')return {active:true,reason:'test-scope',guardRemainingMs:0};
    return {active:true,reason:'active',guardRemainingMs:0};
  }
  // Every genuine message discarded after activation gets a named log
  // line (reason/class/state only, no content, no number): silent returns
  // in receive()/send() made production failures undiagnosable.
  function logMessageDiscarded(reason,fields={}){
    logSync('message_discarded',{reason,attendance:attendanceInfo().reason,...fields});
  }
  // Group/broadcast traffic on a personal account is dozens of media per
  // minute; four log lines each (event x2 + duplicate + discard) drowned
  // docker logs in production. Aggregate into a named summary instead.
  function noteGroupBroadcast(kind){
    groupLogAgg[kind==='broadcast'?'broadcast':'group']++;
    const total=groupLogAgg.group+groupLogAgg.broadcast;
    if(total>=50||Date.now()-groupLogAgg.lastLoggedAt>=60000){
      logSync('message_discarded_summary',{group:groupLogAgg.group,broadcast:groupLogAgg.broadcast,attendance:attendanceInfo().reason});
      groupLogAgg={group:0,broadcast:0,lastLoggedAt:Date.now()};
    }
  }
  function bumpStat(name){state={...state,syncStats:{...state.syncStats,[name]:(state.syncStats[name]||0)+1}};}
  // Structured stdout log for `docker logs`: counts and reasons only,
  // never message text, never a full phone number or chat id. The audit
  // table alone was not reachable from the VPS shell in production.
  let cachedSegment=null;
  function tenantSegment(){
    if(cachedSegment)return cachedSegment;
    try{const segment=store.publicSettings()?.profile?.segment;cachedSegment=/^[a-z-]{2,30}$/.test(segment||'')?segment:'desconhecido';}catch{cachedSegment='desconhecido';}
    return cachedSegment;
  }
  function logSync(event,fields={}){
    try{console.log(JSON.stringify({ts:now(),component:'whatsapp',segment:tenantSegment(),event,status:state.status,chats:snapshotChats.size,rssMb:Math.round(process.memoryUsage().rss/1048576),stats:state.syncStats,...fields}));}catch{}
  }
  const sessionKey=path.join(store.dir,'whatsapp','session-oficina');
  const ownerAlive=api=>!!api&&['starting','qr','authenticating','syncing','awaiting_activation','ready','paused'].includes(api.status().status);
  function foreignOwner(){
    const owner=sessionOwners.get(sessionKey);
    return owner&&owner.api!==api&&ownerAlive(owner.api)?owner.api:null;
  }
  const DISCARD_LOG_AT=new Set([1,5,10,25,50,100,200,500,1000]);
  function logDiscard(reason){
    const total=state.syncStats.quarantine+state.syncStats.system+state.syncStats.noText+state.syncStats.seen;
    if(DISCARD_LOG_AT.has(total))logSync('discard',{reason,discarded:total});
  }

  // initialize() failures used to log only e.name ("TypeError" in
  // production 23/12, failing in 2-3s after a night ready), which cannot
  // distinguish a locked/corrupt LocalAuth profile, a closed page/context
  // inside the library, or a browser launch problem. Keep name + message +
  // a few stack frames (file basenames only), stripped of phone numbers,
  // chat ids and tenant paths, so docker logs can prove the cause next
  // time without leaking customer data.
  const sanitizeErrorText=value=>String(value||'')
    .replace(/\/app\/data\/tenants\/[^/\s'"]+/g,'/app/data/tenants/<tenant>')
    .replace(/\b\d{10,15}@(?:c\.us|lid|g\.us)\b/g,'<chat>')
    .replace(/\b\d{10,15}\b/g,'<number>')
    .slice(0,300);
  function startErrorInfo(e){
    const name=typeof e==='string'?'Error':(e?.name||'Error');
    const message=sanitizeErrorText(typeof e==='string'?e:(e?.message||''));
    const frames=String(e?.stack||'').split('\n').slice(1,6).map(line=>{
      const match=line.match(/([\w.-]+\.js):(\d+):(\d+)/);
      const fn=line.trim().replace(/^at\s+/,'').split(' (')[0].slice(0,60);
      return match?`${fn} ${match[1]}:${match[2]}:${match[3]}`:null;
    }).filter(Boolean);
    const text=(name+' '+message).toLowerCase();
    // Production 23/12 09:11 BRT, named at last: initialize() died in
    // Client.js setDeviceName reading '.info' of null, because inject()
    // only waits for window.Debug.VERSION and then assumes the
    // WAWebMiscBrowserUtils module is already registered. window.require
    // returns null while WhatsApp Web is still loading its modules (or
    // after a WA Web update renames one), and the cosmetic device name
    // took the whole connection down before QR/auth. Same family: any
    // null-module read inside the library inject path.
    const kind=/qr code não foi lido|qr-timeout/.test(text)?'qr-timeout':/reading '(info|socket|conn|cmd|appstate)'|wawebmiscbrowserutils|wawebsocketmodel|wawebconnmodel/.test(text)?'store-not-ready'
      :/singleton|profile.*lock|lock.*profile|already running|userdatadir|user-data-dir|browser.*in use|session.*lock/.test(text)?'session-lock'
      :/auth timeout|authentication timeout/.test(text)?'auth-timeout'
      :/target closed|session closed|protocol error|execution context|frame.*detached|page.*closed|browser.*disconnected/.test(text)?'page-closed'
      :/executable|failed to launch|spawn|enoent/.test(text)?'browser-launch'
      :'unknown';
    return {name,message,frames,kind,code:typeof e?.code==='string'?e.code.slice(0,40):undefined};
  }
  const START_ERROR_GUIDANCE={
    'store-not-ready':'A sessão do WhatsApp está deslogada e a página de login não abriu o QR code. Aguarde a nova tentativa automática; se continuar, use “Limpar sessão e gerar novo QR” e leia o código com o celular, mantendo o app aberto.',
    'session-lock':'A sessão salva do WhatsApp parece travada por um navegador anterior. Aguarde a nova tentativa automática; se continuar, use “Limpar sessão e gerar novo QR”.',
    'page-closed':'A página do WhatsApp fechou durante a abertura. Aguarde a nova tentativa automática; se continuar, use “Limpar sessão e gerar novo QR”.',
    'auth-timeout':'O WhatsApp demorou para responder na abertura. Confira se o celular está com internet e o app aberto, e tente de novo.',
    'browser-launch':'Não foi possível iniciar o navegador do WhatsApp no servidor. Avise a KodeX; os dados da empresa estão guardados.',
    'qr-timeout':'O QR code não foi lido a tempo. Clique em conectar para gerar um novo QR code e leia com o celular, mantendo o app aberto.',
    unknown:'Não foi possível iniciar o WhatsApp. Aguarde a nova tentativa automática; se continuar, use “Limpar sessão e gerar novo QR” ou avise a KodeX.'
  };
  // destroy() can hang on a closed page; a leftover Chromium holding the
  // profile is exactly what makes the next initialize() fail fast, so cap
  // the wait and kill the browser process if it does not go away.
  // Zombie children of this Node process (production VPS banner 23/12:
  // 32 zombies, load 0.19, memory 49% — not saturation, accumulation).
  // Chromium/client teardown that kills without waiting leaves defunct
  // children behind on every start/retry/reload cycle. Count them from
  // /proc (Linux only, best-effort) so docker logs can prove the trend.
  function zombieChildren(){
    try{
      let count=0;
      for(const entry of fs.readdirSync('/proc')){
        if(!/^\d+$/.test(entry))continue;
        try{
          const stat=fs.readFileSync(`/proc/${entry}/stat`,'utf8');
          const fields=stat.slice(stat.lastIndexOf(')')+2).split(' ');
          if(fields[0]==='Z'&&Number(fields[1])===process.pid)count++;
        }catch{}
      }
      return count;
    }catch{return null;}
  }
  async function destroyClient(old){
    if(!old)return;
    // Capture the browser process BEFORE destroy(): afterwards puppeteer
    // may already have dropped the handle, and a killed-but-unwaited child
    // is exactly how zombies accumulate.
    let proc=null;
    try{proc=old.pupBrowser?.process?.()||null;}catch{}
    const exited=proc&&proc.exitCode===null&&typeof proc.once==='function'
      ?new Promise(resolve=>proc.once('exit',resolve))
      :Promise.resolve();
    let timer=null;
    try{
      await Promise.race([Promise.resolve().then(()=>old.destroy()),new Promise(resolve=>{timer=setTimeout(resolve,10000);})]);
    }catch{}finally{if(timer)clearTimeout(timer);}
    if(proc&&proc.exitCode===null){
      // Escalate politely, then forcefully, WAITING for exit each time so
      // the child is reaped by this process instead of going defunct.
      try{proc.kill('SIGTERM');}catch{}
      const termWait=await Promise.race([exited.then(()=>true),sleepMs(2000).then(()=>false)]);
      if(!termWait&&proc.exitCode===null){
        try{proc.kill('SIGKILL');}catch{}
        await Promise.race([exited,sleepMs(2000)]);
      }
    }else{
      await Promise.race([exited,sleepMs(500)]);
    }
    const zombies=zombieChildren();
    if(zombies)logSync('client_browser_reaped',{zombieChildren:zombies,browserExited:proc?proc.exitCode!==null:null});
  }
  function clearRetryTimer(){if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}}
  const sleepMs=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const withTimeout=(promise,ms)=>Promise.race([Promise.resolve(promise),sleepMs(ms).then(()=>null)]);
  // Page state for logs, booleans only: which WhatsApp Web modules are
  // registered yet, generic path and socket state. Never message text,
  // never a number or chat id. This is what distinguishes "still loading"
  // from "logged out on /login/" from "WA Web renamed a module".
  async function pageProbe(c){
    try{
      if(!c?.pupPage?.evaluate)return null;
      const probe=await Promise.race([
        c.pupPage.evaluate(()=>{
          const req=name=>{try{return typeof window.require==='function'?window.require(name):null;}catch{return null;}};
          const socket=req('WAWebSocketModel')?.Socket||null;
          return {
            path:String(location.pathname||'/').slice(0,40),
            readyState:document.readyState,
            hasDebug:!!window.Debug?.VERSION,
            hasBrowserUtils:!!req('WAWebMiscBrowserUtils'),
            hasSocket:!!socket,
            hasConn:!!req('WAWebConnModel')?.Conn,
            socketState:socket?.state?String(socket.state).slice(0,30):null
          };
        }),
        sleepMs(3000).then(()=>null)
      ]);
      if(!probe||typeof probe!=='object')return null;
      return {
        path:/^\/[a-z-]*\/?$/.test(probe.path||'')?probe.path:'other',
        readyState:['loading','interactive','complete'].includes(probe.readyState)?probe.readyState:null,
        hasDebug:!!probe.hasDebug,hasBrowserUtils:!!probe.hasBrowserUtils,
        hasSocket:!!probe.hasSocket,hasConn:!!probe.hasConn,
        socketState:/^[A-Z_]{2,30}$/.test(probe.socketState||'')?probe.socketState:null
      };
    }catch{return null;}
  }
  // The library's setDeviceName is cosmetic (the label shown in linked
  // devices) but fatal: inject() calls it right after Debug.VERSION
  // appears, before WAWebMiscBrowserUtils is necessarily registered, and
  // reading '.info' of null killed initialize() in production. Wait for
  // the module with a bounded poll; if it never registers (logged-out
  // /login/ page, WA Web rename), skip the label and let inject continue
  // to the auth/QR flow instead of failing the connection.
  function guardDeviceName(c){
    if(!c||typeof c.setDeviceName!=='function')return;
    const original=c.setDeviceName.bind(c);
    c.setDeviceName=async(deviceName,browserName)=>{
      if(!deviceName&&!browserName)return;
      const startedAt=Date.now();let probe=null;
      while(Date.now()-startedAt<storeReadyTimeoutMs){
        probe=await pageProbe(c);
        if(probe?.hasBrowserUtils)break;
        if(!probe&&!c.pupPage)break;
        await sleepMs(storeReadyPollMs);
      }
      if(!probe?.hasBrowserUtils){
        logSync('client_device_name_skipped',{reason:'store-not-ready',waitedMs:Date.now()-startedAt,page:probe});
        return;
      }
      try{
        await original(deviceName,browserName);
        logSync('client_device_name_set',{waitedMs:Date.now()-startedAt});
      }catch(e){
        logSync('client_device_name_skipped',{reason:'error',waitedMs:Date.now()-startedAt,...startErrorInfo(e),page:probe});
      }
    };
  }

  // WhatsApp Web build change (production 23/12, after the device-name
  // guard): a logged-out session now lands on /login/ where
  // WAWebMiscBrowserUtils and WAWebSocketModel never register
  // (hasConn=true, hasSocket=false, hasBrowserUtils=false in the page
  // probe). inject() then dies one step later, in ExposeAuthStore
  // (Client.js:144) reading '.Socket' of null, and no QR ever reaches the
  // panel even though the page itself renders one. 1.34.8 has the same
  // inject(); the upstream fix is main-branch only. Local workaround,
  // documented here: when inject fails store-not-ready on a page without
  // Socket, read the QR payload the page already rendered in [data-ref],
  // emit it as the library 'qr' event (stable, refreshed on change), and
  // keep polling until the modules register (pairing done, page moved to
  // the chat list), then run the original inject to finish auth/ready.
  // Optional/cosmetic inject steps must never kill the connection before
  // QR/auth; essential steps fail named, with the page state in the log.
  async function domQrProbe(c){
    try{
      if(!c?.pupPage?.evaluate)return null;
      const probe=await Promise.race([
        c.pupPage.evaluate(()=>{
          const el=document.querySelector('[data-ref]');
          const req=name=>{try{return typeof window.require==='function'?window.require(name):null;}catch{return null;}};
          return {path:String(location.pathname||'/').slice(0,40),qr:el?el.getAttribute('data-ref'):null,hasSocket:!!req('WAWebSocketModel')?.Socket};
        }),
        sleepMs(3000).then(()=>null)
      ]);
      if(!probe||typeof probe!=='object')return null;
      const qr=typeof probe.qr==='string'&&probe.qr.length>=20&&probe.qr.length<=2000&&!/[\s<>"]/.test(probe.qr)?probe.qr:null;
      return {path:/^\/[a-z-]*\/?$/.test(probe.path||'')?probe.path:'other',qr,hasSocket:!!probe.hasSocket};
    }catch{return null;}
  }
  function guardInject(c,ctx){
    if(!c||typeof c.inject!=='function')return;
    const original=c.inject.bind(c);
    c.inject=async(...args)=>{
      try{return await original(...args);}
      catch(e){
        const info=startErrorInfo(e);
        if(info.kind!=='store-not-ready')throw e;
        const page=await pageProbe(c);
        if(page?.hasSocket)throw e;
        logSync('client_inject_login_fallback',{kind:info.kind,page,...ctx});
        const deadline=Date.now()+loginQrTimeoutMs;
        let lastQr=null,reinjectAttempts=0;
        while(Date.now()<deadline){
          if(!ctx.isCurrent()||client!==c||stopping)return;
          const dom=await domQrProbe(c);
          if(dom?.qr&&dom.qr!==lastQr){
            lastQr=dom.qr;
            logSync('client_qr_dom',{elapsedMs:Date.now()-ctx.startedAtMs,...ctx});
            c.emit('qr',dom.qr);
          }
          const probe=await pageProbe(c);
          if(probe?.hasSocket||(probe&&probe.path!=='/login/'&&dom&&!dom.qr)){
            reinjectAttempts++;
            logSync('client_inject_recovered',{page:probe,reinjectAttempts,...ctx});
            try{return await original(...args);}
            catch(e2){
              if(startErrorInfo(e2).kind!=='store-not-ready'||reinjectAttempts>=3)throw e2;
              logSync('client_inject_reinject_wait',{reinjectAttempts,page:await pageProbe(c),...ctx});
            }
          }
          await sleepMs(loginQrPollMs);
        }
        const timeout=new Error('QR code não foi lido a tempo (qr-timeout).');
        timeout.name='TimeoutError';
        throw timeout;
      }
    };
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
    const lids=[...new Set(rawChatIds.map(raw=>parseChatId(raw)).filter(p=>p&&p.server==='lid'&&!aliasByLid.has(p.user)&&!aliasAttempted.has(p.user)).map(p=>p.user+'@lid'))];
    for(const lid of lids)aliasAttempted.add(lid.split('@')[0]);
    if(!lids.length||typeof currentClient?.getContactLidAndPhone!=='function')return;
    try{
      const mapping=await withTimeout(currentClient.getContactLidAndPhone(lids),3000);
      for(const entry of mapping||[]){
        const lid=parseChatId(entry?.lid||'')?.user||String(entry?.lid||'').split('@')[0];
        const phone=String(entry?.pn||'').split('@')[0].replace(/\D/g,'');
        if(lid&&/^\d{10,15}$/.test(phone)){aliasByLid.set(lid,phone);metaSet('alias:'+lid,phone);}
      }
    }catch{/* alias resolution is best-effort; lid identity still dedupes */}
  }
  // Hot path during history loading: production sync made the whole panel
  // slow. Every discarded old message used to cost two prepared-statement
  // lookups plus two separate SQLite write transactions (seen + baseline),
  // all synchronous on the event loop, thousands of times, while Chromium
  // was also loading the account. Seen/baseline writes for history are now
  // buffered in memory and flushed in ONE transaction every seenFlushMs or
  // seenFlushBatch events; dedupe checks hit the pending buffer and an
  // in-memory cache before one combined prepared lookup. Processed and
  // outbound messages still persist immediately (crash safety for replies).
  const pendingSeen=new Map(),pendingBaseline=new Map(),seenCache=new Set();
  let seenFlushTimer=null,seenFlushCount=0,seenFlushMsTotal=0,stmtSeen=null,stmtInsertSeen=null,stmtBaseline=null;
  function prepared(){
    if(!stmtSeen&&store.db?.prepare){
      stmtSeen=store.db.prepare('SELECT 1 AS n FROM whatsapp_seen_messages WHERE message_id IN (?,?) UNION SELECT 1 FROM messages WHERE external_id IN (?,?) LIMIT 1');
      stmtInsertSeen=store.db.prepare('INSERT OR IGNORE INTO whatsapp_seen_messages(message_id,chat_id,disposition,seen_at) VALUES(?,?,?,?)');
      stmtBaseline=store.db.prepare(`INSERT INTO whatsapp_chat_baseline(chat_id,last_message_id,updated_at) VALUES(?,?,?)
        ON CONFLICT(chat_id) DO UPDATE SET last_message_id=COALESCE(excluded.last_message_id,whatsapp_chat_baseline.last_message_id),updated_at=excluded.updated_at`);
    }
    return !!stmtSeen;
  }
  const isSeenKey=key=>{
    if(!key)return false;
    if(pendingSeen.has(key)||seenCache.has(key))return true;
    const hit=prepared()?!!stmtSeen.get(key,key,key,key):!!(store.one('SELECT message_id FROM whatsapp_seen_messages WHERE message_id=?',key)||store.one('SELECT id FROM messages WHERE external_id=?',key));
    if(hit)seenCache.add(key);
    return hit;
  };
  const isSeenMessage=message=>isSeenKey(messageKey(message))||isSeenKey(legacyMessageKey(message));
  function flushSeen(reason='timer'){
    if(seenFlushTimer){clearTimeout(seenFlushTimer);seenFlushTimer=null;}
    if(!pendingSeen.size&&!pendingBaseline.size)return 0;
    const seen=[...pendingSeen.entries()],baseline=[...pendingBaseline.entries()];
    pendingSeen.clear();pendingBaseline.clear();
    const startedAt=Date.now(),at=now();
    const write=()=>{
      for(const [key,value] of seen){
        if(prepared())stmtInsertSeen.run(key,value.chatId,value.disposition,at);
        else store.run('INSERT OR IGNORE INTO whatsapp_seen_messages(message_id,chat_id,disposition,seen_at) VALUES(?,?,?,?)',key,value.chatId,value.disposition,at);
      }
      for(const [chatId,lastMessageId] of baseline){
        if(prepared())stmtBaseline.run(chatId,lastMessageId||null,at);
        else store.run(`INSERT INTO whatsapp_chat_baseline(chat_id,last_message_id,updated_at) VALUES(?,?,?)
          ON CONFLICT(chat_id) DO UPDATE SET last_message_id=COALESCE(excluded.last_message_id,whatsapp_chat_baseline.last_message_id),updated_at=excluded.updated_at`,chatId,lastMessageId||null,at);
      }
    };
    if(typeof store.transaction==='function')store.transaction(write);else write();
    const elapsedMs=Date.now()-startedAt;
    seenFlushCount++;seenFlushMsTotal+=elapsedMs;
    if(seen.length>=100||elapsedMs>=50)logSync('sync_flush',{reason,seen:seen.length,chats:baseline.length,elapsedMs,flushes:seenFlushCount});
    return seen.length;
  }
  function scheduleSeenFlush(){
    if(pendingSeen.size>=seenFlushBatch){flushSeen('batch');return;}
    if(seenFlushTimer)return;
    seenFlushTimer=setTimeout(()=>{seenFlushTimer=null;try{flushSeen('timer');}catch(e){store.audit('system','whatsapp_seen_flush_failed',errorInfo(e));}},seenFlushMs);
    if(typeof seenFlushTimer.unref==='function')seenFlushTimer.unref();
  }
  function recordBaseline(chatId,lastMessageId){
    if(!chatId)return;
    pendingBaseline.set(chatId,lastMessageId||pendingBaseline.get(chatId)||null);
    scheduleSeenFlush();
  }
  function recordSeen(key,chatId,disposition){
    if(!key||!chatId)return;
    seenCache.add(key);
    if(disposition==='processed'||disposition==='outbound'){
      // Reply-path identity must survive a crash: flush history first so
      // ordering holds, then write this one immediately in one transaction.
      flushSeen('before-immediate');
      const at=now();
      const write=()=>{
        if(prepared()){stmtInsertSeen.run(key,chatId,disposition,at);stmtBaseline.run(chatId,key,at);}
        else{store.run('INSERT OR IGNORE INTO whatsapp_seen_messages(message_id,chat_id,disposition,seen_at) VALUES(?,?,?,?)',key,chatId,disposition,at);store.run(`INSERT INTO whatsapp_chat_baseline(chat_id,last_message_id,updated_at) VALUES(?,?,?) ON CONFLICT(chat_id) DO UPDATE SET last_message_id=COALESCE(excluded.last_message_id,whatsapp_chat_baseline.last_message_id),updated_at=excluded.updated_at`,chatId,key,at);}
      };
      if(typeof store.transaction==='function')store.transaction(write);else write();
      return;
    }
    if(!pendingSeen.has(key))pendingSeen.set(key,{chatId,disposition});
    pendingBaseline.set(chatId,key);
    scheduleSeenFlush();
  }
  function pruneSeen(){
    try{store.run(`DELETE FROM whatsapp_seen_messages WHERE seen_at<? AND message_id NOT IN (SELECT last_message_id FROM whatsapp_chat_baseline WHERE last_message_id IS NOT NULL)`,new Date(Date.now()-180*86400000).toISOString());}catch{}
  }

  function clearSyncTimer(){if(syncTimer){clearTimeout(syncTimer);syncTimer=null;}}
  // The timer is only a wake-up hint. The transition itself is decided by
  // the clock in evaluateSync(), which also runs on every status read:
  // under Chromium/CPU load a setTimeout can starve for minutes, and the
  // panel polling must still see "Pronto para ativar" at last-event+60s.
  function syncCriterion(at=Date.now()){
    const elapsedMs=syncCycleStartedAt?at-syncCycleStartedAt:0;
    const quietMs=lastSyncEventAt?at-lastSyncEventAt:elapsedMs;
    const loadingKnown=syncLoadingPercent!==null;
    const loadingComplete=loadingKnown&&syncLoadingPercent>=100;
    const conservative=syncBurstEvidence||state.syncLong||(loadingKnown&&!loadingComplete);
    const requiredQuietMs=conservative?syncQuietLongRequiredMs:syncStableMs;
    const requiredElapsedMs=syncMinRequiredMs;
    const guardRemainingMs=Math.max(0,readyAgainGuardUntil-at);
    // Reload after activation: attendance was already attested and the
    // baseline/seen ids are preserved, so the short guard is the whole
    // criterion; held messages are judged in finishSync (few = genuine,
    // attended; large burst = replay, quarantined). Requiring a fresh
    // 180s silence here swallowed genuine messages forever, because each
    // genuine message reset the silence clock.
    const resumeReady=resumeHeld&&guardRemainingMs<=0&&elapsedMs>=requiredElapsedMs;
    return {elapsedMs,quietMs,requiredQuietMs,requiredElapsedMs,loadingPercent:syncLoadingPercent,loadingComplete,conservative,guardRemainingMs,resumeReady,
      ready:resumeReady||(quietMs>=requiredQuietMs&&elapsedMs>=requiredElapsedMs&&guardRemainingMs<=0),
      reason:resumeReady?'reload-guard-complete':loadingComplete?'loading-complete+quiet':conservative?'conservative-quiet':'quiet'};
  }
  function noteIrrelevantSyncEvent(eventClass){
    syncIrrelevantEvents++;
    // Sparse pings after "pronto" are exactly what used to knock it down:
    // name them in the log there; during bulk loading they are aggregated
    // in sync_progress instead of one line per ping.
    if(state.status==='awaiting_activation')logSync('sync_event_ignored',{eventClass,irrelevantEvents:syncIrrelevantEvents,loadingPercent:syncLoadingPercent});
  }
  function noteSyncEvent(at=Date.now(),eventClass='text'){
    if(lastSyncEventAt&&at-lastSyncEventAt>=syncBurstGapRequiredMs&&state.syncEvents>0){
      // A new burst after a long pause is exactly the production pattern
      // that made 60s of silence lie: from here the long silence applies.
      if(!syncBurstEvidence)logSync('sync_burst_detected',{gapMs:at-lastSyncEventAt,events:state.syncEvents,elapsedMs:syncCycleStartedAt?at-syncCycleStartedAt:null});
      syncBurstEvidence=true;
      update({syncBursts:state.syncBursts+1});
    }
    lastSyncEventAt=at;
    if(knockdownAt&&at-knockdownAt<=syncStableMs){
      knockdownEvents++;
      // A large burst right after "pronto" is real history still loading:
      // it restarts the minimum too, not only the silence.
      if(knockdownEvents>=10&&!knockdownMinReset){
        knockdownMinReset=true;syncCycleStartedAt=at;syncMinimumHoldLoggedAt=0;
        lastSyncReset={reason:'large-burst-after-ready',eventClass,at:new Date(at).toISOString()};
        logSync('sync_reset',{reason:'large-burst-after-ready',eventClass,events:knockdownEvents,loadingPercent:syncLoadingPercent});
      }
    }
    syncEventTimes.push(at);
    const cutoff=at-300000;
    while(syncEventTimes.length&&syncEventTimes[0]<cutoff)syncEventTimes.shift();
    update({syncEvents:state.syncEvents+1});
  }
  function scheduleSyncCheck(){
    clearSyncTimer();
    if(state.status!=='syncing'||!client)return;
    const at=Date.now();
    const criterion=syncCriterion(at);
    const quietDeadline=lastSyncEventAt+criterion.requiredQuietMs;
    const minDeadline=(syncCycleStartedAt||at)+criterion.requiredElapsedMs;
    const capDeadline=state.syncLong?Infinity:(syncCycleStartedAt||at)+syncMaxMs;
    const delay=Math.min(syncSnapshotMs,Math.max(50,Math.min(Math.max(quietDeadline,minDeadline,readyAgainGuardUntil),capDeadline)-at));
    syncTimerExpectedAt=at+delay;
    syncTimer=setTimeout(()=>{syncLoopLagMs=Math.max(0,Date.now()-syncTimerExpectedAt);try{evaluateSync();}catch(e){store.audit('system','whatsapp_sync_tick_failed',errorInfo(e));}finally{scheduleSyncCheck();}},delay);
    if(typeof syncTimer.unref==='function')syncTimer.unref();
  }
  const SYNC_LONG_WARNING='O carregamento está demorando mais que o normal e mensagens antigas continuam chegando. A Lara continua sem responder ninguém. Aguarde o tempo de silêncio indicado na tela sem chegar mensagem antiga ou, se você já conferiu no WhatsApp que o carregamento terminou, ative mesmo assim assumindo o risco de responder conversa antiga. Mantenha o WhatsApp aberto no celular até terminar de sincronizar.';
  // Light, event-driven sync check: no chat-list reading at all. The
  // quarantine ends only after syncStableMs (60s in production) with no
  // message event arriving; every loaded old message restarts that clock
  // in handleMessage. The long-loading cap NEVER releases the quarantine:
  // past it, the bot stays syncing with a visible warning and only an
  // explicit human force-activation (panel, with the risk on screen) or a
  // real silence period moves it on.
  function evaluateSync(at=Date.now()){
    if(state.status!=='syncing'||!client)return state;
    const criterion=syncCriterion(at);
    if(criterion.ready){
      finishSync(criterion.reason,criterion);
      return state;
    }
    if(criterion.quietMs>=criterion.requiredQuietMs&&criterion.elapsedMs<criterion.requiredElapsedMs&&at-syncMinimumHoldLoggedAt>=15000){
      syncMinimumHoldLoggedAt=at;
      logSync('sync_minimum_hold',{elapsedMs:criterion.elapsedMs,requiredElapsedMs:criterion.requiredElapsedMs,minRemainingMs:criterion.requiredElapsedMs-criterion.elapsedMs,quietMs:criterion.quietMs,requiredQuietMs:criterion.requiredQuietMs,events:state.syncEvents,bursts:state.syncBursts,loadingPercent:syncLoadingPercent});
    }
    if(syncCycleStartedAt&&at-syncCycleStartedAt>=syncMaxMs&&!state.syncLong){
      syncBurstEvidence=true;
      update({syncLong:true,syncError:SYNC_LONG_WARNING});
      store.audit('system','whatsapp_sync_long_loading',JSON.stringify({chats:snapshotChats.size,stats:state.syncStats,quietMs:criterion.quietMs}));
      logSync('sync_long_loading',{quietMs:criterion.quietMs,elapsedMs:criterion.elapsedMs,events:state.syncEvents,bursts:state.syncBursts,loadingPercent:syncLoadingPercent});
    }
    // Aggregated progress log, at most every 15s of syncing: enough to
    // prove where the cost is (event rate, handle time, flush time, loop
    // lag, RSS) without a log line per discarded message.
    if(state.syncEvents>0&&at-syncProgressLoggedAt>=15000){
      syncProgressLoggedAt=at;
      const lastMinute=syncEventTimes.filter(t=>at-t<60000).length;
      logSync('sync_progress',{elapsedMs:criterion.elapsedMs,quietMs:criterion.quietMs,requiredQuietMs:criterion.requiredQuietMs,requiredElapsedMs:criterion.requiredElapsedMs,events:state.syncEvents,eventsPerMinute:lastMinute,bursts:state.syncBursts,irrelevantEvents:syncIrrelevantEvents,loadingPercent:syncLoadingPercent,handleAvgMs:state.syncEvents?Math.round(syncHandleMsTotal/state.syncEvents*10)/10:null,handleMaxMs:Math.round(syncHandleMsMax),flushes:seenFlushCount,flushMsTotal:seenFlushMsTotal,pendingSeen:pendingSeen.size,loopLagMs:syncLoopLagMs,zombieChildren:zombieChildren()});
    }
    return state;
  }
  function finishSync(reason,criterion=syncCriterion()){
    if(!criterion.ready)return;
    if(resumeHeld&&criterion.resumeReady){
      const heldChats=new Set(guardHeld.map(m=>canonicalChatId(m.from))).size;
      if(guardHeld.length>=10||heldChats>breakerLimit){
        // Large unknown burst during the guard is replayed history, not
        // customers: quarantine it and fall back to the full criterion.
        for(const message of guardHeld){recordSeen(messageKey(message),canonicalChatId(message.from),'history');bumpStat('quarantine');}
        logSync('sync_reset',{reason:'large-burst-after-reload',held:guardHeld.length,heldChats,loadingPercent:syncLoadingPercent});
        guardHeld=[];guardHeldIds=new Set();resumeHeld=false;syncBurstEvidence=true;lastSyncEventAt=Date.now();
        scheduleSyncCheck();
        return;
      }
    }
    clearSyncTimer();
    flushSeen('finish-sync');
    store.audit('system','whatsapp_sync_baseline',JSON.stringify({chats:snapshotChats.size,stats:state.syncStats}));
    const complete=baselineCompleteFor(state.number);
    if(complete){
      activateInternal('auto');
      return;
    }
    update({status:'awaiting_activation',baselineComplete:complete,syncError:null,syncLong:false});
    store.audit('system','whatsapp_sync_awaiting_activation',JSON.stringify({reason,chats:snapshotChats.size,stats:state.syncStats}));
    logSync('awaiting_activation',{reason,quietMs:criterion.quietMs,requiredQuietMs:criterion.requiredQuietMs,elapsedMs:criterion.elapsedMs,requiredElapsedMs:criterion.requiredElapsedMs,events:state.syncEvents,bursts:state.syncBursts,loadingPercent:syncLoadingPercent,timerLagMs:Math.max(0,criterion.quietMs-criterion.requiredQuietMs)});
  }
  // Active reconciliation: the library/Chromium can lose a genuine
  // message emission entirely (no 'message', no 'message_create'), and
  // then nothing in the event path can recover it. While attendance is
  // active, a light periodic check of unread individual chats rescues
  // unseen messages that arrived AFTER activation, inside a short
  // window. History is never rescued: old timestamps, seen ids, groups
  // and own messages are skipped, so this cannot blast old chats.
  // getChats is heavy on large accounts, so: bounded timeout, unread
  // individual chats only (max 10, 5 messages each), sequential with
  // yields, exponential backoff on failure.
  async function reconcileNow(){
    if(reconcileRunning||state.status!=='ready'||!client)return {skipped:true};
    reconcileRunning=true;
    try{
      // Listener health: connected + attendance active + zero events for
      // an abnormal stretch means distinguish dead library from real
      // silence in the log, once per silence period.
      const at=Date.now();
      eventTimes=eventTimes.filter(t=>at-t<60000);
      if(lastEventAt&&at-lastEventAt>=listenerSilenceMs&&!listenerSilenceLogged){
        listenerSilenceLogged=true;
        logSync('listener_silence',{silenceMs:at-lastEventAt,eventsLastMinute:eventTimes.length,attendance:attendanceInfo().reason});
      }
      if(typeof client.getChats!=='function')return {skipped:true};
      const chats=await withTimeout(client.getChats(),10000);
      if(!Array.isArray(chats))throw new Error('getChats timeout');
      reconcileBackoffMs=0;
      let rescued=0,skippedOld=0;
      const unread=chats.filter(chat=>chat&&!chat.isGroup&&Number(chat.unreadCount)>0&&typeof chat.fetchMessages==='function'&&/@(c\.us|lid)$/.test(chat.id?._serialized||'')).slice(0,10);
      for(const chat of unread){
        if(state.status!=='ready')break;
        const messages=await withTimeout(chat.fetchMessages({limit:5}),5000);
        if(!Array.isArray(messages))continue;
        for(const message of [...messages].reverse()){
          if(!message.from)message.from=chat.id._serialized;
          const own=message.fromMe||message.id?.fromMe===true;
          if(own||message.from?.endsWith('@g.us')||message.isStatus||message.broadcast)continue;
          if(!attendableMessage(message).ok||isSeenMessage(message))continue;
          const tsMs=Number(message.timestamp)>0?Number(message.timestamp)*1000:0;
          const ageMs=tsMs?Date.now()-tsMs:null;
          if(!tsMs||tsMs<activatedAtMs-5000||ageMs>reconcileWindowMs){skippedOld++;continue;}
          message._receivedAtMs=Date.now();message._rescued=true;
          logSync('message_rescued',{ageMs,eventClass:attendableMessage(message).reason,attendance:attendanceInfo().reason});
          rescued++;
          await onMessage(message,'reconcile');
        }
        await new Promise(resolve=>setImmediate(resolve));
      }
      if(rescued||skippedOld)logSync('reconcile_done',{unreadChats:unread.length,rescued,skippedOld});
      return {rescued,skippedOld};
    }catch(e){
      reconcileBackoffMs=Math.min(300000,reconcileBackoffMs?reconcileBackoffMs*2:reconcileMs*2);
      logSync('reconcile_failed',{error:sanitizeErrorText(e?.message||e),backoffMs:reconcileBackoffMs});
      return {failed:true};
    }finally{reconcileRunning=false;}
  }
  function scheduleReconcile(){
    if(reconcileTimer||reconcileMs<=0)return;
    const delay=reconcileBackoffMs||reconcileMs;
    reconcileTimer=setTimeout(()=>{reconcileTimer=null;reconcileNow().catch(()=>{}).finally(()=>{if(state.status==='ready'||state.status==='paused')scheduleReconcile();});},delay);
    if(typeof reconcileTimer.unref==='function')reconcileTimer.unref();
  }
  function activateInternal(how){
    activationChats=new Set(snapshotChats);
    activatedAtMs=Date.now();replyWindow=[];
    update({status:'ready',syncingSince:null,activatedAt:now(),pausedReason:null,syncError:null,syncLong:false,baselineComplete:baselineCompleteFor(state.number),heldMessages:0});
    store.audit('system','whatsapp_sync_activated',JSON.stringify({how,chats:snapshotChats.size,stats:state.syncStats}));
    flushSeen('activate');
    logSync('activated',{how,quietMs:lastSyncEventAt?Date.now()-lastSyncEventAt:null,elapsedMs:syncCycleStartedAt?Date.now()-syncCycleStartedAt:null,events:state.syncEvents,bursts:state.syncBursts,loadingPercent:syncLoadingPercent,attendance:attendanceInfo().reason});
    scheduleReconcile();
    if(guardHeld.length){
      const held=guardHeld;guardHeld=[];guardHeldIds=new Set();resumeHeld=false;
      logSync('guard_held_attended',{held:held.length});
      for(const message of held)intake(message);
    }else resumeHeld=false;
  }
  // Manual attestation from the panel: first activation for this number,
  // only from awaiting_activation, which requires a real 60s of silence.
  // The single exception is force=true after the long-loading cap, an
  // explicit human decision with the risk shown on screen; the cap alone
  // never activates anything.
  async function activate(force=false){
    if(!client)return state;
    evaluateSync();
    const criterion=syncCriterion();
    const forced=force===true&&state.status==='syncing'&&state.syncLong&&criterion.elapsedMs>=criterion.requiredElapsedMs&&criterion.guardRemainingMs<=0;
    const reject=reason=>{
      const remainingMs=Math.max(criterion.requiredElapsedMs-criterion.elapsedMs,criterion.requiredQuietMs-criterion.quietMs,criterion.guardRemainingMs,0);
      const message=reason==='late-relevant-event'
        ?`Voltou a sincronizar: chegou mensagem antiga depois do “pronto para ativar”. Faltam cerca de ${Math.ceil(remainingMs/1000)}s de sincronização/silêncio para liberar de novo.`
        :`Ainda sincronizando: faltam cerca de ${Math.ceil(remainingMs/1000)}s para liberar a ativação.`;
      logSync('activate_rejected',{reason,currentStatus:state.status,force:force===true,elapsedMs:criterion.elapsedMs,requiredElapsedMs:criterion.requiredElapsedMs,quietMs:criterion.quietMs,requiredQuietMs:criterion.requiredQuietMs,guardRemainingMs:criterion.guardRemainingMs,remainingMs,resetReason:lastSyncReset?.reason||null,loadingPercent:syncLoadingPercent});
      return {...status(),activateRejected:{reason,message,remainingMs}};
    };
    if(state.status==='awaiting_activation'&&criterion.elapsedMs<criterion.requiredElapsedMs){
      // A stale awaiting state must never leak into a new cycle.
      update({status:'syncing',syncError:null});scheduleSyncCheck();return reject('minimum-not-met');
    }
    if(state.status==='awaiting_activation'&&criterion.guardRemainingMs>0)return reject('reload-guard');
    if(state.status!=='awaiting_activation'&&!forced)return reject(lastSyncReset&&Date.now()-Date.parse(lastSyncReset.at)<syncQuietLongRequiredMs+syncMinRequiredMs?'late-relevant-event':'not-ready');
    clearSyncTimer();
    if(state.number){metaSet('baseline_complete','1');metaSet('baseline_complete_number',state.number);}
    if(forced)logSync('activate_forced_after_long_loading',{quietMs:criterion.quietMs,elapsedMs:criterion.elapsedMs,requiredElapsedMs:criterion.requiredElapsedMs,bursts:state.syncBursts});
    activateInternal(forced?'manual_force':'manual');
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
    if(isSeenMessage(message)){bumpStat('seen');logMessageDiscarded('seen-duplicate');return;}
    if(state.status==='paused'){holdPaused(message);logSync('message_held',{reason:'paused',held:pausedHeld.length});return;}
    if(breakerTrips(canonicalChatId(message.from))){
      pauseBot('A Lara foi pausada automaticamente: muitas conversas novas logo após conectar, o que pode ser carregamento de conversas antigas. Confira as conversas e reative o atendimento.');
      holdPaused(message);logSync('message_held',{reason:'circuit-breaker',held:pausedHeld.length});
      return;
    }
    recordSeen(key,canonicalChatId(message.from),'processed');
    snapshotChats.add(canonicalChatId(message.from));
    enqueue(message);
  }
  async function handleMessage(message){
    const ownMessage=message.fromMe||message.id?.fromMe===true||(typeof message.id==='string'&&message.id.startsWith('true_'));
    const groupMessage=message.from?.endsWith('@g.us');
    const broadcastMessage=message.isStatus||message.broadcast||message.from?.includes('broadcast')||message.from==='status@broadcast';
    if(ownMessage||groupMessage||broadcastMessage){
      // Named, never silent (production 23/12 11:07: genuine message after
      // restore auto-activation produced no log at all, so this filter
      // could not be ruled out). Groups/status/broadcast/own stay ignored.
      if(['ready','paused','awaiting_activation'].includes(state.status)&&!isSeenMessage(message))logMessageDiscarded(ownMessage?'own-message':groupMessage?'group-message':'broadcast-message',{eventClass:attendableMessage(message).reason});
      return;
    }
    const key=messageKey(message);
    if(!key){store.audit('system','whatsapp_message_id_unresolved',JSON.stringify({type:typeof message.id,keys:message.id&&typeof message.id==='object'?Object.keys(message.id).slice(0,12):[]}));return;}
    if(isSeenMessage(message)||pausedIds.has(key)||guardHeldIds.has(key)){
      bumpStat('seen');logDiscard('seen');
      if(['ready','paused'].includes(state.status))logMessageDiscarded('seen-duplicate');
      // Already-seen/baselined replay is identity-proven history: it can
      // never be answered, so it must not restart minimum or silence
      // (production 23/12: sparse pings kept knocking down a legitimate
      // "pronto"). Unknown text/media below is what still proves loading.
      if(state.status==='syncing'||state.status==='awaiting_activation')noteIrrelevantSyncEvent('seen');
      return;
    }
    await resolveAliases(client,[message.from]);
    const chatId=canonicalChatId(message.from);
    const attendable=attendableMessage(message);
    if(state.status==='syncing'||state.status==='awaiting_activation'){
      // Everything that arrives before activation is history and is never
      // answered. Only unknown text/media proves relevant history is still
      // loading and restarts the silence clock. System/no-text pings are
      // recorded and counted but reset nothing: on a large account they
      // can ping forever (loadingPercent stuck at 99 in production) and
      // must not make activation unreachable.
      const relevant=attendable.ok;
      if(resumeHeld&&relevant&&state.status==='syncing'){
        // Reload guard after activation: hold, do not mark as history and
        // do not reset the silence clock. finishSync judges the held set
        // when the guard expires (few = attended, large burst = replay).
        if(guardHeld.length<200){guardHeld.push(message);guardHeldIds.add(key);}
        else{recordSeen(key,chatId,'history');bumpStat('quarantine');}
        update({heldMessages:guardHeld.length});
        logSync('message_held',{reason:'reload-guard',held:guardHeld.length,guardRemainingMs:Math.max(0,readyAgainGuardUntil-Date.now())});
        scheduleSyncCheck();
        return;
      }
      const wasAwaiting=state.status==='awaiting_activation';
      const quietBeforeMs=lastSyncEventAt?Date.now()-lastSyncEventAt:null;
      if(relevant&&wasAwaiting){
        syncBurstEvidence=true;knockdownAt=Date.now();knockdownEvents=0;knockdownMinReset=false;
        lastSyncReset={reason:'late-relevant-event',eventClass:attendable.reason,at:now()};
        logSync('sync_reset',{reason:'late-relevant-event',eventClass:attendable.reason,quietBeforeMs,elapsedMs:syncCycleStartedAt?Date.now()-syncCycleStartedAt:null,loadingPercent:syncLoadingPercent});
      }
      if(relevant)noteSyncEvent(Date.now(),attendable.reason);else noteIrrelevantSyncEvent(attendable.reason);
      const existed=snapshotChats.has(chatId);
      snapshotChats.add(chatId);
      recordSeen(key,chatId,'history');
      bumpStat('quarantine');
      if(existed)bumpStat('existing');
      if(!attendable.ok)bumpStat(attendable.reason==='system'?'system':'noText');
      update({baselineChats:snapshotChats.size,syncHeldExisting:state.syncStats.quarantine});
      logDiscard(attendable.ok?'quarantine':attendable.reason);
      if(activatedAtMs&&relevant)logMessageDiscarded('quarantine-after-activation',{eventClass:attendable.reason});
      if(relevant&&wasAwaiting){
        // Late relevant loading after stability: back to syncing, and only
        // a new full silence period releases it again. The minimum already
        // elapsed stays elapsed unless a large burst follows (noteSyncEvent).
        update({status:'syncing',syncError:state.syncLong?SYNC_LONG_WARNING:null});
        store.audit('system','whatsapp_sync_resumed_loading',JSON.stringify({chats:snapshotChats.size,stats:state.syncStats}));
        logSync('sync_resumed_loading',{quietMs:0,eventClass:attendable.reason});
      }
      scheduleSyncCheck();
      return;
    }
    if(!attendable.ok){
      recordSeen(key,chatId,'ignored-'+attendable.reason);
      bumpStat(attendable.reason==='system'?'system':'noText');
      logDiscard(attendable.reason);
      if(['ready','paused'].includes(state.status))logMessageDiscarded('not-attendable',{eventClass:attendable.reason});
      return;
    }
    if(state.status==='paused'){holdPaused(message);logSync('message_held',{reason:'paused',held:pausedHeld.length});return;}
    if(state.status!=='ready'){logMessageDiscarded('attendance-not-ready',{eventClass:attendable.reason});return;}
    logSync('message_received',{eventClass:attendable.reason,attendance:attendanceInfo().reason,queueMs:message._receivedAtMs?Date.now()-message._receivedAtMs:null});
    intake(message);
  }
  let eventsSinceYield=0;
  // Raw entry instrumentation + dual-source dedupe. Production 23/12
  // 11:07: attendance active after restore, genuine message in an
  // existing chat, and NO log line at all — impossible to tell whether
  // the library never emitted, the serial chain was stuck, or a silent
  // filter ate it. Now: (a) every event arriving while attendance is
  // live logs message_event immediately, before the chain; (b) we also
  // listen to 'message_create' (library emits it for every created
  // message, then 'message' only when not fromMe), so a genuine message
  // still enters if the 'message' emission is lost after restore/reload
  // or mislabelled fromMe — identity dedupe below collapses the pair;
  // (c) chain wait/handle over 5s logs by name. No content, no number.
  const recentEventIds=new Map();
  function onMessage(message,source='message'){
    if(!message._receivedAtMs)message._receivedAtMs=Date.now();
    lastEventAt=Date.now();listenerSilenceLogged=false;eventTimes.push(lastEventAt);
    const key=messageKey(message);
    const fromKind=message.from?.endsWith('@g.us')?'group':message.from?.endsWith('@lid')?'lid':message.from?.includes('broadcast')||message.isStatus?'broadcast':'individual';
    if(fromKind==='group'||fromKind==='broadcast'){
      // Aggregated summary instead of 4 lines per group media; the pair
      // (message_create+message) counts once via the dedupe window.
      const seenEntry=key?recentEventIds.get(key):null;
      if(!(seenEntry&&seenEntry.source!==source&&Date.now()-seenEntry.at<10000)){
        if(['ready','paused','awaiting_activation'].includes(state.status))noteGroupBroadcast(fromKind);
      }
      if(key)recentEventIds.set(key,{source,at:Date.now()});
      return eventChain;
    }
    if(['ready','paused','awaiting_activation'].includes(state.status))logSync('message_event',{source,eventClass:attendableMessage(message).reason,fromKind,fromMe:!!(message.fromMe||message.id?.fromMe===true),attendance:attendanceInfo().reason});
    if(key){
      const seenEntry=recentEventIds.get(key);
      if(seenEntry&&seenEntry.source!==source&&Date.now()-seenEntry.at<10000){
        if(['ready','paused'].includes(state.status))logMessageDiscarded('seen-duplicate',{source});
        return eventChain;
      }
      recentEventIds.set(key,{source,at:Date.now()});
      if(recentEventIds.size>5000)for(const [k,entry] of recentEventIds)if(Date.now()-entry.at>=10000)recentEventIds.delete(k);
    }
    const queuedAt=Date.now();
    eventChain=eventChain.then(async()=>{
      const startedAt=Date.now();
      if(startedAt-queuedAt>5000)logSync('message_event_delayed',{source,waitMs:startedAt-queuedAt});
      await handleMessage(message);
      const elapsedMs=Date.now()-startedAt;
      if(elapsedMs>5000)logSync('message_event_slow',{source,handleMs:elapsedMs});
      syncHandleMsTotal+=elapsedMs;if(elapsedMs>syncHandleMsMax)syncHandleMsMax=elapsedMs;
      // History loading can deliver thousands of events back to back; yield
      // regularly so panel HTTP requests are not starved behind the chain.
      if(++eventsSinceYield>=50){eventsSinceYield=0;await new Promise(resolve=>setImmediate(resolve));}
    }).catch(e=>store.audit('system','whatsapp_receive_failed',errorInfo(e)));
    return eventChain;
  }

  // Demo customers live only in the simulator: nothing of theirs ever goes through the real WhatsApp, in either direction.
  // start(reason): 'manual' (panel), 'restart' (panel restart), 'restore'
  // (saved session on runtime boot) and 'retry' (automatic backoff after a
  // failed initialize) are logged, so production can tell who started the
  // client. Counters reset only after an explicit disconnect/logout (or
  // the very first start): a reconnect of the same number, a restore and
  // an automatic retry keep the accumulated sync stats and the persisted
  // baseline, and the manual-activation attestation stays valid, so the
  // number re-enters the 60s quarantine and resumes alone, like a reload.
  async function start(reason='manual',attempt=0){
    const foreign=foreignOwner();
    if(foreign){
      const key='foreign:'+reason+':'+foreign.status().status;
      if(key!==lastCoalescedKey){lastCoalescedKey=key;logSync('client_start_coalesced',{reason,currentStatus:foreign.status().status,duplicateRuntime:true});}
      return foreign.status();
    }
    if(process.env.ENABLE_WHATSAPP==='false'){update({error:'WhatsApp desativado pela variável ENABLE_WHATSAPP.'});return state;}
    if(starting||['ready','syncing','awaiting_activation','paused','qr'].includes(state.status)){
      // One lifecycle owner per tenant: concurrent restore/restart/retry
      // starts coalesce into the connection already in flight (production
      // 23/12 interleaved restore+restart and the QR never stayed up).
      const key=reason+':'+state.status+':'+(starting?'starting':'idle');
      if(key!==lastCoalescedKey){lastCoalescedKey=key;logSync('client_start_coalesced',{reason,currentStatus:state.status,currentReason:state.startReason});}
      return state;
    }
    clearRetryTimer();lastCoalescedKey=null;
    starting=true;stopping=false;const current=++epoch;
    const startedAtMs=Date.now();
    // Short correlation id per start attempt: docker logs interleave every
    // tenant on the same component, and without it a QR from one tenant
    // looks like a restart of another. No tenant id, no number.
    const startId=Math.random().toString(36).slice(2,8);
    let qrSeq=0,qrRefreshes=0,authenticatedLogged=false;
    readyCount=0;syncStartedAt=0;syncCycleStartedAt=0;lastSyncEventAt=0;lastClientState=null;syncBurstEvidence=false;syncLoadingPercent=null;syncLoadingCompleteAt=0;syncEventTimes=[];syncHandleMsTotal=0;syncHandleMsMax=0;syncProgressLoggedAt=0;syncMinimumHoldLoggedAt=0;aliasAttempted=new Set();syncIrrelevantEvents=0;readyAgainGuardUntil=0;readyAgainGuardArmed=false;lastSyncReset=null;knockdownAt=0;knockdownEvents=0;knockdownMinReset=false;guardHeld=[];guardHeldIds=new Set();resumeHeld=false;
    const resetStats=statsResetPending;statsResetPending=false;
    update({status:'starting',qr:null,error:null,errorKind:null,sessionResetAvailable:false,startAttempt:attempt+1,startReason:reason,syncError:null,syncLong:false,syncHeldExisting:resetStats?0:state.syncStats.quarantine,...(resetStats?{syncStats:{seen:0,existing:0,system:0,noText:0,quarantine:0},syncBursts:0,syncEvents:0,syncLoadingPercent:null}:{})});
    // One failure path for prepare + initialize: full sanitized error in
    // audit/log, leftover client destroyed (never two Chromiums), stale
    // profile locks cleared before the next try, and a bounded automatic
    // retry with backoff. Only after the retries are exhausted does the
    // panel land on 'error' with the clear-session path offered; business
    // data, baseline and seen ids are never touched by a start failure.
    const failStart=async e=>{
      if(current!==epoch||stopping)return;
      // A QR already on screen (or attendance already active) is never
      // torn down by a late initialize() rejection from the same client:
      // the page rendered the QR, the person may be about to scan it.
      if(['qr','authenticating','syncing','awaiting_activation','ready','paused'].includes(state.status)){
        logSync('client_start_failed_after_qr',{...startErrorInfo(e),currentStatus:state.status,reason,attempt:attempt+1,startId,elapsedMs:Date.now()-startedAtMs});
        starting=false;
        return;
      }
      const info=startErrorInfo(e);
      const page=await pageProbe(client);
      const old=client;client=null;
      await destroyClient(old);
      if(current!==epoch||stopping)return;
      const delay=startRetryDelaysMs[attempt];
      store.audit('system','whatsapp_start_failed',JSON.stringify({...info,page,reason,attempt:attempt+1,willRetry:delay!==undefined}));
      logSync('client_start_failed',{...info,page,reason,attempt:attempt+1,startId,elapsedMs:Date.now()-startedAtMs,willRetry:delay!==undefined,retryInMs:delay??null});
      if(delay!==undefined){
        update({status:'starting',qr:null,errorKind:info.kind,error:`Não foi possível iniciar o WhatsApp agora. Nova tentativa automática em ${Math.max(1,Math.round(delay/1000))}s (tentativa ${attempt+2} de ${startRetryDelaysMs.length+1}). Aguarde, não é preciso clicar em conectar.`});
        retryTimer=setTimeout(()=>{retryTimer=null;starting=false;start('retry',attempt+1).catch(()=>{});},delay);
        if(typeof retryTimer.unref==='function')retryTimer.unref();
        return;
      }
      starting=false;
      update({status:'error',qr:null,errorKind:info.kind,sessionResetAvailable:true,error:START_ERROR_GUIDANCE[info.kind]});
    };
    try{if(client){const leftover=client;client=null;await destroyClient(leftover);logSync('client_leftover_destroyed',{reason,attempt:attempt+1});}
      if(whatsappTransport==='baileys'&&!clientFactory){
        client=createBaileysClient({authDir:baileysAuthDir(store.dir),onLog:logSync});
      }else{
        const locksRemoved=clearStaleBrowserLocks(path.join(store.dir,'whatsapp','session-oficina'));if(locksRemoved)logSync('client_stale_locks_cleared',{locksRemoved,reason,attempt:attempt+1});
        const factory=clientFactory||((options)=>{const {Client}=require('whatsapp-web.js');return new Client(options);});
        const options=clientFactory?{}:(()=>{const {LocalAuth}=require('whatsapp-web.js');return {authStrategy:new LocalAuth({clientId:'oficina',dataPath:path.join(store.dir,'whatsapp')}),puppeteer:{headless:true,executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--no-first-run','--disable-gpu','--disable-extensions','--mute-audio']},authTimeoutMs:120000,qrMaxRetries:0,deviceName:'MotoBot Oficina',browserName:'Chrome',webVersionCache:{type:'local',path:path.join(store.dir,'wa-cache')}};})();
        client=factory(options);
      }
      guardDeviceName(client);
      guardInject(client,{isCurrent:()=>current===epoch,startId,reason,attempt:attempt+1,startedAtMs});
      logSync('client_starting',{reason,attempt:attempt+1,startId,transport:whatsappTransport});
      client.on('qr',async qr=>{
        if(current!==epoch)return;
        const seq=++qrSeq;qrRefreshes++;
        const dataUrl=await QRCode.toDataURL(qr,{width:320,margin:3,errorCorrectionLevel:'M'}).catch(()=>null);
        // A slower QR render must not overwrite a newer state (scanned,
        // disconnected, newer QR): only the latest QR of this start wins.
        if(current!==epoch||seq!==qrSeq||!['starting','qr'].includes(state.status))return;
        clearRetryTimer();
        if(!qrIdleTimer&&qrIdleTimeoutMs>0){
          // A disconnected tenant restored on boot used to keep a Chromium
          // refreshing QR forever in the background (production 23/12:
          // drogaria QR while Denise was being tested), stealing CPU from
          // the panel and the active attendance. Unscanned QR stops the
          // client (session kept); connecting again is one panel click.
          qrIdleTimer=setTimeout(()=>{qrIdleTimer=null;if(state.status==='qr'&&current===epoch){logSync('client_qr_idle_stopped',{reason,startId,qrRefreshes,idleMs:qrIdleTimeoutMs});stop().catch(()=>{});}},qrIdleTimeoutMs);
          if(typeof qrIdleTimer.unref==='function')qrIdleTimer.unref();
        }
        logSync('client_qr',{reason,attempt:attempt+1,startId,qrRefreshes,elapsedMs:Date.now()-startedAtMs});
        update({status:'qr',qr:dataUrl,error:null,errorKind:null,sessionResetAvailable:false});
        starting=false;
      });
      client.on('authenticated',()=>{if(current===epoch){if(qrIdleTimer){clearTimeout(qrIdleTimer);qrIdleTimer=null;}if(!syncStartedAt)syncStartedAt=Date.now();if(!authenticatedLogged){authenticatedLogged=true;logSync('client_authenticated',{reason,attempt:attempt+1,startId,elapsedMs:Date.now()-startedAtMs});}if(state.status!=='syncing'&&state.status!=='awaiting_activation'&&state.status!=='ready')update({status:'authenticating',qr:null,error:null,errorKind:null});}});
      // Real loading evidence from the library: offline delivery progress.
      // Below 100% the conservative criterion applies; 100% is evidence,
      // never proof alone (chat history can still arrive in bursts after).
      client.on('loading_screen',percent=>{
        if(current!==epoch)return;
        const value=Number(percent);
        if(!Number.isFinite(value))return;
        const clamped=Math.max(0,Math.min(100,Math.round(value)));
        if(clamped===syncLoadingPercent)return;
        syncLoadingPercent=clamped;
        if(clamped>=100&&!syncLoadingCompleteAt)syncLoadingCompleteAt=Date.now();
        update({syncLoadingPercent:clamped});
        logSync('sync_loading_progress',{percent:clamped,startId,elapsedMs:Date.now()-startedAtMs});
        scheduleSyncCheck();
      });
      client.on('change_state',value=>{if(current!==epoch)return;const label=String(value||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,40);if(label&&label!==lastClientState){lastClientState=label;logSync('client_state',{state:label});}});
      client.on('ready',()=>{
        if(current!==epoch)return;
        // Every connection path lands here and every one goes through the
        // sync quarantine: proven silence, and a manual first activation
        // before attendance starts. WhatsApp Web reloads itself while a
        // large account loads and whatsapp-web.js re-emits 'ready'
        // (production 22/12: 17:51, 17:52, 17:58 BRT). A repeated 'ready'
        // is the same session still loading: counters keep accumulating,
        // the sync clock keeps its original start, the persisted baseline
        // is merged in (never shrunk), and the silence clock restarts
        // because a reload can replay history again. If attendance was
        // already active, it re-enters the quarantine and resumes alone
        // after the silence (same number, attestation persisted); a
        // circuit-breaker pause stays paused.
        const again=readyCount>0,previousStatus=state.status;
        readyCount++;
        if(!again){pruneSeen();loadAliases();pausedHeld=[];pausedIds=new Set();replyWindow=[];}
        for(const row of store.all('SELECT chat_id FROM whatsapp_chat_baseline')){const chat=canonicalChatId(row.chat_id);if(chat)snapshotChats.add(chat);}
        if(!syncStartedAt)syncStartedAt=Date.now();
        const number=client.info?.wid?.user||null;
        // The minimum counts from THIS connection entering syncing (the
        // first ready), never from authentication or restore. A reload
        // re-emitting ready for the SAME session/number, with the baseline
        // preserved and no disconnect, does NOT zero elapsed/quiet
        // (production 23/12 10:15: ready_again restarted everything 40s
        // after a legitimate pronto). It arms only a short guard window
        // (base silence) so replayed unknown history can still knock the
        // criterion down before anyone activates/resumes; relevant events
        // during the guard reset the silence as usual. A different number
        // starts a full new cycle.
        const sameSession=again&&!!number&&state.number===number&&['syncing','awaiting_activation','ready','paused'].includes(previousStatus);
        if(sameSession){
          if(!readyAgainGuardArmed||Date.now()>=readyAgainGuardUntil){readyAgainGuardArmed=true;readyAgainGuardUntil=Date.now()+syncStableMs;}
          logSync('client_ready_again_preserved',{readyCount,previousStatus,elapsedMs:syncCycleStartedAt?Date.now()-syncCycleStartedAt:null,quietMs:lastSyncEventAt?Date.now()-lastSyncEventAt:null,guardMs:syncStableMs,loadingPercent:syncLoadingPercent});
        }else{
          syncCycleStartedAt=Date.now();syncMinimumHoldLoggedAt=0;lastSyncEventAt=Date.now();
          readyAgainGuardUntil=0;readyAgainGuardArmed=false;knockdownAt=0;knockdownEvents=0;knockdownMinReset=false;
          if(again)syncBurstEvidence=true;
        }
        const syncLong=Date.now()-syncCycleStartedAt>=syncMaxMs;
        if(sameSession&&previousStatus==='ready')resumeHeld=true;
        update({status:previousStatus==='paused'?'paused':(sameSession&&previousStatus==='awaiting_activation'?'awaiting_activation':'syncing'),qr:null,number,name:client.info?.pushname||null,error:null,errorKind:null,sessionResetAvailable:false,syncingSince:state.syncingSince||now(),activatedAt:['paused','ready'].includes(previousStatus)?state.activatedAt:null,pausedReason:previousStatus==='paused'?state.pausedReason:null,baselineChats:snapshotChats.size,baselineComplete:baselineCompleteFor(number),serverStartedAt,syncHeldExisting:state.syncStats.quarantine,syncError:syncLong?SYNC_LONG_WARNING:null,syncLong,heldMessages:previousStatus==='paused'?state.heldMessages:0});
        starting=false;
        logSync(again?'client_ready_again':'syncing_started',{readyCount,previousStatus,baselineComplete:state.baselineComplete,startId,elapsedMs:Date.now()-startedAtMs});
        scheduleSyncCheck();
      });
      client.on('auth_failure',async message=>{
        if(current!==epoch)return;
        // Invalid/expired saved session: do not sit on an error screen.
        // Destroy the client and start fresh so the library lands on the
        // QR flow by itself. Business data, baseline and seen ids stay;
        // if a different number pairs, baselineCompleteFor() will not
        // match it and manual activation is required again.
        logSync('client_auth_failure',{reason:String(message||'').replace(/[^A-Za-z0-9 _-]/g,'').slice(0,60),attempt:attempt+1,startId,elapsedMs:Date.now()-startedAtMs,page:await pageProbe(client)});
        const old=client;client=null;starting=false;
        await destroyClient(old);
        if(current!==epoch||stopping)return;
        if(attempt<startRetryDelaysMs.length){
          update({status:'starting',qr:null,errorKind:'session-invalid',error:'A sessão salva do WhatsApp não foi aceita. Gerando um novo QR code automaticamente…'});
          retryTimer=setTimeout(()=>{retryTimer=null;start('retry',attempt+1).catch(()=>{});},1000);
          if(typeof retryTimer.unref==='function')retryTimer.unref();
        }else{
          update({status:'error',qr:null,errorKind:'session-invalid',sessionResetAvailable:true,error:'A sessão salva do WhatsApp não foi aceita. Use “Limpar sessão e gerar novo QR”.'});
        }
      });
      client.on('disconnected',reason=>{if(current===epoch){clearSyncTimer();if(reconcileTimer){clearTimeout(reconcileTimer);reconcileTimer=null;}if(state.status==='qr')logSync('client_qr_expired',{startId,qrRefreshes,elapsedMs:Date.now()-startedAtMs});logSync('disconnected',{reason:String(reason||'').replace(/[^A-Za-z0-9_-]/g,'').slice(0,40),startId});update({status:'disconnected',qr:null,number:null,syncingSince:null,pausedReason:null,syncLong:false});starting=false;if(!stopping){const old=client;client=null;destroyClient(old);}}});
      client.on('message',message=>onMessage(message,'message'));
      client.on('message_create',message=>onMessage(message,'message_create'));
      logSync('client_listeners_attached',{reason,startId,messageListeners:typeof client.listenerCount==='function'?client.listenerCount('message'):null,messageCreateListeners:typeof client.listenerCount==='function'?client.listenerCount('message_create'):null});
      client.initialize().catch(e=>failStart(e));return state;
    }catch(e){await failStart(e);return state;}
  }
  // stop(true) is the panel's "Desconectar WhatsApp": it unlinks this device
  // (logout), erases the saved session and clears the manual-activation
  // attestation, so the next connection syncs and waits for a person again.
  // Conversations, customers and orders are untouched; the phone's own
  // WhatsApp keeps working, only this connected device is removed. stop()
  // without logout is internal (plan/block/restart) and keeps both.
  async function stop(logout=false){stopping=true;epoch++;clearRetryTimer();if(reconcileTimer){clearTimeout(reconcileTimer);reconcileTimer=null;}if(qrIdleTimer){clearTimeout(qrIdleTimer);qrIdleTimer=null;}try{flushSeen('stop');}catch{}const old=client;client=null;starting=false;pausedHeld=[];pausedIds=new Set();clearSyncTimer();if(old){if(logout)await old.logout().catch(()=>{});await destroyClient(old);}if(logout){try{fs.rmSync(path.join(store.dir,'whatsapp','session-oficina'),{recursive:true,force:true});}catch{}try{fs.rmSync(baileysAuthDir(store.dir),{recursive:true,force:true});}catch{}metaDelete('baseline_complete');metaDelete('baseline_complete_number');statsResetPending=true;}readyCount=0;syncStartedAt=0;syncCycleStartedAt=0;lastSyncEventAt=0;syncBurstEvidence=false;syncLoadingPercent=null;syncIrrelevantEvents=0;readyAgainGuardUntil=0;readyAgainGuardArmed=false;lastSyncReset=null;knockdownAt=0;guardHeld=[];guardHeldIds=new Set();resumeHeld=false;update({status:'disconnected',qr:null,number:null,name:null,error:null,errorKind:null,sessionResetAvailable:false,startAttempt:0,syncingSince:null,pausedReason:null,baselineComplete:false,syncLong:false,heldMessages:0,...(logout?{syncHeldExisting:0,syncStats:{seen:0,existing:0,system:0,noText:0,quarantine:0}}:{})});return state;}
  async function send(conversation,text,{automated=false,key,privacyNotice=false}={}){
    const customer=core.required('customers',conversation.customer_id);
    if(conversation.channel==='demo'||customer.is_demo){bot.message(conversation.id,'out',text,{engine:'demonstração'});return {demo:true};}
    if(automated){
      if(!eligible(customer)){logSync('send_skipped',{reason:attendanceInfo().reason});return {skipped:true,reason:attendanceInfo().reason};}
      // Automated sends only happen with the attendance active: during the
      // sync quarantine or a circuit-breaker pause they wait, never blast.
      evaluateSync();
      if(state.status!=='ready'||!client){logSync('send_skipped',{reason:state.status});return {skipped:true,reason:state.status};}
      const chat=canonicalChatId(conversation.external_id||customer.phone+'@c.us');
      if(breakerTrips(chat)){pauseBot('A Lara foi pausada automaticamente: muitos envios para conversas novas logo após conectar. Confira as conversas e reative o atendimento.');logSync('send_skipped',{reason:'circuit-breaker'});return {skipped:true,reason:'paused'};}
    }else if(!client||!['syncing','awaiting_activation','ready','paused'].includes(state.status))throw Error('Conecte o WhatsApp antes de enviar.');
    if(typeof text!=='string'||!text.trim()||text.length>10000)throw Error('Mensagem inválida.');
    const sent=await client.sendMessage(conversation.external_id||customer.phone+'@c.us',text,{sendSeen:false});
    const sentKey=messageKey(sent||{});
    if(sentKey)recordSeen(sentKey,canonicalChatId(conversation.external_id||customer.phone+'@c.us'),'outbound');
    bot.message(conversation.id,'out',text,{externalId:sentKey,status:sent?'sent':'submitted',engine:privacyNotice?'privacidade':automated?'MotoBot':'equipe'});
    return {sent:true,confirmed:!!sent};
  }
  async function receive(message){let receiveStage='dedupe';try{const externalId=messageKey(message);if(!externalId){store.audit('system','whatsapp_message_id_unresolved',JSON.stringify({type:typeof message.id,keys:message.id&&typeof message.id==='object'?Object.keys(message.id).slice(0,12):[]}));return;}if(isSeenKey(externalId)&&store.one('SELECT id FROM messages WHERE external_id=?',externalId)){logMessageDiscarded('seen-duplicate',{stage:receiveStage});return;}if(store.one('SELECT id FROM messages WHERE external_id=?',externalId)||store.one('SELECT id FROM messages WHERE external_id=?',legacyMessageKey(message))){logMessageDiscarded('seen-duplicate',{stage:receiveStage});return;}
    receiveStage='contact';let contact={};try{contact=(await withTimeout(message.getContact(),3000))||{};}catch{store.audit('system','whatsapp_contact_fallback');}
    receiveStage='phone';let number=await withTimeout(customerPhone(client,message,contact),3000);
    if(!number){
      // Genuine individual message must never die on internal phone
      // resolution (production 23/12 11:26:23 discarded phone-unresolved).
      // Retry alias resolution once (cache-positive), then fall back to
      // the existing conversation's customer, then attend by the lid
      // identifier itself: replies go to conversation.external_id, so
      // the customer is answered either way.
      const parsed=parseChatId(message.from);
      if(parsed?.server==='lid'){
        aliasAttempted.delete(parsed.user);
        await resolveAliases(client,[message.from]);
        number=aliasByLid.get(parsed.user)||await withTimeout(customerPhone(client,message,contact),3000);
      }else if(parsed?.server==='c.us'&&/^\d{10,15}$/.test(parsed.user))number=parsed.user;
      if(!number){
        const existing=store.one('SELECT customer_id FROM conversations WHERE external_id=?',message.from);
        const existingCustomer=existing?store.one('SELECT * FROM customers WHERE id=?',existing.customer_id):null;
        if(existingCustomer&&!existingCustomer.is_demo){number=existingCustomer.phone;logSync('phone_resolved_via_conversation',{attendance:attendanceInfo().reason});}
      }
      if(!number&&parsed?.server==='lid'&&/^\d{10,15}$/.test(parsed.user)){
        number=parsed.user;
        logSync('phone_unresolved_attended_by_lid',{attendance:attendanceInfo().reason});
      }
      if(!number){store.audit('system','whatsapp_phone_unresolved');logMessageDiscarded('phone-unresolved',{stage:receiveStage});return;}
    }
    receiveStage='customer';const settings=store.settings();
    // No acceptance gate: the first normal message is already attended, like
    // in the simulator. A number without a record becomes a customer now;
    // a recorded consent state from the old gate (pending/declined/accepted)
    // never blocks or re-asks anything.
    let customer=store.one('SELECT * FROM customers WHERE phone=?',number);
    if(customer?.is_demo){logMessageDiscarded('demo-customer',{stage:receiveStage});return;}
    if(!customer){
      if(!settings.autoReply||!withinReplyScope(number,settings)){logMessageDiscarded(attendanceInfo().reason,{stage:receiveStage});return;}
      const name=String(contact.pushname||contact.name||'').trim().slice(0,200);
      customer=core.createCustomer({name:name||number,phone:number});
    }
    receiveStage='conversation';const c=bot.conversation(customer.id,'whatsapp',message.from);let mediaId=null;
    if(message.hasMedia){try{const media=await message.downloadMedia();const mime=media?.mimetype?.split(';')[0];const allowed={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','video/mp4':'mp4','video/webm':'webm','application/pdf':'pdf','audio/ogg':'ogg','audio/mpeg':'mp3'};if(media&&allowed[mime]&&media.data.length<18*1024*1024){const buffer=Buffer.from(media.data,'base64');if(buffer.length<=12*1024*1024){mediaId=id();const filename=mediaId+'.'+allowed[mime];fs.writeFileSync(path.join(store.dir,'media',filename),buffer,{mode:0o600});const pending=store.one("SELECT id FROM quotes WHERE customer_id=? AND status='analysis' ORDER BY created_at DESC LIMIT 1",customer.id);store.run('INSERT INTO media VALUES(?,?,?,?,?,?,?,?,?)',mediaId,customer.id,c.id,pending?.id||null,mime,String(media.filename||filename).slice(0,200),buffer.length,filename,now());}}}catch{store.audit('system','media_receive_failed',c.id);}}
    receiveStage='message';logSync('message_attended',{attendance:attendanceInfo().reason,queueMs:message._receivedAtMs?Date.now()-message._receivedAtMs:null});bot.message(c.id,'in',String(message.body||'').slice(0,12000)||(mediaId?'Arquivo recebido.':'Mensagem sem texto.'),{externalId,mediaId,engine:'whatsapp'});
    const preference=bot.preference?.(c,String(message.body||''));if(preference){if(eligible(customer)){const sentPreference=await send(c,preference,{automated:true});if(sentPreference?.sent)logSync('message_replied',{engine:'preferencia',latencyMs:message._receivedAtMs?Date.now()-message._receivedAtMs:null});}else logMessageDiscarded(attendanceInfo().reason,{stage:'preference'});return;}
    if(!eligible(customer)||c.human){logMessageDiscarded(c.human?'human-handoff':attendanceInfo().reason,{stage:'eligibility'});return;}if(message.hasMedia&&!message.body){const sentMedia=await send(c,mediaId?'Arquivo recebido e anexado ao atendimento. A equipe poderá avaliar.':'Não consegui salvar esse arquivo. Envie uma imagem, vídeo MP4 ou PDF de até 12 MB.',{automated:true});if(sentMedia?.sent)logSync('message_replied',{engine:'midia',latencyMs:message._receivedAtMs?Date.now()-message._receivedAtMs:null});return;}
    receiveStage='bot';let response;try{response=await bot.respond(c.id,String(message.body||''));if(response&&typeof response.text!=='string')throw new TypeError('A resposta do atendimento não contém texto.');}catch(e){response={text:isUserFacing(e)?e.message:reportInternalError(store,bot.memory,c,e,{stage:'whatsapp_respond',text:String(message.body||'')}),engine:'fluxo · erro'};}if(response?.text){receiveStage='send';const sentReply=await send(c,response.text,{automated:true,privacyNotice:response.engine==='privacidade'});if(sentReply?.sent)logSync('message_replied',{engine:String(response.engine||'fluxo').slice(0,40),latencyMs:message._receivedAtMs?Date.now()-message._receivedAtMs:null});else logMessageDiscarded('send-skipped',{stage:receiveStage,sendReason:sentReply?.reason||null});}else logMessageDiscarded('no-response',{stage:'bot'});
    }catch(e){e.motobotStage=receiveStage;throw e;}
  }
  // Status reads are cheap (no database work unless the silence deadline
  // just crossed and the state transitions once) and they apply the
  // deadline lazily, so panel polling stays truthful even if the timer
  // starved under load.
  function status(){
    evaluateSync();
    const criterion=syncCriterion(),attendance=attendanceInfo();
    return {...state,syncStats:{...state.syncStats},syncQuietMs:['syncing','awaiting_activation'].includes(state.status)&&lastSyncEventAt?Math.max(0,Date.now()-lastSyncEventAt):null,syncQuietTargetMs:criterion.requiredQuietMs,syncElapsedMs:syncCycleStartedAt&&['syncing','awaiting_activation'].includes(state.status)?Math.max(0,Date.now()-syncCycleStartedAt):null,syncMinRemainingMs:['syncing','awaiting_activation'].includes(state.status)?Math.max(0,criterion.requiredElapsedMs-criterion.elapsedMs):null,syncRequiredElapsedMs:criterion.requiredElapsedMs,syncQuietRemainingMs:['syncing','awaiting_activation'].includes(state.status)?Math.max(0,criterion.requiredQuietMs-criterion.quietMs):null,syncLoadingPercent,syncBursts:state.syncBursts,syncEvents:state.syncEvents,syncIrrelevantEvents,syncGuardRemainingMs:['syncing','awaiting_activation'].includes(state.status)?criterion.guardRemainingMs:0,syncResetReason:lastSyncReset?.reason||null,syncResetClass:lastSyncReset?.eventClass||null,syncPendingSeen:pendingSeen.size,attendanceActive:attendance.active,attendanceReason:attendance.reason,guardHeldMessages:guardHeld.length};
  }
  // Panel restart must never kill a live QR/attendance: only a dead or
  // errored connection is actually restarted. A live one coalesces.
  async function restart(){
    const foreign=foreignOwner();
    if(foreign){logSync('client_start_coalesced',{reason:'restart',currentStatus:foreign.status().status,duplicateRuntime:true});return foreign.status();}
    if(starting||['qr','authenticating','syncing','awaiting_activation','ready','paused'].includes(state.status)){
      logSync('client_start_coalesced',{reason:'restart',currentStatus:state.status,currentReason:state.startReason});
      return state;
    }
    await stop();
    return start('restart');
  }
  const api={status,start,stop,restart,send,resume,activate,eligible,reconcileNow};
  if(!ownerAlive(sessionOwners.get(sessionKey)?.api))sessionOwners.set(sessionKey,{api});
  return api;
}
