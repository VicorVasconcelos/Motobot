import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createPlatform} from '../server/platform.js';
import {createStore} from '../server/db.js';
import {createCore} from '../server/core.js';
import {createBilling} from '../server/billing.js';
import {attendanceSummary} from '../server/attendance.js';
import {isKodex} from '../server/auth.js';
import {resolveProfile,personalize,businessSchema} from '../server/segments.js';
import {assistantInstructions} from '../server/assistant.js';

const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));

async function listen(app){
  const server=createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {base:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(resolve=>server.close(resolve))};
}

test('the workshop segment is configuration: defaults, overrides and persona',()=>{
  const base=resolveProfile({});
  assert.equal(base.segment,'oficina');
  assert.equal(base.assistantName,'Lara');
  assert.equal(base.vocab.customersAndAssets,'Clientes e motos');
  assert.equal(base.vocab.resource,'Tipo de agendamento');
  assert.equal(base.navigation.maintenance,true);

  const custom=resolveProfile({segment:'oficina',assistantName:'Bia',labels:{asset:'Veículo'},navigation:{maintenance:false}});
  assert.equal(custom.assistantName,'Bia');
  assert.equal(custom.vocab.asset,'Veículo');
  assert.equal(custom.navigation.maintenance,false);
  assert.equal(resolveProfile({segment:'inexistente'}).segment,'oficina');
  assert.throws(()=>businessSchema.parse({segment:'salao'}));

  assert.equal(personalize(assistantInstructions,base),assistantInstructions);
  const renamed=personalize(assistantInstructions,custom);
  assert.doesNotMatch(renamed,/Lara/);
  assert.match(renamed,/Você é a Bia/);
});

test('bot and human attendances are counted from the messages of closed and open sessions',t=>{
  const dir=tmp('motobot-attendance-'),store=createStore(dir),core=createCore(store);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const now=Date.parse('2026-12-09T12:00:00Z'),hours=h=>new Date(now-h*3600000).toISOString();
  let n=0;
  function conversation(phone,demo=false){
    const customer=core.createCustomer({name:'Cliente '+phone,phone,is_demo:demo});
    const id=`conversation-${phone}`;
    store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,?,?,?,?)',id,customer.id,'whatsapp',null,0,'{}',0,hours(0));
    return id;
  }
  const say=(conversationId,direction,engine,hoursAgo)=>store.run('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',`m${++n}`,conversationId,null,direction,'texto',null,engine,'sent',hours(hoursAgo));

  const a=conversation('5511900000001');            // bot starts and finishes (closed)
  say(a,'in','whatsapp',50);say(a,'out','fluxo',50);say(a,'in','whatsapp',49);say(a,'out','fluxo',49);
  const b=conversation('5511900000002');            // bot starts, human finishes (closed)
  say(b,'in','whatsapp',40);say(b,'out','fluxo',40);say(b,'out','equipe',39);
  const c=conversation('5511900000003');            // human answers first and last (closed)
  say(c,'in','whatsapp',30);say(c,'out','equipe',30);
  const d=conversation('5511900000004');            // still open: not finished
  say(d,'in','whatsapp',2);say(d,'out','fluxo',2);
  const e=conversation('5511900000005');            // never answered: not an attendance
  say(e,'in','whatsapp',20);
  const f=conversation('5511900000006');            // two sessions >12h apart count twice
  say(f,'in','whatsapp',100);say(f,'out','fluxo',100);say(f,'in','whatsapp',60);say(f,'out','fluxo',60);
  const g=conversation('5511900000007',true);       // demo is reported separately
  say(g,'in','whatsapp',10);say(g,'out','fluxo',10);
  const old=conversation('5511900000008');          // before the 7-day window
  say(old,'in','whatsapp',24*10);say(old,'out','fluxo',24*10);

  const summary=attendanceSummary(store,{now});
  assert.equal(summary.real.startedBot,5);   // a, b, d and the two sessions of f
  assert.equal(summary.real.startedHuman,1); // c
  assert.equal(summary.real.finishedBot,3);  // a and the two sessions of f
  assert.equal(summary.real.finishedHuman,2);// b and c
  assert.equal(summary.real.open,1);         // d
  assert.equal(summary.demo.startedBot,1);
  assert.equal(summary.real.startedBot+summary.real.startedHuman,summary.real.finishedBot+summary.real.finishedHuman+summary.real.open);
});

