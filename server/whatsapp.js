import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import QRCode from 'qrcode';
import {id,now} from './db.js';
import {clearStaleBrowserLocks} from './profile-lock.js';
import {isUserFacing,reportInternalError} from './errors.js';
const require=createRequire(import.meta.url);
export function messageKey(message){const value=message.id;if(typeof value==='string'&&value)return value;if(typeof value?._serialized==='string'&&value._serialized)return value._serialized;if(typeof value?.id==='string'&&value.id&&typeof message.from==='string'&&message.from)return 'wa:'+message.from+':'+value.id;return null;}
export async function customerPhone(client,message,contact){let value=contact.id?.server==='c.us'?contact.id.user:contact.number;if(message.from?.endsWith('@lid')){try{const mapping=await client.getContactLidAndPhone([message.from]);if(mapping?.[0]?.pn)value=mapping[0].pn.split('@')[0];else if(contact.id?.server!=='c.us')return null;}catch{if(contact.id?.server!=='c.us')return null;}}else value=value||message.from?.split('@')[0];const result=String(value||'').replace(/\D/g,'');return /^\d{10,15}$/.test(result)?result:null;}

// Connecting must never blast existing conversations.
//
// Confirmed in production (22/12/2026): while WhatsApp Web loads the chats
// after (re)connecting, whatsapp-web.js delivers old messages as fresh
// 'message' events, slowly and spaced out, and those events carry the
// LOADING time as their timestamp, not the original time. So neither a
// timestamp guard nor a "burst" heuristic can tell history from a genuine
// new message. The protection is identity, not timing:
//
//  1. Baseline per conversation. On 'ready' the bot enters a sync
//     quarantine (status 'syncing', answers nothing) and snapshots the
//     existing chats: every chat id and the ids of its known messages
//     (last message, plus recent history of chats with unread messages)
//     are persisted as seen. Events arriving during the quarantine are
//     classified against that baseline: a message from a chat that already
//     existed is history, recorded as seen and never answered; only a
//     message from a chat that did not exist at connect time is held as a
//     genuine candidate and answered once the quarantine ends. After
//     activation, any already-seen message id is ignored forever, and a
//     genuinely new id advances the baseline, so reconnects and duplicate
//     deliveries never reprocess anything.
//  2. Quarantine. It ends after a quiet period with no sync events
//     (syncQuietMs, default 20s — loading keeps resetting it), with a hard
//     cap (syncMaxMs, default 10min) so the bot never stays paused
//     forever. Every connection path (QR, saved session, container
//     restart) goes through it; there is no way to skip it.
//  3. Circuit breaker. If, shortly after activation, the bot would answer
//     more than breakerLimit distinct conversations inside breakerWindowMs
//     (default: 8 distinct chats in 60s, armed for 15min after activation),
//     it pauses itself (status 'paused'), audits it and waits for a person
//     to check and reactivate from the panel. A normal shop does not get
//     nine brand-new conversations in the first minute after connecting;
//     a history replay tries to answer dozens.
export function createWhatsApp(store,core,bot,{clientFactory,syncQuietMs=20000,syncMaxMs=600000,breakerLimit=8,breakerWindowMs=60000,breakerArmMs=900000,snapshotHistoryLimit=50}={}){
  let client=null,starting=false,stopping=false,epoch=0;
  let state={status:'disconnected',qr:null,number:null,name:null,error:null,syncingSince:null,activatedAt:null,pausedReason:null,baselineChats:0,syncHeldExisting:0,heldMessages:0,updatedAt:now()};
  const queue=new Map();
  let syncTimer=null,syncDeadline=0,syncEvents=[],snapshotPromise=null,snapshotSettled=true,snapshotOk=false;
  let snapshotChats=new Set(),preexistingBaseline=new Set();
  let pausedHeld=[],pausedIds=new Set(),replyWindow=[],activatedAtMs=0;
  const errorInfo=e=>JSON.stringify({stage:e?.motobotStage||'receive',name:e?.name||'Error',code:e?.code,at:e?.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600);
  function update(value){state={...state,...value,updatedAt:now()};}
  function withinReplyScope(phone,settings){return settings.replyScope==='all'||(settings.replyScope==='test'&&!!settings.testPhone&&phone===settings.testPhone);}
  function eligible(customer){const s=store.settings();return !!(!customer.is_demo&&s.autoReply&&withinReplyScope(customer.phone,s));}

  // ---- persisted baseline / seen-message identity ----
  const isSeen=key=>!!(store.one('SELECT message_id FROM whatsapp_seen_messages WHERE message_id=?',key)||store.one('SELECT id FROM messages WHERE external_id=?',key));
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

  async function snapshot(current,currentClient){
    snapshotOk=false;snapshotChats=new Set();
    preexistingBaseline=new Set(store.all('SELECT chat_id FROM whatsapp_chat_baseline').map(row=>row.chat_id));
    try{
      if(typeof currentClient.getChats!=='function')throw Error('getChats indisponível');
      const chats=await currentClient.getChats();
      let seenCount=0;
      for(const chat of chats||[]){
        if(current!==epoch)return;
        const chatId=chat.id?._serialized||(typeof chat.id==='string'?chat.id:null);
        if(!chatId||chat.isGroup||chatId.endsWith('@g.us')||chatId.includes('broadcast'))continue;
        snapshotChats.add(chatId);
        recordBaseline(chatId,chat.lastMessage?messageKey(chat.lastMessage):null);
        if(chat.lastMessage){const key=messageKey(chat.lastMessage);if(key){recordSeen(key,chatId,'history');seenCount++;}}
        // Chats with unread messages are the ones a replay answers first:
        // enumerate their recent history ids too, so a slow, spaced-out
        // loading after activation still hits known ids, never a reply.
        if(chat.unreadCount>0&&typeof chat.fetchMessages==='function'){
          try{
            const history=await chat.fetchMessages({limit:snapshotHistoryLimit});
            for(const old of history||[]){const key=messageKey(old);if(key){recordSeen(key,chatId,'history');seenCount++;}}
          }catch{store.audit('system','whatsapp_sync_history_failed',chatId);}
        }
      }
      if(current!==epoch)return;
      snapshotOk=true;
      update({baselineChats:snapshotChats.size});
      store.audit('system','whatsapp_sync_baseline',JSON.stringify({chats:snapshotChats.size,seen:seenCount}));
    }catch(e){
      if(current!==epoch)return;
      // Without a baseline snapshot nothing received during the quarantine
      // can be told apart from history, so all of it is treated as history
      // (recorded, never answered). Safety over speed, every time.
      snapshotOk=false;
      store.audit('system','whatsapp_sync_snapshot_failed',String(e?.name||'Error'));
    }
  }

  function scheduleSync(){
    if(syncTimer)clearTimeout(syncTimer);
    const wait=Math.max(0,Math.min(syncQuietMs,syncDeadline-Date.now()));
    syncTimer=setTimeout(()=>{activate().catch(e=>store.audit('system','whatsapp_sync_activate_failed',errorInfo(e)));},wait);
    if(typeof syncTimer.unref==='function')syncTimer.unref();
  }
  async function activate(){
    if(state.status!=='syncing')return;
    if(!snapshotSettled&&Date.now()<syncDeadline){scheduleSync();return;}
    if(Date.now()>=syncDeadline)store.audit('system','whatsapp_sync_max_reached',JSON.stringify({held:syncEvents.length}));
    const held=syncEvents;syncEvents=[];
    const candidates=[];let history=0,heldExisting=0;
    for(const message of held){
      const key=messageKey(message);
      if(!key||isSeen(key))continue;
      const chat=message.from;
      if(snapshotOk&&!snapshotChats.has(chat)&&!preexistingBaseline.has(chat)){candidates.push(message);continue;}
      // A message from a conversation that already existed at connect
      // time, received while syncing, cannot be told apart from loaded
      // history: it is recorded as seen and never answered automatically.
      // The team still sees it in WhatsApp itself, and the count is shown
      // on the WhatsApp screen after activation.
      recordSeen(key,chat,'history');history++;
      if(snapshotChats.has(chat)||preexistingBaseline.has(chat))heldExisting++;
    }
    activatedAtMs=Date.now();replyWindow=[];
    update({status:'ready',syncingSince:null,activatedAt:now(),pausedReason:null,syncHeldExisting:heldExisting,heldMessages:0});
    store.audit('system','whatsapp_sync_activated',JSON.stringify({candidates:candidates.length,history,heldExisting,snapshotOk}));
    if(heldExisting)store.audit('system','whatsapp_sync_held_existing',JSON.stringify({messages:heldExisting}));
    for(const message of candidates)intake(message);
  }

  // ---- circuit breaker ----
  function breakerTrips(chat){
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
    store.audit('system','whatsapp_circuit_breaker',JSON.stringify({limit:breakerLimit,windowMs:breakerWindowMs}));
  }
  function holdPaused(message){
    const key=messageKey(message);
    if(!key||pausedIds.has(key)||isSeen(key))return;
    if(pausedHeld.length>=200){store.audit('system','whatsapp_paused_overflow',message.from);return;}
    pausedHeld.push(message);pausedIds.add(key);
    update({heldMessages:pausedHeld.length});
  }
  function resume(){
    if(state.status!=='paused'||!client)return state;
    activatedAtMs=Date.now();replyWindow=[];
    const held=pausedHeld;pausedHeld=[];pausedIds=new Set();
    update({status:'ready',pausedReason:null,activatedAt:now(),heldMessages:0});
    store.audit('system','whatsapp_resumed',JSON.stringify({held:held.length}));
    for(const message of held)intake(message);
    return state;
  }

  function enqueue(message){
    const previous=queue.get(message.from)||Promise.resolve();
    const task=previous.then(()=>receive(message)).catch(e=>store.audit('system','whatsapp_receive_failed',errorInfo(e))).finally(()=>{if(queue.get(message.from)===task)queue.delete(message.from);});
    queue.set(message.from,task);
  }
  // A genuinely new message: identity checked, breaker checked, marked as
  // processed before the async work so a duplicate delivery (sync + real
  // time, or a reconnect replay) can never answer twice.
  function intake(message){
    const key=messageKey(message);
    if(!key){store.audit('system','whatsapp_message_id_unresolved',JSON.stringify({type:typeof message.id,keys:message.id&&typeof message.id==='object'?Object.keys(message.id).slice(0,12):[]}));return;}
    if(isSeen(key))return;
    if(state.status==='paused'){holdPaused(message);return;}
    if(breakerTrips(message.from)){
      pauseBot('A Lara foi pausada automaticamente: muitas conversas diferentes logo após conectar, o que pode ser carregamento de conversas antigas. Confira as conversas e reative o atendimento.');
      holdPaused(message);
      return;
    }
    recordSeen(key,message.from,'processed');
    enqueue(message);
  }
  function onMessage(message){
    if(message.fromMe||message.id?.fromMe===true||(typeof message.id==='string'&&message.id.startsWith('true_'))||message.from?.endsWith('@g.us')||message.from?.includes('broadcast'))return;
    const key=messageKey(message);
    if(!key){store.audit('system','whatsapp_message_id_unresolved',JSON.stringify({type:typeof message.id,keys:message.id&&typeof message.id==='object'?Object.keys(message.id).slice(0,12):[]}));return;}
    if(isSeen(key)||pausedIds.has(key))return;
    if(state.status==='syncing'){
      if(syncEvents.some(held=>messageKey(held)===key))return;
      syncEvents.push(message);
      scheduleSync();
      return;
    }
    if(state.status==='paused'){holdPaused(message);return;}
    if(state.status!=='ready')return;
    intake(message);
  }

  // Demo customers live only in the simulator: nothing of theirs ever goes through the real WhatsApp, in either direction.
  async function start(){if(process.env.ENABLE_WHATSAPP==='false'){update({error:'WhatsApp desativado pela variável ENABLE_WHATSAPP.'});return state;}if(starting||['ready','syncing','paused','qr'].includes(state.status))return state;starting=true;stopping=false;const current=++epoch;update({status:'starting',qr:null,error:null});
    try{clearStaleBrowserLocks(path.join(store.dir,'whatsapp','session-oficina'));const factory=clientFactory||((options)=>{const {Client}=require('whatsapp-web.js');return new Client(options);});const {LocalAuth}=require('whatsapp-web.js');
      client=factory({authStrategy:new LocalAuth({clientId:'oficina',dataPath:path.join(store.dir,'whatsapp')}),puppeteer:{headless:true,executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--no-first-run','--disable-gpu']},authTimeoutMs:120000,qrMaxRetries:0,deviceName:'MotoBot Oficina',browserName:'Chrome',webVersionCache:{type:'local',path:path.join(store.dir,'wa-cache')}});
      client.on('qr',async qr=>{if(current!==epoch)return;update({status:'qr',qr:await QRCode.toDataURL(qr,{width:320,margin:3,errorCorrectionLevel:'M'}),error:null});});
      client.on('authenticated',()=>{if(current===epoch)update({status:'authenticating',qr:null});});
      client.on('ready',()=>{
        if(current!==epoch)return;
        // Every connection path lands here and every one goes through the
        // sync quarantine: baseline first, attendance only after it ends.
        pruneSeen();
        syncEvents=[];pausedHeld=[];pausedIds=new Set();replyWindow=[];
        syncDeadline=Date.now()+syncMaxMs;snapshotSettled=false;
        update({status:'syncing',qr:null,number:client.info?.wid?.user||null,name:client.info?.pushname||null,error:null,syncingSince:now(),activatedAt:null,pausedReason:null,syncHeldExisting:0,heldMessages:0});
        starting=false;
        snapshotPromise=snapshot(current,client).finally(()=>{snapshotSettled=true;if(current===epoch&&state.status==='syncing')scheduleSync();});
        scheduleSync();
      });
      client.on('auth_failure',()=>{if(current===epoch){update({status:'error',qr:null,error:'Falha de autenticação. Gere outro QR code e tente novamente.'});starting=false;}});
      client.on('disconnected',()=>{if(current===epoch){if(syncTimer){clearTimeout(syncTimer);syncTimer=null;}syncEvents=[];update({status:'disconnected',qr:null,number:null,syncingSince:null,pausedReason:null});starting=false;if(!stopping){const old=client;client=null;old?.destroy().catch(()=>{});}}});
      client.on('message',onMessage);
      client.initialize().catch(async e=>{if(current===epoch){update({status:'error',qr:null,error:'Não foi possível iniciar o WhatsApp. Verifique a conexão e tente reconectar.'});starting=false;store.audit('system','whatsapp_start_failed',String(e.name||'Error'));try{await client?.destroy();}catch{}}});return state;
    }catch(e){starting=false;update({status:'error',qr:null,error:'Não foi possível iniciar o navegador do WhatsApp. Verifique o Chromium no servidor.'});store.audit('system','whatsapp_init_failed',e.name||'Error');return state;}
  }
  // stop(true) is the panel's "Desconectar WhatsApp": it unlinks this device
  // (logout) and erases the saved session, so the bot stays disconnected
  // across restarts until someone reads a new QR code. Conversations,
  // customers and orders are untouched; the phone's own WhatsApp keeps
  // working, only this connected device is removed. stop() without logout
  // is internal (plan/block/restart) and keeps the saved session. The
  // persisted baseline survives both, on purpose.
  async function stop(logout=false){stopping=true;epoch++;const old=client;client=null;starting=false;syncEvents=[];pausedHeld=[];pausedIds=new Set();if(syncTimer){clearTimeout(syncTimer);syncTimer=null;}if(old){if(logout)await old.logout().catch(()=>{});await old.destroy().catch(()=>{});}if(logout){try{fs.rmSync(path.join(store.dir,'whatsapp','session-oficina'),{recursive:true,force:true});}catch{}}update({status:'disconnected',qr:null,number:null,name:null,error:null,syncingSince:null,pausedReason:null,heldMessages:0});return state;}
  async function send(conversation,text,{automated=false,key,privacyNotice=false}={}){
    const customer=core.required('customers',conversation.customer_id);
    if(conversation.channel==='demo'||customer.is_demo){bot.message(conversation.id,'out',text,{engine:'demonstração'});return {demo:true};}
    if(automated){
      if(!eligible(customer))return {skipped:true};
      // Automated sends only happen with the attendance active: during the
      // sync quarantine or a circuit-breaker pause they wait, never blast.
      if(state.status!=='ready'||!client)return {skipped:true,reason:state.status};
      const chat=conversation.external_id||customer.phone+'@c.us';
      if(breakerTrips(chat)){pauseBot('A Lara foi pausada automaticamente: muitos envios para conversas diferentes logo após conectar. Confira as conversas e reative o atendimento.');return {skipped:true,reason:'paused'};}
    }else if(!client||!['syncing','ready','paused'].includes(state.status))throw Error('Conecte o WhatsApp antes de enviar.');
    if(typeof text!=='string'||!text.trim()||text.length>10000)throw Error('Mensagem inválida.');
    const sent=await client.sendMessage(conversation.external_id||customer.phone+'@c.us',text,{sendSeen:false});
    const sentKey=messageKey(sent||{});
    if(sentKey)recordSeen(sentKey,conversation.external_id||customer.phone+'@c.us','outbound');
    bot.message(conversation.id,'out',text,{externalId:sentKey,status:sent?'sent':'submitted',engine:privacyNotice?'privacidade':automated?'MotoBot':'equipe'});
    return {sent:true,confirmed:!!sent};
  }
  async function receive(message){let receiveStage='dedupe';try{const externalId=messageKey(message);if(!externalId){store.audit('system','whatsapp_message_id_unresolved',JSON.stringify({type:typeof message.id,keys:message.id&&typeof message.id==='object'?Object.keys(message.id).slice(0,12):[]}));return;}if(store.one('SELECT id FROM messages WHERE external_id=?',externalId))return;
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
  return {status:()=>({...state}),start,stop,send,resume,eligible};
}
