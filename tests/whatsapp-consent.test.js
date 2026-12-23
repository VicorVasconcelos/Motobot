import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createWhatsApp} from '../server/whatsapp.js';

// No acceptance gate at the start of the conversation, no proactive blast on
// connect, and a real disconnect. (File name kept from the old gate suite.)
//
// History replay, as confirmed in production: while WhatsApp Web loads the
// chats after connecting, old messages arrive as fresh events, slowly and
// spaced out, carrying the LOADING time as timestamp. Identity (baseline +
// seen message ids), not timing, is what separates history from a genuine
// new message here.
class FakeClient extends EventEmitter{
  sent=[];loggedOut=false;destroyed=false;info={wid:{user:'5511000000000'},pushname:'Loja Teste'};lidMap={};
  constructor(chats=[]){super();this.chats=chats;}
  async initialize(){this.emit('ready');}
  async getChats(){const chats=typeof this.chats==='function'?this.chats():this.chats;if(chats instanceof Error)throw chats;return chats;}
  async getContactLidAndPhone(lids){return lids.filter(lid=>this.lidMap[lid]).map(lid=>({lid,pn:this.lidMap[lid]}));}
  async sendMessage(chatId,content,options){const message={chatId,content,options};this.sent.push(message);this.emit('sent',message);return {id:{_serialized:`outbound-${this.sent.length}`}};}
  async logout(){this.loggedOut=true;}
  async destroy(){this.destroyed=true;}
}
// A chat that already exists on the connected WhatsApp, with old messages.
function existingChat(phone,historyIds,{unread=historyIds.length}={}){
  return {
    id:{_serialized:`${phone}@c.us`},isGroup:false,unreadCount:unread,
    lastMessage:historyIds.length?{id:{_serialized:historyIds[historyIds.length-1]},from:`${phone}@c.us`}:undefined,
    fetchMessages:async()=>historyIds.map(id=>({id:{_serialized:id},from:`${phone}@c.us`}))
  };
}

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Timestamp is always "now": loaded history carries the loading time.
function incoming(id,{body='Olá',phone='5511999999999',from,timestamp=Math.floor(Date.now()/1000),type='chat',hasMedia=false,downloadMedia}={}){
  return {
    id:{_serialized:id},from:from||`${phone}@c.us`,body,type,
    timestamp,hasMedia,downloadMedia,
    getContact:async()=>({id:{server:'c.us',user:phone},number:phone,pushname:'Cliente Teste'})
  };
}

