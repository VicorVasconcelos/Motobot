import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createWhatsApp} from '../server/whatsapp.js';
import {
  createBaileysClient,baileysJidToChatId,chatIdToBaileysJid,
  baileysMessageBody,baileysMessageType
} from '../server/whatsapp-baileys.js';

// Baileys transport (23/12/2026): protocol-level separation — history never
// becomes a message event, only upsert type 'notify' is attended — behind
// the same client surface whatsapp.js already consumed from whatsapp-web.js.

class FakeSocket{
  constructor(){this.ev=new EventEmitter();this.sent=[];this.user=null;this.ended=false;this.loggedOut=false;}
  async sendMessage(jid,content){this.sent.push({jid,content});return {key:{id:'out-'+this.sent.length,remoteJid:jid,fromMe:true}};}
  async logout(){this.loggedOut=true;}
  end(){this.ended=true;}
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function harness(t,{downloadMedia}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-baileys-'));
  const authDir=path.join(directory,'baileys-auth');
  const sockets=[],logs=[];
  const client=createBaileysClient({
    authDir,
    onLog:(event,fields)=>logs.push({event,...fields}),
    authStateFactory:async()=>({state:{creds:{},keys:{}},saveCreds:async()=>{}}),
    socketFactory:async options=>{const sock=new FakeSocket();sock.options=options;sockets.push(sock);return sock;},
    downloadMedia,
    reconnectDelaysMs:[5,5,5]
  });
  t.after(async()=>{await client.destroy();fs.rmSync(directory,{recursive:true,force:true});});
  return {directory,authDir,client,sockets,logs};
}
const notify=(sock,messages)=>sock.ev.emit('messages.upsert',{type:'notify',messages});
const textMsg=(id,{jid='5511999999999@s.whatsapp.net',body='Olá',fromMe=false,pushName='Cliente Teste',alt}={})=>({
  key:{id,remoteJid:jid,fromMe,...(alt?{remoteJidAlt:alt}:{})},
  message:{conversation:body},messageTimestamp:Math.floor(Date.now()/1000),pushName
});

test('jid normalization keeps whatsapp-web.js identity downstream',()=>{
  assert.equal(baileysJidToChatId('5511999999999@s.whatsapp.net'),'5511999999999@c.us');
  assert.equal(baileysJidToChatId('5511999999999:12@s.whatsapp.net'),'5511999999999@c.us');
  assert.equal(baileysJidToChatId('123456@lid'),'123456@lid');
  assert.equal(baileysJidToChatId('120363@g.us'),'120363@g.us');
  assert.equal(baileysJidToChatId('status@broadcast'),'status@broadcast');
  assert.equal(chatIdToBaileysJid('5511999999999@c.us'),'5511999999999@s.whatsapp.net');
  assert.equal(chatIdToBaileysJid('123456@lid'),'123456@lid');
});

test('body/type extraction covers text, captions, media and system kinds',()=>{
  assert.equal(baileysMessageBody({conversation:'oi'}),'oi');
  assert.equal(baileysMessageBody({extendedTextMessage:{text:'preço?'}}),'preço?');
  assert.equal(baileysMessageBody({imageMessage:{caption:'essa foto'}}),'essa foto');
  assert.equal(baileysMessageType({imageMessage:{}}),'image');
  assert.equal(baileysMessageType({audioMessage:{ptt:true}}),'ptt');
  assert.equal(baileysMessageType({documentMessage:{}}),'document');
  assert.equal(baileysMessageType({protocolMessage:{}}),'protocol');
  assert.equal(baileysMessageType({reactionMessage:{}}),'reaction');
  assert.equal(baileysMessageType({conversation:'oi'}),'chat');
});

test('QR, open and info flow through the whatsapp-web.js event surface',async t=>{
  const {client,sockets,logs}=harness(t);
  const events=[];
  for(const name of ['qr','authenticated','ready'])client.on(name,value=>events.push([name,value]));
  await client.initialize();
  const sock=sockets[0];
  assert.equal(sock.options.syncFullHistory,false,'never asks the phone for full history');
  sock.ev.emit('connection.update',{qr:'qr-payload'});
  sock.user={id:'5511000000000:4@s.whatsapp.net',name:'Loja Teste'};
  sock.ev.emit('connection.update',{connection:'open'});
  assert.deepEqual(events.map(([name])=>name),['qr','authenticated','ready']);
  assert.equal(events[0][1],'qr-payload');
  assert.equal(client.info.wid.user,'5511000000000');
  assert.equal(client.info.pushname,'Loja Teste');
  assert.ok(logs.some(log=>log.event==='baileys_connected'));
  assert.ok(!JSON.stringify(logs).includes('qr-payload'),'QR payload never logged');
});

test('history set and append upserts are counted, never emitted as messages',async t=>{
  const {client,sockets,logs}=harness(t);
  const received=[];
  client.on('message',message=>received.push(message));
  client.on('message_create',message=>received.push(message));
  await client.initialize();
  const sock=sockets[0];
  sock.ev.emit('messaging-history.set',{chats:[{},{}],contacts:[{lid:'777@lid',phoneNumber:'5511888888888@s.whatsapp.net'}],messages:[textMsg('old-1'),textMsg('old-2')],progress:100,isLatest:true});
  sock.ev.emit('messages.upsert',{type:'append',messages:[textMsg('old-3')]});
  assert.equal(received.length,0,'history is never attended');
  const history=logs.find(log=>log.event==='baileys_history_sync');
  assert.equal(history.messages,2);
  assert.equal(history.progress,100);
  // lid/phone mapping learned from history contacts resolves later.
  assert.deepEqual(await client.getContactLidAndPhone(['777@lid']),[{lid:'777@lid',pn:'5511888888888@c.us'}]);
});

test('notify text is normalized; own/group/broadcast keep their flags for the named filter',async t=>{
  const {client,sockets}=harness(t);
  const created=[],incoming=[];
  client.on('message_create',message=>created.push(message));
  client.on('message',message=>incoming.push(message));
  await client.initialize();
  const sock=sockets[0];
  notify(sock,[
    textMsg('m1',{body:'Bom dia'}),
    textMsg('m2',{fromMe:true,body:'resposta da equipe'}),
    textMsg('m3',{jid:'120363@g.us',body:'grupo'}),
    textMsg('m4',{jid:'status@broadcast',body:'status'})
  ]);
  assert.equal(created.length,4);
  assert.equal(incoming.length,3,'own message only via message_create, like whatsapp-web.js');
  assert.equal(created[0].from,'5511999999999@c.us');
  assert.equal(created[0].body,'Bom dia');
  assert.equal(created[0].id.id,'m1');
  const contact=await created[0].getContact();
  assert.equal(contact.number,'5511999999999');
  assert.equal(contact.pushname,'Cliente Teste');
  assert.equal(created[2].from,'120363@g.us');
  assert.equal(created[3].isStatus,true);
});

test('@lid genuine resolves phone from remoteJidAlt and contact',async t=>{
  const {client,sockets}=harness(t);
  const incoming=[];
  client.on('message',message=>incoming.push(message));
  await client.initialize();
  notify(sockets[0],[textMsg('lid-1',{jid:'998877@lid',alt:'5511777777777@s.whatsapp.net',body:'Oi'})]);
  assert.equal(incoming[0].from,'998877@lid');
  const contact=await incoming[0].getContact();
  assert.equal(contact.number,'5511777777777','phone-unresolved must not eat a genuine @lid message');
  assert.deepEqual(await client.getContactLidAndPhone(['998877@lid']),[{lid:'998877@lid',pn:'5511777777777@c.us'}]);
});

test('media message carries type, caption and downloadable payload',async t=>{
  const {client,sockets}=harness(t,{downloadMedia:async()=>Buffer.from('fake-jpeg')});
  const incoming=[];
  client.on('message',message=>incoming.push(message));
  await client.initialize();
  notify(sockets[0],[{
    key:{id:'img-1',remoteJid:'5511999999999@s.whatsapp.net',fromMe:false},
    message:{imageMessage:{caption:'foto da moto',mimetype:'image/jpeg'}},
    messageTimestamp:Math.floor(Date.now()/1000),pushName:'Cliente'
  }]);
  assert.equal(incoming[0].type,'image');
  assert.equal(incoming[0].hasMedia,true);
  assert.equal(incoming[0].body,'foto da moto');
  const media=await incoming[0].downloadMedia();
  assert.equal(media.mimetype,'image/jpeg');
  assert.equal(Buffer.from(media.data,'base64').toString(),'fake-jpeg');
});

test('sendMessage converts chat id and returns a dedupeable identity',async t=>{
  const {client,sockets}=harness(t);
  await client.initialize();
  const sent=await client.sendMessage('5511999999999@c.us','Olá!');
  assert.equal(sockets[0].sent[0].jid,'5511999999999@s.whatsapp.net');
  assert.equal(sockets[0].sent[0].content.text,'Olá!');
  assert.equal(sent.id.id,'out-1');
});

test('transient close reconnects inside the adapter; loggedOut wipes auth and asks for QR',async t=>{
  const {client,sockets,authDir,logs}=harness(t);
  const failures=[];
  client.on('auth_failure',reason=>failures.push(reason));
  await client.initialize();
  fs.mkdirSync(authDir,{recursive:true});
  fs.writeFileSync(path.join(authDir,'creds.json'),'{}');
  sockets[0].ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:428}}}});
  await sleep(30);
  assert.equal(sockets.length,2,'transient close reconnects with backoff, no fake disconnect');
  assert.ok(logs.some(log=>log.event==='baileys_reconnect_scheduled'));
  sockets[1].ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:401}}}});
  assert.deepEqual(failures,['logged-out']);
  assert.equal(fs.existsSync(authDir),false,'dead credentials wiped so a fresh QR can pair');
});

