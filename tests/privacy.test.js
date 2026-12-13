import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createApp} from '../server/app.js';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createGrowth} from '../server/growth.js';
import {createMemory} from '../server/memory.js';
import {createBot} from '../server/bot.js';
import {createPrivacy} from '../server/privacy.js';

function setup(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-privacy-'));
  const store=createStore(directory),core=createCore(store),privacy=createPrivacy(store,{basePath:'/w/oficina',publicUrl:'https://motobot.example.test'}),memory=createMemory(store,privacy);
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  const customer=core.createCustomer({name:'Cliente Teste',phone:'5511999999999'});
  return {store,core,privacy,memory,customer};
}

function tokenFrom(link){return new URL(link).pathname.split('/').at(-1);}

test('consent invitation is reusable, encrypted at rest, and accepted only once',t=>{
  const {store,privacy,customer}=setup(t),link=privacy.invitation(customer.id),token=tokenFrom(link);

  assert.equal(privacy.invitation(customer.id),link);
  assert.equal(privacy.accepted(customer.id),false);
  assert.equal(store.one('SELECT token_cipher FROM customer_consents WHERE customer_id=?',customer.id).token_cipher.includes(token),false);
  assert.match(privacy.renderConsent(token,store.settings()),/Aceitar e continuar/);
  assert.doesNotMatch(privacy.renderConsent(token,store.settings()),/1\. Informações utilizadas/);
  assert.match(privacy.renderTerms(token,store.settings()),/Conhecimento geral da oficina/);

  assert.equal(privacy.accept(token),customer.id);
  assert.equal(privacy.accepted(customer.id),true);
  assert.throws(()=>privacy.accept(token),/expirou ou já foi utilizado/);
  assert.equal(privacy.pending(token),null);
});

test('a pending WhatsApp consent can be accepted by customer without exposing its token',t=>{
  const {privacy,customer}=setup(t);
  privacy.invitation(customer.id);

  assert.equal(privacy.acceptPending(customer.id),customer.id);
  assert.equal(privacy.accepted(customer.id),true);
  assert.equal(privacy.acceptPending(customer.id),null);
});

test('a pending WhatsApp consent can be declined by customer',t=>{
  const {privacy,customer}=setup(t);
  privacy.invitation(customer.id);

  assert.equal(privacy.declinePending(customer.id),customer.id);
  assert.equal(privacy.accepted(customer.id),false);
  assert.equal(privacy.declinePending(customer.id),null);
});

test('public consent form accepts a valid token without an Origin header',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-consent-route-'));
  const store=createStore(directory),core=createCore(store);
  const customer=core.createCustomer({name:'Cliente Teste',phone:'5511999999999'});
  const {app,privacy}=createApp(store,{publicUrl:'https://motobot.example.test'});
  const server=createServer(app);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(directory,{recursive:true,force:true});});

  const link=privacy.invitation(customer.id),pathname=new URL(link).pathname;
  const response=await fetch(`http://127.0.0.1:${server.address().port}${pathname}/accept`,{method:'POST'});

  assert.equal(response.status,200);
  assert.match(await response.text(),/Autorização registrada/);
  assert.equal(privacy.accepted(customer.id),true);
});

test('declining prevents assistant access until the client requests a new consent link',t=>{
  const {store,privacy,customer}=setup(t),first=tokenFrom(privacy.invitation(customer.id));
  assert.equal(privacy.decline(first),customer.id);
  assert.equal(privacy.accepted(customer.id),false);

  const second=tokenFrom(privacy.invitation(customer.id));
  assert.notEqual(second,first);
  assert.equal(privacy.accept(second),customer.id);
  assert.equal(privacy.accepted(customer.id),true);
});