test('only KodeX administrators pass the KodeX check when KODEX_ADMIN_EMAILS is set',()=>{
  const before=process.env.KODEX_ADMIN_EMAILS;
  try{
    delete process.env.KODEX_ADMIN_EMAILS;
    assert.equal(isKodex({role:'admin',email:'cliente@oficina.com'}),true,'without the variable every admin is KodeX (development)');
    process.env.KODEX_ADMIN_EMAILS=' Victor@Kodex.com , leewin@kodex.com ';
    assert.equal(isKodex({role:'admin',email:'victor@kodex.com'}),true);
    assert.equal(isKodex({role:'admin',email:'LEEWIN@kodex.com'}),true);
    assert.equal(isKodex({role:'admin',email:'dono@oficina.com'}),false);
    assert.equal(isKodex({role:'manager',email:'victor@kodex.com'}),false);
    assert.equal(isKodex(null),false);
  }finally{if(before===undefined)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=before;}
});

test('billing is configured only by environment variables and never hardcodes a provider',async()=>{
  assert.deepEqual(createBilling({}).status(),{provider:'manual',configured:false});
  await assert.rejects(createBilling({}).createCharge({id:'1'}),/não configurado/);
  await assert.rejects(createBilling({BILLING_PROVIDER:'gateway',BILLING_API_URL:'http://insecure.test',BILLING_API_KEY:'k'},async()=>{throw Error('no network');}).createCharge({id:'1'}),/HTTPS/);

  const calls=[];
  const billing=createBilling({BILLING_PROVIDER:'Gateway',BILLING_API_URL:'https://billing.example.test/charges',BILLING_API_KEY:'secret-key'},async(url,options)=>{
    calls.push({url,options});return Response.json({reference:'ref-1',url:'https://pay.example.test/ref-1'});
  });
  assert.deepEqual(billing.status(),{provider:'gateway',configured:true});
  assert.deepEqual(await billing.createCharge({id:'c1',amount:9900}),{reference:'ref-1',url:'https://pay.example.test/ref-1'});
  assert.equal(calls[0].options.headers.Authorization,'Bearer secret-key');
  assert.equal(JSON.parse(calls[0].options.body).amount,9900);
  await assert.rejects(createBilling({BILLING_PROVIDER:'g',BILLING_API_URL:'https://b.test',BILLING_API_KEY:'k'},async()=>new Response('x',{status:500})).createCharge({id:'1'}),/erro 500/);
});

test('workshops carry segment and plan, are provisioned with their segment, and are blocked without an active plan',async t=>{
  const dir=tmp('motobot-platform-');
  const platform=createPlatform(dir,{noAutoStart:true,env:{}});
  const server=await listen(platform.app);
  t.after(async()=>{await server.close();await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const today=new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});

  const plan=platform.plans.create({name:'Essencial',monthly:9900,setup_fee:0,trial_days:0,modules:['inbox','agenda']});
  const created=platform.provision({name:'Oficina Teste',slug:'oficina-teste',joined_on:today,plan_id:plan.id,trial_ends_on:null});
  assert.equal(created.segment,'oficina');
  assert.equal(created.plan_name,'Essencial');
  assert.equal(created.monthly,9900);
  assert.equal(created.lifecycle,'active');
  const tenant=platform.getRuntime(created.id);
  assert.equal(tenant.store.settings().business.segment,'oficina');
  assert.equal(platform.getRuntime('legacy').store.settings().business.segment,'oficina');

  const open=await fetch(server.base+'/w/oficina-teste/api/health');
  assert.equal(open.status,200);

  platform.update(created.id,{trial_ends_on:'2000-01-01'});
  const expired=await fetch(server.base+'/w/oficina-teste/api/session');
  assert.equal(expired.status,403);
  const body=await expired.json();
  assert.equal(body.blocked,true);
  assert.match(body.error,/período de teste desta oficina terminou/);
  const page=await fetch(server.base+'/w/oficina-teste/');
  assert.equal(page.status,403);
  assert.match(await page.text(),/Acesso bloqueado/);

  platform.update(created.id,{trial_ends_on:null,status:'suspended'});
  const suspended=await fetch(server.base+'/w/oficina-teste/api/session');
  assert.match((await suspended.json()).error,/suspenso/);

  platform.update(created.id,{status:'active'});
  assert.equal((await fetch(server.base+'/w/oficina-teste/api/health')).status,200);
  assert.throws(()=>platform.provision({name:'Outra',slug:'outra',joined_on:today,segment:'salao',plan_id:plan.id}));
  assert.throws(()=>platform.provision({name:'Sem plano',slug:'sem-plano',joined_on:today}),'uma empresa só nasce com plano do catálogo');
  assert.throws(()=>platform.provision({name:'Plano falso',slug:'plano-falso',joined_on:today,plan_id:'texto-livre'}),/Plano não encontrado/);
});

