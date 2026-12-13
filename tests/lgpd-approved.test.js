import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {writeEncryptedPackage,readEncryptedPackage,backupSecretFromEnv} from '../server/backup-crypto.js';
import {createApp} from '../server/app.js';
import {assistantInstructions} from '../server/assistant.js';
import {AI_NOTICE_SHORT,identityReply,isIdentityQuestion,claimsHuman} from '../server/ai-notice.js';
import {createAi} from '../server/ai.js';
import {createBot} from '../server/bot.js';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createGrowth} from '../server/growth.js';
import {createMemory} from '../server/memory.js';
import {createPrivacy,TERMS_VERSION} from '../server/privacy.js';
import {createPlatform} from '../server/platform.js';
import {localClock} from '../server/core.js';
import {trialEnd,welcomeText,renderSignup} from '../server/signup.js';
import {renderPresentation} from '../server/presentation.js';
import {legalFooterLinks,legalPagesEnabled,renderMarkdown} from '../server/legal-pages.js';
import {createHash} from 'node:crypto';
import {classifyLearning} from '../server/learning-class.js';
import {BANNED_PHRASES} from '../server/reply-guard.js';

// Decisions approved by the owner (LGPD): M8 no customer before consent, M9 AI notice, M11 term x code + human review of commercial learning,
// the trial rule, M12 encrypted backup and master key outside the volume, public legal pages behind a flag, and core.holds() with resource_id.
// Everything runs on temporary directories; nothing here touches real data, the VPS or the network.
const PHONE='5511977001122',OTHER='5511966003344';
const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const settle=(ms=40)=>new Promise(resolve=>setTimeout(resolve,ms));

class FakeClient extends EventEmitter{
  sent=[];
  async initialize(){this.emit('ready');}
  async sendMessage(chatId,content,options){const message={chatId,content,options};this.sent.push(message);this.emit('sent',message);return {id:{_serialized:'outbound-'+this.sent.length}};}
  async destroy(){}
  async logout(){}
}
const incoming=(id,{body='Olá',phone=PHONE}={})=>({id:{_serialized:id},from:phone+'@c.us',body,type:'chat',timestamp:Math.floor(Date.now()/1000),hasMedia:false,getContact:async()=>({id:{server:'c.us',user:phone},number:phone})});

// One workshop app (store + routes + WhatsApp with a fake client). `directory` lets a second instance reopen the same files (a server restart).
async function boot(t,{settings={autoReply:true,replyScope:'all'},env={},directory,publicUrl='https://motobot.example.test'}={}){
  const dir=directory||tmp('motobot-approved-'),store=createStore(dir),client=new FakeClient();
  if(settings)store.saveSettings(settings);
  const runtime=createApp(store,{env,clientFactory:()=>client,publicUrl}),server=createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const ctx={dir,store,runtime,client,base,closed:false};
  ctx.close=async()=>{if(ctx.closed)return;ctx.closed=true;await runtime.wa.stop();await new Promise(resolve=>server.close(resolve));store.db.close();};
  t.after(async()=>{await ctx.close();if(!directory)fs.rmSync(dir,{recursive:true,force:true});});
  await runtime.wa.start();
  return ctx;
}
const say=async(ctx,id,body,phone=PHONE)=>{
  const next=new Promise((resolve,reject)=>{ctx.client.once('sent',resolve);setTimeout(()=>reject(Error('A Lara não respondeu a tempo.')),4000).unref();});
  ctx.client.emit('message',incoming(id,{body,phone}));
  return next;
};
const silent=async(ctx,id,body,phone=PHONE)=>{const before=ctx.client.sent.length;ctx.client.emit('message',incoming(id,{body,phone}));await settle();return ctx.client.sent.slice(before);};
const linkOf=content=>/https:\/\/motobot\.example\.test(\/consent\/\S+)/.exec(content)?.[1];
const countOf=(store,table)=>store.one('SELECT COUNT(*) n FROM '+table).n;
// Every table of the database, every row: the proof that a text does not exist anywhere in the tenant.
function sweep(db,needles){
  const hits=[];
  for(const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all())
    for(const row of db.prepare('SELECT * FROM "'+name+'"').all()){
      const text=JSON.stringify(row,(key,value)=>typeof value==='bigint'?String(value):value);
      for(const needle of needles)if(text.includes(needle))hits.push(name+' contém '+needle);
    }
  return hits;
}
// Raw bytes of the database files (main file and write-ahead log): a deleted row would still show up here.
function fileHits(dir,needles){
  const hits=[];
  for(const file of fs.readdirSync(dir).filter(name=>/^motobot\.sqlite/.test(name))){
    const bytes=fs.readFileSync(path.join(dir,file));
    for(const needle of needles)if(bytes.includes(Buffer.from(needle)))hits.push(file+' contém '+needle);
  }
  return hits;
}
const post=(ctx,url)=>fetch(ctx.base+url,{method:'POST'});

// ---------------------------------------------------------------------------------------------------------------------
// 1. M8 — no customer, conversation or message before the consent
// ---------------------------------------------------------------------------------------------------------------------

test('M8: a message from a new number stores nothing (customers, conversations, messages, every table, raw files) and only invites',async t=>{
  const logs=[];for(const method of ['log','warn','error','info'])t.mock.method(console,method,(...args)=>logs.push(args.join(' ')));
  const ctx=await boot(t),secret='quero-agendar-fantasma-7788';
  const invitation=await say(ctx,'m-1',secret);
  assert.match(invitation.content,/1 - ACEITAR/);assert.match(invitation.content,/2 - RECUSAR/);
  assert.equal(invitation.chatId,PHONE+'@c.us');
  for(const table of ['customers','conversations','messages','media','vehicles','customer_consents','customer_memories','jobs'])assert.equal(countOf(ctx.store,table),0,table);
  assert.deepEqual(sweep(ctx.store.db,[PHONE,PHONE.slice(2),secret]),[],'nenhuma tabela guarda o telefone nem o texto');
  assert.deepEqual(fileHits(ctx.dir,[PHONE,secret]),[],'nem os bytes do arquivo do banco');
  assert.ok(!logs.some(line=>line.includes(PHONE)),'o número não aparece em log');
  assert.ok(!ctx.store.all('SELECT entity FROM audit').some(row=>row.entity.includes(PHONE)),'nem na auditoria');
});

test('M8: the invitation is sent once per 60 s per number (kept in memory) and again after the cooldown',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-06-15T12:00:00Z')});
  const ctx=await boot(t),invitesTo=phone=>ctx.client.sent.filter(item=>item.chatId===phone+'@c.us'&&/1 - ACEITAR/.test(item.content)).length;
  await say(ctx,'c-1','oi');assert.equal(invitesTo(PHONE),1);
  t.mock.timers.tick(10000);
  assert.deepEqual(await silent(ctx,'c-2','oi de novo'),[]);assert.equal(invitesTo(PHONE),1);
  await say(ctx,'d-1','oi',OTHER);assert.equal(invitesTo(OTHER),1);
  t.mock.timers.tick(51000);
  await say(ctx,'c-3','ainda aqui');assert.equal(invitesTo(PHONE),2);
  assert.equal(countOf(ctx.store,'customers'),0);
});

test('M8: choice 1 accepts without any earlier record, then creates the customer, the conversation and the consent',async t=>{
  const ctx=await boot(t);
  await say(ctx,'a-1','Olá');
  assert.equal(countOf(ctx.store,'customers'),0);
  const ack=await say(ctx,'a-2','1');
  assert.match(ack.content,/Autorização registrada/);
  const customer=ctx.store.one('SELECT * FROM customers WHERE phone=?',PHONE);
  assert.ok(customer,'o cliente nasce no aceite');
  assert.equal(ctx.store.one('SELECT status FROM customer_consents WHERE customer_id=?',customer.id).status,'accepted');
  assert.equal(ctx.runtime.privacy.accepted(customer.id),true);
  assert.ok(ctx.store.one('SELECT id FROM conversations WHERE customer_id=?',customer.id),'a conversa nasce no aceite');
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM messages WHERE direction='in'").n,0,'a mensagem que gerou o convite nunca foi gravada');
  const reply=await say(ctx,'a-3','Quero agendar uma revisão');
  assert.ok(reply.content.length>0);
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM messages WHERE direction='in'").n,1,'só a mensagem depois do aceite é gravada');
  assert.ok(ctx.store.one("SELECT 1 n FROM audit WHERE action='privacy_consent_accepted'"));
});

test('M8: with LGPD_TOOLS on, the acceptance is also written to the consent log (the flag stays off otherwise)',async t=>{
  const on=await boot(t,{env:{LGPD_TOOLS:'1'}});
  await say(on,'l-1','oi');await say(on,'l-2','1');
  const customer=on.store.one('SELECT id FROM customers WHERE phone=?',PHONE);
  assert.deepEqual(on.store.all('SELECT scope,granted,channel FROM consents WHERE subject_id=? ORDER BY scope',customer.id).map(r=>[r.scope,r.granted,r.channel]),[['atendimento',1,'whatsapp'],['memoria',1,'whatsapp']]);
  const off=await boot(t);
  await say(off,'o-1','oi');await say(off,'o-2','1');
  const logTable=off.store.one("SELECT name FROM sqlite_master WHERE type='table' AND name='consents'");
  assert.equal(logTable?countOf(off.store,'consents'):0,0,'com a flag desligada nada vai ao registro');
});

test('M8: choice 2 declines without creating a customer; only a keyed hash with a 30-day expiry is kept, and nobody is invited again at every message',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-06-15T12:00:00Z')});
  const ctx=await boot(t);
  ctx.store.saveSettings({phone:'(61) 3333-4444'});
  await say(ctx,'r-1','oi');
  const refusal=await say(ctx,'r-2','2');
  assert.match(refusal.content,/Você escolheu não aceitar/);assert.match(refusal.content,/\(61\) 3333-4444/);
  assert.equal(countOf(ctx.store,'customers'),0);assert.equal(countOf(ctx.store,'conversations'),0);assert.equal(countOf(ctx.store,'customer_consents'),0);
  const rows=ctx.store.all('SELECT * FROM consent_suppressions');
  assert.equal(rows.length,1);
  assert.match(rows[0].hmac,/^[0-9a-f]{64}$/);
  assert.ok(Math.abs(Date.parse(rows[0].until)-(Date.now()+30*86400000))<5000,'expira em 30 dias');
  assert.deepEqual(sweep(ctx.store.db,[PHONE,PHONE.slice(2)]),[]);assert.deepEqual(fileHits(ctx.dir,[PHONE]),[]);
  assert.notEqual(rows[0].hmac,ctx.store.hmac('outra-finalidade',PHONE),'a chave é específica da finalidade');
  // Later messages: no new invitation (not even after the 60 s cooldown); the refusal message already was the notice of this window.
  t.mock.timers.tick(120000);
  assert.deepEqual(await silent(ctx,'r-3','alô?'),[],'quem acabou de recusar não é convidado de novo nem recebe outro aviso');
  assert.deepEqual(await silent(ctx,'r-4','alguém?'),[]);
  const human=await silent(ctx,'r-5','ATENDENTE');
  assert.equal(human.length,1);assert.match(human[0].content,/\(61\) 3333-4444/,'o pedido humano continua indicando o canal da oficina');
  assert.equal(countOf(ctx.store,'customers'),0);assert.equal(countOf(ctx.store,'messages'),0);
  // The window ends after 30 days: the person can be invited again.
  t.mock.timers.tick(31*86400000);
  const again=await silent(ctx,'r-6','voltei');
  assert.equal(again.length,1);assert.match(again[0].content,/1 - ACEITAR/);
  assert.equal(countOf(ctx.store,'consent_suppressions'),0,'a supressão vencida é apagada');
});

test('M8: without a valid workshop phone, the human channel is never invented (phone only when it looks like a number)',async t=>{
  const ctx=await boot(t);
  ctx.store.saveSettings({phone:'abc'});
  await say(ctx,'p-1','oi');
  const refusal=await say(ctx,'p-2','2');
  assert.doesNotMatch(refusal.content,/abc/);assert.match(refusal.content,/telefone comercial da oficina/);
});