function world(t,{settings={autoReply:true,replyScope:'all'},chats=[],whatsappOptions={},clientSetup=null}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-whatsapp-'));
  const store=createStore(directory),core=createCore(store);
  store.saveSettings(settings);
  const clients=[];let nextChats=chats,nextInfo=null;
  const bot={
    conversation:(customerId,channel,externalId)=>{
      let c=store.one('SELECT * FROM conversations WHERE external_id=?',externalId);
      if(!c){const key='conv-'+customerId;store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,0,?,0,?)',key,customerId,channel,externalId,'{}',new Date().toISOString());c=store.one('SELECT * FROM conversations WHERE id=?',key);}
      return c;
    },
    message:(conversationId,direction,body,options={})=>{
      if(options.externalId&&store.one('SELECT id FROM messages WHERE external_id=?',options.externalId))return null;
      const key='msg-'+Math.random().toString(36).slice(2);
      store.run('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',key,conversationId,options.externalId||null,direction,body,null,options.engine||'fluxo',direction==='in'?'received':'sent',new Date().toISOString());
      return key;
    },
    respond:async(_,text)=>({text:`Recebi sua mensagem: ${text}`,engine:'teste'})
  };
  const whatsapp=createWhatsApp(store,core,bot,{clientFactory:()=>{const client=new FakeClient(nextChats);if(nextInfo)client.info=nextInfo;if(clientSetup)clientSetup(client);clients.push(client);return client;},syncSnapshotMs:10,syncStableMs:40,syncMaxMs:2000,...whatsappOptions});
  t.after(async()=>{await whatsapp.stop();store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {directory,store,core,clients,whatsapp,bot,setChats:value=>{nextChats=value;},setNextInfo:value=>{nextInfo=value;}};
}
async function nextSent(client,before=client.sent.length,timeout=3000){
  const end=Date.now()+timeout;
  while(Date.now()<end){if(client.sent.length>before)return client.sent[before];await sleep(5);}
  throw Error('nenhuma mensagem enviada a tempo');
}
async function activateManually(whatsapp){
  await waitStatus(whatsapp,'awaiting_activation');
  await whatsapp.activate();
  assert.equal(whatsapp.status().status,'ready','ativação manual liga o atendimento');
}
async function waitStatus(whatsapp,status,timeout=3000){
  const end=Date.now()+timeout;
  while(Date.now()<end){if(whatsapp.status().status===status)return whatsapp.status();await sleep(5);}
  throw Error(`status não virou ${status} (está ${whatsapp.status().status})`);
}

test('first normal message is attended at once: no ACEITAR/RECUSAR, no consent link, customer created',async t=>{
  const {store,clients,whatsapp}=world(t);
  await whatsapp.start();
  const client=clients[0];
  assert.equal(whatsapp.status().status,'syncing','conectou e entrou em quarentena de sincronização');

  // Sent during the quarantine: history, never answered, even from a chat
  // that was not in the first snapshot. First activation is manual.
  client.emit('message',incoming('first-message',{body:'Boa Tarde'}));
  await activateManually(whatsapp);
  await sleep(80);
  assert.equal(client.sent.length,0,'mensagem da sincronização não é respondida');
  client.emit('message',incoming('first-message-again',{body:'Boa Tarde'}));
  const reply=await nextSent(client);
  assert.equal(reply.content,'Recebi sua mensagem: Boa Tarde');
  assert.doesNotMatch(reply.content,/ACEITAR|RECUSAR|consent|Autorização registrada/);
  const customer=store.one('SELECT * FROM customers WHERE phone=?','5511999999999');
  assert.ok(customer,'cliente criado na primeira mensagem');
  assert.equal(customer.name,'Cliente Teste');
  assert.equal(store.one('SELECT COUNT(*) n FROM customer_consents').n,0);

  const before=client.sent.length;
  client.emit('message',incoming('second-message',{body:'Quero um kit festas'}));
  assert.equal((await nextSent(client,before)).content,'Recebi sua mensagem: Quero um kit festas');
});

test('customers recorded as pending, declined or accepted under the old gate are attended normally',async t=>{
  const {store,core,clients,whatsapp}=world(t);
  for(const [index,status] of ['pending','declined','accepted'].entries()){
    const phone='551199999000'+index,customer=core.createCustomer({name:'Cliente '+status,phone});
    store.run('INSERT INTO customer_consents(customer_id,status,terms_version,offered_at,memory_enabled,updated_at) VALUES(?,?,?,?,1,?)',customer.id,status,'2026-12-13',new Date().toISOString(),new Date().toISOString());
  }
  await whatsapp.start();
  await activateManually(whatsapp);
  const client=clients[0];
  for(const [index,status] of ['pending','declined','accepted'].entries()){
    const before=client.sent.length;
    client.emit('message',incoming('old-'+status,{body:'Boa Tarde',phone:'551199999000'+index}));
    const reply=await nextSent(client,before);
    assert.equal(reply.content,'Recebi sua mensagem: Boa Tarde',status);
    assert.doesNotMatch(reply.content,/ACEITAR|RECUSAR|consent/,status);
  }
});

test('slow, spaced-out history loading never blasts: old ids with loading-time timestamps send nothing and create nobody',async t=>{
  const phones=Array.from({length:6},(_,index)=>'551198888000'+index);
  const chats=phones.map((phone,index)=>existingChat(phone,[`history-${index}-a`,`history-${index}-b`]));
  const {store,clients,whatsapp}=world(t,{chats});
  await whatsapp.start();
  const client=clients[0];
  assert.equal(whatsapp.status().status,'syncing');
  // One or two conversations at a time, with pauses longer than the quiet
  // period between them: the loading outlives the quarantine, and the
  // persisted baseline is what keeps every old id silent.
  for(const [index,phone] of phones.entries()){
    client.emit('message',incoming(`history-${index}-a`,{body:'oi',phone}));
    if(index%2===0)client.emit('message',incoming(`history-${index}-b`,{body:'quero um kit',phone}));
    await sleep(70);
  }
  await waitStatus(whatsapp,'awaiting_activation');
  for(const [index,phone] of phones.entries())client.emit('message',incoming(`history-${index}-b`,{body:'quero um kit',phone}));
  await sleep(150);
  assert.equal(client.sent.length,0,'zero mensagens para conversas antigas');
  assert.equal(store.one('SELECT COUNT(*) n FROM customers').n,0,'nenhum cliente criado pelo histórico');
  assert.equal(store.one('SELECT COUNT(*) n FROM messages').n,0);
  assert.equal(store.one('SELECT COUNT(*) n FROM whatsapp_chat_baseline').n,6,'linha de base gravada por conversa');
  assert.ok(store.one("SELECT 1 n FROM audit WHERE action='whatsapp_sync_baseline'"));
  assert.ok(store.one("SELECT 1 n FROM audit WHERE action='whatsapp_sync_awaiting_activation'"));

  // A genuinely new message from one of those old conversations, after
  // manual activation, is attended normally.
  await activateManually(whatsapp);
  client.emit('message',incoming('genuine-new',{body:'Quero um kit festas',phone:phones[0]}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Quero um kit festas');
});

test('during the quarantine every chat is history: existing and late-appearing alike, nothing is answered',async t=>{
  const existing='5511977770001',late='5511977770002';
  const {store,clients,whatsapp}=world(t,{chats:[existingChat(existing,['old-1'])]});
  await whatsapp.start();
  const client=clients[0];
  client.emit('message',incoming('during-sync-existing',{body:'oi, tudo bem?',phone:existing}));
  client.emit('message',incoming('during-sync-late',{body:'Boa Tarde',phone:late}));
  await activateManually(whatsapp);
  await sleep(80);
  assert.equal(client.sent.length,0,'nenhuma conversa da sincronização foi respondida');
  assert.equal(whatsapp.status().syncHeldExisting,2,'contagem visível no painel');
  assert.equal(store.one('SELECT COUNT(*) n FROM customers').n,0,'carregamento não virou cliente');

  client.emit('message',incoming('after-activation-existing',{body:'Quero um kit festas',phone:existing}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Quero um kit festas');
});

test('getChats failing or absent never blocks the light event-driven sync',async t=>{
  let getChatsCalls=0;
  const {clients,whatsapp}=world(t,{clientSetup:client=>{
    client.getChats=async()=>{getChatsCalls++;throw Object.assign(Error('Protocol error (Runtime.callFunctionOn): Target closed'),{name:'r'});};
  }});
  await whatsapp.start();
  const client=clients[0];
  client.emit('message',incoming('old-during-sync',{body:'oi'}));
  await activateManually(whatsapp);
  await sleep(80);
  assert.equal(getChatsCalls,0,'sincronização leve não lê a lista de conversas');
  assert.equal(client.sent.length,0,'mensagem do carregamento não é respondida');
  client.emit('message',incoming('genuine-after',{body:'Boa Tarde'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Boa Tarde');
});

test('the same message delivered twice is answered once, in and after the quarantine',async t=>{
  const {clients,whatsapp}=world(t);
  await whatsapp.start();
  await activateManually(whatsapp);
  const client=clients[0],message=incoming('duplicated',{body:'Olá'});
  client.emit('message',message);
  client.emit('message',message);
  await nextSent(client);
  client.emit('message',message);
  await sleep(80);
  assert.equal(client.sent.length,1);
});

test('circuit breaker pauses the bot after too many distinct chats right after activation, and resume answers the held ones',async t=>{
  const {store,clients,whatsapp}=world(t,{whatsappOptions:{breakerLimit:3,breakerWindowMs:60000,breakerArmMs:60000}});
  await whatsapp.start();
  await activateManually(whatsapp);
  const client=clients[0];
  for(let index=0;index<3;index++)client.emit('message',incoming('burst-'+index,{body:'oi',phone:'551196666000'+index}));
  await nextSent(client,2);
  assert.equal(whatsapp.status().status,'ready','abaixo do limiar não pausa');

  client.emit('message',incoming('burst-3',{body:'oi',phone:'5511966660003'}));
  await waitStatus(whatsapp,'paused');
  await sleep(80);
  assert.equal(client.sent.length,3,'a quarta conversa não foi respondida');
  assert.match(whatsapp.status().pausedReason,/pausada automaticamente/);
  assert.ok(store.one("SELECT 1 n FROM audit WHERE action='whatsapp_circuit_breaker'"));

  client.emit('message',incoming('burst-4',{body:'oi',phone:'5511966660004'}));
  await sleep(80);
  assert.equal(client.sent.length,3,'durante a pausa nada é respondido');
  assert.equal(whatsapp.status().heldMessages,2);

  whatsapp.resume();
  assert.equal(whatsapp.status().status,'ready');
  await nextSent(client,4);
  assert.equal(client.sent.length,5,'as mensagens seguradas são respondidas após reativar');
  assert.ok(store.one("SELECT 1 n FROM audit WHERE action='whatsapp_resumed'"));
});

test('test-only scope and automatic replies off send nothing and create nobody outside them',async t=>{
  const scoped=world(t,{settings:{autoReply:true,replyScope:'test',testPhone:'5511999999999'}});
  await scoped.whatsapp.start();
  await activateManually(scoped.whatsapp);
  scoped.clients[0].emit('message',incoming('outside-scope',{phone:'5511888888888'}));
  await sleep(100);
  assert.equal(scoped.clients[0].sent.length,0);
  assert.equal(scoped.store.one('SELECT COUNT(*) n FROM customers').n,0);
  scoped.clients[0].emit('message',incoming('inside-scope',{body:'Olá'}));
  assert.equal((await nextSent(scoped.clients[0])).content,'Recebi sua mensagem: Olá');

  const off=world(t,{settings:{autoReply:false,replyScope:'all'}});
  await off.whatsapp.start();
  await activateManually(off.whatsapp);
  off.clients[0].emit('message',incoming('auto-reply-off'));
  await sleep(100);
  assert.equal(off.clients[0].sent.length,0);
  assert.equal(off.store.one('SELECT COUNT(*) n FROM customers').n,0);
});

test('disconnect unlinks the device, erases the saved session, keeps the data, and reconnecting answers only new messages',async t=>{
  const {directory,store,clients,whatsapp,setChats}=world(t);
  const sessionDir=path.join(directory,'whatsapp','session-oficina');
  fs.mkdirSync(sessionDir,{recursive:true});
  fs.writeFileSync(path.join(sessionDir,'session.json'),'{}');
  await whatsapp.start();
  await activateManually(whatsapp);
  const client=clients[0];
  client.emit('message',incoming('before-disconnect',{body:'Boa Tarde'}));
  await nextSent(client);
  const customersBefore=store.one('SELECT COUNT(*) n FROM customers').n;
  const messagesBefore=store.one('SELECT COUNT(*) n FROM messages').n;
  assert.ok(customersBefore>0&&messagesBefore>0);

  const status=await whatsapp.stop(true);
  assert.equal(status.status,'disconnected');
  assert.equal(whatsapp.status().status,'disconnected');
  assert.equal(client.loggedOut,true,'logout do aparelho conectado');
  assert.equal(client.destroyed,true);
  assert.equal(fs.existsSync(sessionDir),false,'sessão salva apagada: não reconecta sozinho no restart');
  assert.equal(store.one('SELECT COUNT(*) n FROM customers').n,customersBefore,'clientes preservados');
  assert.equal(store.one('SELECT COUNT(*) n FROM messages').n,messagesBefore,'conversas preservadas');

  // Reconnect: the same history loads again, spaced out and with
  // loading-time timestamps, including the message already answered.
  const phones=Array.from({length:5},(_,index)=>'551195555000'+index);
  setChats([existingChat('5511999999999',['before-disconnect']),...phones.map((phone,index)=>existingChat(phone,[`replay-${index}`]))]);
  await whatsapp.start();
  assert.equal(whatsapp.status().status,'syncing','reconexão também passa pela quarentena');
  const reconnected=clients[1];
  reconnected.emit('message',incoming('before-disconnect',{body:'Boa Tarde'}));
  for(const [index,phone] of phones.entries()){
    reconnected.emit('message',incoming(`replay-${index}`,{body:'oi',phone}));
    await sleep(60);
  }
  await waitStatus(whatsapp,'awaiting_activation');
  await sleep(100);
  assert.equal(reconnected.sent.length,0,'reconectar não dispara para conversas antigas');
  await activateManually(whatsapp);
  reconnected.emit('message',incoming('after-reconnect',{body:'Quero um kit festas'}));
  assert.equal((await nextSent(reconnected)).content,'Recebi sua mensagem: Quero um kit festas');
});

test('print scenario: incomplete getChats, late old chat with a no-text message, spaced loading — zero replies',async t=>{
  const early='5511944440001',late='5511944440002';
  let calls=0;
  // The chat list itself is still loading at 'ready': the late conversation
  // only appears in later snapshots, minutes into the sync in production.
  const chats=()=>{calls++;return calls<4?[existingChat(early,['early-old'])]:[existingChat(early,['early-old']),existingChat(late,['late-old'],{unread:0})];};
  const {store,clients,whatsapp}=world(t,{chats});
  await whatsapp.start();
  const client=clients[0];
  await waitStatus(whatsapp,'awaiting_activation');
  // Loaded history from the late chat: no text, loading-time timestamp.
  client.emit('message',incoming('late-no-text',{body:'',type:'sticker',hasMedia:true,phone:late}));
  client.emit('message',incoming('late-reaction',{body:'',type:'reaction',phone:late}));
  await sleep(60);
  await activateManually(whatsapp);
  await sleep(100);
  assert.equal(client.sent.length,0,'conversa antiga tardia sem texto não recebe apresentação');
  assert.equal(store.one('SELECT COUNT(*) n FROM customers').n,0);
  assert.ok(whatsapp.status().syncStats.quarantine>=2,'descartes contados para diagnóstico');
  // Genuine text from that same chat after activation is attended once.
  client.emit('message',incoming('late-genuine',{body:'Quero um kit festas',phone:late}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Quero um kit festas');
  await sleep(60);
  assert.equal(client.sent.length,1);
});

test('loading that resumes after stability sends the bot back to syncing before any activation',async t=>{
  const phone='5511944440010';
  const {clients,whatsapp}=world(t,{chats:[existingChat(phone,['old-1'])]});
  await whatsapp.start();
  const client=clients[0];
  await waitStatus(whatsapp,'awaiting_activation');
  // A pause longer than the old 20s quarantine, then more history loads.
  client.emit('message',incoming('very-late-history',{body:'oi',phone:'5511944440011'}));
  await waitStatus(whatsapp,'syncing');
  await activateManually(whatsapp);
  await sleep(80);
  assert.equal(client.sent.length,0);
});

test('the same contact as @lid in the event and @c.us in the snapshot is history, and vice versa',async t=>{
  const phone='5511944440020',lid='123456789012345';
  const {clients,whatsapp}=world(t,{chats:[existingChat(phone,['false_'+phone+'@c.us_CORE1'],{unread:0})]});
  await whatsapp.start();
  const client=clients[0];
  client.lidMap[lid+'@lid']=phone+'@c.us';
  // Same core message id, lid-qualified serialization, during sync.
  client.emit('message',incoming('false_'+lid+'@lid_CORE1',{body:'oi',phone,from:lid+'@lid'}));
  // A different old message from the same chat, also via lid.
  client.emit('message',incoming('false_'+lid+'@lid_CORE0',{body:'oi de novo',phone,from:lid+'@lid'}));
  await activateManually(whatsapp);
  await sleep(80);
  assert.equal(client.sent.length,0,'identidade normalizada reconhece o histórico');
  // After activation the same core id under the phone form is a duplicate.
  client.emit('message',incoming('false_'+phone+'@c.us_CORE0',{body:'oi de novo',phone}));
  await sleep(80);
  assert.equal(client.sent.length,0);
  client.emit('message',incoming('genuine-lid',{body:'Boa Tarde',phone,from:lid+'@lid'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Boa Tarde');
});

test('old message beyond the recent-history snapshot is still history while syncing',async t=>{
  const phone='5511944440030';
  const history=Array.from({length:80},(_,index)=>'old-'+index);
  const {clients,whatsapp}=world(t,{chats:[existingChat(phone,history)]});
  await whatsapp.start();
  const client=clients[0];
  client.emit('message',incoming('old-0',{body:'primeira mensagem antiga',phone}));
  client.emit('message',incoming('old-5',{body:'',type:'ptt',hasMedia:true,phone}));
  await activateManually(whatsapp);
  await sleep(80);
  assert.equal(client.sent.length,0);
});

test('empty snapshot waits for manual activation instead of activating alone',async t=>{
  const {clients,whatsapp}=world(t,{chats:[]});
  await whatsapp.start();
  await waitStatus(whatsapp,'awaiting_activation');
  await sleep(80);
  assert.equal(whatsapp.status().status,'awaiting_activation');
  await whatsapp.activate();
  assert.equal(whatsapp.status().status,'ready');
  clients[0].emit('message',incoming('genuine-empty',{body:'Olá'}));
  assert.equal((await nextSent(clients[0])).content,'Recebi sua mensagem: Olá');
});

test('system and no-text events never start attendance, even after activation; genuine media is handled',async t=>{
  const {store,clients,whatsapp}=world(t);
  await whatsapp.start();
  await activateManually(whatsapp);
  const client=clients[0];
  for(const [index,type] of ['reaction','e2e_notification','protocol','revoked','gp2'].entries()){
    client.emit('message',incoming('system-'+index,{body:'',type,phone:'551194444004'+index}));
  }
  client.emit('message',incoming('empty-chat',{body:'  ',type:'chat',phone:'5511944440050'}));
  await sleep(120);
  assert.equal(client.sent.length,0,'sistema/sem texto não recebe apresentação');
  assert.equal(store.one('SELECT COUNT(*) n FROM customers').n,0,'nenhum cliente criado por evento de sistema');
  assert.ok(whatsapp.status().syncStats.system>=5);
  assert.ok(whatsapp.status().syncStats.noText>=1);
  // Genuine voice note after activation: saved and acknowledged, no
  // presentation dump and no empty-text bot reply.
  const audio=Buffer.from('fake-audio').toString('base64');
  client.emit('message',incoming('genuine-audio',{body:'',type:'ptt',hasMedia:true,phone:'5511944440060',downloadMedia:async()=>({mimetype:'audio/ogg; codecs=opus',data:audio,filename:'audio.ogg'})}));
  const reply=await nextSent(client);
  assert.match(reply.content,/Arquivo recebido/);
});

test('after one manual activation, reconnecting the same number activates automatically once stable; a different number waits again',async t=>{
  const {clients,whatsapp,setNextInfo}=world(t,{chats:[existingChat('5511944440070',['old-1'])]});
  await whatsapp.start();
  await activateManually(whatsapp);
  await whatsapp.stop();
  await whatsapp.start();
  const reconnected=clients[1];
  reconnected.emit('message',incoming('old-1',{body:'oi',phone:'5511944440070'}));
  await waitStatus(whatsapp,'ready');
  await sleep(80);
  assert.equal(reconnected.sent.length,0,'histórico silencioso na reconexão automática');
  reconnected.emit('message',incoming('genuine-reconnect',{body:'Boa Tarde',phone:'5511944440070'}));
  assert.equal((await nextSent(reconnected)).content,'Recebi sua mensagem: Boa Tarde');

  await whatsapp.stop();
  setNextInfo({wid:{user:'5511000009999'},pushname:'Outra Loja'});
  await whatsapp.start();
  await waitStatus(whatsapp,'awaiting_activation');
  await sleep(80);
  assert.equal(whatsapp.status().status,'awaiting_activation','número diferente exige ativação manual de novo');
  await whatsapp.activate();
  assert.equal(whatsapp.status().status,'ready');
});

test('structured stdout log carries counts and reasons only, never text or numbers',async t=>{
  const lines=[];const original=console.log;
  console.log=(...args)=>lines.push(args.join(' '));
  t.after(()=>{console.log=original;});
  const phone='5511944440080';
  const {clients,whatsapp}=world(t,{chats:[existingChat(phone,['old-1'])]});
  await whatsapp.start();
  const client=clients[0];
  client.emit('message',incoming('old-1',{body:'texto secreto do histórico',phone}));
  client.emit('message',incoming('old-reaction',{body:'',type:'reaction',phone}));
  await activateManually(whatsapp);
  console.log=original;
  const events=lines.map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(entry=>entry?.component==='whatsapp');
  assert.ok(events.some(entry=>entry.event==='syncing_started'));
  assert.ok(events.some(entry=>entry.event==='awaiting_activation'));
  assert.ok(events.some(entry=>entry.event==='activated'&&entry.how==='manual'));
  assert.ok(events.some(entry=>entry.event==='discard'));
  const joined=lines.join('\n');
  assert.doesNotMatch(joined,/texto secreto/);
  assert.doesNotMatch(joined,new RegExp(phone));
});

test('60s of silence strategy: spaced loading keeps quarantine, silence releases to manual activation',async t=>{
  // syncStableMs is 40 in the test world, standing in for the 60s of
  // production; pauses shorter than that must keep the bot syncing.
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:120,syncSnapshotMs:10}});
  await whatsapp.start();
  const client=clients[0];
  for(let index=0;index<5;index++){
    client.emit('message',incoming('loading-'+index,{body:'mensagem antiga '+index,phone:'551193333001'+index}));
    await sleep(60);
    assert.equal(whatsapp.status().status,'syncing','pausa menor que o silêncio exigido mantém a quarentena');
  }
  assert.equal(client.sent.length,0,'zero respostas durante o carregamento');
  await waitStatus(whatsapp,'awaiting_activation');
  assert.equal(whatsapp.status().syncStats.quarantine,5,'descartes contados para a tela');
  // A late old message before activation restarts the silence clock.
  client.emit('message',incoming('loading-late',{body:'',type:'sticker',hasMedia:true,phone:'5511933330019'}));
  await waitStatus(whatsapp,'syncing');
  await activateManually(whatsapp);
  await sleep(80);
  assert.equal(client.sent.length,0,'evento tardio sem texto também não recebe apresentação');
  client.emit('message',incoming('genuine-quiet',{body:'Quero um kit festas',phone:'5511933330010'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Quero um kit festas');
  await sleep(60);
  assert.equal(client.sent.length,1,'genuína respondida uma única vez');
});

test('large account loading slowly by events: zero replies, no heavy reads, manual activation after silence',async t=>{
  let getChatsCalls=0,evaluateCalls=0;
  const {store,clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:100,syncSnapshotMs:10},clientSetup:client=>{
    client.getChats=async()=>{getChatsCalls++;throw Error('não pode chamar');};
    client.pupPage={evaluate:async()=>{evaluateCalls++;throw Error('não pode chamar');}};
  }});
  await whatsapp.start();
  const client=clients[0];
  for(let index=0;index<30;index++){
    client.emit('message',incoming('bulk-old-'+index,{body:index%3?'oi':'',type:index%3?'chat':'ptt',hasMedia:index%3===0,phone:'551193333'+String(index).padStart(4,'0')}));
    if(index%6===5)await sleep(50);
  }
  await activateManually(whatsapp);
  await sleep(80);
  assert.equal(getChatsCalls+evaluateCalls,0,'nenhuma leitura pesada da lista de conversas');
  assert.equal(client.sent.length,0);
  assert.equal(store.one('SELECT COUNT(*) n FROM customers').n,0,'carregamento não virou cliente');
  assert.ok(whatsapp.status().baselineChats>=30,'conversas do carregamento reconhecidas pelos eventos');
});

test('production 22/12 sequence: cap with recent events never releases, late event after stability needs a new full silence',async t=>{
  const lines=[];const original=console.log;
  console.log=(...args)=>lines.push(args.join(' '));
  t.after(()=>{console.log=original;});
  // syncStableMs stands in for the 60s silence, syncMaxMs for the 10min cap.
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:140,syncSnapshotMs:10,syncMaxMs:180}});
  await whatsapp.start();
  const client=clients[0];
  // Loading keeps arriving spaced out, past the cap: the bot must stay
  // syncing with the long-loading warning, never "pronto" by timeout.
  for(let index=0;index<6;index++){
    client.emit('message',incoming('cap-loading-'+index,{body:'mensagem antiga',phone:'551192222001'+index}));
    await sleep(55);
    assert.equal(whatsapp.status().status,'syncing','teto não libera a quarentena com eventos recentes');
  }
  const long=whatsapp.status();
  assert.equal(long.syncLong,true,'carregamento longo sinalizado');
  assert.match(long.syncError,/continuam chegando/,'aviso verdadeiro: ainda carregando');
  assert.doesNotMatch(long.syncError,/terminaram de carregar/,'nunca diz que terminou enquanto chega mensagem');
  // Plain activate (no explicit force) does nothing while syncing.
  await whatsapp.activate();
  assert.equal(whatsapp.status().status,'syncing','ativação comum não fura a quarentena');
  // The exact 21:08:23 failure: an event, then an immediate check must not
  // bounce back to awaiting by cap with quietMs of a few ms.
  client.emit('message',incoming('cap-loading-late',{body:'ainda carregando',phone:'5511922220019'}));
  await sleep(20);
  assert.equal(whatsapp.status().status,'syncing','evento recente + teto vencido continua sincronizando');
  assert.equal(client.sent.length,0,'zero respostas durante todo o carregamento longo');
  // Real silence releases to manual activation, warning cleared.
  await waitStatus(whatsapp,'awaiting_activation');
  assert.equal(whatsapp.status().syncError,null,'silêncio real limpa o aviso de carregamento longo');
  assert.equal(whatsapp.status().syncLong,false);
  // Late history after stability: back to syncing, new full silence needed.
  client.emit('message',incoming('cap-very-late',{body:'histórico tardio',phone:'5511922220020'}));
  await waitStatus(whatsapp,'syncing');
  await sleep(70);
  assert.equal(whatsapp.status().status,'syncing','metade do silêncio não libera de novo');
  await activateManually(whatsapp);
  await sleep(60);
  assert.equal(client.sent.length,0,'nenhum histórico foi respondido');
  client.emit('message',incoming('cap-genuine',{body:'Quero um kit festas',phone:'5511922220010'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Quero um kit festas');
  await sleep(60);
  assert.equal(client.sent.length,1,'genuína respondida uma única vez');
  console.log=original;
  const events=lines.map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(entry=>entry?.component==='whatsapp');
  assert.ok(events.some(entry=>entry.event==='sync_long_loading'),'log do carregamento longo');
  assert.ok(!events.some(entry=>entry.event==='awaiting_activation'&&entry.reason==='max'),'nenhum awaiting por teto');
  assert.ok(events.filter(entry=>entry.event==='awaiting_activation').every(entry=>entry.quietMs>=140),'awaiting só com silêncio real completo');
});

test('explicit force activation after the long-loading cap is the only shortcut, and it is logged',async t=>{
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:5000,syncSnapshotMs:10,syncMaxMs:120,syncMinMs:100}});
  await whatsapp.start();
  const client=clients[0];
  client.emit('message',incoming('force-loading',{body:'antiga'}));
  await sleep(160);
  assert.equal(whatsapp.status().status,'syncing');
  assert.equal(whatsapp.status().syncLong,true);
  await whatsapp.activate(true);
  assert.equal(whatsapp.status().status,'ready','força explícita do painel ativa');
  client.emit('message',incoming('force-genuine',{body:'Boa Tarde'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Boa Tarde');
});

test('starved timer: status read applies the silence deadline from the clock',async t=>{
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:50,syncSnapshotMs:10,syncMaxMs:60000}});
  const realSetTimeout=globalThis.setTimeout;
  // Simulate the production starvation: the sync timer never fires.
  globalThis.setTimeout=()=>({unref(){},ref(){}});
  try{
    await whatsapp.start();
    clients[0].emit('message',incoming('starved-old',{body:'antiga'}));
  }finally{globalThis.setTimeout=realSetTimeout;}
  await sleep(240);
  const status=whatsapp.status();
  assert.equal(status.status,'awaiting_activation','leitura de status aplica o deadline sem depender do timer');
  assert.ok(status.syncQuietMs>=50,'silêncio real reportado');
  assert.equal(clients[0].sent.length,0);
  await whatsapp.activate();
  clients[0].emit('message',incoming('starved-genuine',{body:'Boa Tarde'}));
  assert.equal((await nextSent(clients[0])).content,'Recebi sua mensagem: Boa Tarde');
});

test('repeated ready from the reloading page keeps counters, baseline and seen ids; duplicate replay restarts silence',async t=>{
  const {store,clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:160,syncSnapshotMs:10}});
  await whatsapp.start();
  const client=clients[0];
  for(let index=0;index<3;index++)client.emit('message',incoming('reload-old-'+index,{body:'antiga',phone:'551192222003'+index}));
  for(let i=0;i<200&&whatsapp.status().syncStats.quarantine<3;i++)await sleep(10);
  assert.equal(whatsapp.status().syncStats.quarantine,3);
  client.emit('ready');
  await sleep(20);
  assert.equal(whatsapp.status().status,'syncing','ready repetido continua em quarentena');
  assert.equal(whatsapp.status().syncStats.quarantine,3,'contador não zera no ready repetido');
  for(let index=3;index<5;index++)client.emit('message',incoming('reload-old-'+index,{body:'antiga',phone:'551192222003'+index}));
  for(let i=0;i<200&&whatsapp.status().syncStats.quarantine<5;i++)await sleep(10);
  client.emit('ready');
  await sleep(20);
  assert.equal(whatsapp.status().syncStats.quarantine,5,'contador acumula na sessão, nunca anda para trás');
  assert.ok(whatsapp.status().baselineChats>=5,'linha de base preservada');
  for(let i=0;i<300&&store.one('SELECT COUNT(*) n FROM whatsapp_seen_messages').n<5;i++)await sleep(10);
  assert.ok(store.one('SELECT COUNT(*) n FROM whatsapp_seen_messages').n>=5,'vistos persistidos preservados');
  await waitStatus(whatsapp,'awaiting_activation');
  // Duplicate of an already-seen old message replayed after stability is
  // identity-proven history: counted as seen, but it must NOT knock down
  // a legitimate pronto (production 23/12 sparse pings).
  client.emit('message',incoming('reload-old-0',{body:'antiga',phone:'5511922220030'}));
  for(let i=0;i<200&&whatsapp.status().syncStats.seen<1;i++)await sleep(10);
  assert.equal(whatsapp.status().status,'awaiting_activation','duplicada vista não derruba o pronto');
  assert.equal(whatsapp.status().syncStats.quarantine,5,'duplicada não conta de novo');
  assert.ok(whatsapp.status().syncStats.seen>=1,'duplicada contada como vista');
  await activateManually(whatsapp);
  await sleep(60);
  assert.equal(client.sent.length,0,'zero respostas para o histórico recarregado');
  client.emit('message',incoming('reload-genuine',{body:'Quero um kit festas',phone:'5511922220030'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Quero um kit festas');
  // A page reload while attendance is active re-enters the guard and
  // resumes alone after it. A genuine message arriving during the guard
  // is HELD, never marked as history, and attended on resume (production
  // 23/12: genuine messages after activation were swallowed silently).
  client.emit('ready');
  await sleep(20);
  assert.equal(whatsapp.status().status,'syncing','reload com atendimento ativo volta para a guarda');
  assert.equal(whatsapp.status().attendanceReason,'reload-guard','tela/log nomeiam a guarda');
  client.emit('message',incoming('reload-genuine-held',{body:'Boa Tarde',phone:'5511922220040'}));
  await waitStatus(whatsapp,'ready');
  assert.equal((await nextSent(client,1)).content,'Recebi sua mensagem: Boa Tarde','genuína segurada na guarda é atendida ao retomar');
  await sleep(60);
  assert.equal(client.sent.length,2,'genuína da guarda respondida uma única vez');
});

test('auth failure destroys the client so a tenant never accumulates Chromiums',async t=>{
  const {clients,whatsapp}=world(t);
  await whatsapp.start();
  const first=clients[0];
  first.emit('auth_failure','session expired');
  await sleep(20);
  assert.equal(first.destroyed,true,'cliente da falha de autenticação destruído');
  // Invalid session no longer sits on an error screen: it starts fresh by
  // itself so the library lands on the QR flow (here the fake goes ready).
  const end=Date.now()+3000;
  while(clients.length<2&&Date.now()<end)await sleep(10);
  assert.equal(clients.length,2,'nova conexão automática cria um cliente novo, sem clique');
  await activateManually(whatsapp);
  clients[1].emit('message',incoming('after-auth-failure',{body:'Boa Tarde'}));
  assert.equal((await nextSent(clients[1])).content,'Recebi sua mensagem: Boa Tarde');
});

// Production 23/12/2026: after a night ready, initialize() rejected with a
// bare "TypeError" in 2-3s and the log held only the error name. A start
// failure must log the full sanitized error, retry with bounded backoff,
// destroy the leftover client, clear stale profile locks, preserve the
// accumulated stats/baseline/attestation, and only then offer the
// clear-session path on screen.
test('initialize TypeError retries with backoff, logs sanitized detail and preserves stats and attestation',async t=>{
  let failuresLeft=0;
  const {clients,whatsapp,store}=world(t,{
    whatsappOptions:{startRetryDelaysMs:[5,5]},
    clientSetup:client=>{
      const original=client.initialize.bind(client);
      client.initialize=async()=>{
        if(failuresLeft>0){failuresLeft--;throw new TypeError('Cannot read properties of undefined (reading setUserAgent) at /app/data/tenants/tenant-secret-id/whatsapp/session-oficina for 5511999999999@c.us');}
        return original();
      };
    }
  });
  await whatsapp.start('manual');
  clients[0].emit('message',incoming('before-failure-history',{body:'antiga'}));
  await activateManually(whatsapp);
  assert.equal(whatsapp.status().syncStats.quarantine,1);
  await whatsapp.stop();
  failuresLeft=1;
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  try{await whatsapp.start('restore');await waitStatus(whatsapp,'ready');}finally{console.log=originalLog;}
  assert.equal(clients.length,3,'falha destruiu o cliente e o retry criou outro');
  assert.equal(clients[1].destroyed,true,'cliente do initialize falho destruído, sem dois Chromiums');
  assert.equal(whatsapp.status().syncStats.quarantine,1,'contadores não zeram em reconexão do mesmo número');
  assert.equal(whatsapp.status().status,'ready','mesma sessão já ativada retoma sozinha após a quarentena, sem reativação manual');
  const failed=logs.map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(entry=>entry?.event==='client_start_failed');
  assert.equal(failed.length,1);
  assert.equal(failed[0].name,'TypeError');
  assert.match(failed[0].message,/setUserAgent/,'mensagem do erro registrada, não só o nome');
  assert.equal(failed[0].reason,'restore','motivo do start registrado');
  assert.equal(failed[0].willRetry,true);
  assert.doesNotMatch(JSON.stringify(failed[0]),/tenant-secret-id|5511999999999/,'log sem id de tenant nem número');
  const audit=store.one("SELECT entity AS detail FROM audit WHERE action='whatsapp_start_failed' ORDER BY created_at DESC LIMIT 1");
  assert.ok(audit&&JSON.parse(audit.detail).message.includes('setUserAgent'),'audit com erro completo sanitizado');
  assert.doesNotMatch(audit.detail,/tenant-secret-id|5511999999999/);
});

test('exhausted initialize retries land on error with clear-session path; clearing erases only the session',async t=>{
  const {clients,whatsapp,store,directory}=world(t,{
    whatsappOptions:{startRetryDelaysMs:[5]},
    clientSetup:client=>{client.initialize=async()=>{throw new TypeError('SingletonLock profile locked by another browser');};}
  });
  const sessionDir=path.join(directory,'whatsapp','session-oficina');
  fs.mkdirSync(sessionDir,{recursive:true});
  fs.writeFileSync(path.join(sessionDir,'SingletonLock'),'stale');
  fs.writeFileSync(path.join(sessionDir,'keep-marker'),'x');
  store.run("INSERT INTO whatsapp_sync_meta(key,value,updated_at) VALUES('baseline_complete','1',?)",new Date().toISOString());
  await whatsapp.start('manual');
  await waitStatus(whatsapp,'error');
  assert.equal(clients.length,2,'tentativa inicial + um retry limitado');
  assert.ok(clients.every(client=>client.destroyed),'nenhum cliente residual');
  assert.equal(fs.existsSync(path.join(sessionDir,'SingletonLock')),false,'lock residual do perfil limpo antes de iniciar');
  const status=whatsapp.status();
  assert.equal(status.errorKind,'session-lock');
  assert.equal(status.sessionResetAvailable,true,'tela pode oferecer limpar a sessão');
  assert.match(status.error,/Limpar sessão e gerar novo QR/,'orientação acionável em português');
  await whatsapp.stop(true);
  assert.equal(fs.existsSync(sessionDir),false,'limpar sessão apaga o perfil salvo para gerar QR novo');
  assert.equal(store.one("SELECT value FROM whatsapp_sync_meta WHERE key='baseline_complete'"),undefined,'atestação limpa: próxima conexão exige ativação manual');
  assert.equal(whatsapp.status().syncStats.quarantine,0,'contadores zeram só após desconexão explícita');
});

test('error screen offers clear-session and start reasons are wired',async()=>{
  const settings=fs.readFileSync(new URL('../src/settings.jsx',import.meta.url),'utf8');
  assert.match(settings,/Limpar sessão e gerar novo QR/);
  assert.match(settings,/'error'\]\.includes\(wa\.status\)/,'botão de limpar sessão visível no estado de erro');
  const app=fs.readFileSync(new URL('../server/app.js',import.meta.url),'utf8');
  assert.match(app,/wa\.start\('manual'\)/);assert.match(app,/wa\.restart\(\)/,'restart do painel passa pela guarda de dono único');
  const platform=fs.readFileSync(new URL('../server/platform.js',import.meta.url),'utf8');
  assert.match(platform,/wa\.start\('restore'\)/);
});

// Production 23/12/2026 09:11 BRT, cause named by the new log: the
// library inject() waits only for window.Debug.VERSION, then
// setDeviceName reads '.info' of window.require('WAWebMiscBrowserUtils'),
// which is still null while WhatsApp Web loads its modules. The cosmetic
// device label killed initialize() before QR/auth, every retry alike.
test('exact production stack (null info in Client.js) is classified store-not-ready with page state',async t=>{
  const {whatsapp}=world(t,{
    whatsappOptions:{startRetryDelaysMs:[5]},
    clientSetup:client=>{
      client.pupPage={evaluate:async()=>({path:'/login/',readyState:'complete',hasDebug:true,hasBrowserUtils:false,hasSocket:false,hasConn:false,socketState:null})};
      client.initialize=async()=>{
        const e=new TypeError("Cannot read properties of null (reading 'info')");
        e.stack="TypeError: Cannot read properties of null (reading 'info')\n    at evaluate (Client.js:1317:33)\n    at #evaluate (ExecutionContext.js:391:56)";
        throw e;
      };
    }
  });
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  try{await whatsapp.start('restore');await waitStatus(whatsapp,'error');}finally{console.log=originalLog;}
  assert.equal(whatsapp.status().errorKind,'store-not-ready','stack conhecido nunca cai em unknown');
  const failed=logs.map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(entry=>entry?.event==='client_start_failed');
  assert.ok(failed.length>=1);
  assert.equal(failed[0].kind,'store-not-ready');
  assert.equal(failed[0].page.path,'/login/','estado da página no log: sessão deslogada');
  assert.equal(failed[0].page.hasBrowserUtils,false);
  assert.equal(failed[0].page.hasSocket,false);
});

test('delayed Store module: device name waits, then initialize proceeds to ready',async t=>{
  let probes=0,deviceNameSet=false;
  const {clients,whatsapp}=world(t,{
    whatsappOptions:{storeReadyTimeoutMs:2000,storeReadyPollMs:5},
    clientSetup:client=>{
      client.pupPage={evaluate:async()=>({path:'/',readyState:'complete',hasDebug:true,hasBrowserUtils:++probes>3,hasSocket:true,hasConn:true,socketState:'CONNECTED'})};
      // The library's own setDeviceName, fatal while the module is null.
      client.setDeviceName=async()=>{if(probes<=3)throw new TypeError("Cannot read properties of null (reading 'info')");deviceNameSet=true;};
      client.initialize=async()=>{await client.setDeviceName('MotoBot Oficina','Chrome');client.emit('ready');};
    }
  });
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  try{await whatsapp.start('restore');await waitStatus(whatsapp,'syncing');}finally{console.log=originalLog;}
  assert.equal(deviceNameSet,true,'nome do aparelho aplicado quando o módulo registrou');
  assert.equal(clients.length,1,'sem retry: o carregamento lento foi absorvido no initialize');
  assert.ok(logs.some(line=>line.includes('client_device_name_set')),'log da fase de espera do Store');
  await activateManually(whatsapp);
});

test('Store module never registers (logged-out page): label skipped, QR flow still opens',async t=>{
  const {whatsapp}=world(t,{
    whatsappOptions:{storeReadyTimeoutMs:30,storeReadyPollMs:5},
    clientSetup:client=>{
      client.pupPage={evaluate:async()=>({path:'/login/',readyState:'complete',hasDebug:true,hasBrowserUtils:false,hasSocket:false,hasConn:false,socketState:null})};
      client.setDeviceName=async()=>{throw new TypeError("Cannot read properties of null (reading 'info')");};
      client.initialize=async()=>{await client.setDeviceName('MotoBot Oficina','Chrome');client.emit('qr','qr-de-teste');};
    }
  });
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  try{await whatsapp.start('manual');await waitStatus(whatsapp,'qr');}finally{console.log=originalLog;}
  assert.equal(whatsapp.status().status,'qr','sessão deslogada cai no QR, não em loop de erro');
  assert.ok(logs.some(line=>line.includes('client_device_name_skipped')),'rótulo cosmético pulado com log');
  assert.ok(logs.some(line=>line.includes('client_qr')),'fase do QR registrada com tempo');
});

test('auth_failure starts fresh automatically and lands on QR',async t=>{
  let first=true;
  const {clients,whatsapp}=world(t,{
    whatsappOptions:{startRetryDelaysMs:[5]},
    clientSetup:client=>{
      client.initialize=async()=>{
        if(first){first=false;client.emit('auth_failure','session invalid');return;}
        client.emit('qr','qr-novo');
      };
    }
  });
  await whatsapp.start('restore');
  await waitStatus(whatsapp,'qr');
  assert.equal(clients.length,2,'sessão inválida destruída e cliente novo criado sem clique');
  assert.equal(clients[0].destroyed,true);
});

test('retry screen has no competing connect button and one clear text',async()=>{
  const settings=fs.readFileSync(new URL('../src/settings.jsx',import.meta.url),'utf8');
  assert.match(settings,/Tentando conectar…/,'botão mostra a tentativa em andamento');
  assert.match(settings,/disabled=\{busy\|\|wa\.status==='syncing'\|\|starting\|\|wa\.status==='qr'\}/,'conectar desabilitado durante starting/retry/QR');
  assert.match(settings,/nova tentativa automática acontece sem precisar clicar/);
  const whatsappSource=fs.readFileSync(new URL('../server/whatsapp.js',import.meta.url),'utf8');
  assert.match(whatsappSource,/store-not-ready/);
  assert.match(whatsappSource,/sessão do WhatsApp está deslogada e a página de login não abriu o QR code/,'texto verdadeiro para /login/: sessão deslogada, não carregando');
  assert.doesNotMatch(whatsappSource,/Nova tentativa automática em \$\{[^}]+\}s \(tentativa \$\{[^}]+\}\)\. \$\{START_ERROR_GUIDANCE/,'banner sem duplicar a orientação');
});

// Production 23/12/2026 after the device-name guard: logged-out sessions
// land on /login/ where WAWebSocketModel/WAWebMiscBrowserUtils never
// register (hasConn=true, hasSocket=false). inject() died in
// ExposeAuthStore (Client.js:144) reading '.Socket' of null and the QR
// the page rendered never reached the panel. The fallback reads the QR
// payload from [data-ref], emits it stably, and re-runs inject once the
// modules register after pairing.
test('login page without Socket/BrowserUtils: QR from DOM, stable, then inject recovers to sync',async t=>{
  let injectCalls=0,domProbes=0;
  const {clients,whatsapp}=world(t,{
    whatsappOptions:{loginQrPollMs:5,loginQrTimeoutMs:5000,storeReadyTimeoutMs:30,storeReadyPollMs:5},
    clientSetup:client=>{
      client.pupPage={evaluate:async fn=>{
        if(String(fn).includes('data-ref')){
          domProbes++;
          return domProbes>4
            ?{path:'/',qr:null,hasSocket:true}
            :{path:'/login/',qr:'ref-dom,static,identity,adv,platform',hasSocket:false};
        }
        return domProbes>4
          ?{path:'/',readyState:'complete',hasDebug:true,hasBrowserUtils:true,hasSocket:true,hasConn:true,socketState:'CONNECTED'}
          :{path:'/login/',readyState:'complete',hasDebug:true,hasBrowserUtils:false,hasSocket:false,hasConn:true,socketState:null};
      }};
      client.inject=async()=>{
        injectCalls++;
        if(injectCalls===1){
          const e=new TypeError("Cannot read properties of null (reading 'Socket')");
          e.stack="TypeError: Cannot read properties of null (reading 'Socket')\n    at evaluate (Client.js:144:28)";
          throw e;
        }
      };
      client.initialize=async()=>{await client.inject();client.emit('ready');};
    }
  });
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  const seen=new Set();
  try{
    await whatsapp.start('restore');
    const end=Date.now()+3000;
    while(Date.now()<end&&whatsapp.status().status!=='syncing'){seen.add(whatsapp.status().status);await sleep(5);}
    seen.add(whatsapp.status().status);
  }finally{console.log=originalLog;}
  assert.ok(seen.has('qr'),'QR do DOM chegou à tela mesmo sem Socket');
  assert.equal(whatsapp.status().status,'syncing','após parear, inject recuperou e entrou em quarentena');
  assert.equal(clients.length,1,'um único cliente, sem restart concorrente');
  assert.equal(clients[0].destroyed,false);
  assert.ok(logs.some(line=>line.includes('client_inject_login_fallback')),'fallback de login registrado');
  assert.ok(logs.some(line=>line.includes('client_qr_dom')),'QR do DOM registrado sem o payload');
  assert.ok(logs.some(line=>line.includes('client_inject_recovered')),'recuperação do inject registrada');
  assert.ok(!logs.some(line=>line.includes('client_start_failed')),'initialize não falhou: QR não foi derrubado');
  assert.ok(!logs.join(' ').includes('ref-dom'),'payload do QR nunca vai para o log');
  await activateManually(whatsapp);
});

test('QR on screen is never torn down by late initialize failure or concurrent starts',async t=>{
  const {clients,whatsapp}=world(t,{
    whatsappOptions:{startRetryDelaysMs:[5]},
    clientSetup:client=>{
      client.initialize=async()=>{
        client.emit('qr','qr-estavel,static,identity,adv,platform');
        await sleep(20);
        const e=new TypeError("Cannot read properties of null (reading 'Socket')");
        e.stack="TypeError: Cannot read properties of null (reading 'Socket')\n    at evaluate (Client.js:144:28)";
        throw e;
      };
    }
  });
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  try{
    await whatsapp.start('restore');
    await waitStatus(whatsapp,'qr');
    const qrBefore=whatsapp.status().qr;
    assert.ok(qrBefore,'QR visível');
    await sleep(80);
    assert.equal(whatsapp.status().status,'qr','falha tardia do initialize não derruba o QR');
    assert.equal(whatsapp.status().qr,qrBefore,'QR estável, sem sobrescrita por retry');
    assert.equal(clients[0].destroyed,false,'cliente do QR não destruído');
    await whatsapp.start('restart');
    await whatsapp.start('restore');
    assert.equal(clients.length,1,'starts concorrentes coalescidos num único cliente');
    assert.equal(whatsapp.status().status,'qr');
  }finally{console.log=originalLog;}
  assert.ok(logs.some(line=>line.includes('client_start_failed_after_qr')),'falha tardia registrada e ignorada');
  assert.ok(logs.some(line=>line.includes('client_start_coalesced')),'start concorrente registrado como coalescido');
  const qrLog=logs.map(line=>{try{return JSON.parse(line);}catch{return null;}}).find(entry=>entry?.event==='client_qr');
  assert.ok(qrLog?.startId,'log do QR correlacionável por startId, sem id de tenant');
});

test('QR refresh replaces the code in place and screen has no competing button',async t=>{
  const {clients,whatsapp}=world(t,{
    clientSetup:client=>{client.initialize=async()=>{client.emit('qr','qr-um,static,identity,adv,platform');};}
  });
  await whatsapp.start('manual');
  await waitStatus(whatsapp,'qr');
  const first=whatsapp.status().qr;
  clients[0].emit('qr','qr-dois,static,identity,adv,platform');
  const end=Date.now()+2000;
  while(Date.now()<end&&whatsapp.status().qr===first)await sleep(5);
  assert.equal(whatsapp.status().status,'qr');
  assert.notEqual(whatsapp.status().qr,first,'QR renovado substitui o anterior na mesma tela');
  const settings=fs.readFileSync(new URL('../src/settings.jsx',import.meta.url),'utf8');
  assert.match(settings,/Aguardando leitura do QR/,'botão mostra a espera da leitura');
  assert.match(settings,/wa\.status==='qr'\}/,'conectar desabilitado durante o QR, sem restart concorrente');
  assert.match(settings,/Mantenha o app aberto no celular até a sincronização terminar/,'orientação de manter o app aberto');
});

// Production 23/12 full log: a live client emitting QR every ~20s while a
// second start/retry cycle failed on Socket and overwrote the panel to
// starting/error, hiding the QR. One owner per saved session, process
// wide: a duplicate runtime/start/restart coalesces into the live owner,
// never creates a second Chromium and never overwrites qr/ready.
test('duplicate runtime for same session coalesces into live QR owner',async t=>{
  const {clients,whatsapp,store,core,bot}=world(t,{
    clientSetup:client=>{client.initialize=async()=>{client.emit('qr','qr-vivo,static,identity,adv,platform');};}
  });
  await whatsapp.start('restore');
  await waitStatus(whatsapp,'qr');
  const qrBefore=whatsapp.status().qr;
  let duplicateClients=0;
  const duplicate=createWhatsApp(store,core,bot,{clientFactory:()=>{duplicateClients++;return new FakeClient();},syncSnapshotMs:10,syncStableMs:40});
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  try{
    const viaDuplicate=await duplicate.start('retry',3);
    assert.equal(viaDuplicate.status,'qr','start do runtime duplicado devolve o QR vivo');
    const viaRestart=await duplicate.restart();
    assert.equal(viaRestart.status,'qr','restart duplicado não mata o QR vivo');
    const viaOwnRestart=await whatsapp.restart();
    assert.equal(viaOwnRestart.status,'qr','restart do próprio dono com QR vivo coalesce');
  }finally{console.log=originalLog;}
  assert.equal(duplicateClients,0,'nenhum segundo Chromium/cliente criado');
  assert.equal(clients.length,1);
  assert.equal(clients[0].destroyed,false,'cliente vivo em QR não destruído');
  assert.equal(whatsapp.status().qr,qrBefore,'QR visível e estável na tela');
  assert.ok(logs.some(line=>line.includes('client_start_coalesced')&&line.includes('duplicateRuntime')),'coalescência registrada com motivo');
  assert.ok(logs.every(line=>{try{return !!JSON.parse(line).segment;}catch{return true;}}),'log traz segmento para separar tenants sem id');
});

// Production 23/12: "Pronto para ativar" ~1 minute after the QR scan on a
// large account, while old messages kept arriving in bursts minutes later.
// 60s of silence alone must not release the quarantine anymore.
test('bursts with pauses longer than the base silence do not release ready early',async t=>{
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:60,syncSnapshotMs:10,syncMinMs:120,syncQuietLongMs:300,syncBurstGapMs:40}});
  await whatsapp.start();
  const client=clients[0];
  client.emit('message',incoming('burst-1',{body:'antiga',phone:'5511933331001'}));
  await sleep(90); // pause longer than the 60ms base silence, still syncing time
  client.emit('message',incoming('burst-2',{body:'antiga',phone:'5511933331002'}));
  await sleep(150); // > base silence and > minimum time, but burst evidence demands the long silence
  assert.equal(whatsapp.status().status,'syncing','rajada com pausa longa não libera pronto pelo silêncio base');
  assert.ok(whatsapp.status().syncBursts>=1,'rajada detectada e exposta para a tela');
  assert.equal(whatsapp.status().syncQuietTargetMs,300,'silêncio exigido sobe após rajada');
  assert.equal(client.sent.length,0);
  await waitStatus(whatsapp,'awaiting_activation',3000);
  assert.equal(client.sent.length,0,'zero respostas durante as rajadas');
});

test('minimum sync time holds ready even with total silence; loading progress is evidence, not proof alone',async t=>{
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:60,syncSnapshotMs:10,syncMinMs:400,syncQuietLongMs:300,syncBurstGapMs:10000}});
  await whatsapp.start();
  const client=clients[0];
  client.emit('loading_screen',40);
  await sleep(150);
  assert.equal(whatsapp.status().status,'syncing','silêncio total não libera antes do tempo mínimo');
  assert.equal(whatsapp.status().syncLoadingPercent,40,'progresso exposto para a tela');
  // Production 23/12 ~10:00: loading_screen at 100% released "pronto" in
  // ~1 minute. 100% is evidence, never a shortcut past the minimum.
  client.emit('loading_screen',100);
  await sleep(120);
  assert.equal(whatsapp.status().status,'syncing','carregamento em 100% não encurta o tempo mínimo');
  assert.ok(whatsapp.status().syncMinRemainingMs>0,'tela recebe a contagem regressiva do mínimo');
  await waitStatus(whatsapp,'awaiting_activation',3000);
  assert.equal(client.sent.length,0);
  const settings=fs.readFileSync(new URL('../src/settings.jsx',import.meta.url),'utf8');
  assert.match(settings,/syncMinRemainingMs/,'tela mostra quanto falta do tempo mínimo');
  assert.match(settings,/syncQuietRemainingMs/,'tela mostra quanto falta do silêncio');
  assert.match(settings,/syncLong&&!\(wa\.syncMinRemainingMs>0\)/,'Ativar mesmo assim só depois do mínimo');
});

test('attested reconnect respects the minimum; late relevant event resets silence, not elapsed minimum',async t=>{
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:60,syncSnapshotMs:10,syncMinMs:400,syncQuietLongMs:300,syncBurstGapMs:10000}});
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  try{await whatsapp.start();clients[0].emit('authenticated');clients[0].emit('authenticated');clients[0].emit('authenticated');}finally{console.log=originalLog;}
  assert.equal(logs.filter(line=>line.includes('client_authenticated')).length,1,'client_authenticated repetido é deduplicado no log');
  await waitStatus(whatsapp,'awaiting_activation',3000);
  clients[0].emit('message',incoming('late-after-ready',{body:'antiga tardia',phone:'5511933332001'}));
  await sleep(60);
  assert.equal(whatsapp.status().status,'syncing','texto desconhecido tardio derruba o pronto');
  const rejected=await whatsapp.activate();
  assert.equal(rejected.activateRejected?.reason,'late-relevant-event','clique na transição é rejeitado com motivo');
  assert.match(rejected.activateRejected.message,/Voltou a sincronizar/,'tela recebe a verdade e quanto falta');
  await sleep(320); // long silence satisfied; elapsed minimum was already met and is not restarted by one event
  assert.equal(whatsapp.status().status,'awaiting_activation','silêncio longo libera de novo sem reiniciar o mínimo já cumprido');
  await activateManually(whatsapp);
  await whatsapp.stop();
  await whatsapp.start('restore');
  const client=clients[clients.length-1];
  client.emit('loading_screen',100);
  await sleep(150);
  assert.equal(whatsapp.status().status,'syncing','reconexão do mesmo número atestado não retoma antes do mínimo');
  await waitStatus(whatsapp,'ready',3000);
  // Late loading after a fresh ready cycle: full criterion from the event.
  await whatsapp.stop();
  await whatsapp.start('manual');
  const client2=clients[clients.length-1];
  await waitStatus(whatsapp,'ready',3000);
  client2.emit('ready');
  await sleep(20);
  assert.equal(whatsapp.status().status,'syncing','reload com atendimento ativo entra na janela curta de guarda');
  await waitStatus(whatsapp,'ready',3000);
  assert.equal(client.sent.length+client2.sent.length,0,'zero respostas em todos os ciclos');
});

