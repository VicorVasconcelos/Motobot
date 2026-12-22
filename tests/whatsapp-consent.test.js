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
  sent=[];loggedOut=false;destroyed=false;
  constructor(chats=[]){super();this.chats=chats;}
  async initialize(){this.emit('ready');}
  async getChats(){if(this.chats instanceof Error)throw this.chats;return this.chats;}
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
function incoming(id,{body='Olá',phone='5511999999999',timestamp=Math.floor(Date.now()/1000)}={}){
  return {
    id:{_serialized:id},from:`${phone}@c.us`,body,type:'chat',
    timestamp,hasMedia:false,
    getContact:async()=>({id:{server:'c.us',user:phone},number:phone,pushname:'Cliente Teste'})
  };
}

function world(t,{settings={autoReply:true,replyScope:'all'},chats=[],whatsappOptions={}}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-whatsapp-'));
  const store=createStore(directory),core=createCore(store);
  store.saveSettings(settings);
  const clients=[];let nextChats=chats;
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
  const whatsapp=createWhatsApp(store,core,bot,{clientFactory:()=>{const client=new FakeClient(nextChats);clients.push(client);return client;},syncQuietMs:30,syncMaxMs:600,...whatsappOptions});
  t.after(async()=>{await whatsapp.stop();store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {directory,store,core,clients,whatsapp,bot,setChats:value=>{nextChats=value;}};
}
async function nextSent(client,before=client.sent.length,timeout=3000){
  const end=Date.now()+timeout;
  while(Date.now()<end){if(client.sent.length>before)return client.sent[before];await sleep(5);}
  throw Error('nenhuma mensagem enviada a tempo');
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

  // Sent during the quarantine, from a chat that did not exist at connect
  // time: held, then answered as soon as the attendance activates.
  client.emit('message',incoming('first-message',{body:'Boa Tarde'}));
  const reply=await nextSent(client);
  assert.equal(whatsapp.status().status,'ready');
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
  await waitStatus(whatsapp,'ready');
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
  await waitStatus(whatsapp,'ready');
  for(const [index,phone] of phones.entries())client.emit('message',incoming(`history-${index}-b`,{body:'quero um kit',phone}));
  await sleep(150);
  assert.equal(client.sent.length,0,'zero mensagens para conversas antigas');
  assert.equal(store.one('SELECT COUNT(*) n FROM customers').n,0,'nenhum cliente criado pelo histórico');
  assert.equal(store.one('SELECT COUNT(*) n FROM messages').n,0);
  assert.equal(store.one('SELECT COUNT(*) n FROM whatsapp_chat_baseline').n,6,'linha de base gravada por conversa');
  assert.ok(store.one("SELECT 1 n FROM audit WHERE action='whatsapp_sync_baseline'"));
  assert.ok(store.one("SELECT 1 n FROM audit WHERE action='whatsapp_sync_activated'"));

  // A genuinely new message from one of those old conversations, after
  // activation, is attended normally.
  client.emit('message',incoming('genuine-new',{body:'Quero um kit festas',phone:phones[0]}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Quero um kit festas');
});

test('during the quarantine, an existing chat is recorded and never answered; a new chat is held and answered on activation',async t=>{
  const existing='5511977770001',brandNew='5511977770002';
  const {store,clients,whatsapp}=world(t,{chats:[existingChat(existing,['old-1'])]});
  await whatsapp.start();
  const client=clients[0];
  client.emit('message',incoming('during-sync-existing',{body:'oi, tudo bem?',phone:existing}));
  client.emit('message',incoming('during-sync-new',{body:'Boa Tarde',phone:brandNew}));
  const reply=await nextSent(client);
  assert.equal(reply.chatId,`${brandNew}@c.us`,'só a conversa nova foi respondida');
  assert.equal(reply.content,'Recebi sua mensagem: Boa Tarde');
  await sleep(80);
  assert.equal(client.sent.length,1);
  assert.equal(whatsapp.status().syncHeldExisting,1,'contagem visível no painel');
  assert.ok(store.one("SELECT 1 n FROM audit WHERE action='whatsapp_sync_held_existing'"));
  assert.equal(store.one('SELECT COUNT(*) n FROM customers WHERE phone=?',existing).n,0,'conversa existente não virou cliente pelo carregamento');

  const before=client.sent.length;
  client.emit('message',incoming('after-activation-existing',{body:'Quero um kit festas',phone:existing}));
  assert.equal((await nextSent(client,before)).content,'Recebi sua mensagem: Quero um kit festas');
});

test('if the baseline snapshot fails, quarantine messages are treated as history and the bot still activates',async t=>{
  const {store,clients,whatsapp}=world(t,{chats:new Error('sem leitura de conversas')});
  await whatsapp.start();
  const client=clients[0];
  client.emit('message',incoming('unknown-during-sync',{body:'oi'}));
  await waitStatus(whatsapp,'ready');
  await sleep(80);
  assert.equal(client.sent.length,0,'sem linha de base, nada da quarentena é respondido');
  assert.ok(store.one("SELECT 1 n FROM audit WHERE action='whatsapp_sync_snapshot_failed'"));
  client.emit('message',incoming('genuine-after',{body:'Boa Tarde'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Boa Tarde');
});

test('the same message delivered twice is answered once, in and after the quarantine',async t=>{
  const {clients,whatsapp}=world(t);
  await whatsapp.start();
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
  await waitStatus(whatsapp,'ready');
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
  await waitStatus(scoped.whatsapp,'ready');
  scoped.clients[0].emit('message',incoming('outside-scope',{phone:'5511888888888'}));
  await sleep(100);
  assert.equal(scoped.clients[0].sent.length,0);
  assert.equal(scoped.store.one('SELECT COUNT(*) n FROM customers').n,0);
  scoped.clients[0].emit('message',incoming('inside-scope',{body:'Olá'}));
  assert.equal((await nextSent(scoped.clients[0])).content,'Recebi sua mensagem: Olá');

  const off=world(t,{settings:{autoReply:false,replyScope:'all'}});
  await off.whatsapp.start();
  await waitStatus(off.whatsapp,'ready');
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
  await waitStatus(whatsapp,'ready');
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
  await waitStatus(whatsapp,'ready');
  await sleep(100);
  assert.equal(reconnected.sent.length,0,'reconectar não dispara para conversas antigas');
  reconnected.emit('message',incoming('after-reconnect',{body:'Quero um kit festas'}));
  assert.equal((await nextSent(reconnected)).content,'Recebi sua mensagem: Quero um kit festas');
});