test('M8: the consent link works after a server restart (sealed token) and cannot be used twice',async t=>{
  const first=await boot(t),invitation=await say(first,'s-1','Olá'),link=linkOf(invitation.content);
  assert.ok(link,'o convite traz o link');
  assert.equal(countOf(first.store,'customers'),0);
  const directory=first.dir;await first.close();
  const second=await boot(t,{directory,settings:null});
  assert.equal(countOf(second.store,'customers'),0,'nenhum registro prévio no banco que reabriu');
  assert.equal((await fetch(second.base+link)).status,200);
  assert.match(await (await fetch(second.base+link+'/terms')).text(),/Termo de atendimento/);
  const accepted=await post(second,link+'/accept');
  assert.equal(accepted.status,200);assert.match(await accepted.text(),/Autorização registrada/);
  const customer=second.store.one('SELECT * FROM customers WHERE phone=?',PHONE);
  assert.ok(customer);assert.equal(second.runtime.privacy.accepted(customer.id),true);
  assert.equal((await post(second,link+'/accept')).status,400,'reutilizado: recusa');
  assert.equal((await fetch(second.base+link)).status,410);
  assert.equal(countOf(second.store,'customers'),1);
  await second.close();fs.rmSync(directory,{recursive:true,force:true});
});

test('M8: after a restart the numeric choice 1 has no pending invitation in memory: the invitation is sent again instead of accepting',async t=>{
  const first=await boot(t);await say(first,'q-1','Olá');
  const directory=first.dir;await first.close();
  const second=await boot(t,{directory,settings:null});
  const resent=await say(second,'q-2','1');
  assert.match(resent.content,/1 - ACEITAR/);
  assert.equal(countOf(second.store,'customers'),0,'sem convite pendente conhecido nada é aceito');
  const ack=await say(second,'q-3','1');
  assert.match(ack.content,/Autorização registrada/);
  assert.equal(countOf(second.store,'customers'),1);
  await second.close();fs.rmSync(directory,{recursive:true,force:true});
});

test('M8: expired, tampered, truncated, foreign-key and malformed links are refused and create nothing',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-06-15T12:00:00Z')});
  const ctx=await boot(t),invitation=await say(ctx,'x-1','Olá'),link=linkOf(invitation.content),token=decodeURIComponent(link.split('/').at(-1));
  const {privacy}=ctx.runtime;
  assert.ok(privacy.pending(token),'o token recém-emitido vale');
  const flip=token.slice(0,-3)+(token.at(-3)==='A'?'B':'A')+token.slice(-2);
  for(const bad of [flip,token.slice(0,-5),token+'x','','s1_','s1_abc','lixo',`${token}.${token}`])assert.equal(privacy.pending(bad),null,'inválido: '+bad.slice(0,12));
  assert.throws(()=>privacy.accept(flip),/expirou ou já foi utilizado/);
  assert.equal(privacy.pending(token.replace(/^s1_/,'s2_')),null,'outra versão do formato');
  const foreign=await boot(t,{settings:null});
  assert.equal(foreign.runtime.privacy.pending(token),null,'a chave de outro banco não abre o token');
  t.mock.timers.tick(47*3600000);
  assert.ok(privacy.pending(token),'ainda vale em 47 h');
  t.mock.timers.tick(2*3600000);
  assert.equal(privacy.pending(token),null,'vencido depois de 48 h');
  assert.throws(()=>privacy.accept(token),/expirou ou já foi utilizado/);
  assert.equal((await fetch(ctx.base+link)).status,410);
  assert.equal(countOf(ctx.store,'customers'),0);assert.equal(countOf(ctx.store,'customer_consents'),0);
});

test('M8: declining through the link writes the suppression and the same link cannot accept afterwards',async t=>{
  const ctx=await boot(t),invitation=await say(ctx,'z-1','Olá'),link=linkOf(invitation.content);
  const declined=await post(ctx,link+'/decline');
  assert.equal(declined.status,200);assert.match(await declined.text(),/Solicitação encerrada/);
  assert.equal(countOf(ctx.store,'customers'),0);assert.equal(countOf(ctx.store,'consent_suppressions'),1);
  assert.equal((await post(ctx,link+'/accept')).status,400);
  assert.equal(countOf(ctx.store,'customers'),0);
  assert.deepEqual(fileHits(ctx.dir,[PHONE]),[]);
  // Refused by the link (no refusal message was sent in the chat): the first later message gets the notice, once, and never an invitation.
  const notice=await silent(ctx,'z-2','oi?');
  assert.equal(notice.length,1);assert.match(notice[0].content,/não aceit/i);assert.doesNotMatch(notice[0].content,/1 - ACEITAR/);
  assert.deepEqual(await silent(ctx,'z-3','alô'),[]);
  assert.equal(countOf(ctx.store,'customers'),0);
});

test('M8: customers that already exist keep working (invitation by their record, accepted ones are answered) and the test-only scope still applies',async t=>{
  const ctx=await boot(t,{settings:{autoReply:true,replyScope:'test',testPhone:PHONE}});
  const existing=ctx.runtime.core.createCustomer({name:'Cliente Antigo',phone:PHONE});
  const invitation=await say(ctx,'e-1','Olá');
  assert.match(invitation.content,/1 - ACEITAR/);
  assert.equal(ctx.store.one('SELECT status FROM customer_consents WHERE customer_id=?',existing.id).status,'pending','quem já existe segue o fluxo anterior');
  const ack=await say(ctx,'e-2','1');assert.match(ack.content,/Autorização registrada/);
  assert.equal(countOf(ctx.store,'customers'),1);
  assert.ok((await say(ctx,'e-3','Quero agendar uma revisão')).content.length>0);
  // Another number, outside the test scope: nothing is sent and nothing is stored.
  assert.deepEqual(await silent(ctx,'e-4','oi',OTHER),[]);
  assert.equal(countOf(ctx.store,'customers'),1);assert.deepEqual(sweep(ctx.store.db,[OTHER]),[]);
});