test('the legacy workshop database is migrated additively and keeps its data',t=>{
  const dir=tmp('motobot-migrate-');
  const first=createPlatform(dir,{noAutoStart:true,env:{}});
  const before=first.masterStore.all('SELECT id,name FROM workshops');
  first.masterStore.db.exec('ALTER TABLE workshops RENAME TO workshops_new;CREATE TABLE workshops(id TEXT PRIMARY KEY,name TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,joined_on TEXT NOT NULL,monthly INTEGER NOT NULL,setup_fee INTEGER NOT NULL,modules_json TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL);INSERT INTO workshops SELECT id,name,slug,joined_on,monthly,setup_fee,modules_json,status,created_at FROM workshops_new;DROP TABLE workshops_new;');
  return first.close().then(()=>{
    const second=createPlatform(dir,{noAutoStart:true,env:{}});
    t.after(async()=>{await second.close();fs.rmSync(dir,{recursive:true,force:true});});
    const columns=second.masterStore.all('PRAGMA table_info(workshops)').map(c=>c.name);
    for(const column of ['segment','plan_name','trial_ends_on'])assert.ok(columns.includes(column),column);
    assert.deepEqual(second.masterStore.all('SELECT id,name FROM workshops'),before);
    assert.equal(second.masterStore.one("SELECT segment FROM workshops WHERE id='legacy'").segment,'oficina');
  });
});

test('open signup creates an isolated workshop with a trial, logs the owner in and blocks bots and weak passwords',async t=>{
  const dir=tmp('motobot-signup-'),platform=createPlatform(dir,{noAutoStart:true,env:{SIGNUP_TRIAL_DAYS:'7'}}),server=await listen(platform.app);
  t.after(async()=>{await server.close();await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const send=body=>fetch(server.base+'/cadastro',{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
  const form={company:'Moto Peças São João',name:'João',email:'joao@oficina.test',password:'senha-bem-longa-1'};

  const page=await fetch(server.base+'/cadastro');
  assert.equal(page.status,200);
  const html=await page.text();
  assert.ok(html.includes('(61) 9-8277-5972')&&html.includes('instagram.com/kodexsoftwarehouse'));

  assert.equal((await send({...form,password:'curta'})).status,400);
  assert.equal((await send({...form,website:'http://spam'})).status,400);
  assert.equal(platform.masterStore.all("SELECT id FROM workshops WHERE id<>'legacy'").length,0);

  const ok=await send(form);
  assert.equal(ok.status,303);
  assert.equal(ok.headers.get('location'),'/w/moto-pecas-sao-joao/');
  const cookie=ok.headers.get('set-cookie').split(';')[0];
  const session=await (await fetch(server.base+'/w/moto-pecas-sao-joao/api/session',{headers:{Cookie:cookie}})).json();
  assert.equal(session.user.email,'joao@oficina.test');
  assert.equal(session.user.role,'manager','o dono que se cadastra é gerente: administrador é só a equipe KodeX');
  assert.equal(session.signupUrl,null);

  const w=platform.masterStore.one("SELECT * FROM workshops WHERE slug='moto-pecas-sao-joao'");
  assert.equal(w.plan_name,'Teste gratuito');
  assert.ok(w.trial_ends_on>w.joined_on);
  assert.ok(!JSON.parse(w.modules_json).includes('whatsapp'));

  const again=await send(form);
  assert.equal(again.status,303);
  assert.notEqual(again.headers.get('location'),'/w/moto-pecas-sao-joao/');
  assert.equal(platform.masterStore.all("SELECT id FROM workshops WHERE id<>'legacy'").length,2);
});

test('signup can be disabled and the SMTP mailer is configured only with every setting',async t=>{
  const dir=tmp('motobot-signup-off-'),platform=createPlatform(dir,{noAutoStart:true,env:{SIGNUP_ENABLED:'false'}}),server=await listen(platform.app);
  t.after(async()=>{await server.close();await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const response=await fetch(server.base+'/cadastro',{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({company:'X Oficina',name:'Ana',email:'a@b.co',password:'senha-bem-longa-1'})});
  assert.notEqual(response.status,303);
  assert.equal(platform.masterStore.all("SELECT id FROM workshops WHERE id<>'legacy'").length,0);

  const {createMailer}=await import('../server/mailer.js');
  const calls=[],factory=options=>{calls.push(options);return {sendMail:async m=>{calls.push(m);}};};
  assert.equal(createMailer({SMTP_HOST:'smtp.gmail.com',SMTP_USER:'u@gmail.com',MAIL_FROM:'u@gmail.com'},fetch,factory).configured,false);
  const mailer=createMailer({SMTP_HOST:'smtp.gmail.com',SMTP_USER:'u@gmail.com',SMTP_PASS:'abcd efgh ijkl mnop',MAIL_FROM:'MotoBot <u@gmail.com>'},fetch,factory);
  assert.equal(mailer.configured,true);
  await mailer.send({to:'x@y.co',subject:'Oi',text:'Olá'});
  assert.equal(calls[0].port,465);
  assert.equal(calls[0].secure,true);
  assert.equal(calls[1].to,'x@y.co');
});