test('history seen/baseline writes are batched, dedupe still immediate, panel status stays cheap',async t=>{
  const {store,clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:500,syncSnapshotMs:10,syncMinMs:0,seenFlushMs:60000,seenFlushBatch:1000}});
  await whatsapp.start();
  const client=clients[0];
  for(let index=0;index<300;index++)client.emit('message',incoming('batch-old-'+index,{body:'antiga',phone:'551193333'+String(index).padStart(4,'0')}));
  await sleep(120);
  assert.equal(client.sent.length,0,'zero respostas no carregamento em lote');
  const during=whatsapp.status();
  assert.equal(during.syncStats.quarantine,300,'descartes contados sem escrever um a um');
  assert.ok(during.syncPendingSeen>0,'escrita de vistos em lote pendente, não por evento');
  assert.equal(store.one('SELECT COUNT(*) n FROM whatsapp_seen_messages').n,0,'nenhuma transação por mensagem descartada');
  // Duplicate inside the pending batch is still deduped from memory.
  client.emit('message',incoming('batch-old-0',{body:'antiga',phone:'5511933330000'}));
  await sleep(30);
  assert.equal(whatsapp.status().syncStats.quarantine,300,'duplicada em lote não conta de novo');
  await activateManually(whatsapp);
  assert.equal(store.one('SELECT COUNT(*) n FROM whatsapp_seen_messages').n,300,'lote persistido ao concluir a sincronização');
  assert.ok(store.one('SELECT COUNT(*) n FROM whatsapp_chat_baseline').n>=300,'linha de base persistida em lote');
  const settings=fs.readFileSync(new URL('../src/settings.jsx',import.meta.url),'utf8');
  const main=fs.readFileSync(new URL('../src/main.jsx',import.meta.url),'utf8');
  assert.match(settings,/syncLoadingPercent/,'tela mostra progresso honesto da sincronização');
  assert.match(settings,/última mensagem antiga há/,'tela mostra há quanto tempo chegou a última antiga');
  assert.doesNotMatch(settings,/passaram 60 segundos sem chegar mensagem antiga/,'tela não promete pronto por 60s sozinho');
  assert.match(main,/syncing&&Date\.now\(\)-lastHeavyLoad<60000/,'estado pesado do painel espaçado durante a sincronização');
});

