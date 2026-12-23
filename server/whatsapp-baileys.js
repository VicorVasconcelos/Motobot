import fs from 'node:fs';
import path from 'node:path';
import {EventEmitter} from 'node:events';

// Baileys transport adapter (migration 23/12/2026, authorized by Victor:
// nothing with a real client was running yet, everything was test).
//
// Why: whatsapp-web.js drives WhatsApp Web in one Chromium per tenant and
// mixes loaded history with new messages in the same 'message' event, with
// the loading time as timestamp. Production 22-23/12 proved the cost:
// consent blast on connect, replay escaping quarantine, initialize dying on
// cosmetic inject modules, 10-minute syncs, and a genuine message that
// never produced any event at all. Baileys speaks the multi-device protocol
// over a WebSocket, no browser: history arrives separately
// ('messaging-history.set' / upsert type 'append') and only live messages
// arrive as upsert type 'notify'. That separation is protocol-level, so
// anti-blast no longer depends on silence heuristics alone — the existing
// quarantine/manual-activation/dedupe in whatsapp.js stays on top as a
// second wall, unchanged.
//
// This adapter deliberately exposes the SAME client surface whatsapp.js
// already consumes from whatsapp-web.js (events qr/authenticated/ready/
// disconnected/auth_failure/message/message_create, info.wid/pushname,
// sendMessage, logout, destroy, getContactLidAndPhone, and messages shaped
// like whatsapp-web.js messages). The attendance engine (Lara: oficina,
// drogaria, confeitaria) does not change behaviour; only who delivers and
// sends messages changes. whatsapp-web.js remains available behind
// WHATSAPP_TRANSPORT=webjs until validation on Victor's number passes.
//
// Still unofficial: same ban risk as whatsapp-web.js. No consent gate is
// reintroduced; the first normal message is attended, like the simulator.
//
// Logs go through onLog (whatsapp.js logSync): counts/reasons/codes only,
// never message text, never a phone number or chat id, never the QR payload.

const MEDIA_KINDS={
  imageMessage:{type:'image',mime:'image/jpeg'},
  videoMessage:{type:'video',mime:'video/mp4'},
  audioMessage:{type:'audio',mime:'audio/ogg'},
  documentMessage:{type:'document',mime:'application/pdf'},
  stickerMessage:{type:'sticker',mime:'image/webp'},
  locationMessage:{type:'location'},
  liveLocationMessage:{type:'location'},
  contactMessage:{type:'contact_card'},
  contactsArrayMessage:{type:'multi_vcard'},
  orderMessage:{type:'order'},
  productMessage:{type:'product'},
  pollCreationMessage:{type:'poll_creation'},
  pollCreationMessageV2:{type:'poll_creation'},
  pollCreationMessageV3:{type:'poll_creation'}
};
const SYSTEM_KINDS={
  protocolMessage:'protocol',
  reactionMessage:'reaction',
  revokedMessage:'revoked',
  callLogMessage:'call_log',
  pollUpdateMessage:'poll_update',
  eventResponseMessage:'event_response',
  newsletterAdminInviteMessage:'newsletter_notification',
  keepInChatMessage:'protocol',
  pinInChatMessage:'protocol',
  encReactionMessage:'reaction',
  requestPhoneNumberMessage:'protocol',
  senderKeyDistributionMessage:'protocol'
};

// Baileys jids: <phone>@s.whatsapp.net, <lid>@lid, <id>@g.us,
// status@broadcast, <id>@newsletter. whatsapp.js and the persisted
// baseline/seen/conversation identity speak whatsapp-web.js ids:
// <phone>@c.us, <lid>@lid, <id>@g.us, status@broadcast. Normalize at the
// border so nothing downstream changes and old baselines still match.
export function baileysJidToChatId(jid){
  if(typeof jid!=='string'||!jid)return null;
  const [userPart,server]=jid.split('@');
  const user=(userPart||'').split(':')[0];
  if(!user||!server)return null;
  if(server==='s.whatsapp.net')return user+'@c.us';
  return user+'@'+server;
}
export function chatIdToBaileysJid(chatId){
  if(typeof chatId!=='string'||!chatId)return null;
  if(chatId.endsWith('@c.us'))return chatId.slice(0,-5)+'@s.whatsapp.net';
  return chatId;
}
const digitsOnly=value=>String(value||'').replace(/\D/g,'');
const phoneFromJid=jid=>{
  const chatId=baileysJidToChatId(jid);
  if(!chatId?.endsWith('@c.us'))return null;
  const phone=digitsOnly(chatId.split('@')[0]);
  return /^\d{10,15}$/.test(phone)?phone:null;
};

