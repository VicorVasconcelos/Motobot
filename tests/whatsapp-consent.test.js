import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createPrivacy} from '../server/privacy.js';
import {createWhatsApp} from '../server/whatsapp.js';

class FakeClient extends EventEmitter{
  sent=[];
  async initialize(){this.emit('ready');}
  async sendMessage(chatId,content,options){const message={chatId,content,options};this.sent.push(message);this.emit('sent',message);return {id:{_serialized:`outbound-${this.sent.length}`}};}
  async destroy(){}
}

function incoming(id,{body='Olá',type='chat',selectedButtonId,phone='5511999999999'}={}){
  return {
    id:{_serialized:id},from:`${phone}@c.us`,body,type,selectedButtonId,
    timestamp:Math.floor(Date.now()/1000),hasMedia:false,
    getContact:async()=>({id:{server:'c.us',user:phone},number:phone})
  };
}

test('WhatsApp invitation keeps the link and accepts numeric choice 1 in-chat',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-whatsapp-consent-'));
  const store=createStore(directory),core=createCore(store);
  const customer=core.createCustomer({name:'Cliente Teste',phone:'5511999999999'});
  store.saveSettings({autoReply:true,replyScope:'test',testPhone:'5511999999999'});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'});
  const client=new FakeClient();
  const bot={
    conversation:(customerId,channel,externalId)=>({id:'conversation-1',customer_id:customerId,channel,external_id:externalId}),
    message:(...args)=>args,
    respond:async(_,text)=>({text:`Recebi sua mensagem: ${text}`,engine:'teste'})
  };
  const whatsapp=createWhatsApp(store,core,bot,{clientFactory:()=>client,privacy});
  t.after(async()=>{await whatsapp.stop();store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  await whatsapp.start();
  assert.equal(whatsapp.status().status,'ready');

  const invitationSent=new Promise(resolve=>client.once('sent',resolve));
  client.emit('message',incoming('first-message'));
  const invitation=await invitationSent;
  assert.match(invitation.content,/1 - ACEITAR/);
  assert.match(invitation.content,/2 - RECUSAR/);
  assert.match(invitation.content,/https:\/\/motobot\.example\.test\/consent\//);
  assert.equal(store.one('SELECT id FROM messages WHERE external_id=?','first-message'),undefined);
  assert.equal(store.one('SELECT id FROM conversations WHERE customer_id=?',customer.id),undefined);

  const acknowledgementSent=new Promise(resolve=>client.once('sent',resolve));
  client.emit('message',incoming('accept-choice',{body:'1'}));
  const acknowledgement=await acknowledgementSent;

  assert.equal(privacy.accepted(customer.id),true);
  assert.match(acknowledgement.content,/Autorização registrada/);
  assert.equal(acknowledgement.chatId,'5511999999999@c.us');

  const replySent=new Promise(resolve=>client.once('sent',resolve));
  client.emit('message',incoming('first-question',{body:'Quero agendar uma revisão'}));
  const reply=await replySent;
  assert.equal(reply.content,'Recebi sua mensagem: Quero agendar uma revisão');
});

test('WhatsApp choice 2 declines consent and stops the automated flow',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-whatsapp-decline-'));
  const store=createStore(directory),core=createCore(store);
  const customer=core.createCustomer({name:'Cliente Teste',phone:'5511999999999'});
  store.saveSettings({autoReply:true,replyScope:'test',testPhone:'5511999999999'});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'});
  const client=new FakeClient();
  const bot={
    conversation:(customerId,channel,externalId)=>({id:'conversation-1',customer_id:customerId,channel,external_id:externalId}),
    message:(...args)=>args
  };
  const whatsapp=createWhatsApp(store,core,bot,{clientFactory:()=>client,privacy});
  t.after(async()=>{await whatsapp.stop();store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  await whatsapp.start();

  const invitationSent=new Promise(resolve=>client.once('sent',resolve));
  client.emit('message',incoming('first-message'));
  await invitationSent;
  const refusalSent=new Promise(resolve=>client.once('sent',resolve));
  client.emit('message',incoming('decline-choice',{body:'2'}));
  const refusal=await refusalSent;

  assert.match(refusal.content,/Você escolheu não aceitar/);
  assert.equal(store.one('SELECT status FROM customer_consents WHERE customer_id=?',customer.id).status,'declined');
  assert.equal(privacy.accepted(customer.id),false);
});

test('test-only scope does not send consent messages to other numbers',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-whatsapp-test-scope-'));
  const store=createStore(directory),core=createCore(store);
  store.saveSettings({autoReply:true,replyScope:'test',testPhone:'5511999999999'});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'});
  const client=new FakeClient();
  const bot={
    conversation:(customerId,channel,externalId)=>({id:'conversation-1',customer_id:customerId,channel,external_id:externalId}),
    message:(...args)=>args
  };
  const whatsapp=createWhatsApp(store,core,bot,{clientFactory:()=>client,privacy});
  t.after(async()=>{await whatsapp.stop();store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  await whatsapp.start();

  client.emit('message',incoming('outside-scope',{phone:'5511888888888'}));
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(client.sent.length,0);
  assert.equal(store.one("SELECT customer_id FROM customer_consents WHERE customer_id=(SELECT id FROM customers WHERE phone=?)",'5511888888888'),undefined);

  const invitationSent=new Promise(resolve=>client.once('sent',resolve));
  client.emit('message',incoming('test-number'));
  const invitation=await invitationSent;
  assert.match(invitation.content,/1 - ACEITAR/);
  assert.equal(invitation.chatId,'5511999999999@c.us');
});

test('disabled auto replies do not send consent invitations',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-whatsapp-auto-reply-off-'));
  const store=createStore(directory),core=createCore(store);
  store.saveSettings({autoReply:false,replyScope:'test',testPhone:'5511999999999'});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'});
  const client=new FakeClient();
  const bot={
    conversation:(customerId,channel,externalId)=>({id:'conversation-1',customer_id:customerId,channel,external_id:externalId}),
    message:(...args)=>args
  };
  const whatsapp=createWhatsApp(store,core,bot,{clientFactory:()=>client,privacy});
  t.after(async()=>{await whatsapp.stop();store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  await whatsapp.start();

  client.emit('message',incoming('auto-reply-off'));
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(client.sent.length,0);
});