// VPS banner 23/12: 32 zombie processes with low load/memory. Browser
// teardown must wait for the child exit (reap), not kill and forget.
test('destroying a client reaps the browser process instead of leaving a zombie',async t=>{
  const {clients,whatsapp}=world(t,{clientSetup:client=>{
    const proc=new EventEmitter();
    proc.exitCode=null;proc.kills=[];
    proc.kill=signal=>{proc.kills.push(signal);proc.exitCode=0;proc.emit('exit',0,signal);return true;};
    client.pupBrowser={process:()=>proc};
    client.browserProc=proc;
    client.destroy=async()=>{client.destroyed=true;};
  }});
  await whatsapp.start();
  await activateManually(whatsapp);
  await whatsapp.stop();
  assert.equal(clients[0].destroyed,true);
  assert.ok(clients[0].browserProc.kills.includes('SIGTERM'),'browser encerrado com espera de saída');
  assert.equal(clients[0].browserProc.exitCode,0,'processo filho reaproveitado/reaped, não zumbi');
});

// Production 23/12 10:14 BRT (d523bed): pronto legítimo aos 271s com
// loadingPercent travado em 99 foi derrubado 5s depois por 1 evento
// esparso, o clique em ativar caiu na transição sem efeito nem explicação,
// e client_ready_again zerou todos os relógios. Eventos system/noText e
// vistos não podem reiniciar critério; ready_again da mesma sessão
// preserva elapsed/quiet com só uma janela curta de guarda.
test('sparse system/no-text pings and ready_again do not knock down a legitimate pronto at loading 99',async t=>{
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:60,syncSnapshotMs:10,syncMinMs:180,syncQuietLongMs:180,syncBurstGapMs:30}});
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  try{
    await whatsapp.start();
    const client=clients[0];
    client.emit('loading_screen',99);
    client.emit('message',incoming('sparse-old-1',{body:'antiga',phone:'5511933333001'}));
    await sleep(80);
    client.emit('message',incoming('sparse-old-2',{body:'antiga',phone:'5511933333002'}));
    await waitStatus(whatsapp,'awaiting_activation',3000);
    assert.equal(whatsapp.status().syncLoadingPercent,99,'loading travado em 99 não bloqueia após mínimo+silêncio');
    // The exact production knockdown candidates: system + no-text pings.
    client.emit('message',incoming('sparse-sys-1',{body:'',type:'e2e_notification',phone:'5511933333003'}));
    client.emit('message',incoming('sparse-notext-1',{body:'',type:'chat',phone:'5511933333004'}));
    await sleep(40);
    assert.equal(whatsapp.status().status,'awaiting_activation','ping system/noText não derruba o pronto');
    assert.ok(whatsapp.status().syncIrrelevantEvents>=2,'pings irrelevantes contados sem reset');
    // Reload of the same session: clocks preserved, short guard only.
    const elapsedBefore=whatsapp.status().syncElapsedMs;
    client.emit('ready');
    await sleep(20);
    assert.equal(whatsapp.status().status,'awaiting_activation','ready_again da mesma sessão preserva o pronto');
    assert.ok(whatsapp.status().syncElapsedMs>=elapsedBefore,'elapsed não zera no ready_again');
    const guarded=await whatsapp.activate();
    assert.equal(guarded.activateRejected?.reason,'reload-guard','clique durante a guarda é rejeitado com motivo visível');
    client.emit('message',incoming('sparse-sys-2',{body:'',type:'protocol',phone:'5511933333005'}));
    await sleep(90); // guard (60) expires; irrelevant ping did not extend silence
    await whatsapp.activate();
    assert.equal(whatsapp.status().status,'ready','ativa após a guarda sem novo ciclo completo');
    assert.equal(client.sent.length,0,'zero respostas para histórico e pings');
    const parsed=logs.map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(Boolean);
    assert.ok(parsed.some(entry=>entry.event==='sync_event_ignored'),'ping ignorado nomeado no log');
    assert.ok(parsed.some(entry=>entry.event==='client_ready_again_preserved'),'ready_again preservado nomeado no log');
    assert.ok(parsed.some(entry=>entry.event==='activate_rejected'&&entry.reason==='reload-guard'),'activate_rejected com motivo no log');
    const settings=fs.readFileSync(new URL('../src/settings.jsx',import.meta.url),'utf8');
    assert.match(settings,/activateRejected/,'tela mostra o motivo da rejeição do clique');
  }finally{console.log=originalLog;}
});