test('individual memories and commercial knowledge wait for human approval; only simple preferences are learned automatically (M11)',async t=>{
  const {store,core,privacy,memory,customer}=setup(t);
  privacy.accept(tokenFrom(privacy.invitation(customer.id)));
  store.saveSettings({aiEnabled:true,aiKey:'test',aiModel:'test'});
  const growth=createGrowth(store,core);
  const bot=createBot(store,core,{
    plan:async()=>({action:'reply',text:'Entendi.',memoryUpdates:[
      {scope:'customer',fact:'Prefere receber mensagens no período da manhã.'},
      {scope:'general',fact:'A oficina confirma a compatibilidade das peças com a equipe antes de reservar.'},
      {scope:'review',fact:'Depois de consultar horários, usar o serviço e a data da consulta ao receber só um horário.'}
    ]})
  },growth,()=>true,privacy,memory);
  const conversation=bot.conversation(customer.id,'whatsapp');

  await bot.respond(conversation.id,'Prefiro resolver pela manhã.');
  const pending=memory.customerFacts(customer.id);
  assert.equal(pending.length,1);
  assert.equal(pending[0].status,'pending');
  assert.deepEqual(memory.context(customer.id).customerMemories,[]);

  // M11 (owner decision): a statement about the workshop is commercial knowledge, so it waits for a person and stays out of the context until approved.
  assert.deepEqual(memory.listForStaff().knowledge,[]);
  const [candidate]=memory.listForStaff().candidates;
  assert.equal(candidate.fact,'A oficina confirma a compatibilidade das peças com a equipe antes de reservar.');
  assert.deepEqual(memory.context(customer.id).workshopKnowledge,[]);
  memory.reviewCandidate(candidate.id,'approved','manager-1');
  const shared=memory.listForStaff().knowledge;
  assert.equal(shared.length,1);
  assert.equal(shared[0].approved_by,'manager-1');
  assert.deepEqual(memory.context(customer.id).workshopKnowledge,[shared[0].fact]);

  const review=memory.listForStaff().reviews[0];
  assert.equal(review.kind,'lesson_suggestion');
  assert.deepEqual(memory.context(customer.id).lessons,[]);

  memory.reviewMemory(pending[0].id,'approved','manager-1');
  assert.deepEqual(memory.context(customer.id).customerMemories,[pending[0].fact]);
  memory.reviewIssue(review.id,'approved','','manager-1');
  assert.deepEqual(memory.context(customer.id).lessons,[review.suggested_lesson]);
  assert.equal(store.one('SELECT customer_id FROM learning_reviews WHERE id=?',review.id).customer_id,null);

  memory.clearCustomer(customer.id);
  assert.equal(memory.customerFacts(customer.id).length,0);
  assert.deepEqual(memory.context(customer.id).workshopKnowledge,[shared[0].fact]);
});

test('rejecting an individual memory or a review discards it, and lessons need a safe text',t=>{
  const {core,store,privacy,memory,customer}=setup(t);
  privacy.accept(tokenFrom(privacy.invitation(customer.id)));
  memory.record({customer_id:customer.id},[{scope:'customer',fact:'Prefere atendimento no período da tarde.'}]);
  const [fact]=memory.customerFacts(customer.id);
  memory.reviewMemory(fact.id,'rejected','manager-1');
  assert.equal(memory.customerFacts(customer.id).length,0);

  memory.reportIssue({customer_id:customer.id},{kind:'unmatched',detail:'Sem regra.',text:'mensagem estranha'});
  const [review]=memory.listForStaff().reviews;
  assert.throws(()=>memory.reviewIssue(review.id,'approved','curta','manager-1'),/10 a 400 caracteres/);
  assert.throws(()=>memory.reviewIssue(review.id,'approved','Ligue para 11 99999-9999 sempre.','manager-1'),/sem dados pessoais/);
  memory.reviewIssue(review.id,'rejected','','manager-1');
  assert.equal(store.one('SELECT COUNT(*) count FROM learning_reviews').count,0);
});

test('review excerpts are redacted, kept only with consent, and removed when consent is revoked',t=>{
  const {core,store,privacy,memory,customer}=setup(t);
  memory.reportIssue({customer_id:customer.id},{kind:'ai_failure',detail:'Falha',text:'Meu e-mail é ana@example.com e o telefone 11 99999-9999'});
  assert.equal(memory.listForStaff().reviews[0].trigger_text,'');

  privacy.accept(tokenFrom(privacy.invitation(customer.id)));
  memory.reportIssue({customer_id:customer.id},{kind:'ai_failure',detail:'Outra falha',text:'Meu e-mail é ana@example.com e o telefone 11 99999-9999',reply:'Não consegui entender'});
  const withExcerpt=memory.listForStaff().reviews.find(item=>item.trigger_text);
  assert.match(withExcerpt.trigger_text,/\[removido\]/);
  assert.doesNotMatch(withExcerpt.trigger_text,/ana@example|99999/);

  privacy.revoke(customer.id);
  assert.equal(memory.listForStaff().reviews.some(item=>item.trigger_text),false);
});

test('revoking consent clears personal memory and pending suggestions, but shared knowledge stays anonymous',t=>{
  const {store,core,privacy,memory,customer}=setup(t);
  privacy.accept(tokenFrom(privacy.invitation(customer.id)));
  const conversation={customer_id:customer.id};
  memory.record(conversation,[
    {scope:'customer',fact:'Prefere receber mensagens no período da manhã.'},
    {scope:'general',fact:'A oficina confirma a compatibilidade das peças com a equipe antes de reservar.'},
    {scope:'general',fact:'Muitos preferem respostas curtas e objetivas.'}
  ]);
  assert.equal(memory.listForStaff().candidates.length,1,'a sugestão comercial aguarda revisão (M11)');
  const [shared]=memory.listForStaff().knowledge;

  assert.equal(privacy.revoke(customer.id),true);
  assert.equal(privacy.accepted(customer.id),false);
  assert.equal(memory.customerFacts(customer.id).length,0);
  assert.equal(memory.listForStaff().candidates.length,0);
  assert.deepEqual(memory.context(customer.id).workshopKnowledge,[shared.fact]);
});