test('logout unlinks and wipes the auth dir',async t=>{
  const {client,sockets,authDir}=harness(t);
  await client.initialize();
  fs.mkdirSync(authDir,{recursive:true});
  fs.writeFileSync(path.join(authDir,'creds.json'),'{}');
  await client.logout();
  assert.equal(sockets[0].loggedOut,true);
  assert.equal(fs.existsSync(authDir),false);
});

// Full engine integration: Baileys adapter feeding createWhatsApp with the
// same quarantine/manual activation/dedupe as production. History never
// answers; after activation a genuine sequence is answered once each.
test('engine: history ignored, quarantine holds, genuine sequence answered once each',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-baileys-engine-'));
  const store=createStore(directory),core=createCore(store);
  store.saveSettings({autoReply:true,replyScope:'all'});
  const sockets=[];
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
    respond:async(_,text)=>({text:`Recebi: ${text}`,engine:'teste'})
  };
  const baileysClient=createBaileysClient({
    authDir:path.join(directory,'whatsapp','baileys-auth'),
    authStateFactory:async()=>({state:{creds:{},keys:{}},saveCreds:async()=>{}}),
    socketFactory:async()=>{const sock=new FakeSocket();sockets.push(sock);return sock;},
    reconnectDelaysMs:[5]
  });
  const wa=createWhatsApp(store,core,bot,{clientFactory:()=>baileysClient,syncSnapshotMs:10,syncStableMs:40,syncMaxMs:2000});
  t.after(async()=>{await wa.stop();store.db.close();fs.rmSync(directory,{recursive:true,force:true});});

  await wa.start('manual');
  while(!sockets.length)await sleep(5);
  await sleep(20); // adapter wires socket events right after the factory resolves
  const sock=sockets[0];
  sock.user={id:'5511000000000@s.whatsapp.net',name:'Loja Teste'};
  sock.ev.emit('connection.update',{connection:'open'});
  // History + append during quarantine: zero replies, zero customers.
  sock.ev.emit('messaging-history.set',{chats:[{}],contacts:[],messages:[textMsg('old-1',{body:'conversa antiga'})],progress:100,isLatest:true});
  sock.ev.emit('messages.upsert',{type:'append',messages:[textMsg('old-2',{body:'outra antiga'})]});
  await sleep(30);
  assert.equal(sock.sent.length,0,'history never blasts');
  // Genuine during quarantine is held as history by the existing wall.
  notify(sock,[textMsg('during-sync',{body:'cheguei na sincronização'})]);
  await sleep(30);
  assert.equal(sock.sent.length,0,'quarantine holds before activation');

  const deadline=Date.now()+3000;
  while(wa.status().status!=='awaiting_activation'&&Date.now()<deadline)await sleep(10);
  assert.equal(wa.status().status,'awaiting_activation');
  await wa.activate();
  assert.equal(wa.status().status,'ready');
  assert.equal(wa.status().attendanceActive,true);

  notify(sock,[textMsg('g1',{body:'Oi'}),textMsg('g2',{body:'Me passa os preços'}),textMsg('g3',{body:'40 pessoas, com decoração'})]);
  const end=Date.now()+3000;
  while(sock.sent.length<3&&Date.now()<end)await sleep(10);
  assert.equal(sock.sent.length,3,'sequence of genuine messages answered');
  assert.ok(sock.sent.every(entry=>entry.jid==='5511999999999@s.whatsapp.net'));
  // Duplicate notify of the same id: dedupe, no second reply.
  notify(sock,[textMsg('g3',{body:'40 pessoas, com decoração'})]);
  await sleep(60);
  assert.equal(sock.sent.length,3,'duplicate never answered twice');
  // Group notify: named discard in the engine, never answered.
  notify(sock,[textMsg('grp-1',{jid:'120363@g.us',body:'grupo'})]);
  await sleep(60);
  assert.equal(sock.sent.length,3,'group never answered');
});

test('getChats/fetchMessages surface feeds reconciliation from bounded cache',async t=>{
  const {client,sockets}=harness(t);
  await client.initialize();
  const sock=sockets[0];
  sock.ev.emit('chats.upsert',[{id:'5511999999999@s.whatsapp.net',unreadCount:1}]);
  sock.ev.emit('messages.upsert',{type:'append',messages:[textMsg('append-1',{body:'genuína sem notify'})]});
  const chats=await client.getChats();
  const chat=chats.find(entry=>entry.id._serialized==='5511999999999@c.us');
  assert.ok(chat);
  assert.equal(chat.unreadCount,1);
  const messages=await chat.fetchMessages({limit:5});
  assert.equal(messages.length,1);
  assert.equal(messages[0].body,'genuína sem notify');
});