function unwrapMessage(message){
  let current=message||{};
  // Wrappers that carry the real content one level down.
  for(let depth=0;depth<4;depth++){
    const inner=current.ephemeralMessage?.message
      ||current.viewOnceMessage?.message
      ||current.viewOnceMessageV2?.message
      ||current.viewOnceMessageV2Extension?.message
      ||current.documentWithCaptionMessage?.message
      ||current.editedMessage?.message;
    if(!inner)break;
    current=inner;
  }
  return current;
}

export function baileysMessageBody(content){
  if(!content||typeof content!=='object')return '';
  if(typeof content.conversation==='string')return content.conversation;
  if(typeof content.extendedTextMessage?.text==='string')return content.extendedTextMessage.text;
  for(const kind of Object.keys(MEDIA_KINDS)){
    const caption=content[kind]?.caption;
    if(typeof caption==='string'&&caption)return caption;
  }
  const buttonText=content.buttonsResponseMessage?.selectedDisplayText
    ||content.listResponseMessage?.title
    ||content.templateButtonReplyMessage?.selectedDisplayText;
  return typeof buttonText==='string'?buttonText:'';
}

export function baileysMessageType(content){
  if(!content||typeof content!=='object')return 'unknown';
  for(const [kind,type] of Object.entries(SYSTEM_KINDS))if(content[kind])return type;
  if(content.buttonsResponseMessage)return 'buttons_response';
  if(content.listResponseMessage)return 'list_response';
  if(content.templateButtonReplyMessage)return 'template_button_reply';
  for(const [kind,info] of Object.entries(MEDIA_KINDS)){
    if(content[kind])return kind==='audioMessage'&&content[kind]?.ptt?'ptt':info.type;
  }
  if(typeof content.conversation==='string'||typeof content.extendedTextMessage?.text==='string')return 'chat';
  return 'unknown';
}

const hasMediaKind=content=>Object.keys(MEDIA_KINDS).some(kind=>!!content?.[kind]);

// Silent logger for Baileys itself: its default logger prints connection
// details (and can include jids). MotoBot logs its own named lines instead.
const silentLogger={
  level:'silent',
  child(){return silentLogger;},
  trace(){},debug(){},info(){},warn(){},error(){},fatal(){}
};