test('M8: automatic replies off: no invitation and no record for a new number',async t=>{
  const ctx=await boot(t,{settings:{autoReply:false,replyScope:'all'}});
  assert.deepEqual(await silent(ctx,'f-1','oi'),[]);
  assert.equal(countOf(ctx.store,'customers'),0);assert.deepEqual(sweep(ctx.store.db,[PHONE]),[]);
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. M9 — the assistant says it is an AI, admits it when asked and never claims to be human
// ---------------------------------------------------------------------------------------------------------------------

// A bot over a real database with a fake model: `plan(text)` returns what the model would answer ({action:'reply',text}) or null. `calls` records every text the model received.
function botWorld(t,{plan=null,settings={}}={}){
  const directory=tmp('motobot-ai-notice-'),store=createStore(directory),core=createCore(store),growth=createGrowth(store,core);
  store.saveSettings({name:'Oficina Teste',phone:'',autoReply:true,replyScope:'all',...settings});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'}),memory=createMemory(store,privacy),w={store,core,privacy,memory,calls:[]};
  w.ai={plan:async(conversation,text)=>{w.calls.push(text);return plan?plan(text):null;},reply:async()=>null};
  w.bot=createBot(store,core,w.ai,growth,()=>true,privacy,memory);
  const customer=core.createCustomer({name:'Cliente Demo',phone:'5511900000000',is_demo:true});
  w.c=w.bot.conversation(customer.id,'demo');
  w.bot.message(w.c.id,'out','Olá! Envie MENU para ver as opções principais.',{engine:'fluxo'});
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return w;
}
async function ask(w,text){
  w.bot.message(w.c.id,'in',text);
  const response=await w.bot.respond(w.c.id,text);
  if(response?.text)w.bot.message(w.c.id,'out',response.text,{engine:response.engine});
  return response;
}
const AI_WORDS=/assistente virtual com inteligência artificial/i;
const stage=w=>JSON.parse(w.core.required('conversations',w.c.id).state_json).stage;

test('M9: the consent invitation, its acknowledgement and the first answer say "assistente virtual com inteligência artificial" (constant in server/ai-notice.js)',async t=>{
  assert.equal(AI_NOTICE_SHORT,'assistente virtual com inteligência artificial');
  const ctx=await boot(t,{settings:{autoReply:true,replyScope:'all',name:'Oficina - Kodex',business:{segment:'oficina',assistantName:'Duda'}}});
  const invitation=await say(ctx,'i-1','Olá');
  assert.match(invitation.content,AI_WORDS);assert.match(invitation.content,/Duda/);assert.match(invitation.content,/Oficina - Kodex/);
  assert.match(invitation.content,/1 - ACEITAR/);assert.match(invitation.content,/2 - RECUSAR/);assert.match(invitation.content,/https:\/\/motobot\.example\.test\/consent\//);
  const ack=await say(ctx,'i-2','1');
  assert.match(ack.content,/Autorização registrada/);assert.match(ack.content,AI_WORDS);
  const first=await say(ctx,'i-3','Olá');
  assert.match(first.content,AI_WORDS,'a primeira resposta depois do aceite se apresenta como IA');assert.match(first.content,/Sou a Duda/);assert.match(first.content,/ATENDENTE/);
  const again=await say(ctx,'i-4','menu');
  assert.doesNotMatch(again.content,/Sou a Duda/,'a apresentação não se repete a cada mensagem');
  // A customer that already exists is invited with the same notice.
  const existing=await boot(t,{settings:{autoReply:true,replyScope:'all'}});existing.runtime.core.createCustomer({name:'Cliente Antigo',phone:PHONE});
  assert.match((await say(existing,'i-5','Olá')).content,AI_WORDS);
});

test('M9: the instructions of the model require honesty about being an AI and forbid claiming to be human; they travel in the request',async t=>{
  assert.match(assistantInstructions,/Se o cliente perguntar se está falando com uma pessoa, um humano, um robô ou uma IA/);
  assert.match(assistantInstructions,/assistente virtual com inteligência artificial/);
  assert.match(assistantInstructions,/ofereça ATENDENTE/);
  assert.match(assistantInstructions,/Nunca afirme ser humana/);
  assert.doesNotMatch(assistantInstructions,/atendente virtual do MotoBot/,'a persona não é mais só "atendente virtual"');
  const directory=tmp('motobot-ai-request-'),store=createStore(directory),core=createCore(store);
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  store.saveSettings({aiEnabled:true,aiKey:'chave-de-teste',aiModel:'modelo-teste',aiProvider:'openai'});
  const sent=[],fetcher=async(url,options)=>{sent.push(JSON.parse(options.body));return {ok:true,json:async()=>({choices:[{message:{content:'{"action":"reply","text":"Oi 😊","memoryUpdates":[]}'},finish_reason:'stop'}]})};};
  const customer=core.createCustomer({name:'Cliente',phone:PHONE}),conversation={id:'c-1',customer_id:customer.id,channel:'whatsapp'};
  await createAi(store,fetcher).plan(conversation,'oi',core,{context:()=>({customerMemories:[],workshopKnowledge:[],lessons:[]})});
  assert.match(sent[0].messages[0].content,/Nunca afirme ser humana/);
});

const IDENTITY_QUESTIONS=['vc é robô?','Vc é robo?','tô falando com uma pessoa?','to falando com um robô','é humano?','é humano','isso é IA?','isso é ia','Você é uma IA?','você é uma inteligência artificial?','Você é uma pessoa de verdade?','você é humana?','vc é bot?','você é um robô ou uma pessoa?','é robô ou gente?','Estou falando com um humano?','isso é um robô??','VOCÊ É HUMANO???','você é um robô 🤖?','tem gente de verdade aí?','é gente de verdade?','Você é uma máquina?','esse atendimento é automático?'];
const NOT_IDENTITY=['quero agendar uma revisão para a pessoa que vai levar a moto','tem pessoa na oficina hoje?','minha moto virou um robô de tanto barulho','qual o valor da revisão?','a Lara é o nome da oficina?','vocês atendem humanos e motos?','preciso de ajuda com a IA da minha moto injetada','quero falar com um atendente','quero falar com uma pessoa'];

test('M9: "are you a human / robot / AI?" is detected by rule in many spellings, and ordinary messages are not',()=>{
  for(const text of IDENTITY_QUESTIONS)assert.equal(isIdentityQuestion(text),true,text);
  for(const text of NOT_IDENTITY)assert.equal(isIdentityQuestion(text),false,text);
  for(const text of [null,undefined,'',42,{}])assert.equal(isIdentityQuestion(text),false);
  assert.equal(isIdentityQuestion('vc é robô?'.repeat(500)),false,'texto enorme não é pergunta de identidade');
});

test('M9: the question is answered by rule, without the model, with the standard text, persona, workshop name, an emoji and the way to a person',async t=>{
  const w=botWorld(t,{plan:()=>({action:'reply',text:'Aqui não vendemos lanche 🍔, mas posso ajudar com a sua moto. 🏍️'}),settings:{name:'Oficina - Kodex',business:{segment:'oficina',assistantName:'Duda'}}});
  for(const text of IDENTITY_QUESTIONS){
    const reply=await ask(w,text);
    assert.match(reply.text,AI_WORDS,text);assert.match(reply.text,/Sou a Duda/,text);assert.match(reply.text,/Oficina - Kodex/,text);
    assert.match(reply.text,/não uma pessoa|não sou uma pessoa/i,text);assert.match(reply.text,/ATENDENTE/,text);assert.match(reply.text,/\p{Extended_Pictographic}/u,text);
    for(const phrase of BANNED_PHRASES)assert.ok(!reply.text.toLowerCase().includes(phrase),`jargão: ${phrase}`);
    assert.doesNotMatch(reply.text,/Lara/,'respeita o nome configurado da assistente');
  }
  assert.deepEqual(w.calls,[],'nenhuma pergunta de identidade chegou ao modelo');
  assert.equal(w.store.one('SELECT human FROM conversations WHERE id=?',w.c.id).human,0,'responder não pausa a assistente');
  // The standard text itself.
  assert.match(identityReply({name:'Oficina Teste',business:{}}),/^Sou a Lara, assistente virtual com inteligência artificial da Oficina Teste/);
  // Ordinary messages still go to the model.
  const model=await ask(w,'vocês vendem lanche?');
  assert.deepEqual(w.calls,['vocês vendem lanche?'],'o que não é pergunta de identidade segue o fluxo normal e vai ao modelo');assert.match(model.text,/Aqui não vendemos lanche/);
});

test('M9: asking in the middle of a booking is answered without losing the step, and ATENDENTE still hands over to a person',async t=>{
  const w=botWorld(t);
  w.core.createVehicle({customer_id:w.c.customer_id,model:'Honda CG 160',year:'2022',plate:'ABC1D23'});
  await ask(w,'oi');await ask(w,'4');
  const before=stage(w);
  const reply=await ask(w,'vc é robô?');
  assert.match(reply.text,AI_WORDS);assert.equal(stage(w),before,'o passo do atendimento continua o mesmo');
  const handoff=await ask(w,'ATENDENTE');
  assert.match(handoff.text,/encaminhar você para a equipe/);assert.equal(w.store.one('SELECT human FROM conversations WHERE id=?',w.c.id).human,1);
  const quiet=await ask(w,'vc é robô?');
  assert.ok(!quiet?.text,'com a conversa nas mãos da equipe a assistente não responde');
});

const CLAIMS=['Sou uma pessoa de verdade, trabalho aqui na oficina! 😊','Sou humana sim, pode ficar tranquilo 😊','Não sou um robô, sou atendente da oficina 🏍️','Claro que sou uma pessoa 😊','Sou de carne e osso, pode confiar 😄','Aqui é uma pessoa de verdade falando 🏍️','Eu sou um humano 😊 Como posso ajudar?','Não sou uma inteligência artificial, sou a Lara 🏍️','Sou um atendente humano da oficina 🔧'];
const TRUTHFUL=['Sou a Lara, assistente virtual com inteligência artificial da oficina 😊 Posso ajudar com a sua moto.','Sou a Lara, atendente virtual da oficina 😊 e posso chamar uma pessoa da equipe se preferir.','Uma pessoa da equipe confirma o estoque e o início do serviço 🔧','Não sou uma pessoa, sou uma assistente virtual 😊 Envie ATENDENTE se preferir a equipe.','Eu não sou humana: sou a assistente virtual da oficina 🏍️'];

test('M9: a model answer that claims to be a person is replaced; honest answers are left untouched',async t=>{
  for(const text of CLAIMS)assert.equal(claimsHuman(text),true,text);
  for(const text of TRUTHFUL)assert.equal(claimsHuman(text),false,text);
  let next='';
  const w=botWorld(t,{plan:()=>({action:'reply',text:next}),settings:{business:{segment:'oficina',assistantName:'Duda'}}});
  for(const lie of CLAIMS){
    next=lie;const reply=await ask(w,'conta aí quem está do outro lado desta conversa agora');
    assert.match(reply.text,AI_WORDS,lie);assert.match(reply.text,/ATENDENTE/,lie);assert.match(reply.text,/Sou a Duda/);
    assert.ok(!reply.text.includes(lie),'a afirmação falsa não chega ao cliente: '+lie);
  }
  for(const truth of TRUTHFUL){
    next=truth;const reply=await ask(w,'conta aí quem está do outro lado desta conversa agora');
    assert.ok(reply.text.includes(truth.replace('Lara','Duda'))||reply.text.includes(truth),'resposta honesta preservada: '+truth);
  }
  assert.equal(w.calls.length,CLAIMS.length+TRUTHFUL.length,'essas mensagens foram ao modelo (não são a pergunta curta de identidade)');
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. M11 — commercial learning needs human review; the term says what the code does
// ---------------------------------------------------------------------------------------------------------------------

const COMMERCIAL=['A revisão custa R$ 450,00.','Troca de óleo com 10% de desconto às terças.','A oficina abre aos sábados até às 14h.','Garantia de 90 dias nos serviços.','O prazo de entrega é de 3 dias úteis.','Aceitamos pagamento no Pix e no cartão.','Temos promoção de lavagem grátis.','A oficina trabalha com motos de até 300 cilindradas.','A oficina confirma a compatibilidade das peças com a equipe antes de reservar.','Não atendemos aos domingos.','O orçamento é gratuito para revisões simples.','A política da oficina exige agendamento prévio.','Pagamento parcelado em 3x sem juros.','Cobramos taxa de vinte reais para o diagnóstico.','Temos pastilha de freio disponível para CG 160.','O PREÇO da lavagem é R$50','Valor da revisão: R$ 1.200,00','Dão cem conto de desconto na revisão.','Troca de pneu com vinte por cento a menos.','Prefere ser avisado quando o preço mudar.','Funcionamos em feriados com hora marcada.'];
const PREFERENCES=['Prefere receber mensagens no período da manhã.','Gosta de ser chamado pelo apelido Zé.','Prefere contato por WhatsApp depois das 18h.','Prefere respostas curtas e objetivas.','A moto favorita citada é a Honda CG 160.','Prefere ser tratada por senhora.','Clientes costumam preferir respostas curtas e objetivas.','Gosta de linguagem informal e sem emojis.'];
const DOUBT=['Mencionou que viaja muito no fim do ano.','O cliente tem um irmão que também anda de moto.','Disse que a moto ficou parada por meses.'];

test('M11: the deterministic classifier labels commercial facts, simple preferences and doubts (conservative: when unsure it is not a preference)',()=>{
  for(const fact of COMMERCIAL)assert.equal(classifyLearning(fact),'commercial',fact);
  for(const fact of PREFERENCES)assert.equal(classifyLearning(fact),'preference',fact);
  for(const fact of DOUBT)assert.equal(classifyLearning(fact),'doubt',fact);
  for(const fact of [null,undefined,'',42,{},[]])assert.equal(classifyLearning(fact),'doubt');
  // Accents, case and spacing do not change the label.
  assert.equal(classifyLearning('A REVISAO   CUSTA   R$ 450'),'commercial');
  assert.equal(classifyLearning('prefere   RESPOSTAS curtas'),'preference');
  // A preference that mentions money or a rule is commercial (the strongest label wins).
  assert.equal(classifyLearning('Prefere respostas curtas e quer desconto no Pix.'),'commercial');
  assert.equal(classifyLearning('Prefere contato pela manhã, mas a oficina só abre às 9h.'),'commercial');
  assert.equal(classifyLearning(`Prefere respostas curtas. ${'x'.repeat(5000)}`),'doubt','texto fora do limite nunca é preferência');
});

// A memory over a real database. `accept()` registers the consent of a customer first (learning only happens for consenting customers).
function learningWorld(t,{name='Maria Souza'}={}){
  const directory=tmp('motobot-learning-'),store=createStore(directory),core=createCore(store),privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test',privacyContactEmail:'privacidade@oficina.example'}),memory=createMemory(store,privacy);
  const customer=core.createCustomer({name,phone:'5511955554444'});
  privacy.accept(new URL(privacy.invitation(customer.id)).pathname.split('/').at(-1));
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {store,core,privacy,memory,customer,conversation:{customer_id:customer.id}};
}

test('M11: commercial general knowledge always waits for a person and never reaches the context before approval',t=>{
  const w=learningWorld(t);
  w.memory.record(w.conversation,[{scope:'general',fact:'A revisão custa R$ 450,00.'},{scope:'general',fact:'A oficina abre aos sábados até às 14h.'},{scope:'general',fact:'Mencionou que viaja muito no fim do ano.'}]);
  const listed=w.memory.listForStaff();
  assert.equal(listed.knowledge.length,0,'nada virou conhecimento sozinho');
  assert.deepEqual(listed.candidates.map(c=>c.fact).sort(),['A oficina abre aos sábados até às 14h.','A revisão custa R$ 450,00.','Mencionou que viaja muito no fim do ano.'].sort(),'a dúvida também fica pendente');
  assert.deepEqual(w.memory.context(w.customer.id).workshopKnowledge,[],'fora do contexto da IA');
  // The same fact twice is one candidate.
  w.memory.record(w.conversation,[{scope:'general',fact:'A revisão custa R$ 450,00.'}]);
  assert.equal(w.memory.listForStaff().candidates.length,3);
  // A person approves one and rejects another: only the approved one reaches the context, with the person as approver.
  const [price,hours]=['A revisão custa R$ 450,00.','A oficina abre aos sábados até às 14h.'].map(fact=>w.memory.listForStaff().candidates.find(c=>c.fact===fact));
  w.memory.reviewCandidate(price.id,'approved','manager-1');w.memory.reviewCandidate(hours.id,'rejected','manager-1');
  assert.deepEqual(w.memory.context(w.customer.id).workshopKnowledge,['A revisão custa R$ 450,00.']);
  assert.equal(w.memory.listForStaff().knowledge[0].approved_by,'manager-1');
});

test('M11: simple preferences without identification may be approved automatically; the customer scope and lessons still wait for a person',t=>{
  const w=learningWorld(t);
  w.memory.record(w.conversation,[{scope:'general',fact:'Clientes costumam preferir respostas curtas e objetivas.'},{scope:'customer',fact:'Prefere receber mensagens no período da manhã.'},{scope:'review',fact:'Depois de consultar horários, usar o serviço e a data da consulta ao receber só um horário.'}]);
  const listed=w.memory.listForStaff();
  assert.deepEqual(listed.knowledge.map(k=>[k.fact,k.approved_by]),[['Clientes costumam preferir respostas curtas e objetivas.','auto']]);
  assert.deepEqual(w.memory.context(w.customer.id).workshopKnowledge,['Clientes costumam preferir respostas curtas e objetivas.']);
  assert.equal(listed.candidates.length,0);
  assert.equal(w.memory.customerFacts(w.customer.id)[0].status,'pending','a memória individual segue pendente');
  assert.deepEqual(w.memory.context(w.customer.id).customerMemories,[]);
  assert.equal(listed.reviews[0].kind,'lesson_suggestion');assert.deepEqual(w.memory.context(w.customer.id).lessons,[]);
});

test('M11: a general fact that names the customer or carries personal data is dropped, and a preference with a name is not shared',t=>{
  const w=learningWorld(t);
  w.memory.record(w.conversation,[{scope:'general',fact:'A Maria disse que a revisão custa R$ 400.'},{scope:'general',fact:'Ligue para 11 95555-4444 sobre o orçamento gratuito.'},{scope:'general',fact:'Maria prefere respostas curtas e objetivas.'},{scope:'general',fact:'O e-mail maria@example.com recebe o orçamento gratuito.'}]);
  const listed=w.memory.listForStaff();
  assert.equal(listed.knowledge.length,0);assert.equal(listed.candidates.length,0);
});

test('M11: records that already exist are untouched, and revoking the consent removes the customer\'s pending commercial suggestions only',t=>{
  const w=learningWorld(t),other=w.core.createCustomer({name:'Outro Cliente',phone:'5511944443333'});
  w.store.run('INSERT INTO workshop_knowledge(id,fingerprint,fact,approved_at,approved_by) VALUES(?,?,?,?,?)','k-old','fp-old','O orçamento é gratuito para revisões simples.','2026-01-01T00:00:00.000Z','auto');
  w.store.run('INSERT INTO knowledge_candidates(id,customer_id,fingerprint,fact,created_at) VALUES(?,?,?,?,?)','cand-other',other.id,'fp-other','A oficina atende também aos sábados.','2026-01-01T00:00:00.000Z');
  w.memory.record(w.conversation,[{scope:'general',fact:'A revisão custa R$ 450,00.'}]);
  assert.equal(w.memory.listForStaff().candidates.length,2);
  assert.equal(w.privacy.revoke(w.customer.id),true);
  assert.deepEqual(w.memory.listForStaff().candidates.map(c=>c.id),['cand-other']);
  assert.deepEqual(w.memory.context(w.customer.id).workshopKnowledge,['O orçamento é gratuito para revisões simples.'],'o conhecimento aprovado antes continua');
});

test('M11: through the bot, a model that learns a price leaves it pending; the instructions say so',async t=>{
  const directory=tmp('motobot-learning-bot-'),store=createStore(directory),core=createCore(store),growth=createGrowth(store,core),privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'}),memory=createMemory(store,privacy);
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  const customer=core.createCustomer({name:'Cliente Teste',phone:'5511933332222'});privacy.accept(new URL(privacy.invitation(customer.id)).pathname.split('/').at(-1));
  const bot=createBot(store,core,{plan:async()=>({action:'reply',text:'Entendi. 😊',memoryUpdates:[{scope:'general',fact:'A troca de óleo tem 20% de desconto às segundas.'}]})},growth,()=>true,privacy,memory);
  const conversation=bot.conversation(customer.id,'whatsapp');
  await bot.respond(conversation.id,'vocês vendem lanche?');
  assert.equal(memory.listForStaff().knowledge.length,0);assert.equal(memory.listForStaff().candidates.length,1);assert.deepEqual(memory.context(customer.id).workshopKnowledge,[]);
  assert.match(assistantInstructions,/revisão humana/);
  assert.match(assistantInstructions,/NUNCA é usado antes da aprovação/);
  assert.doesNotMatch(assistantInstructions,/é aprendido automaticamente para atender melhor os próximos clientes/);
});

const tokenOf=link=>new URL(link).pathname.split('/').at(-1);
function termWorld(t,{email='privacidade@oficina.example',settings={}}={}){
  const directory=tmp('motobot-term-'),store=createStore(directory),core=createCore(store);
  store.saveSettings({name:'Oficina - Kodex',phone:'(61) 3333-4444',...settings});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test',privacyContactEmail:email}),customer=core.createCustomer({name:'Cliente Termo',phone:'5511922221111'});
  const token=tokenOf(privacy.invitation(customer.id));
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {store,core,privacy,customer,token};
}
const plain=html=>html.replace(/<[^>]+>/g,' ').replace(/&#39;/g,"'").replace(/&amp;/g,'&').replace(/\s+/g,' ');

test('M11: the term served at /consent says what the code does (controller, operator, AI assistant, provider, human review, rights, channel)',t=>{
  const w=termWorld(t),terms=plain(w.privacy.renderTerms(w.token,w.store.settings())),summary=plain(w.privacy.renderConsent(w.token,w.store.settings()));
  for(const [label,text] of [['termo completo',terms],['resumo',summary]]){
    assert.match(text,/assistente virtual com inteligência artificial/,label+': a Lara é uma assistente virtual de IA');
    assert.match(text,/KodeX/,label);
    assert.match(text,/configurad[oa] pela KodeX/,label+': a IA é configurada pela operadora');
    assert.match(text,/não pela oficina/,label);
    assert.match(text,/revis[ãa]o (?:e aprovação )?(?:de uma pessoa|humana)/,label+': revisão humana');
    assert.match(text,/ATENDENTE/,label);
    assert.match(text,/VER MEMÓRIA/,label);assert.match(text,/APAGAR MEMÓRIA/,label);assert.match(text,/REVOGAR AUTORIZAÇÃO/,label);
  }
  assert.match(terms,/controladora/);assert.match(terms,/operadora/);
  assert.match(terms,/Oficina - Kodex[^.]*controladora/,'a oficina é a controladora');assert.match(terms,/KodeX[^.]*operadora/,'a KodeX é a operadora');
  assert.match(terms,/provedor[^.]*(?:operador|suboperador)|(?:operador|suboperador)[^.]*provedor/,'o provedor de IA é operador/suboperador');
  assert.match(terms,/conforme contrato com o provedor/);
  assert.match(terms,/enviad[oa]s? a esse provedor|enviados ao provedor/);
  assert.match(terms,/(?:preço|valor)[^.]*(?:prazo|garantia|horário)[^.]*(?:pessoa da equipe|revisão)/,'a memória comercial só vira conhecimento depois de revisão humana');
  assert.match(terms,/preferências simples[^.]*aprovadas automaticamente/,'preferências simples podem ser aprovadas automaticamente');
  assert.match(terms,/não é usad[oa] antes|nunca é usad[oa] antes|só (?:será|é) usad[oa] (?:depois|após)/,'nada é usado antes da aprovação');
  assert.match(terms,/privacidade@oficina\.example/);assert.match(terms,/\(61\) 3333-4444/);
  assert.match(terms,/Conhecimento geral da oficina/,'a seção continua com o mesmo título');
  assert.match(terms,new RegExp(TERMS_VERSION));
  assert.doesNotMatch(terms,/configurado pela oficina/,'a frase antiga (que contradizia o código) saiu');
  assert.doesNotMatch(terms,/aprendid[oa] automaticamente.*preço/i);
});

test('M11: without PRIVACY_CONTACT_EMAIL the e-mail sentence is omitted; an invalid value is ignored; the env variable is the source',t=>{
  const none=termWorld(t,{email:''}),terms=plain(none.privacy.renderTerms(none.token,none.store.settings()));
  assert.doesNotMatch(terms,/e-mail|@|undefined|null/);
  const bad=termWorld(t,{email:'não é um e-mail <script>'});
  assert.doesNotMatch(plain(bad.privacy.renderTerms(bad.token,bad.store.settings())),/script|não é um e-mail/);
  const before=process.env.PRIVACY_CONTACT_EMAIL;
  process.env.PRIVACY_CONTACT_EMAIL='encarregado@kodex.example';t.after(()=>{if(before===undefined)delete process.env.PRIVACY_CONTACT_EMAIL;else process.env.PRIVACY_CONTACT_EMAIL=before;});
  const directory=tmp('motobot-term-env-'),store=createStore(directory),core=createCore(store);t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'}),customer=core.createCustomer({name:'Cliente Env',phone:'5511911110000'});
  assert.match(plain(privacy.renderTerms(tokenOf(privacy.invitation(customer.id)),store.settings())),/encarregado@kodex\.example/);
});

test('M11: the refusal page and the revocation message point to the human channel and, when configured, the privacy e-mail',async t=>{
  const w=termWorld(t),declined=plain(w.privacy.resultPage('declined',w.store.settings()));
  assert.match(declined,/\(61\) 3333-4444/);assert.match(declined,/privacidade@oficina\.example/);
  const noMail=termWorld(t,{email:''});assert.doesNotMatch(plain(noMail.privacy.resultPage('declined',noMail.store.settings())),/@/);
  // Revocation through the bot.
  const directory=tmp('motobot-revoke-'),store=createStore(directory),core=createCore(store),growth=createGrowth(store,core);t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  store.saveSettings({phone:'(61) 3333-4444'});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test',privacyContactEmail:'privacidade@oficina.example'}),memory=createMemory(store,privacy),bot=createBot(store,core,{plan:async()=>null},growth,()=>true,privacy,memory);
  const customer=core.createCustomer({name:'Cliente Revoga',phone:'5511900001111'});privacy.accept(tokenOf(privacy.invitation(customer.id)));
  const conversation=bot.conversation(customer.id,'whatsapp'),revoked=await bot.respond(conversation.id,'REVOGAR AUTORIZAÇÃO');
  assert.match(revoked.text,/\(61\) 3333-4444/);assert.match(revoked.text,/privacidade@oficina\.example/);assert.match(revoked.text,/ATENDENTE|equipe/);
});

test('M11: the term version changed, but customers who already accepted the previous version stay accepted (more restrictive text, no new consent forced)',t=>{
  assert.notEqual(TERMS_VERSION,'2026-12-01');
  const w=termWorld(t);
  w.store.run("DELETE FROM customer_consents WHERE customer_id=?",w.customer.id);
  const old=w.core.createCustomer({name:'Cliente Antigo',phone:'5511900002222'}),older=w.core.createCustomer({name:'Cliente Muito Antigo',phone:'5511900003333'});
  for(const [customer,version] of [[old,'2026-12-01'],[older,'2025-01-01']])w.store.run("INSERT INTO customer_consents(customer_id,status,terms_version,offered_at,accepted_at,memory_enabled,updated_at) VALUES(?,?,?,?,?,1,?)",customer.id,'accepted',version,'2026-12-01T00:00:00.000Z','2026-12-01T00:00:00.000Z','2026-12-01T00:00:00.000Z');
  assert.equal(w.privacy.accepted(old.id),true,'quem aceitou a versão anterior continua aceito');
  assert.equal(w.privacy.accepted(older.id),false,'uma versão desconhecida não é aceita');
  // A new acceptance records the current version.
  const fresh=w.core.createCustomer({name:'Cliente Novo',phone:'5511900004444'});w.privacy.accept(tokenOf(w.privacy.invitation(fresh.id)));
  assert.equal(w.store.one('SELECT terms_version FROM customer_consents WHERE customer_id=?',fresh.id).terms_version,TERMS_VERSION);
});

test('M11: with LGPD_TOOLS on the consent log keeps the new text of the term (version and copy)',async t=>{
  const ctx=await boot(t,{env:{LGPD_TOOLS:'1'}});
  await say(ctx,'t-1','oi');await say(ctx,'t-2','1');
  const row=ctx.store.one("SELECT * FROM consents WHERE scope='atendimento'");
  assert.equal(row.text_version,TERMS_VERSION);assert.match(row.text_copy,/operadora/);assert.match(row.text_copy,/assistente virtual com inteligência artificial/);assert.match(row.text_copy,/Conhecimento geral da oficina/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. Trial — 7 days in the open signup; 2 months only as an assisted commercial condition granted by the KodeX team in the master panel
// ---------------------------------------------------------------------------------------------------------------------

const listen=async app=>{const server=createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return {base:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};};
async function platformWorld(t,env={}){
  const dir=tmp('motobot-trial-'),platform=createPlatform(dir,{noAutoStart:true,env}),server=await listen(platform.app);
  t.after(async()=>{await server.close();await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,platform,server};
}
const PLAN_INPUT={monthly:0,setup_fee:0,modules:['inbox','agenda']};

test('trial: the open-signup plan is seeded with 7 days and the environment can only lower it (never above 7)',async t=>{
  const cases=[[{},7],[{SIGNUP_TRIAL_DAYS:'7'},7],[{SIGNUP_TRIAL_DAYS:'60'},7],[{SIGNUP_TRIAL_DAYS:'14'},7],[{SIGNUP_TRIAL_DAYS:'3'},3],[{SIGNUP_TRIAL_DAYS:'abc'},7],[{SIGNUP_TRIAL_DAYS:'-5'},1],[{SIGNUP_TRIAL_DAYS:'0'},7]];
  for(const [env,days] of cases){
    const {platform}=await platformWorld(t,env);
    assert.equal(platform.plans.signupPlan().trial_days,days,JSON.stringify(env));
  }
});

test('trial: the plan of the open signup cannot exceed 7 days; longer trials are plans of the KodeX team (not open signup)',async t=>{
  const {platform}=await platformWorld(t),{plans}=platform;
  assert.throws(()=>plans.create({...PLAN_INPUT,name:'Aberto 8',trial_days:8,public_signup:true}),/no máximo 7 dias/);
  assert.throws(()=>plans.create({...PLAN_INPUT,name:'Aberto 60',trial_days:60,public_signup:true}),/concedid[oa]s? pela equipe KodeX/);
  const open=plans.create({...PLAN_INPUT,name:'Aberto 7',trial_days:7,public_signup:true});
  assert.equal(plans.signupPlan().id,open.id);
  assert.throws(()=>plans.update(open.id,{trial_days:30}),/no máximo 7 dias/);
  assert.equal(plans.get(open.id).trial_days,7,'nada foi gravado');
  const assisted=plans.create({...PLAN_INPUT,name:'Proposta assistida',trial_days:60,public_signup:false});
  assert.equal(assisted.trial_days,60,'a condição comercial assistida (2 meses) é um plano comum, sem cadastro aberto');
  assert.throws(()=>plans.update(assisted.id,{public_signup:true}),/no máximo 7 dias/,'e não pode virar o plano do cadastro aberto');
  assert.equal(plans.signupPlan().id,open.id);
});

test('trial: a stored open-signup plan above 7 days (older data) is still shown and granted as 7 days',async t=>{
  const {platform,server}=await platformWorld(t);
  platform.masterStore.run('UPDATE plans SET trial_days=30 WHERE public_signup=1');
  assert.equal(platform.plans.signupPlan().trial_days,7);
  const html=await (await fetch(server.base+'/cadastro')).text();
  assert.match(html,/7 dias de teste gratuito/);assert.doesNotMatch(html,/30 dias/);
  const response=await fetch(server.base+'/cadastro',{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({company:'Oficina Sete',name:'Dono',email:'dono@sete.test',password:'senha-bem-longa-1'})});
  assert.equal(response.status,303);
  const w=platform.masterStore.one("SELECT * FROM workshops WHERE slug='oficina-sete'");
  assert.equal(w.trial_ends_on,trialEnd(w.joined_on,7),'o teste do cadastro aberto termina em 7 dias');
});

test('trial: the texts served by the server say 7 days for the open signup and never promise 2 months there',async t=>{
  const {platform,server}=await platformWorld(t);
  const signup=await (await fetch(server.base+'/cadastro')).text();
  assert.match(signup,/7 dias de teste gratuito/);
  assert.doesNotMatch(signup,/2 meses|dois meses|60 dias/i);
  assert.match(welcomeText({url:'https://app.test/w/x/',planName:'Teste gratuito',trialDays:7,phone:'(61) 9-8277-5972'}),/7 dias de teste gratuito/);
  assert.doesNotMatch(renderSignup({trialDays:7}),/2 meses|dois meses/i);
  assert.doesNotMatch(renderPresentation({settings:{name:'Oficina X'},services:[]}),/2 meses|dois meses|teste gratuito/i,'a apresentação da oficina não fala de teste');
  // Nothing in the files that serve text (sign-up page, e-mails, presentation, master panel) states 2 months.
  for(const file of ['signup.js','mailer.js','presentation.js','master-admin.js','plans.js'])assert.doesNotMatch(fs.readFileSync(new URL('../server/'+file,import.meta.url),'utf8').replaceAll('condição comercial assistida (2 meses), concedida pela equipe KodeX',''),/\b(?:2|dois) meses\b/i,file);
  assert.ok(platform);
});

test('trial: the master panel can grant a 60-day trial when registering and when editing a company (and an expired one blocks access)',async t=>{
  const {platform}=await platformWorld(t),today=localClock().day,sixty=trialEnd(today,60);
  const assisted=platform.plans.create({...PLAN_INPUT,name:'Proposta assistida',trial_days:60,public_signup:false}),paid=platform.plans.create({...PLAN_INPUT,monthly:9900,name:'Pago',trial_days:0});
  // by the plan (the assisted proposal): 60 days from the adhesion
  const byPlan=platform.provision({name:'Oficina Plano',slug:'oficina-plano',joined_on:today,plan_id:assisted.id});
  assert.equal(byPlan.trial_ends_on,sixty);assert.equal(byPlan.lifecycle,'trial');
  // by the date typed in the form when registering
  const byDate=platform.provision({name:'Oficina Data',slug:'oficina-data',joined_on:today,plan_id:paid.id,trial_ends_on:sixty});
  assert.equal(byDate.trial_ends_on,sixty);assert.equal(byDate.lifecycle,'trial');
  // by the date typed when editing; empty means no trial; an impossible date is refused and nothing is stored
  const edited=platform.provision({name:'Oficina Edita',slug:'oficina-edita',joined_on:today,plan_id:paid.id,trial_ends_on:null});
  assert.equal(platform.update(edited.id,{trial_ends_on:sixty}).trial_ends_on,sixty);
  for(const bad of ['2026-02-30','31/12/2030','ontem','2026-13-01'])assert.throws(()=>platform.update(edited.id,{trial_ends_on:bad}),undefined,bad);
  assert.equal(platform.masterStore.one('SELECT trial_ends_on FROM workshops WHERE id=?',edited.id).trial_ends_on,sixty);
  assert.equal(platform.update(edited.id,{trial_ends_on:''}).trial_ends_on,null);
  // the day it ends is still a trial day; the day after, access is blocked
  assert.equal(platform.update(edited.id,{trial_ends_on:today}).lifecycle,'trial');
  assert.equal(platform.update(edited.id,{trial_ends_on:trialEnd(today,-1)}).lifecycle,'trial_expired');
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. M12 — master key outside the data volume and encrypted backup
// ---------------------------------------------------------------------------------------------------------------------

const SCRIPTS=new URL('../scripts/',import.meta.url);
const runScript=(name,args,env={})=>{
  const result=spawnSync(process.execPath,[fileURLToPath(new URL(name,SCRIPTS)),...args],{env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,...env},encoding:'utf8'});
  return {code:result.status,out:result.stdout,err:result.stderr,all:result.stdout+result.stderr};
};
const PASS='uma-frase-secreta-bem-longa-123';
const hexOf=buffer=>buffer.toString('hex'),b64Of=buffer=>buffer.toString('base64');
const keyOf=dir=>fs.readFileSync(path.join(dir,'master.key'));

test('master key: without the variables the behavior is the same (master.key is created in the volume and reused)',()=>{
  const dir=tmp('motobot-key-default-'),first=createStore(dir,{env:{}}),sealed=first.encrypt('segredo-de-teste');first.db.close();
  assert.equal(fs.readFileSync(path.join(dir,'master.key')).length,32);
  const second=createStore(dir,{env:{}});
  assert.equal(second.decrypt(sealed),'segredo-de-teste');second.db.close();
  assert.equal(fs.readdirSync(dir).includes('master.key'),true);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('master key: MOTOBOT_MASTER_KEY (base64) keeps the key out of the volume; the same key reopens, another cannot read',()=>{
  const dir=tmp('motobot-key-b64-'),key=randomBytes(32),env={MOTOBOT_MASTER_KEY:b64Of(key)};
  const first=createStore(dir,{env}),sealed=first.encrypt('segredo-do-ambiente');first.db.close();
  assert.equal(fs.existsSync(path.join(dir,'master.key')),false,'nenhum master.key foi gravado no volume');
  const second=createStore(dir,{env});assert.equal(second.decrypt(sealed),'segredo-do-ambiente');second.db.close();
  const other=createStore(dir,{env:{MOTOBOT_MASTER_KEY:b64Of(randomBytes(32))}});assert.throws(()=>other.decrypt(sealed));other.db.close();
  fs.rmSync(dir,{recursive:true,force:true});
});

test('master key: MOTOBOT_MASTER_KEY_FILE (a path outside the volume) takes precedence over the base64 variable and over the file of the volume',()=>{
  const dir=tmp('motobot-key-file-'),outside=tmp('motobot-key-outside-'),key=randomBytes(32),keyFile=path.join(outside,'chave'),other=randomBytes(32);
  fs.writeFileSync(keyFile,key);
  const store=createStore(dir,{env:{MOTOBOT_MASTER_KEY_FILE:keyFile,MOTOBOT_MASTER_KEY:b64Of(other)}}),sealed=store.encrypt('x-secreto');store.db.close();
  assert.equal(fs.existsSync(path.join(dir,'master.key')),false);
  const again=createStore(dir,{env:{MOTOBOT_MASTER_KEY_FILE:keyFile}});assert.equal(again.decrypt(sealed),'x-secreto');again.db.close();
  // the key may also be written as base64 text in the file
  fs.writeFileSync(keyFile,b64Of(key)+'\n');
  const text=createStore(dir,{env:{MOTOBOT_MASTER_KEY_FILE:keyFile}});assert.equal(text.decrypt(sealed),'x-secreto');text.db.close();
  fs.rmSync(dir,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true});
});

test('master key: with the variable set and an old, DIFFERENT master.key in the volume the server refuses to start, with a clear message and no key in it',()=>{
  const dir=tmp('motobot-key-conflict-'),old=createStore(dir,{env:{}});old.encrypt('segredo');old.db.close();
  const oldKey=keyOf(dir),fresh=randomBytes(32);
  let message='';try{createStore(dir,{env:{MOTOBOT_MASTER_KEY:b64Of(fresh)}});}catch(e){message=e.message;}
  assert.match(message,/MOTOBOT_MASTER_KEY/);assert.match(message,/diferente/);assert.match(message,/master\.key/);assert.match(message,/scripts\/migrate-master-key\.mjs/);
  for(const secret of [fresh,oldKey])for(const text of [hexOf(secret),b64Of(secret)])assert.ok(!message.includes(text),'a mensagem não revela a chave');
  assert.ok(keyOf(dir).equals(oldKey),'o arquivo antigo não foi alterado');
  // the same content is fine (the old file is left for the person to delete by hand)
  const same=createStore(dir,{env:{MOTOBOT_MASTER_KEY:b64Of(oldKey)}});same.db.close();assert.ok(fs.existsSync(path.join(dir,'master.key')));
  fs.rmSync(dir,{recursive:true,force:true});
});

test('master key: invalid values are refused clearly (wrong size, not base64, missing file)',()=>{
  const dir=tmp('motobot-key-invalid-');
  for(const env of [{MOTOBOT_MASTER_KEY:b64Of(randomBytes(16))},{MOTOBOT_MASTER_KEY:'isto não é base64!!'},{MOTOBOT_MASTER_KEY_FILE:path.join(dir,'nao-existe')}])
    assert.throws(()=>createStore(path.join(dir,'x'),{env}),/MOTOBOT_MASTER_KEY/,JSON.stringify(env));
  assert.equal(fs.existsSync(path.join(dir,'x','master.key')),false,'nada foi criado no volume');
  fs.rmSync(dir,{recursive:true,force:true});
});

test('master key: a folder in MOTOBOT_MASTER_KEY_FILE holds one key per database; an existing volume key must be migrated first',async t=>{
  const data=tmp('motobot-key-data-'),keys=tmp('motobot-key-dir-'),env={MOTOBOT_MASTER_KEY_FILE:keys};
  t.after(()=>{fs.rmSync(data,{recursive:true,force:true});fs.rmSync(keys,{recursive:true,force:true});});
  const platform=createPlatform(data,{noAutoStart:true,env});
  const plan=platform.plans.create({name:'Plano chave',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  const company=platform.provision({name:'Oficina Chave',slug:'oficina-chave',joined_on:localClock().day,plan_id:plan.id,trial_ends_on:null});
  const tenant=platform.getRuntime(company.id).store,sealed=tenant.encrypt('chave-de-ia-do-tenant');
  await platform.close();
  assert.deepEqual(fs.readdirSync(keys).sort(),['legacy.key','platform.key',company.id+'.key'].sort());
  for(const dir of [data,path.join(data,'platform'),path.join(data,'tenants',company.id)])assert.equal(fs.existsSync(path.join(dir,'master.key')),false,dir);
  const reopened=createPlatform(data,{noAutoStart:true,env});
  assert.equal(reopened.getRuntime(company.id).store.decrypt(sealed),'chave-de-ia-do-tenant');
  await reopened.close();
  // an installation that already has master.key in its volume is not silently given a new key
  const old=tmp('motobot-key-old-'),oldKeys=tmp('motobot-key-oldkeys-');
  t.after(()=>{fs.rmSync(old,{recursive:true,force:true});fs.rmSync(oldKeys,{recursive:true,force:true});});
  const before=createStore(old,{env:{},keyName:'legacy'});before.db.close();
  assert.throws(()=>createStore(old,{env:{MOTOBOT_MASTER_KEY_FILE:oldKeys},keyName:'legacy'}),/migrate-master-key/);
});

test('master key: scripts/migrate-master-key.mjs is read-only by default, --write copies the keys outside the volume and never deletes the old ones',async t=>{
  const data=tmp('motobot-migrate-data-'),keys=tmp('motobot-migrate-keys-');
  t.after(()=>{fs.rmSync(data,{recursive:true,force:true});fs.rmSync(keys,{recursive:true,force:true});});
  const platform=createPlatform(data,{noAutoStart:true,env:{}});
  const plan=platform.plans.create({name:'Plano migra',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  const company=platform.provision({name:'Oficina Migra',slug:'oficina-migra',joined_on:localClock().day,plan_id:plan.id,trial_ends_on:null});
  const sealed=platform.getRuntime(company.id).store.encrypt('segredo-antes-da-migracao');
  await platform.close();
  const volumeKeys=[path.join(data,'master.key'),path.join(data,'platform','master.key'),path.join(data,'tenants',company.id,'master.key')],originals=volumeKeys.map(file=>fs.readFileSync(file));
  const report=runScript('migrate-master-key.mjs',['--data',data]);
  assert.equal(report.code,0,report.all);
  assert.match(report.out,/legacy/);assert.match(report.out,/platform/);assert.match(report.out,new RegExp(company.id));assert.match(report.out,/somente leitura|nada foi gravado/i);
  for(const key of originals)for(const text of [hexOf(key),b64Of(key)])assert.ok(!report.all.includes(text),'o relatório não imprime a chave');
  assert.deepEqual(fs.readdirSync(keys),[],'por padrão nada é gravado');
  // refuses an output inside the volume
  const inside=runScript('migrate-master-key.mjs',['--data',data,'--write','--out',path.join(data,'chaves')]);
  assert.notEqual(inside.code,0);assert.match(inside.all,/fora do volume/i);
  const written=runScript('migrate-master-key.mjs',['--data',data,'--write','--out',keys]);
  assert.equal(written.code,0,written.all);
  assert.deepEqual(fs.readdirSync(keys).sort(),['legacy.key','platform.key',company.id+'.key'].sort());
  originals.forEach((key,index)=>{assert.ok(fs.readFileSync(volumeKeys[index]).equals(key),'a chave do volume continua lá (apagar é manual)');});
  assert.ok(fs.readFileSync(path.join(keys,'legacy.key')).equals(originals[0]));
  const again=runScript('migrate-master-key.mjs',['--data',data,'--write','--out',keys]);assert.equal(again.code,0,again.all);
  fs.writeFileSync(path.join(keys,'legacy.key'),randomBytes(32));
  const conflict=runScript('migrate-master-key.mjs',['--data',data,'--write','--out',keys]);assert.notEqual(conflict.code,0);assert.match(conflict.all,/já existe|diferente/i);
  fs.writeFileSync(path.join(keys,'legacy.key'),originals[0]);
  // the server starts with the folder and still reads what was encrypted before
  const platform2=createPlatform(data,{noAutoStart:true,env:{MOTOBOT_MASTER_KEY_FILE:keys}});
  assert.equal(platform2.getRuntime(company.id).store.decrypt(sealed),'segredo-antes-da-migracao');
  await platform2.close();
});

// ---- encrypted backup ----
test('backup: encrypt then decrypt returns the original bytes; the file shows no content',async t=>{
  const dir=tmp('motobot-backup-roundtrip-');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const big=randomBytes(3*1024*1024+17),small=Buffer.from('Nome do Cliente: Fulano de Tal, telefone 5511987654321');
  const source=path.join(dir,'grande.bin');fs.writeFileSync(source,big);
  const target=path.join(dir,'pacote.mbk');
  await writeEncryptedPackage(target,[{name:'a/grande.bin',file:source},{name:'b/pequeno.txt',data:small}],PASS);
  const bytes=fs.readFileSync(target);
  assert.equal(bytes.subarray(0,4).toString('latin1'),'MBKP');assert.equal(bytes[4],1,'versão do formato');
  assert.ok(!bytes.includes(Buffer.from('Fulano')),'o texto não aparece');assert.ok(!bytes.includes(Buffer.from('5511987654321')));assert.ok(!bytes.includes(big.subarray(0,64)),'o conteúdo binário não aparece');
  const out=path.join(dir,'saida'),names=await readEncryptedPackage(target,out,PASS);
  assert.deepEqual(names.sort(),['a/grande.bin','b/pequeno.txt']);
  assert.ok(fs.readFileSync(path.join(out,'a','grande.bin')).equals(big));assert.ok(fs.readFileSync(path.join(out,'b','pequeno.txt')).equals(small));
  // two packages of the same data differ (random salt and iv)
  const second=path.join(dir,'pacote2.mbk');await writeEncryptedPackage(second,[{name:'b/pequeno.txt',data:small}],PASS);
  assert.notDeepEqual(fs.readFileSync(second).subarray(6,38),bytes.subarray(6,38));
});

test('backup: a wrong passphrase, an altered tag, header, body or end, and an unknown format all fail without leaving files',async t=>{
  const dir=tmp('motobot-backup-fail-');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const target=path.join(dir,'pacote.mbk');await writeEncryptedPackage(target,[{name:'x.txt',data:Buffer.from('conteúdo importante '.repeat(100))}],PASS);
  const good=fs.readFileSync(target),attempt=async(buffer,pass=PASS)=>{const file=path.join(dir,'teste.mbk'),out=path.join(dir,'out-'+randomBytes(4).toString('hex'));fs.writeFileSync(file,buffer);await assert.rejects(()=>readEncryptedPackage(file,out,pass));assert.equal(fs.existsSync(out)&&fs.readdirSync(out).length>0,false,'nenhum arquivo foi extraído');};
  await attempt(good,'outra-frase-secreta-diferente');
  const flip=(buffer,index)=>{const copy=Buffer.from(buffer);copy[index]^=0x01;return copy;};
  await attempt(flip(good,good.length-1));                // tag
  await attempt(flip(good,good.length-20));               // last ciphertext byte
  await attempt(flip(good,Math.floor(good.length/2)));    // body
  await attempt(flip(good,8));                            // header (kdf parameters / salt)
  await attempt(flip(good,0));                            // magic
  await attempt(Buffer.concat([good.subarray(0,4),Buffer.from([2]),good.subarray(5)])); // unknown version
  await attempt(good.subarray(0,good.length-5));          // truncated
  await attempt(good.subarray(0,10));                     // header only
  await attempt(Buffer.alloc(0));
  await attempt(Buffer.concat([good,Buffer.from('lixo')]));
  await assert.rejects(()=>writeEncryptedPackage(path.join(dir,'x.mbk'),[{name:'../fora.txt',data:Buffer.from('x')}],PASS),/nome/i);
  await assert.rejects(()=>writeEncryptedPackage(path.join(dir,'y.mbk'),[{name:'a.txt',data:Buffer.from('x')}],'curta'),/12 caracteres/);
});

test('backup: the secret comes from BACKUP_KEY_FILE or BACKUP_PASSPHRASE (the file wins); short or empty values are refused',()=>{
  const dir=tmp('motobot-backup-secret-'),file=path.join(dir,'segredo');fs.writeFileSync(file,'  '+PASS+'-do-arquivo\n');
  assert.equal(backupSecretFromEnv({}),null);assert.equal(backupSecretFromEnv({BACKUP_PASSPHRASE:''}),null);
  assert.equal(backupSecretFromEnv({BACKUP_PASSPHRASE:PASS}),PASS);
  assert.equal(backupSecretFromEnv({BACKUP_PASSPHRASE:PASS,BACKUP_KEY_FILE:file}),PASS+'-do-arquivo');
  assert.throws(()=>backupSecretFromEnv({BACKUP_PASSPHRASE:'curta'}),/12 caracteres/);
  assert.throws(()=>backupSecretFromEnv({BACKUP_KEY_FILE:path.join(dir,'nao-existe')}),/BACKUP_KEY_FILE/);
  fs.writeFileSync(file,'');assert.throws(()=>backupSecretFromEnv({BACKUP_KEY_FILE:file}),/BACKUP_KEY_FILE/);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('backup: scripts/backup-encrypted.mjs packs consistent copies of every database and the media, without master.key, and backup-decrypt.mjs restores them',async t=>{
  const data=tmp('motobot-backup-data-'),work=tmp('motobot-backup-work-');
  t.after(()=>{fs.rmSync(data,{recursive:true,force:true});fs.rmSync(work,{recursive:true,force:true});});
  const platform=createPlatform(data,{noAutoStart:true,env:{}});
  const plan=platform.plans.create({name:'Plano backup',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  const company=platform.provision({name:'Oficina Backup',slug:'oficina-backup',joined_on:localClock().day,plan_id:plan.id,trial_ends_on:null});
  const runtime=platform.getRuntime(company.id),customer=runtime.core.createCustomer({name:'Fulano Sigiloso',phone:'5511955500099'});
  const mediaFile=randomUUID()+'.jpg',mediaBytes=randomBytes(50000);fs.writeFileSync(path.join(runtime.store.dir,'media',mediaFile),mediaBytes);
  runtime.store.saveSettings({aiKey:'sk-chave-que-nao-pode-vazar-123456'});
  const legacyCustomer=platform.getRuntime('legacy').core.createCustomer({name:'Cicrana Reservada',phone:'5511955500088'});
  const out=path.join(work,'backup.mbk'),env={BACKUP_PASSPHRASE:PASS};
  // consistent copy while the database is open (WAL): the script must not need the server to stop
  const made=runScript('backup-encrypted.mjs',['--data',data,'--out',out],env);
  assert.equal(made.code,0,made.all);
  assert.ok(!made.all.includes(PASS),'a frase não é impressa');
  const bytes=fs.readFileSync(out);
  for(const needle of ['Fulano Sigiloso','5511955500099','Cicrana Reservada','5511955500088','sk-chave-que-nao-pode-vazar','SQLite format 3','master.key','Oficina Backup'])assert.ok(!bytes.includes(Buffer.from(needle)),'o arquivo cifrado não contém '+needle);
  assert.ok(!bytes.includes(fs.readFileSync(path.join(data,'master.key'))),'a master.key não vai no pacote');
  assert.ok(!bytes.includes(fs.readFileSync(path.join(runtime.store.dir,'master.key'))));
  // no secret, short secret, wrong secret
  assert.notEqual(runScript('backup-encrypted.mjs',['--data',data,'--out',path.join(work,'sem.mbk')],{}).code,0);
  assert.equal(fs.existsSync(path.join(work,'sem.mbk')),false,'sem segredo nada é gravado');
  assert.notEqual(runScript('backup-encrypted.mjs',['--data',data,'--out',path.join(work,'curta.mbk')],{BACKUP_PASSPHRASE:'curta'}).code,0);
  const wrong=runScript('backup-decrypt.mjs',['--in',out,'--out',path.join(work,'errada')],{BACKUP_PASSPHRASE:'outra-frase-secreta-diferente'});
  assert.notEqual(wrong.code,0);assert.equal(fs.existsSync(path.join(work,'errada'))&&fs.readdirSync(path.join(work,'errada')).length>0,false);
  // restore
  const restored=path.join(work,'restaurado'),back=runScript('backup-decrypt.mjs',['--in',out,'--out',restored],env);
  assert.equal(back.code,0,back.all);
  const files=[];(function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const full=path.join(dir,entry.name);if(entry.isDirectory())walk(full);else files.push(path.relative(restored,full).replaceAll('\\','/'));}})(restored);
  assert.ok(files.includes('platform/motobot.sqlite')&&files.includes('legacy/motobot.sqlite')&&files.includes(`tenants/${company.id}/motobot.sqlite`)&&files.includes('MANIFEST.json'),files.join(', '));
  assert.ok(files.includes(`tenants/${company.id}/media/${mediaFile}`));assert.ok(fs.readFileSync(path.join(restored,'tenants',company.id,'media',mediaFile)).equals(mediaBytes));
  assert.ok(!files.some(name=>/master\.key|setup\.key|whatsapp|backups\//.test(name)),'sem chaves, sessão do WhatsApp nem backups antigos: '+files.join(', '));
  const copy=new DatabaseSync(path.join(restored,'tenants',company.id,'motobot.sqlite'));
  assert.equal(copy.prepare('SELECT name FROM customers WHERE id=?').get(customer.id).name,'Fulano Sigiloso');copy.close();
  const legacyCopy=new DatabaseSync(path.join(restored,'legacy','motobot.sqlite'));assert.equal(legacyCopy.prepare('SELECT name FROM customers WHERE id=?').get(legacyCustomer.id).name,'Cicrana Reservada');legacyCopy.close();
  const manifest=JSON.parse(fs.readFileSync(path.join(restored,'MANIFEST.json'),'utf8'));assert.equal(manifest.version,1);assert.ok(manifest.entries.length>=4);assert.ok(!JSON.stringify(manifest).includes('5511955500099'));
  await platform.close();
});

// The master panel download: encrypted only when BACKUP_PASSPHRASE / BACKUP_KEY_FILE is configured.
async function masterWorld(t,env){
  const dir=tmp('motobot-backup-master-'),platform=createPlatform(dir,{noAutoStart:true,env}),server=await listen(platform.app),base=server.base;
  t.after(async()=>{await server.close();await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:'master@kodex.test',password:'senha-bem-longa-123'})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:'senha-bem-longa-123'})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const plan=platform.plans.create({name:'Plano mestre',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  const company=platform.provision({name:'Oficina Mestre',slug:'oficina-mestre',joined_on:localClock().day,plan_id:plan.id,trial_ends_on:null});
  const customer=platform.getRuntime(company.id).core.createCustomer({name:'Beltrano Secreto',phone:'5511955500077'});
  return {platform,company,customer,download:()=>fetch(`${base}/master/api/workshops/${company.id}/backup`,{headers:{Cookie:cookie,Origin:base}})};
}

test('master backup download: delivered encrypted when a backup secret is configured (and decrypts to the database)',async t=>{
  const w=await masterWorld(t,{BACKUP_PASSPHRASE:PASS}),response=await w.download();
  assert.equal(response.status,200);assert.equal(response.headers.get('x-motobot-backup'),'encrypted-v1');
  assert.match(response.headers.get('content-disposition'),/motobot-oficina-mestre\.mbk/);
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0,4).toString('latin1'),'MBKP');
  for(const needle of ['Beltrano Secreto','5511955500077','SQLite format 3'])assert.ok(!bytes.includes(Buffer.from(needle)),needle);
  const dir=tmp('motobot-backup-master-out-'),file=path.join(dir,'baixado.mbk');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(file,bytes);
  assert.deepEqual((await readEncryptedPackage(file,path.join(dir,'out'),PASS)).sort(),['MANIFEST.json','motobot.sqlite']);
  const copy=new DatabaseSync(path.join(dir,'out','motobot.sqlite'));assert.equal(copy.prepare('SELECT name FROM customers WHERE id=?').get(w.customer.id).name,'Beltrano Secreto');copy.close();
  assert.ok(w.platform.masterStore.one("SELECT 1 n FROM audit WHERE action='database_backup'")||w.platform.getRuntime(w.company.id).store.one("SELECT 1 n FROM audit WHERE action='database_backup'"));
});

test('master backup download: without a secret the behavior is the same as before (plain SQLite file) with a warning header; a bad secret never falls back to plain',async t=>{
  const plain=await masterWorld(t,{}),response=await plain.download();
  assert.equal(response.status,200);assert.equal(response.headers.get('x-motobot-backup'),'unencrypted');
  assert.match(response.headers.get('content-disposition'),/motobot-oficina-mestre\.sqlite/);
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0,15).toString('latin1'),'SQLite format 3');
  const bad=await masterWorld(t,{BACKUP_PASSPHRASE:'curta'}),refused=await bad.download();
  assert.equal(refused.status,400);assert.match((await refused.json()).error,/12 caracteres|backup cifrado/i);
});

// ---------------------------------------------------------------------------------------------------------------------
// 6. Public legal pages behind the LGPD_PUBLIC_PAGES flag (off by default); the text lives in files outside the image
// ---------------------------------------------------------------------------------------------------------------------

const sha=text=>createHash('sha256').update(text).digest('hex');
// SHA-256 of what these pages looked like BEFORE the legal-pages change (measured on the original code): with the flag off nothing about them may differ.
// Re-measured once for M13 (accessibility): the same four pages, with the legal flag off, after the markup and CSS of the accessibility work (skip link, focus ring,
// field border with 3:1, aria-invalid on the field that has the error). The legal texts and the routes were not touched. The guard stays what it was: with the flag off,
// the page is exactly what the code renders without legal links (the assertions below compare it with renderSignup/renderPresentation without them).
const BASELINE={
  signup:'7a90cb1b46b7f612fb8d126cbed876bf7c1e46b0ff5319d382059ec527c89bf1',
  signupError:'d3a0b2b775994e797634d3a7ea88c715e0932d73da1cbd49c9820b96690bf07e',
  presentation:'1b18e3fd6810d598c426418640b25be9854b832b771a2e6c01b34c8dda5d1be5',
  presentationMin:'59050968c26375713fbe0a4aea4c8967f5a8b125b670cd3d6e853efe25c4edb0'
};
const PRESENTATION_INPUT={settings:{name:'Oficina X',phone:'(61) 99999-0000',address:'Rua A, 1',profile:{assistantName:'Duda'}},services:[{name:'Troca de óleo',duration:60,price:8000},{name:'Avaliação',duration:30,price:0}]};
const SIGNUP_ERROR_INPUT={trialDays:3,error:'Erro',values:{company:'A',name:'B',email:'c@d.e'},env:{KODEX_CONTACT_PHONE:'(11) 91111-2222'}};
const LEGAL_MD=`# Política de Privacidade — [RAZAO_SOCIAL]

Texto aprovado, **negrito** e *itálico*. CNPJ [CNPJ]. Encarregado: [ENCARREGADO]. Contato: [CANAL_PRIVACIDADE].

## 1. Seus direitos

- Acesso aos dados
- Correção, com [link seguro](https://exemplo.example/direitos?a=1&b=2)
- Eliminação

1. Primeiro passo
2. Segundo passo

### Subtítulo

Último parágrafo.
`;
const legalEnv=(dir,extra={})=>({LGPD_PUBLIC_PAGES:'1',LEGAL_PAGES_DIR:dir,LEGAL_COMPANY_NAME:'Oficina Aprovada Ltda',LEGAL_CNPJ:'12.345.678/0001-95',LEGAL_DPO_NAME:'Maria Encarregada',PRIVACY_CONTACT_EMAIL:'privacidade@aprovada.example',...extra});
const legalFiles=files=>{const dir=tmp('motobot-legal-');for(const [name,content] of Object.entries(files))fs.writeFileSync(path.join(dir,name),content);return dir;};
async function legalWorld(t,env){
  const dir=tmp('motobot-legal-platform-'),platform=createPlatform(dir,{noAutoStart:true,env,dist:path.join(dir,'sem-dist')}),server=await listen(platform.app);
  t.after(async()=>{await server.close();await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const plan=platform.plans.create({name:'Plano legal',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  const company=platform.provision({name:'Oficina Legal',slug:'oficina-legal',joined_on:localClock().day,plan_id:plan.id,trial_ends_on:null});
  return {platform,server,company,get:url=>fetch(server.base+url)};
}

test('legal pages: the flag is off by default and only "1"/"true" turn it on',()=>{
  for(const value of [undefined,'','0','false','no','2','on'])assert.equal(legalPagesEnabled({LGPD_PUBLIC_PAGES:value}),false,String(value));
  for(const value of ['1','true',' 1 ','TRUE'])assert.equal(legalPagesEnabled({LGPD_PUBLIC_PAGES:value}),true,String(value));
  assert.equal(legalPagesEnabled({}),false);assert.equal(legalPagesEnabled(undefined),false);
});

test('legal pages: with the flag off every route is 404 (even with the folder and the files in place) and the pages are byte-identical to before',async t=>{
  const files=legalFiles({'privacidade.md':LEGAL_MD,'termos.md':LEGAL_MD,'cookies.md':LEGAL_MD});t.after(()=>fs.rmSync(files,{recursive:true,force:true}));
  for(const flag of [undefined,'0','false','']){
    const world=await legalWorld(t,{LEGAL_PAGES_DIR:files,...(flag===undefined?{}:{LGPD_PUBLIC_PAGES:flag})});
    for(const url of ['/privacidade','/termos','/cookies','/privacidade/','/PRIVACIDADE'])assert.equal((await world.get(url)).status,404,`${flag}: ${url}`);
    assert.equal((await world.get('/w/oficina-legal/privacidade')).status,404);
    const signup=await (await world.get('/cadastro')).text();
    assert.equal(sha(signup),BASELINE.signup,'o /cadastro é idêntico ao de antes');assert.ok(!/privacidade|termos|cookies/i.test(signup.replace(/Política|Termos?/g,'')),'nenhum link legal no rodapé');
    const presentation=await (await world.get('/w/oficina-legal/apresentacao')).text();
    assert.ok(!/href="\/(?:privacidade|termos|cookies)"/.test(presentation));
  }
  assert.equal(sha(renderSignup({trialDays:7,env:{}})),BASELINE.signup);
  assert.equal(sha(renderSignup(SIGNUP_ERROR_INPUT)),BASELINE.signupError);
  assert.equal(sha(renderPresentation(PRESENTATION_INPUT)),BASELINE.presentation);
  assert.equal(sha(renderPresentation({settings:{},services:[]})),BASELINE.presentationMin);
  assert.deepEqual(legalFooterLinks({LEGAL_PAGES_DIR:files}),[],'sem a flag não há links');
  assert.equal(renderSignup({trialDays:7,env:{},legalLinks:[]}),renderSignup({trialDays:7,env:{}}));
  assert.equal(renderPresentation({...PRESENTATION_INPUT,legalLinks:[]}),renderPresentation(PRESENTATION_INPUT));
});

test('legal pages: with the flag on and no folder or no file the route is 404 (nothing from a draft is ever published)',async t=>{
  const empty=legalFiles({}),partial=legalFiles({'termos.md':LEGAL_MD,'privacidade.md':'   \n'});
  t.after(()=>{fs.rmSync(empty,{recursive:true,force:true});fs.rmSync(partial,{recursive:true,force:true});});
  const none=await legalWorld(t,{LGPD_PUBLIC_PAGES:'1'});
  for(const url of ['/privacidade','/termos','/cookies'])assert.equal((await none.get(url)).status,404,'sem LEGAL_PAGES_DIR: '+url);
  assert.ok(!/href="\/(?:privacidade|termos|cookies)"/.test(await (await none.get('/cadastro')).text()),'sem arquivo não há link no rodapé');
  const missing=await legalWorld(t,legalEnv(path.join(empty,'nao-existe')));
  assert.equal((await missing.get('/termos')).status,404);
  const emptyDir=await legalWorld(t,legalEnv(empty));
  for(const url of ['/privacidade','/termos','/cookies'])assert.equal((await emptyDir.get(url)).status,404,url);
  const some=await legalWorld(t,legalEnv(partial));
  assert.equal((await some.get('/termos')).status,200);
  assert.equal((await some.get('/privacidade')).status,404,'um arquivo vazio não é uma página');assert.equal((await some.get('/cookies')).status,404);
  // a directory named like the file, and a file above the size limit, are not pages either
  fs.mkdirSync(path.join(empty,'cookies.md'));fs.writeFileSync(path.join(empty,'privacidade.md'),'# Grande\n\n'+'a '.repeat(200000));
  assert.equal((await emptyDir.get('/cookies')).status,404);assert.equal((await emptyDir.get('/privacidade')).status,404);
});

test('legal pages: an approved file is served as an accessible page with the placeholders replaced, the headers of the server and no markup from the file',async t=>{
  const dir=legalFiles({'privacidade.md':LEGAL_MD,'termos.md':'# Termos de Uso\n\nTexto dos termos.\n'});t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const world=await legalWorld(t,legalEnv(dir)),response=await world.get('/privacidade'),html=await response.text();
  assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/text\/html/);
  assert.match(response.headers.get('content-security-policy'),/default-src 'self'/);assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/);assert.equal(response.headers.get('x-content-type-options'),'nosniff');
  assert.match(html,/^<!doctype html><html lang="pt-BR">/);
  assert.match(html,/<title>Política de Privacidade — Oficina Aprovada Ltda<\/title>/);
  assert.match(html,/<meta name="viewport"/);assert.match(html,/<a class="skip" href="#conteudo">/);assert.match(html,/<header/);assert.match(html,/<nav aria-label="Documentos legais"/);assert.match(html,/<main id="conteudo"/);assert.match(html,/<footer/);
  assert.match(html,/prefers-color-scheme:dark/,'tema escuro');assert.match(html,/color-scheme:light dark/);assert.match(html,/:focus-visible/);
  assert.match(html,/<h1>Política de Privacidade — Oficina Aprovada Ltda<\/h1>/);assert.match(html,/<h2>1\. Seus direitos<\/h2>/);assert.match(html,/<h3>Subtítulo<\/h3>/);
  assert.match(html,/<ul><li>Acesso aos dados<\/li><li>Correção, com <a href="https:\/\/exemplo\.example\/direitos\?a=1&amp;b=2" rel="noopener noreferrer nofollow">link seguro<\/a><\/li><li>Eliminação<\/li><\/ul>/);
  assert.match(html,/<ol><li>Primeiro passo<\/li><li>Segundo passo<\/li><\/ol>/);
  assert.match(html,/<strong>negrito<\/strong> e <em>itálico<\/em>/);
  for(const value of ['12.345.678/0001-95','Maria Encarregada','privacidade@aprovada.example'])assert.ok(html.includes(value),value);
  assert.doesNotMatch(html,/\[(?:RAZAO_SOCIAL|CNPJ|ENCARREGADO|CANAL_PRIVACIDADE)\]/);
  // the navigation lists only the pages that exist, and marks the current one
  assert.match(html,/<a href="\/termos">Termos de Uso<\/a>/);assert.doesNotMatch(html,/href="\/cookies"/);assert.match(html,/aria-current="page"/);
  assert.equal((await world.get('/termos')).status,200);assert.equal((await world.get('/cookies')).status,404);
  // no session, no cookie, nothing of the workshop apps
  assert.equal(response.headers.get('set-cookie'),null);
  assert.equal((await world.get('/w/oficina-legal/privacidade')).status,404,'a página pública não existe dentro de /w/<slug>');
});

test('legal pages: markdown from the file is sanitized (no raw HTML, scripts, images, unsafe links) and values from the environment are escaped',async t=>{
  const evil=`# Título <script>alert(1)</script>

<script>alert('x')</script>
<img src=x onerror=alert(1)>
<!-- comentário de rascunho -->

[js](javascript:alert(1)) [dados](data:text/html;base64,AAAA) [mail](mailto:a@b.c) [ftp](ftp://x.example/a) [ok](http://ok.example/p) [rel](/relativo)
![imagem](https://x.example/a.png) <a href="https://x.example" onclick="x()">cru</a>
[com "aspas"](https://x.example/a"b) [espaço](https://x.example/a b)

- item <b>negrito cru</b>
- [RAZAO_SOCIAL] e [CNPJ]

\`\`\`
<iframe src="https://x.example"></iframe>
\`\`\`
`;
  const {html}=renderMarkdown(evil,{RAZAO_SOCIAL:'ACME <b>&</b> "Ltda"',CNPJ:'<script>x</script>'});
  for(const bad of [/<script/i,/<img/i,/<iframe/i,/<[^>]*\bon\w+\s*=/i,/javascript:/i,/data:text/i,/mailto:/i,/ftp:\/\//i,/<b>/i,/<!--/,/comentário de rascunho/,/href="\/relativo"/,/<a [^>]*href="[^"]*[<>']/])assert.doesNotMatch(html,bad,String(bad));
  assert.match(html,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/,'o texto aparece, escapado');
  assert.match(html,/<a href="http:\/\/ok\.example\/p" rel="noopener noreferrer nofollow">ok<\/a>/,'link http(s) é mantido');
  assert.match(html,/ACME &lt;b&gt;&amp;&lt;\/b&gt; &quot;Ltda&quot; e &lt;script&gt;x&lt;\/script&gt;/,'valores do ambiente são texto');
  assert.equal([...html.matchAll(/<a /g)].length,1,'só o link http(s) válido virou link');
  // robustness: CRLF, BOM, unclosed constructs, huge lines and empty input
  assert.equal(renderMarkdown('\uFEFF# A\r\n\r\ntexto\r\n- x\r\n',{}).html,'<h1>A</h1><p>texto</p><ul><li>x</li></ul>');
  assert.equal(renderMarkdown('',{}).html,'');assert.equal(renderMarkdown(null,{}).html,'');
  for(const hostile of ['['.repeat(5000),'*'.repeat(5000),'[a]('.repeat(2000),'_'.repeat(5000)+'x','# '+'#'.repeat(5000),'-'.repeat(5000),'> '.repeat(3000)]){const started=Date.now();renderMarkdown(hostile,{});assert.ok(Date.now()-started<1500,'tempo limitado');}
  assert.equal(renderMarkdown('Emoji 🏍️ e acentuação: ação, ônibus.',{}).html,'<p>Emoji 🏍️ e acentuação: ação, ônibus.</p>');
});

test('legal pages: missing values are reported only in the server log (once, no values), never on the page',async t=>{
  const warnings=[];t.mock.method(console,'warn',(...args)=>warnings.push(args.join(' ')));
  const dir=legalFiles({'privacidade.md':LEGAL_MD});t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const world=await legalWorld(t,{LGPD_PUBLIC_PAGES:'1',LEGAL_PAGES_DIR:dir,LEGAL_COMPANY_NAME:'Oficina Aprovada Ltda'});
  const logged=warnings.filter(line=>/LGPD_PUBLIC_PAGES/.test(line));
  assert.equal(logged.length,1);
  for(const name of ['LEGAL_CNPJ','LEGAL_DPO_NAME','PRIVACY_CONTACT_EMAIL'])assert.match(logged[0],new RegExp(name));
  assert.doesNotMatch(logged[0],/LEGAL_COMPANY_NAME/,'só o que falta é citado');
  await world.get('/privacidade');await world.get('/privacidade');assert.equal(warnings.filter(line=>/LGPD_PUBLIC_PAGES/.test(line)).length,1,'uma vez por inicialização');
  const html=await (await world.get('/privacidade')).text();
  assert.doesNotMatch(html,/LEGAL_|PRIVACY_CONTACT|variável|ambiente/i,'nenhum aviso na página');
  assert.equal((await world.get('/privacidade')).status,200);
  // everything configured: no warning at all
  warnings.length=0;
  const dir2=legalFiles({'termos.md':'# Termos\n\ntexto\n'});t.after(()=>fs.rmSync(dir2,{recursive:true,force:true}));
  await legalWorld(t,legalEnv(dir2));assert.equal(warnings.filter(line=>/LGPD_PUBLIC_PAGES/.test(line)).length,0);
});

test('legal pages: the footer links of /cadastro and /apresentacao appear only with the flag on, only for pages that exist, and the markup is accessible',async t=>{
  const dir=legalFiles({'privacidade.md':LEGAL_MD,'cookies.md':'# Cookies\n\ntexto\n'});t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  assert.deepEqual(legalFooterLinks(legalEnv(dir)),[{href:'/privacidade',label:'Política de Privacidade'},{href:'/cookies',label:'Política de Cookies'}]);
  const world=await legalWorld(t,legalEnv(dir));
  const signup=await (await world.get('/cadastro')).text();
  assert.match(signup,/<footer[^>]*><nav aria-label="Documentos legais"><ul><li><a href="\/privacidade">Política de Privacidade<\/a><\/li><li><a href="\/cookies">Política de Cookies<\/a><\/li><\/ul><\/nav><\/footer>/);
  assert.doesNotMatch(signup,/href="\/termos"/);
  assert.notEqual(sha(signup),BASELINE.signup);
  const presentation=await (await world.get('/w/oficina-legal/apresentacao')).text();
  assert.match(presentation,/<nav aria-label="Documentos legais"><ul><li><a href="\/privacidade">Política de Privacidade<\/a><\/li><li><a href="\/cookies">Política de Cookies<\/a><\/li><\/ul><\/nav>/);
  // the sign-up page keeps its own Content-Security-Policy (no script added); the links are plain anchors
  const page=await world.get('/cadastro');assert.match(page.headers.get('content-security-policy'),/script-src 'sha256-/);assert.doesNotMatch(signup.replace(/<script>[\s\S]*?<\/script>/,''),/<script/);
  assert.equal(sha(renderSignup({trialDays:7,env:{}})),BASELINE.signup,'a função sem links continua igual');
});

// ---------------------------------------------------------------------------------------------------------------------
// 7. core.holds() carries the resource id (the agenda filters by the type of booking and must not compare names)
// ---------------------------------------------------------------------------------------------------------------------

test('core.holds() includes resource_id on every hold, next to the resource name',t=>{
  const dir=tmp('motobot-holds-'),store=createStore(dir),core=createCore(store);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const customer=core.createCustomer({name:'Cliente Reserva',phone:'5511900009999'}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022',plate:''});
  const stamp=new Date().toISOString(),day=trialEnd(localClock().day,1),until=new Date(Date.now()+3600000).toISOString();
  store.run('INSERT INTO conversations VALUES(?,?,?,?,?,?,?,?)','conv-holds',customer.id,'whatsapp',null,0,'{}',0,stamp);
  const hold=(id,code,serviceId,serviceName,resourceId,start)=>store.run("INSERT INTO service_flows(id,conversation_id,customer_id,vehicle_id,service_id,status,service_name,service_price,created_at,updated_at,code,hold_day,hold_start,hold_end,hold_resource_id,hold_until,hold_state) VALUES(?,?,?,?,?,'stock_pending',?,?,?,?,?,?,?,?,?,?,'active')",id,'conv-holds',customer.id,vehicle.id,serviceId,serviceName,1000,stamp,stamp,code,day,start,start+60,resourceId,until);
  hold('f-oil','PD-AAAA0001','oil','Troca de óleo','mechanics',600);
  hold('f-wash','PD-AAAA0002','wash','Lavagem','wash',660);
  const holds=core.holds();
  assert.equal(holds.length,2);
  const byCode=Object.fromEntries(holds.map(item=>[item.code,item]));
  assert.equal(byCode['PD-AAAA0001'].resource_id,'mechanics');assert.equal(byCode['PD-AAAA0001'].resource,'Bancadas de manutenção');
  assert.equal(byCode['PD-AAAA0002'].resource_id,'wash');assert.equal(byCode['PD-AAAA0002'].resource,'Lavagem');
  for(const item of holds)assert.equal(item.resource_id,store.one('SELECT id FROM resources WHERE name=?',item.resource).id,'o id corresponde ao nome do tipo de agendamento');
  // the fields that were already there are untouched
  assert.deepEqual(Object.keys(byCode['PD-AAAA0001']).sort(),['code','customer','customer_id','customer_name','day','end','id','is_demo','resource','resource_id','service','service_id','start','status','time','until','vehicle','vehicle_id'].sort());
});

test('.env.example documents every variable added by these decisions (all commented out: nothing is turned on by default)',()=>{
  const text=fs.readFileSync(new URL('../.env.example',import.meta.url),'utf8');
  for(const name of ['MOTOBOT_MASTER_KEY_FILE','MOTOBOT_MASTER_KEY','BACKUP_PASSPHRASE','BACKUP_KEY_FILE','PRIVACY_CONTACT_EMAIL','LGPD_PUBLIC_PAGES','LEGAL_PAGES_DIR','LEGAL_COMPANY_NAME','LEGAL_CNPJ','LEGAL_DPO_NAME']){
    assert.match(text,new RegExp(`^# ${name}=`,'m'),name);
    assert.doesNotMatch(text,new RegExp(`^${name}=`,'m'),name+' não pode vir ligada por padrão');
  }
});

// ===== END OF TESTS =====
