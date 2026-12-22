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
class FakeClient extends EventEmitter{
  sent=[];loggedOut=false;destroyed=false;
  async initialize(){this.emit('ready');}
  async sendMessage(chatId,content,options){const message={chatId,content,options};this.sent.push(message);this.emit('sent',message);return {id:{_serialized:`outbound-${this.sent.length}`}};}
  async logout(){this.loggedOut=true;}
  async destroy(){this.destroyed=true;}
}

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function incoming(id,{body='Olá',phone='5511999999999',timestamp=Math.floor(Date.now()/1000)}={}){
  return {
    id:{_serialized:id},from:`${phone}@c.us`,body,type:'chat',
    timestamp,hasMedia:false,
    getContact:async()=>({id:{server:'c.us',user:phone},number:phone,pushname:'Cliente Teste'})
  };
}

function world(t,{settings={autoReply:true,replyScope:'all'}}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-whatsapp-'));
  const store=createStore(directory),core=createCore(store);
  store.saveSettings(settings);
  const clients=[];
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
  const whatsapp=createWhatsApp(store,core,bot,{clientFactory:()=>{const client=new FakeClient();clients.push(client);return client;},syncQuietMs:30,syncMaxMs:200});
  t.after(async()=>{await whatsapp.stop();store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {directory,store,core,clients,whatsapp,bot};
}
async function nextSent(client,before=client.sent.length,timeout=3000){
  const end=Date.now()+timeout;
  while(Date.now()<end){if(client.sent.length>before)return client.sent[before];await sleep(5);}
  throw Error('nenhuma mensagem enviada a tempo');
}

test('first normal message is attended at once: no ACEITAR/RECUSAR, no consent link, customer created',async t=>{
  const {store,clients,whatsapp}=world(t);
  await whatsapp.start();
  const client=clients[0];
  assert.equal(whatsapp.status().status,'ready');

  client.emit('message',incoming('first-message',{body:'Boa Tarde'}));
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
  const client=clients[0];
  for(const [index,status] of ['pending','declined','accepted'].entries()){
    const before=client.sent.length;
    client.emit('message',incoming('old-'+status,{body:'Boa Tarde',phone:'551199999000'+index}));
    const reply=await nextSent(client,before);
    assert.equal(reply.content,'Recebi sua mensagem: Boa Tarde',status);
    assert.doesNotMatch(reply.content,/ACEITAR|RECUSAR|consent/,status);
  }
});

test('connecting never blasts history: old messages from many active chats send nothing and create nobody',async t=>{
  const {store,clients,whatsapp}=world(t);
  await whatsapp.start();
  const client=clients[0],old=Math.floor(Date.now()/1000)-3600;
  for(let index=0;index<8;index++)client.emit('message',incoming('history-'+index,{body:'oi',phone:'551198888000'+index,timestamp:old+index}));
  await sleep(150);
  assert.equal(client.sent.length,0,'zero mensagens ao conectar');
  assert.equal(store.one('SELECT COUNT(*) n FROM customers').n,0);
  assert.equal(store.one('SELECT COUNT(*) n FROM messages').n,0);
});

test('a sync burst right after ready is dropped whole, and a genuine message after it is answered',async t=>{
  const {store,clients,whatsapp}=world(t);
  await whatsapp.start();
  const client=clients[0];
  for(let index=0;index<6;index++)client.emit('message',incoming('burst-'+index,{body:'oi',phone:'551197777000'+index}));
  await sleep(200);
  assert.equal(client.sent.length,0,'burst de sincronização não dispara nada');
  assert.equal(store.one('SELECT COUNT(*) n FROM customers').n,0);
  assert.ok(store.one("SELECT 1 n FROM audit WHERE action='whatsapp_sync_replay_dropped'"));

  client.emit('message',incoming('genuine-after-burst',{body:'Quero um kit festas'}));
  assert.equal((await nextSent(client)).content,'Recebi sua mensagem: Quero um kit festas');
});

test('the same message delivered twice is answered once',async t=>{
  const {clients,whatsapp}=world(t);
  await whatsapp.start();
  const client=clients[0],message=incoming('duplicated',{body:'Olá'});
  client.emit('message',message);
  client.emit('message',message);
  await nextSent(client);
  await sleep(80);
  assert.equal(client.sent.length,1);
});

test('test-only scope and automatic replies off send nothing and create nobody outside them',async t=>{
  const scoped=world(t,{settings:{autoReply:true,replyScope:'test',testPhone:'5511999999999'}});
  await scoped.whatsapp.start();
  scoped.clients[0].emit('message',incoming('outside-scope',{phone:'5511888888888'}));
  await sleep(100);
  assert.equal(scoped.clients[0].sent.length,0);
  assert.equal(scoped.store.one('SELECT COUNT(*) n FROM customers').n,0);
  scoped.clients[0].emit('message',incoming('inside-scope',{body:'Olá'}));
  assert.equal((await nextSent(scoped.clients[0])).content,'Recebi sua mensagem: Olá');

  const off=world(t,{settings:{autoReply:false,replyScope:'all'}});
  await off.whatsapp.start();
  off.clients[0].emit('message',incoming('auto-reply-off'));
  await sleep(100);
  assert.equal(off.clients[0].sent.length,0);
  assert.equal(off.store.one('SELECT COUNT(*) n FROM customers').n,0);
});

test('disconnect unlinks the device, erases the saved session, keeps the data, and reconnecting answers only new messages',async t=>{
  const {directory,store,clients,whatsapp}=world(t);
  const sessionDir=path.join(directory,'whatsapp','session-oficina');
  fs.mkdirSync(sessionDir,{recursive:true});
  fs.writeFileSync(path.join(sessionDir,'session.json'),'{}');
  await whatsapp.start();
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

  await whatsapp.start();
  assert.equal(whatsapp.status().status,'ready');
  const reconnected=clients[1],old=Math.floor(Date.now()/1000)-600;
  for(let index=0;index<5;index++)reconnected.emit('message',incoming('replay-'+index,{body:'oi',phone:'551196666000'+index,timestamp:old}));
  await sleep(150);
  assert.equal(reconnected.sent.length,0,'reconectar não dispara para conversas antigas');
  reconnected.emit('message',incoming('after-reconnect',{body:'Quero um kit festas'}));
  assert.equal((await nextSent(reconnected)).content,'Recebi sua mensagem: Quero um kit festas');
});