export function createBaileysClient({
  authDir,
  onLog=()=>{},
  socketFactory=null,
  authStateFactory=null,
  downloadMedia=null,
  reconnectDelaysMs=[1000,3000,8000,20000,45000],
  watchdogMs=300000,
  appendLogEvery=200
}={}){
  if(!authDir)throw Error('authDir é obrigatório para o transporte Baileys.');
  const client=new EventEmitter();
  client.transport='baileys';
  client.info=null;
  let sock=null,destroyed=false,connecting=false,reconnectTimer=null,reconnectAttempt=0;
  let lastEventAt=Date.now(),watchdogTimer=null,appendIgnored=0,notifyCount=0;
  // lid -> phone learned from message keys (remoteJidAlt), history contacts
  // and contacts events. The attendance engine keys customers by phone; a
  // genuine @lid message must never die as phone-unresolved when the
  // protocol already told us the mapping.
  const lidToPhone=new Map();
  // Bounded recent-message cache per chat so the engine's reconciliation
  // watchdog (getChats/fetchMessages, built for whatsapp-web.js) also works
  // on this transport: a genuine message that arrived as 'append' after
  // activation can be rescued by timestamp+identity judgement there, while
  // history is still never emitted or attended from here.
  const recentByChat=new Map(),unreadByChat=new Map();
  const cacheRecent=message=>{
    if(!message)return;
    const list=recentByChat.get(message.from)||[];
    if(!list.some(entry=>entry.id.id===message.id.id))list.push(message);
    while(list.length>20)list.shift();
    recentByChat.set(message.from,list);
  };
  const rememberLid=(lidJid,pnJid)=>{
    const lid=baileysJidToChatId(lidJid),phone=phoneFromJid(pnJid);
    if(lid?.endsWith('@lid')&&phone)lidToPhone.set(lid.split('@')[0],phone);
  };
  const noteEvent=()=>{lastEventAt=Date.now();};

  function normalizeMessage(raw){
    const key=raw?.key||{};
    const from=baileysJidToChatId(key.remoteJid);
    if(!from||!key.id)return null;
    rememberLid(key.remoteJid,key.remoteJidAlt);
    rememberLid(key.participant,key.participantAlt);
    const content=unwrapMessage(raw.message);
    const type=baileysMessageType(content);
    const fromMe=!!key.fromMe;
    const phone=phoneFromJid(key.remoteJid)||phoneFromJid(key.remoteJidAlt)
      ||(from.endsWith('@lid')?lidToPhone.get(from.split('@')[0])||null:null);
    const pushname=String(raw.pushName||'').trim().slice(0,200);
    const message={
      id:{id:String(key.id),fromMe,_serialized:`${fromMe?'true':'false'}_${from}_${key.id}`},
      from,
      fromMe,
      body:baileysMessageBody(content),
      type,
      hasMedia:hasMediaKind(content),
      isStatus:from==='status@broadcast',
      broadcast:from.endsWith('@broadcast'),
      timestamp:Number(raw.messageTimestamp)||Math.floor(Date.now()/1000),
      pushname,
      _baileys:raw,
      getContact:async()=>({
        id:phone?{server:'c.us',user:phone}:{server:from.split('@')[1],user:from.split('@')[0]},
        number:phone||undefined,
        pushname:pushname||undefined,
        name:pushname||undefined
      }),
      downloadMedia:async()=>{
        const download=downloadMedia||(await import('@whiskeysockets/baileys')).downloadMediaMessage;
        const buffer=await download(raw,'buffer',{});
        if(!buffer?.length)return null;
        const kind=Object.keys(MEDIA_KINDS).find(name=>content[name]);
        const node=kind?content[kind]:{};
        return {
          mimetype:node.mimetype||MEDIA_KINDS[kind]?.mime||'application/octet-stream',
          data:Buffer.from(buffer).toString('base64'),
          filename:node.fileName||undefined
        };
      }
    };
    return message;
  }
  client._normalizeMessage=normalizeMessage;

  function clearReconnect(){if(reconnectTimer){clearTimeout(reconnectTimer);reconnectTimer=null;}}
  function scheduleReconnect(reason){
    if(destroyed||reconnectTimer)return;
    const delay=reconnectDelaysMs[Math.min(reconnectAttempt,reconnectDelaysMs.length-1)];
    reconnectAttempt++;
    onLog('baileys_reconnect_scheduled',{reason,attempt:reconnectAttempt,delayMs:delay});
    reconnectTimer=setTimeout(()=>{reconnectTimer=null;connect().catch(error=>scheduleReconnect('connect-failed:'+String(error?.name||'Error').slice(0,30)));},delay);
    if(typeof reconnectTimer.unref==='function')reconnectTimer.unref();
  }
  function startWatchdog(){
    if(watchdogTimer||!(watchdogMs>0))return;
    watchdogTimer=setInterval(()=>{
      // Connected but no protocol event for a long stretch: name it, so a
      // dead socket is distinguishable from a quiet account in docker logs.
      // Baileys keep-alive normally produces traffic; silence here is a
      // symptom worth one line, never a reason to drop attendance alone.
      if(sock&&!destroyed&&Date.now()-lastEventAt>=watchdogMs){
        onLog('baileys_watchdog_silent',{silentMs:Date.now()-lastEventAt,notifyCount});
        lastEventAt=Date.now();
      }
    },Math.min(watchdogMs,60000));
    if(typeof watchdogTimer.unref==='function')watchdogTimer.unref();
  }

  async function connect(){
    if(destroyed||connecting)return;
    connecting=true;
    try{
      fs.mkdirSync(authDir,{recursive:true,mode:0o700});
      const loadAuth=authStateFactory||(async dir=>(await import('@whiskeysockets/baileys')).useMultiFileAuthState(dir));
      const {state,saveCreds}=await loadAuth(authDir);
      const makeSocket=socketFactory||(async options=>(await import('@whiskeysockets/baileys')).makeWASocket(options));
      const next=await makeSocket({
        auth:state,
        logger:silentLogger,
        // Device label shown in the phone's linked-devices list.
        browser:['MotoBot KodeX','Chrome','1.0.0'],
        // Minimum history: never ask the phone for the full archive. The
        // recent history chunk still arrives separately and is only counted
        // (plus lid/phone contact mapping); it is never attended.
        syncFullHistory:false,
        markOnlineOnConnect:false,
        generateHighQualityLinkPreview:false,
        emitOwnEvents:true
      });
      if(destroyed){try{next.end?.(undefined);}catch{}return;}
      sock=next;
      wireSocket(next,saveCreds);
      startWatchdog();
    }finally{connecting=false;}
  }

  function wireSocket(current,saveCreds){
    const isCurrent=()=>sock===current&&!destroyed;
    current.ev.on('creds.update',()=>{noteEvent();Promise.resolve(saveCreds?.()).catch(()=>onLog('baileys_creds_save_failed',{}));});
    current.ev.on('connection.update',update=>{
      if(!isCurrent())return;
      noteEvent();
      const {connection,qr,lastDisconnect}=update||{};
      if(qr){
        onLog('baileys_qr',{});
        client.emit('qr',qr);
      }
      if(connection==='connecting')client.emit('change_state','connecting');
      if(connection==='open'){
        reconnectAttempt=0;
        const user=current.user||{};
        const number=phoneFromJid(user.id);
        client.info={wid:{user:number||digitsOnly(String(user.id||'').split('@')[0].split(':')[0])||null},pushname:user.name||null};
        onLog('baileys_connected',{hasNumber:!!number});
        client.emit('authenticated');
        client.emit('ready');
      }
      if(connection==='close'){
        const statusCode=lastDisconnect?.error?.output?.statusCode
          ??lastDisconnect?.error?.statusCode
          ??null;
        onLog('baileys_connection_closed',{statusCode});
        sock=null;
        if(statusCode===401||statusCode===500){
          // Logged out / bad session: the saved credentials are dead.
          // Wipe them so the whatsapp.js auth_failure path restarts into a
          // fresh QR instead of looping on a dead session forever.
          try{fs.rmSync(authDir,{recursive:true,force:true});}catch{}
          client.emit('auth_failure',statusCode===401?'logged-out':'bad-session');
          return;
        }
        if(statusCode===403||statusCode===440){
          // Forbidden or replaced by another linked device: reconnecting in
          // a loop would fight the other session. Surface as disconnected;
          // a person reconnects from the panel.
          client.emit('disconnected',statusCode===403?'forbidden':'connection-replaced');
          return;
        }
        // Transient (408/428/503/515 restart-required, network): reconnect
        // inside the adapter with backoff. whatsapp.js never sees a fake
        // disconnect, and 'ready' re-emits on open, re-entering quarantine
        // exactly like a WhatsApp Web reload did.
        scheduleReconnect('close-'+(statusCode??'unknown'));
      }
    });
    current.ev.on('messaging-history.set',history=>{
      if(!isCurrent())return;
      noteEvent();
      for(const contact of history?.contacts||[]){
        rememberLid(contact?.lid,contact?.phoneNumber||contact?.id);
        rememberLid(contact?.id,contact?.phoneNumber);
      }
      // History is evidence, never attendance: counted, never emitted as a
      // message. This is the protocol-level anti-blast wall.
      onLog('baileys_history_sync',{
        chats:history?.chats?.length||0,
        contacts:history?.contacts?.length||0,
        messages:history?.messages?.length||0,
        progress:typeof history?.progress==='number'?Math.round(history.progress):null,
        isLatest:!!history?.isLatest
      });
      if(typeof history?.progress==='number')client.emit('loading_screen',Math.round(history.progress));
    });
    const noteContacts=contacts=>{
      if(!isCurrent())return;
      noteEvent();
      for(const contact of contacts||[]){
        rememberLid(contact?.lid,contact?.phoneNumber||contact?.id);
        rememberLid(contact?.id,contact?.phoneNumber);
      }
    };
    const noteChats=chats=>{
      if(!isCurrent())return;
      noteEvent();
      for(const chat of chats||[]){
        const chatId=baileysJidToChatId(chat?.id);
        if(chatId&&typeof chat?.unreadCount==='number')unreadByChat.set(chatId,chat.unreadCount);
      }
    };
    current.ev.on('chats.upsert',noteChats);
    current.ev.on('chats.update',noteChats);
    current.ev.on('contacts.upsert',noteContacts);
    current.ev.on('contacts.update',noteContacts);
    current.ev.on('messages.upsert',upsert=>{
      if(!isCurrent())return;
      noteEvent();
      const messages=upsert?.messages||[];
      if(upsert?.type!=='notify'){
        // 'append' is history/offline catch-up delivered as upsert. It is
        // never attended, whatever it contains. Aggregated log only. The
        // normalized copy is cached (bounded) solely so reconciliation can
        // rescue a post-activation genuine message by identity/timestamp.
        for(const raw of messages)cacheRecent(normalizeMessage(raw));
        appendIgnored+=messages.length;
        if(appendIgnored>=appendLogEvery){
          onLog('baileys_history_upsert_ignored',{ignored:appendIgnored,upsertType:String(upsert?.type||'unknown').slice(0,20)});
          appendIgnored=0;
        }
        return;
      }
      for(const raw of messages){
        const message=normalizeMessage(raw);
        if(!message){
          onLog('baileys_message_unresolved',{});
          continue;
        }
        notifyCount++;
        cacheRecent(message);
        // Same dual emission whatsapp-web.js had; whatsapp.js dedupes the
        // pair by core id and names every discard (own/group/broadcast).
        client.emit('message_create',message);
        if(!message.fromMe)client.emit('message',message);
      }
    });
  }

  client.initialize=async()=>{
    destroyed=false;
    await connect();
  };
  client.sendMessage=async(chatId,text)=>{
    if(!sock)throw Error('WhatsApp não conectado (transporte Baileys).');
    const jid=chatIdToBaileysJid(chatId);
    const sent=await sock.sendMessage(jid,{text:String(text)});
    const id=sent?.key?.id?String(sent.key.id):null;
    return id?{id:{id,fromMe:true,_serialized:`true_${chatId}_${id}`}}:null;
  };
  client.getContactLidAndPhone=async lids=>{
    const result=[];
    for(const lid of lids||[]){
      const user=String(lid).split('@')[0];
      let phone=lidToPhone.get(user)||null;
      if(!phone&&sock?.signalRepository?.lidMapping?.getPNForLID){
        try{
          const pn=await sock.signalRepository.lidMapping.getPNForLID(user+'@lid');
          phone=phoneFromJid(pn);
          if(phone)lidToPhone.set(user,phone);
        }catch{/* mapping is best-effort; lid identity still dedupes */}
      }
      if(phone)result.push({lid,pn:phone+'@c.us'});
    }
    return result;
  };
  client.getChats=async()=>{
    const ids=new Set([...unreadByChat.keys(),...recentByChat.keys()]);
    return [...ids].map(chatId=>({
      id:{_serialized:chatId},
      isGroup:chatId.endsWith('@g.us'),
      unreadCount:unreadByChat.get(chatId)||0,
      fetchMessages:async({limit=5}={})=>(recentByChat.get(chatId)||[]).slice(-limit)
    }));
  };
  client.logout=async()=>{
    clearReconnect();
    const current=sock;sock=null;
    if(current){try{await current.logout();}catch{try{current.end?.(undefined);}catch{}}}
    try{fs.rmSync(authDir,{recursive:true,force:true});}catch{}
  };
  client.destroy=async()=>{
    destroyed=true;
    clearReconnect();
    if(watchdogTimer){clearInterval(watchdogTimer);watchdogTimer=null;}
    const current=sock;sock=null;
    if(current){
      try{current.ev?.removeAllListeners?.();}catch{}
      try{current.end?.(undefined);}catch{}
      try{current.ws?.close?.();}catch{}
    }
  };
  client._authDir=authDir;
  client._lidToPhone=lidToPhone;
  return client;
}

export function baileysAuthDir(storeDir){
  return path.join(storeDir,'whatsapp','baileys-auth');
}
