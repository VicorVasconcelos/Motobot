import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import QRCode from 'qrcode';
import {id,now} from './db.js';
import {clearStaleBrowserLocks} from './profile-lock.js';
import {workshopPhone} from './contact.js';
import {isUserFacing,reportInternalError} from './errors.js';
import {AI_NOTICE_SHORT,wantsHuman} from './ai-notice.js';
import {resolveProfile} from './segments.js';
const require=createRequire(import.meta.url);
const normalizeReply=value=>String(value||'').trim().normalize('NFD').replace(/\p{Diacritic}/gu,'').toUpperCase();
export function messageKey(message){const value=message.id;if(typeof value==='string'&&value)return value;if(typeof value?._serialized==='string'&&value._serialized)return value._serialized;if(typeof value?.id==='string'&&value.id&&typeof message.from==='string'&&message.from)return 'wa:'+message.from+':'+value.id;return null;}
export async function customerPhone(client,message,contact){let value=contact.id?.server==='c.us'?contact.id.user:contact.number;if(message.from?.endsWith('@lid')){try{const mapping=await client.getContactLidAndPhone([message.from]);if(mapping?.[0]?.pn)value=mapping[0].pn.split('@')[0];else if(contact.id?.server!=='c.us')return null;}catch{if(contact.id?.server!=='c.us')return null;}}else value=value||message.from?.split('@')[0];const result=String(value||'').replace(/\D/g,'');return /^\d{10,15}$/.test(result)?result:null;}
export function createWhatsApp(store,core,bot,{clientFactory,privacy}={}){
  let client=null,starting=false,stopping=false,startedAt=0,epoch=0;
  let state={status:'disconnected',qr:null,number:null,name:null,error:null,updatedAt:now()};
  const queue=new Map(),seen=new Map(),invited=new Map();
  // M8: numbers that have no record yet. Only in memory, keyed by a keyed hash of the number (never the number): when the last invitation was sent
  // (idempotence of 60 s; a pending invitation answers "1"/"2" for 48 h) and who already received the refusal notice. A restart empties both: "1" then
  // simply sends the invitation again, and the link in the invitation (a sealed token, see privacy.js) keeps working.
  const waiting=new Map(),noticed=new Map(),MAX_KEYS=5000,PENDING_TTL_MS=48*3600000,NOTICE_TTL_MS=30*86400000;
  function sweepKeys(map,ttl){const at=Date.now();for(const [key,when] of map)if(at-when>=ttl)map.delete(key);while(map.size>MAX_KEYS)map.delete(map.keys().next().value);}
  const contactLine=settings=>workshopPhone(settings)?`Para atendimento humano, ligue para ${workshopPhone(settings)}.`:'Para atendimento humano, ligue para o telefone comercial da oficina.';
  const declinedText=settings=>`Você escolheu não aceitar. O atendimento automatizado não será iniciado. ${contactLine(settings)}`;
  const assistantOf=settings=>resolveProfile(settings.business).assistantName;
  // M9: the invitation and the acknowledgement say who answers: an AI assistant (text of docs/juridico-rascunho/08-aviso-ia-transparencia.md, section 2).
  const invitationText=(settings,link,contactInfo)=>`Olá! Antes de começar: o atendimento da ${settings.name||'oficina'} por aqui é feito por uma ${AI_NOTICE_SHORT}, a ${assistantOf(settings)}. Para responder, trechos da conversa podem ser enviados a um provedor de IA. Leia as informações e escolha:\n1 - ACEITAR\n2 - RECUSAR\nLink para consultar o termo completo: ${link}\nSem o aceite, a ${assistantOf(settings)} não iniciará o atendimento. ${contactInfo}`;
  const ackText=settings=>`Autorização registrada. Não é necessário abrir o link; agora você pode enviar sua mensagem por aqui. A ${assistantOf(settings)} é uma ${AI_NOTICE_SHORT}; para falar com uma pessoa da equipe, envie ATENDENTE.`;
  // The same WhatsApp message can be delivered more than once (reconnection, duplicated events): it is handled once.
  // A customer also receives one consent request per burst, even when the duplicates carry different ids.
  const DELIVERY_TTL_MS=10*60000,INVITATION_COOLDOWN_MS=60000;
  function firstDelivery(key){const at=Date.now();if(seen.size>2000)for(const [known,when] of seen)if(at-when>DELIVERY_TTL_MS)seen.delete(known);if(seen.has(key)&&at-seen.get(key)<DELIVERY_TTL_MS)return false;seen.set(key,at);return true;}
  // Entries older than the cooldown no longer block anything, so every lookup drops them: the map only holds the last minute of invitations.
  function recentInvitation(customerId){const at=Date.now();for(const [known,when] of invited)if(at-when>=INVITATION_COOLDOWN_MS)invited.delete(known);return invited.has(customerId);}
  const errorInfo=e=>JSON.stringify({stage:e?.motobotStage||'receive',name:e?.name||'Error',code:e?.code,at:e?.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600);
  function update(value){state={...state,...value,updatedAt:now()};}
  function withinReplyScope(phone,settings){return settings.replyScope==='all'||(settings.replyScope==='test'&&!!settings.testPhone&&phone===settings.testPhone);}
  function eligible(customer){const s=store.settings();return !!(!customer.is_demo&&privacy?.accepted(customer.id)&&s.autoReply&&withinReplyScope(customer.phone,s));}
  function demoRoute(c,customer){const s=store.settings();return c.channel==='whatsapp_demo'&&!!customer.is_demo&&s.demoWhatsApp&&s.replyScope==='test'&&!!s.testPhone&&s.demoCustomerId===customer.id&&c.external_id===`demo:${customer.id}:${s.testPhone}`;}
  async function start(){if(process.env.ENABLE_WHATSAPP==='false'){update({error:'WhatsApp desativado pela variável ENABLE_WHATSAPP.'});return state;}if(starting||state.status==='ready'||state.status==='qr')return state;starting=true;stopping=false;const current=++epoch;update({status:'starting',qr:null,error:null});
    try{clearStaleBrowserLocks(path.join(store.dir,'whatsapp','session-oficina'));const factory=clientFactory||((options)=>{const {Client}=require('whatsapp-web.js');return new Client(options);});const {LocalAuth}=require('whatsapp-web.js');
      client=factory({authStrategy:new LocalAuth({clientId:'oficina',dataPath:path.join(store.dir,'whatsapp')}),puppeteer:{headless:true,executablePath:process.env.PUPPETEER_EXECUTABLE_PATH||undefined,args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage','--no-first-run','--disable-gpu']},authTimeoutMs:120000,qrMaxRetries:0,deviceName:'MotoBot Oficina',browserName:'Chrome',webVersionCache:{type:'local',path:path.join(store.dir,'wa-cache')}});
      client.on('qr',async qr=>{if(current!==epoch)return;update({status:'qr',qr:await QRCode.toDataURL(qr,{width:320,margin:3,errorCorrectionLevel:'M'}),error:null});});
      client.on('authenticated',()=>{if(current===epoch)update({status:'authenticating',qr:null});});
      client.on('ready',()=>{if(current!==epoch)return;startedAt=Date.now();update({status:'ready',qr:null,number:client.info?.wid?.user||null,name:client.info?.pushname||null,error:null});starting=false;});
      client.on('auth_failure',()=>{if(current===epoch){update({status:'error',qr:null,error:'Falha de autenticação. Gere outro QR code e tente novamente.'});starting=false;}});
      client.on('disconnected',()=>{if(current===epoch){update({status:'disconnected',qr:null,number:null});starting=false;if(!stopping){const old=client;client=null;old?.destroy().catch(()=>{});}}});
      client.on('message',message=>{if(state.status!=='ready'||message.fromMe||message.id?.fromMe===true||(typeof message.id==='string'&&message.id.startsWith('true_'))||message.from?.endsWith('@g.us')||message.from?.includes('broadcast')||message.timestamp*1000<startedAt-10000)return;const deliveryKey=messageKey(message);if(deliveryKey&&!firstDelivery(deliveryKey))return;const previous=queue.get(message.from)||Promise.resolve();const task=previous.then(()=>receive(message)).catch(e=>store.audit('system','whatsapp_receive_failed',errorInfo(e))).finally(()=>{if(queue.get(message.from)===task)queue.delete(message.from);});queue.set(message.from,task);});
      client.initialize().catch(async e=>{if(current===epoch){update({status:'error',qr:null,error:'Não foi possível iniciar o WhatsApp. Verifique a conexão e tente reconectar.'});starting=false;store.audit('system','whatsapp_start_failed',String(e.name||'Error'));try{await client?.destroy();}catch{}}});return state;
    }catch(e){starting=false;update({status:'error',qr:null,error:'Não foi possível iniciar o navegador do WhatsApp. Verifique o Chromium no servidor.'});store.audit('system','whatsapp_init_failed',e.name||'Error');return state;}
  }
  async function stop(logout=false){stopping=true;epoch++;const old=client;client=null;starting=false;if(old){if(logout)await old.logout().catch(()=>{});await old.destroy().catch(()=>{});}update({status:'disconnected',qr:null,number:null,name:null,error:null});}
  async function send(conversation,text,{automated=false,key,privacyNotice=false}={}){const customer=core.required('customers',conversation.customer_id);const presentation=demoRoute(conversation,customer);if(conversation.channel==='demo'||(customer.is_demo&&!presentation)){bot.message(conversation.id,'out',text,{engine:'demonstração'});return {demo:true};}if(!privacy?.accepted(customer.id)&&!(automated&&privacyNotice))throw Error('O cliente ainda não aceitou o termo de atendimento e memória.');if(automated&&!privacyNotice&&!eligible(customer))return {skipped:true};if(state.status!=='ready'||!client)throw Error('Conecte o WhatsApp antes de enviar.');if(typeof text!=='string'||!text.trim()||text.length>10000)throw Error('Mensagem inválida.');const sent=await client.sendMessage(presentation?store.settings().testPhone+'@c.us':conversation.external_id||customer.phone+'@c.us',text,{sendSeen:false});bot.message(conversation.id,'out',text,{externalId:messageKey(sent||{}),status:sent?'sent':'submitted',engine:privacyNotice?'privacidade':automated?'MotoBot':'equipe'});return {sent:true,confirmed:!!sent};}
  async function unknownSender(message,number,settings,choice){
    const key=privacy.numberKey(number);
    sweepKeys(waiting,PENDING_TTL_MS);sweepKeys(noticed,NOTICE_TTL_MS);
    if(privacy.suppressed(number)){
      // Someone who refused: at most one notice per window; a request for a person still gets the workshop channel.
      if(wantsHuman(message.body)){await client.sendMessage(message.from,`Certo. ${contactLine(settings)}`,{sendSeen:false});return;}
      if(noticed.has(key))return;
      noticed.set(key,Date.now());await client.sendMessage(message.from,declinedText(settings),{sendSeen:false});return;
    }
    const invitedAt=waiting.get(key);
    if(choice==='1'&&invitedAt){
      const customerId=privacy.acceptNumber(number,{channel:'whatsapp',via:'resposta 1'});waiting.delete(key);
      const c=bot.conversation(customerId,'whatsapp',message.from);
      await send(c,ackText(settings),{automated:true,privacyNotice:true});return;
    }
    if(choice==='2'&&invitedAt){
      privacy.declineNumber(number);waiting.delete(key);noticed.set(key,Date.now());
      await client.sendMessage(message.from,declinedText(settings),{sendSeen:false});return;
    }
    if(invitedAt&&Date.now()-invitedAt<INVITATION_COOLDOWN_MS)return;
    const link=privacy.sealedInvitation(number,message.from),contactInfo=workshopPhone(settings)?`Se preferir atendimento humano, ligue para ${workshopPhone(settings)}.`:'Depois de aceitar, se preferir falar com uma pessoa, envie ATENDENTE.';
    waiting.set(key,Date.now());
    try{await client.sendMessage(message.from,invitationText(settings,link,contactInfo),{sendSeen:false});}catch(e){waiting.delete(key);throw e;}
    store.audit('system','privacy_consent_link_sent',key.slice(0,12));
  }
  async function receive(message){let receiveStage='dedupe';try{const externalId=messageKey(message);if(!externalId){store.audit('system','whatsapp_message_id_unresolved',JSON.stringify({type:typeof message.id,keys:message.id&&typeof message.id==='object'?Object.keys(message.id).slice(0,12):[]}));return;}if(store.one('SELECT id FROM messages WHERE external_id=?',externalId))return;
    receiveStage='contact';let contact={};try{contact=(await message.getContact())||{};}catch{store.audit('system','whatsapp_contact_fallback');}
    receiveStage='phone';const number=await customerPhone(client,message,contact);if(!number){store.audit('system','whatsapp_phone_unresolved');return;}
    receiveStage='customer';const settings=store.settings();const demo=settings.demoWhatsApp&&settings.replyScope==='test'&&settings.testPhone===number?store.one('SELECT * FROM customers WHERE id=? AND is_demo=1',settings.demoCustomerId):null;
    const customer=demo||store.one('SELECT * FROM customers WHERE phone=?',number);
    const consentChoice=normalizeReply(message.body);
    // M8: a number without a record is never stored before it accepts (no customer, conversation, message or clear phone): see unknownSender.
    if(!customer){if(!privacy||!settings.autoReply||!withinReplyScope(number,settings))return;receiveStage='consent';await unknownSender(message,number,settings,consentChoice);return;}
    if(!demo&&!privacy?.accepted(customer.id)&&(!settings.autoReply||!withinReplyScope(number,settings)))return;
    if(!demo&&!privacy?.accepted(customer.id)&&consentChoice==='1'){
      receiveStage='consent_accept';const acceptedCustomer=privacy?.acceptPending(customer.id);
      if(acceptedCustomer){const c=bot.conversation(customer.id,'whatsapp',message.from);await send(c,ackText(settings),{automated:true,privacyNotice:true});return;}
    }
    if(!demo&&!privacy?.accepted(customer.id)&&consentChoice==='2'){
      receiveStage='consent_decline';const declinedCustomer=privacy?.declinePending(customer.id);
      if(declinedCustomer){const c=bot.conversation(customer.id,'whatsapp',message.from);const contactInfo=workshopPhone(settings)?`Para atendimento humano, ligue para ${workshopPhone(settings)}.`:'Para atendimento humano, ligue para o telefone comercial da oficina.';await send(c,`Você escolheu não aceitar. O atendimento automatizado não será iniciado. ${contactInfo}`,{automated:true,privacyNotice:true});return;}
    }
    if(!demo&&!privacy?.accepted(customer.id)){
      receiveStage='consent';const lastInvitation=recentInvitation(customer.id);if(lastInvitation)return;const link=privacy?.invitation(customer.id);if(!link)throw Error('Não foi possível iniciar o fluxo de consentimento.');invited.set(customer.id,Date.now());
      const contactInfo=workshopPhone(settings)?`Se preferir atendimento humano, ligue para ${workshopPhone(settings)}.`:'Depois de aceitar, se preferir falar com uma pessoa, envie ATENDENTE.';
      const invitation=invitationText(settings,link,contactInfo);
      try{await client.sendMessage(message.from,invitation,{sendSeen:false});}catch(e){invited.delete(customer.id);throw e;}
      store.audit('system','privacy_consent_link_sent',customer.id);return;
    }
    receiveStage='conversation';const c=bot.conversation(customer.id,demo?'whatsapp_demo':'whatsapp',demo?`demo:${customer.id}:${number}`:message.from);let mediaId=null;
    if(message.hasMedia){try{const media=await message.downloadMedia();const mime=media?.mimetype?.split(';')[0];const allowed={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','video/mp4':'mp4','video/webm':'webm','application/pdf':'pdf','audio/ogg':'ogg','audio/mpeg':'mp3'};if(media&&allowed[mime]&&media.data.length<18*1024*1024){const buffer=Buffer.from(media.data,'base64');if(buffer.length<=12*1024*1024){mediaId=id();const filename=mediaId+'.'+allowed[mime];fs.writeFileSync(path.join(store.dir,'media',filename),buffer,{mode:0o600});const pending=store.one("SELECT id FROM quotes WHERE customer_id=? AND status='analysis' ORDER BY created_at DESC LIMIT 1",customer.id);store.run('INSERT INTO media VALUES(?,?,?,?,?,?,?,?,?)',mediaId,customer.id,c.id,pending?.id||null,mime,String(media.filename||filename).slice(0,200),buffer.length,filename,now());}}}catch{store.audit('system','media_receive_failed',c.id);}}
    receiveStage='message';bot.message(c.id,'in',String(message.body||'').slice(0,12000)||(mediaId?'Arquivo recebido.':'Mensagem sem texto.'),{externalId,mediaId,engine:'whatsapp'});
    const preference=bot.preference?.(c,String(message.body||''));if(preference){if(demoRoute(c,customer)?settings.autoReply:eligible(customer))await send(c,preference,{automated:true});return;}
    if(!(demoRoute(c,customer)?settings.autoReply:eligible(customer))||c.human)return;if(message.hasMedia&&!message.body){await send(c,mediaId?'Arquivo recebido e anexado ao atendimento. A equipe poderá avaliar.':'Não consegui salvar esse arquivo. Envie uma imagem, vídeo MP4 ou PDF de até 12 MB.',{automated:true});return;}
    receiveStage='bot';let response;try{response=await bot.respond(c.id,String(message.body||''));if(response&&typeof response.text!=='string')throw new TypeError('A resposta do atendimento não contém texto.');}catch(e){response={text:isUserFacing(e)?e.message:reportInternalError(store,bot.memory,c,e,{stage:'whatsapp_respond',text:String(message.body||'')}),engine:'fluxo · erro'};}if(response){receiveStage='send';await send(c,response.text,{automated:true,privacyNotice:response.engine==='privacidade'});}
    }catch(e){e.motobotStage=receiveStage;throw e;}
  }
  return {status:()=>({...state}),start,stop,send,eligible};
}
