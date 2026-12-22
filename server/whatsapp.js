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
export function createWhatsApp(store,core,bot,{clientFactory,syncQuietMs=800,syncMaxMs=10000}={}){
  let client=null,starting=false,stopping=false,startedAt=0,epoch=0;
  let state={status:'disconnected',qr:null,number:null,name:null,error:null,updatedAt:now()};
  const queue=new Map(),seen=new Map();
  // Connecting must never blast existing conversations. When WhatsApp Web
  // (re)connects, whatsapp-web.js replays unread/history messages as fresh
  // 'message' events (isNewMsg), all in one burst right after 'ready'. Two
  // guards, together:
  //  1. a message created before this connection (its own timestamp) is
  //     history, never answered — only messages sent after 'ready' count;
  //  2. events arriving in the first moments after 'ready' are held until
  //     the burst goes quiet; a burst spanning many chats is a sync replay
  //     and is dropped whole, while one or two genuine new messages are
  //     then answered normally (a short delay, never silence).
  const SYNC_BURST_CHATS=3,CLOCK_TOLERANCE_MS=2000;
  let syncHeld=[],syncTimer=null,syncDeadline=0;
  const DELIVERY_TTL_MS=10*60000;
  function firstDelivery(key){const at=Date.now();if(seen.size>2000)for(const [known,when] of seen)if(at-when>DELIVERY_TTL_MS)seen.delete(known);if(seen.has(key)&&at-seen.get(key)<DELIVERY_TTL_MS)return false;seen.set(key,at);return true;}
  const errorInfo=e=>JSON.stringify({stage:e?.motobotStage||'receive',name:e?.name||'Error',code:e?.code,at:e?.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600);
  function update(value){state={...state,...value,updatedAt:now()};}
  function withinReplyScope(phone,settings){return settings.replyScope==='all'||(settings.replyScope==='test'&&!!settings.testPhone&&phone===settings.testPhone);}
  function eligible(customer){const s=store.settings();return !!(!customer.is_demo&&s.autoReply&&withinReplyScope(customer.phone,s));}
  function enqueue(message){
    const previous=queue.get(message.from)||Promise.resolve();
    const task=previous.then(()=>receive(message)).catch(e=>store.audit('system','whatsapp_receive_failed',errorInfo(e))).finally(()=>{if(queue.get(message.from)===task)queue.delete(message.from);});
    queue.set(message.from,task);
  }
  function flushSync(){
    if(syncTimer){clearTimeout(syncTimer);syncTimer=null;}
    const held=syncHeld;syncHeld=[];
    if(!held.length||state.status!=='ready')return;
    const chats=new Set(held.map(message=>message.from));
    if(chats.size>SYNC_BURST_CHATS){store.audit('system','whatsapp_sync_replay_dropped',JSON.stringify({messages:held.length,chats:chats.size}));return;}
    for(const message of held)enqueue(message);
  }
  function holdForSync(message){
    syncHeld.push(message);
    if(syncTimer)clearTimeout(syncTimer);
    const wait=Math.max(0,Math.min(syncQuietMs,syncDeadline-Date.now()));
    syncTimer=setTimeout(flushSync,wait);
    if(typeof syncTimer.unref==='function')syncTimer.unref();
  }
  // Demo customers live only in the simulator: nothing of theirs ever goes through the real WhatsApp, in either direction.
  async function start(){if(process.env.ENABLE_WHATSAPP==='false'){update({error:'WhatsApp desativado pela variável ENABLE_WHATSAPP.'});return state;}if(starting||state.status==='ready'||state.status==='qr')return state;starting=true;stopping=false;const current=++epoch;update({status:'starting',qr:null,error:null});
    try{clearStaleBrowserLocks(path.join(store.dir,'whatsapp','session-oficina'));const factory=clientFactory||((options)=>{const {Client}=require('whatsapp-web.js');return new Client(options);});const {LocalAuth}=require('whatsapp-web.js');
      client=factory({authStrategy:new LocalAuth({clientId:'oficina',dataPath:path.join(store.dir,'whatsapp')}),puppeteer:{headless:true,executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--no-first-run','--disable-gpu']},authTimeoutMs:120000,qrMaxRetries:0,deviceName:'MotoBot Oficina',browserName:'Chrome',webVersionCache:{type:'local',path:path.join(store.dir,'wa-cache')}});
      client.on('qr',async qr=>{if(current!==epoch)return;update({status:'qr',qr:await QRCode.toDataURL(qr,{width:320,margin:3,errorCorrectionLevel:'M'}),error:null});});
      client.on('authenticated',()=>{if(current===epoch)update({status:'authenticating',qr:null});});
      client.on('ready',()=>{if(current!==epoch)return;startedAt=Date.now();syncHeld=[];syncDeadline=startedAt+syncMaxMs;update({status:'ready',qr:null,number:client.info?.wid?.user||null,name:client.info?.pushname||null,error:null});starting=false;});
      client.on('auth_failure',()=>{if(current===epoch){update({status:'error',qr:null,error:'Falha de autenticação. Gere outro QR code e tente novamente.'});starting=false;}});
      client.on('disconnected',()=>{if(current===epoch){update({status:'disconnected',qr:null,number:null});starting=false;if(!stopping){const old=client;client=null;old?.destroy().catch(()=>{});}}});
      client.on('message',message=>{
        if(state.status!=='ready'||message.fromMe||message.id?.fromMe===true||(typeof message.id==='string'&&message.id.startsWith('true_'))||message.from?.endsWith('@g.us')||message.from?.includes('broadcast'))return;
        // History/unread replayed by the sync: created before this connection, so it is never answered.
        const createdAt=Number(message.timestamp)*1000;
        if(!Number.isFinite(createdAt)||createdAt<startedAt-CLOCK_TOLERANCE_MS)return;
        const deliveryKey=messageKey(message);if(deliveryKey&&!firstDelivery(deliveryKey))return;
        if(Date.now()<syncDeadline){holdForSync(message);return;}
        enqueue(message);
      });
      client.initialize().catch(async e=>{if(current===epoch){update({status:'error',qr:null,error:'Não foi possível iniciar o WhatsApp. Verifique a conexão e tente reconectar.'});starting=false;store.audit('system','whatsapp_start_failed',String(e.name||'Error'));try{await client?.destroy();}catch{}}});return state;
    }catch(e){starting=false;update({status:'error',qr:null,error:'Não foi possível iniciar o navegador do WhatsApp. Verifique o Chromium no servidor.'});store.audit('system','whatsapp_init_failed',e.name||'Error');return state;}
  }
  // stop(true) is the panel's "Desconectar WhatsApp": it unlinks this device
  // (logout) and erases the saved session, so the bot stays disconnected
  // across restarts until someone reads a new QR code. Conversations,
  // customers and orders are untouched; the phone's own WhatsApp keeps
  // working, only this connected device is removed. stop() without logout
  // is internal (plan/block/restart) and keeps the saved session.
  async function stop(logout=false){stopping=true;epoch++;const old=client;client=null;starting=false;syncHeld=[];if(syncTimer){clearTimeout(syncTimer);syncTimer=null;}if(old){if(logout)await old.logout().catch(()=>{});await old.destroy().catch(()=>{});}if(logout){try{fs.rmSync(path.join(store.dir,'whatsapp','session-oficina'),{recursive:true,force:true});}catch{}}update({status:'disconnected',qr:null,number:null,name:null,error:null});return state;}
  async function send(conversation,text,{automated=false,key,privacyNotice=false}={}){const customer=core.required('customers',conversation.customer_id);if(conversation.channel==='demo'||customer.is_demo){bot.message(conversation.id,'out',text,{engine:'demonstração'});return {demo:true};}if(automated&&!eligible(customer))return {skipped:true};if(state.status!=='ready'||!client)throw Error('Conecte o WhatsApp antes de enviar.');if(typeof text!=='string'||!text.trim()||text.length>10000)throw Error('Mensagem inválida.');const sent=await client.sendMessage(conversation.external_id||customer.phone+'@c.us',text,{sendSeen:false});bot.message(conversation.id,'out',text,{externalId:messageKey(sent||{}),status:sent?'sent':'submitted',engine:privacyNotice?'privacidade':automated?'MotoBot':'equipe'});return {sent:true,confirmed:!!sent};}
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
  return {status:()=>({...state}),start,stop,send,eligible};
}