// Production 23/12 ~10:51 BRT: force-activated after the long-loading cap,
// screen "Conectado", then genuine new messages in existing chats got no
// reply and no log named why. Force activation must attend a genuine
// message in a baselined chat exactly once; replay stays unanswered.
test('force activation after long loading attends genuine message in existing chat once, replay never',async t=>{
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  t.after(()=>{console.log=originalLog;});
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:5000,syncSnapshotMs:10,syncMaxMs:120,syncMinMs:100}});
  await whatsapp.start();
  const client=clients[0];
  client.emit('message',incoming('force2-history',{body:'antiga'}));
  await sleep(160);
  assert.equal(whatsapp.status().syncLong,true);
  await whatsapp.activate(true);
  assert.equal(whatsapp.status().status,'ready');
  assert.equal(whatsapp.status().attendanceActive,true,'atendimento ativo de verdade após força');
  assert.equal(whatsapp.status().attendanceReason,'active');
  client.emit('message',incoming('force2-history',{body:'antiga'}));
  client.emit('message',incoming('force2-genuine',{body:'Bom dia'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Bom dia','genuína em conversa existente respondida');
  client.emit('message',incoming('force2-genuine',{body:'Bom dia'}));
  await sleep(100);
  assert.equal(client.sent.length,1,'duplicada não responde duas vezes e replay não responde');
  const parsed=logs.map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(Boolean);
  assert.ok(parsed.some(e=>e.event==='message_attended'),'mensagem atendida logada');
  assert.ok(parsed.some(e=>e.event==='message_replied'),'resposta logada');
  assert.ok(parsed.some(e=>e.event==='message_discarded'&&e.reason==='seen-duplicate'),'descarte pós-ativação logado com motivo');
});

// The silent killer: master-panel defaults (autoReply off, test scope with
// no test phone) made "Conectado" lie. Status must name it, the screen must
// show it, and every discarded genuine message must log the reason.
test('auto-reply off and empty test scope are named in status, screen and discard log',async t=>{
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  t.after(()=>{console.log=originalLog;});
  const off=world(t,{settings:{autoReply:false,replyScope:'all'}});
  await off.whatsapp.start();
  await activateManually(off.whatsapp);
  assert.equal(off.whatsapp.status().attendanceActive,false);
  assert.equal(off.whatsapp.status().attendanceReason,'auto-reply-off');
  off.clients[0].emit('message',incoming('off-genuine',{body:'Bom dia'}));
  await sleep(100);
  assert.equal(off.clients[0].sent.length,0);
  const scoped=world(t,{settings:{autoReply:true,replyScope:'test',testPhone:''}});
  await scoped.whatsapp.start();
  await activateManually(scoped.whatsapp);
  assert.equal(scoped.whatsapp.status().attendanceActive,false);
  assert.equal(scoped.whatsapp.status().attendanceReason,'test-scope-empty');
  scoped.clients[0].emit('message',incoming('scoped-genuine',{body:'Bom dia'}));
  await sleep(100);
  assert.equal(scoped.clients[0].sent.length,0);
  const parsed=logs.map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(Boolean);
  assert.ok(parsed.some(e=>e.event==='message_discarded'&&e.reason==='auto-reply-off'),'descarte por autoReply desligado nomeado');
  assert.ok(parsed.some(e=>e.event==='message_discarded'&&e.reason==='test-scope-empty'),'descarte por escopo de teste vazio nomeado');
  const settings=fs.readFileSync(new URL('../src/settings.jsx',import.meta.url),'utf8');
  assert.match(settings,/Conectado sem atendimento/,'badge não diz só Conectado quando não atende');
  assert.match(settings,/respostas automáticas estão desativadas/,'tela explica autoReply desligado');
  assert.match(settings,/nenhum telefone de teste está configurado/,'tela explica escopo de teste vazio');
});

// Reload guard judgement: a large unknown burst during the guard is replay
// and is quarantined; attendance resumes only by the full criterion.
test('large burst during reload guard is quarantined as replay, not attended',async t=>{
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:60,syncSnapshotMs:10}});
  await whatsapp.start();
  const client=clients[0];
  await activateManually(whatsapp);
  client.emit('message',incoming('guard-genuine-0',{body:'Boa Tarde'}));
  await nextSent(client);
  client.emit('ready');
  await sleep(20);
  assert.equal(whatsapp.status().attendanceReason,'reload-guard');
  for(let i=0;i<10;i++)client.emit('message',incoming('guard-replay-'+i,{body:'antiga',phone:'551194444000'+i}));
  await sleep(150);
  assert.equal(client.sent.length,1,'rajada de replay na guarda não é respondida');
  assert.equal(whatsapp.status().status,'syncing','rajada grande volta ao critério completo');
  await waitStatus(whatsapp,'ready',3000);
  await sleep(60);
  assert.equal(client.sent.length,1,'replay quarentenado continua sem resposta após retomar');
  client.emit('message',incoming('guard-genuine-1',{body:'Bom dia'}));
  assert.equal((await nextSent(client,1)).content,'Recebi sua mensagem: Bom dia');
});

// Production 23/12 11:07 BRT: restore without QR, ~3min sync,
// auto-activation (attendance active on screen), genuine message in an
// existing chat, and NO log line at all. Entry must be instrumented
// before the serial chain, 'message_create' must rescue a genuine
// message whose 'message' emission is lost/mislabelled after restore,
// the create+message pair must answer exactly once, replay never.
test('restore auto-activation attends genuine via message_create once, with entry logs; replay never',async t=>{
  const logs=[];const originalLog=console.log;console.log=(...args)=>logs.push(args.join(' '));
  t.after(()=>{console.log=originalLog;});
  const {clients,whatsapp}=world(t,{whatsappOptions:{syncStableMs:40,syncSnapshotMs:10}});
  await whatsapp.start();
  clients[0].emit('message',incoming('restore-history',{body:'antiga'}));
  await activateManually(whatsapp);
  await whatsapp.stop();
  await whatsapp.start('restore');
  const client=clients[1];
  client.emit('message',incoming('restore-history',{body:'antiga'}));
  await waitStatus(whatsapp,'ready');
  assert.equal(whatsapp.status().attendanceActive,true,'auto-ativação após restore com atendimento ativo');
  await sleep(60);
  assert.equal(client.sent.length,0,'replay da restauração sem resposta');
  // Genuine arrives ONLY as message_create (lost 'message' emission).
  client.emit('message_create',incoming('restore-genuine',{body:'Olá'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Olá','genuína via message_create respondida');
  // The library pair (create then message, same id) answers once.
  client.emit('message_create',incoming('restore-pair',{body:'Bom dia'}));
  client.emit('message',incoming('restore-pair',{body:'Bom dia'}));
  assert.equal((await nextSent(client,1)).content,'Recebi sua mensagem: Bom dia');
  await sleep(80);
  assert.equal(client.sent.length,2,'par create+message responde uma única vez');
  // Own/group events are named discards, never silent, never answered.
  const own=incoming('restore-own',{body:'eu mesmo'});own.fromMe=true;
  client.emit('message_create',own);
  client.emit('message',incoming('restore-group',{body:'grupo',from:'120363000000000000@g.us'}));
  await sleep(60);
  assert.equal(client.sent.length,2,'própria e grupo sem resposta');
  const parsed=logs.map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(Boolean);
  assert.ok(parsed.some(e=>e.event==='client_listeners_attached'&&e.messageCreateListeners>=1),'listeners nomeados no log');
  assert.ok(parsed.some(e=>e.event==='message_event'&&e.source==='message_create'),'entrada bruta logada antes da fila');
  assert.ok(parsed.some(e=>e.event==='message_received'),'recebimento logado');
  assert.ok(parsed.some(e=>e.event==='message_replied'&&typeof e.latencyMs==='number'),'resposta com latência logada');
  assert.ok(parsed.some(e=>e.event==='message_discarded'&&e.reason==='seen-duplicate'),'duplicada do par nomeada');
  assert.ok(parsed.some(e=>e.event==='message_discarded'&&e.reason==='own-message'),'própria nomeada, não silenciosa');
  assert.ok(!parsed.some(e=>e.event==='message_event'&&e.fromKind==='group'),'grupo agregado, sem linha por evento');
});

test('genuine message lost by the library (no event) is rescued once by reconciliation; old history never',async t=>{
  const phone='5511999997777';
  const lost=incoming('lost-genuine',{body:'40 pessoas, com decoração',phone});
  const old=incoming('old-history',{body:'mensagem antiga',phone,timestamp:Math.floor(Date.now()/1000)-86400});
  const chat={id:{_serialized:`${phone}@c.us`},isGroup:false,unreadCount:2,fetchMessages:async()=>[lost,old]};
  const {clients,whatsapp}=world(t,{chats:[chat],whatsappOptions:{reconcileMs:60000}});
  await whatsapp.start();
  const client=clients[0];
  await activateManually(whatsapp);
  await sleep(50);
  assert.equal(client.sent.length,0,'sem evento, nada respondido antes da reconciliação');
  const result=await whatsapp.reconcileNow();
  assert.equal(result.rescued,1,'só a genuína recente é resgatada');
  const reply=await nextSent(client,0);
  assert.match(reply.content,/40 pessoas/);
  const again=await whatsapp.reconcileNow();
  assert.equal(again.rescued,0,'dedupe: resgate não repete');
  await sleep(50);
  assert.equal(client.sent.length,1,'histórico antigo nunca respondido');
});

test('phone-unresolved genuine individual message is attended by lid identifier, never discarded',async t=>{
  const {store,clients,whatsapp}=world(t);
  await whatsapp.start();
  const client=clients[0];
  await activateManually(whatsapp);
  const message=incoming('lid-genuine',{body:'Quero um kit',from:'123456789012345@lid'});
  message.getContact=async()=>({id:{server:'lid',user:'123456789012345'},pushname:'Cliente Lid'});
  client.emit('message',message);
  const reply=await nextSent(client);
  assert.match(reply.content,/Quero um kit/);
  assert.equal(reply.chatId,'123456789012345@lid','resposta vai para o identificador da conversa');
  assert.ok(store.one('SELECT * FROM customers WHERE phone=?','123456789012345'),'cliente registrado pelo identificador');
});

test('group traffic is aggregated in the log summary, never answered, genuine still flows',async t=>{
  const lines=[];
  const original=console.log;
  console.log=(...args)=>{lines.push(args.join(' '));};
  t.after(()=>{console.log=original;});
  const {clients,whatsapp}=world(t);
  await whatsapp.start();
  const client=clients[0];
  await activateManually(whatsapp);
  for(let i=0;i<60;i++)client.emit('message',incoming('group-'+i,{body:'foto',from:'120363000000000000@g.us',type:'image',hasMedia:true}));
  await sleep(100);
  assert.equal(client.sent.length,0,'grupo nunca respondido');
  const groupLines=lines.filter(line=>line.includes('"group-message"')||line.includes('"fromKind":"group"'));
  assert.equal(groupLines.length,0,'sem linha por mídia de grupo');
  assert.ok(lines.some(line=>line.includes('message_discarded_summary')),'resumo nomeado de grupo no log');
  client.emit('message',incoming('after-groups',{body:'Olá'}));
  assert.match((await nextSent(client)).content,/Olá/,'genuína individual continua fluindo');
});
