import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {createApp} from '../server/app.js';
import {createAuth} from '../server/auth.js';
import {createStore} from '../server/db.js';
import {createCore} from '../server/core.js';
import {createPlatform} from '../server/platform.js';
import {resolveTenantDir} from '../server/lgpd-master.js';
import {TERMS_VERSION} from '../server/privacy.js';
import {enabled,eraseGraceDays,truncateIp,purgePlan,LGPD_AUDIT_CODES,createLgpd,makeScrubber} from '../server/lgpd.js';
import * as LGPD from '../server/lgpd.js';
import * as LGPD_SCHEMAS from '../server/lgpd-schema.js';
import {SIGNUP_TERMS} from '../server/lgpd-texts.js';

// LGPD tools (server/lgpd.js, lgpd-master.js, lgpd-texts.js, lgpd-schema.js): consent log, signup acceptance, export and erasure of a data subject,
// export and erasure of a company and retention. Everything sits behind the single flag LGPD_TOOLS (off by default):
// the tests prove first that with the flag off nothing changes, then each mechanism with the flag on. Only temporary directories and databases are used.
const PASSWORD='senha-bem-longa-123',KODEX='kodex@kodex.test',PHONE_A='5511988887777',PHONE_B='5511977776666';
const PROFILES=[['kodex',KODEX,'admin'],['manager','gerente@oficina.test','manager'],['oldOwner','antigo@oficina.test','admin'],['attendant','atendente@oficina.test','attendant'],['mechanic','mecanico@oficina.test','mechanic'],['stock','estoque@oficina.test','stock']];
const MANAGEMENT=['kodex','manager','oldOwner'],NOT_MANAGEMENT=['attendant','mechanic','stock'];
const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const daysAgo=n=>new Date(Date.now()-n*86400000).toISOString();
const sha=text=>createHash('sha256').update(text).digest('hex');
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});

// Every test file runs in its own process: the KodeX list can be set once here (it makes `kodex@kodex.test` the only KodeX administrator).
process.env.KODEX_ADMIN_EMAILS=KODEX;

class FakeClient extends EventEmitter{
  sent=[];
  async initialize(){this.emit('ready');}
  async sendMessage(chatId,content,options){const message={chatId,content,options};this.sent.push(message);this.emit('sent',message);return {id:{_serialized:'outbound-'+this.sent.length}};}
  async destroy(){}
  async logout(){}
}
const incoming=(id,{body='Olá',phone=PHONE_A}={})=>({id:{_serialized:id},from:phone+'@c.us',body,type:'chat',timestamp:Math.floor(Date.now()/1000),hasMedia:false,getContact:async()=>({id:{server:'c.us',user:phone},number:phone})});

// A workshop app over HTTP with one person of every profile. `flag` switches LGPD_TOOLS through the options (the env of the app), never through the real process env.
async function bootApp(t,{flag=false,calendarRemove,clock,env={},purgeLimits}={}){
  const dir=tmp('motobot-lgpd-'),store=createStore(dir),auth=createAuth(store),client=new FakeClient(),ids={};
  for(const [label,email,role] of PROFILES)ids[label]=auth.createUser({name:'Pessoa '+label,email,password:PASSWORD,role},{allowKodex:email===KODEX}).id;
  const runtime=createApp(store,{env:{...(flag?{LGPD_TOOLS:'1'}:{}),...env},clientFactory:()=>client,publicUrl:'https://motobot.example.test',calendarRemove,lgpdClock:clock,lgpdPurgeLimits:purgeLimits}),server=createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{await runtime.wa.stop();await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const as=async label=>{
    const email=PROFILES.find(p=>p[0]===label)[1],login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password:PASSWORD})});
    assert.equal(login.status,200,label);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    return (url,method='GET',body)=>fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  };
  return {dir,store,runtime,core:runtime.core,base,ids,client,as};
}

const say=async(ctx,id,body,phone=PHONE_A)=>{
  const next=new Promise((resolve,reject)=>{ctx.client.once('sent',resolve);setTimeout(()=>reject(Error('O bot não respondeu a tempo.')),4000).unref();});
  ctx.client.emit('message',incoming(id,{body,phone}));
  return next;
};
// The same conversation (invitation, "1", a greeting and a revocation); the one-time link is the only thing that differs between runs.
async function whatsappScenario(t,flag){
  const ctx=await bootApp(t,{flag});
  ctx.store.saveSettings({autoReply:true,replyScope:'test',testPhone:PHONE_A});
  await ctx.runtime.wa.start();
  const sent=[];
  for(const [id,body] of [['m1','Olá'],['m2','1'],['m3','oi'],['m4','REVOGAR AUTORIZAÇÃO']])sent.push((await say(ctx,id,body)).content.replace(/https?:\/\/\S+/g,'<link>'));
  return {ctx,sent};
}

// Every table of a database, every row: the proof that a text does not exist anywhere.
function sweep(db,needles){
  const hits=[];
  for(const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all())
    for(const row of db.prepare('SELECT * FROM "'+name+'"').all()){
      const text=JSON.stringify(row,(key,value)=>typeof value==='bigint'?String(value):value);
      for(const needle of needles)if(text.includes(needle))hits.push(name+' contém '+needle);
    }
  return hits;
}
const countOf=(store,table)=>store.one('SELECT COUNT(*) n FROM '+table).n;

// ---------------------------------------------------------------------------------------------------------------------
// 0. The flag and the pure helpers
// ---------------------------------------------------------------------------------------------------------------------

test('the flag is one central function: off by default, on only with LGPD_TOOLS=1 (or true)',()=>{
  for(const value of [undefined,'','0','false','no','2','on'])assert.equal(enabled({LGPD_TOOLS:value}),false,String(value));
  for(const value of ['1','true',' 1 ','TRUE'])assert.equal(enabled({LGPD_TOOLS:value}),true,String(value));
  assert.equal(enabled({}),false);
  assert.equal(eraseGraceDays({}),30,'a carência padrão é de 30 dias');
  assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS:''}),30);
  assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS:'0'}),7,'M5: 0 não anula a carência; o mínimo é de 7 dias');
  assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS:'7'}),7);
  assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS:'-3'}),30,'valor inválido volta ao padrão');
  assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS:'abc'}),30);
});

test('IP truncation keeps only the network: IPv4 /24, IPv6 /48, nothing for anything else',()=>{
  assert.equal(truncateIp('203.0.113.77'),'203.0.113.0/24');
  assert.equal(truncateIp('::ffff:203.0.113.77'),'203.0.113.0/24');
  assert.equal(truncateIp('2001:db8:abcd:1234:5678:9abc:def0:1234'),'2001:db8:abcd::/48');
  assert.equal(truncateIp('::1'),'::/48');
  for(const bad of [undefined,null,'',' ','abc','999.1.1.1','1.2.3','<script>'])assert.equal(truncateIp(bad),null,String(bad));
});

test('the placeholder texts are marked as drafts awaiting approval and carry a version',()=>{
  assert.match(SIGNUP_TERMS.status,/RASCUNHO — aguardando aprovação do dono\/advogado/);
  assert.ok(SIGNUP_TERMS.version&&typeof SIGNUP_TERMS.version==='string');
  for(const scope of ['termos_saas','privacidade']){
    assert.match(SIGNUP_TERMS.texts[scope],/RASCUNHO — aguardando aprovação do dono\/advogado/,scope);
    assert.ok(SIGNUP_TERMS.texts[scope].length>20&&SIGNUP_TERMS.texts[scope].length<2000,'o texto é só um marcador, não o texto jurídico');
  }
});

test('the audit codes of the LGPD tools are listed for the future screen and never reuse another code',()=>{
  assert.ok(Array.isArray(LGPD_AUDIT_CODES)&&LGPD_AUDIT_CODES.length>=8);
  for(const code of LGPD_AUDIT_CODES)assert.match(code,/^lgpd_[a-z_]+$/,code);
  assert.equal(new Set(LGPD_AUDIT_CODES).size,LGPD_AUDIT_CODES.length);
  for(const code of ['lgpd_export','lgpd_erase','lgpd_tenant_export','lgpd_tenant_erase_scheduled','lgpd_tenant_erase_cancelled','lgpd_tenant_erased','lgpd_retention_run'])assert.ok(LGPD_AUDIT_CODES.includes(code),code);
});

test('schema: the LGPD tables are additive and idempotent, existing tables keep their exact columns and rows',t=>{
  const dir=tmp('motobot-lgpd-schema-');
  let store=createStore(dir);
  t.after(()=>{try{store.db.close();}catch{}fs.rmSync(dir,{recursive:true,force:true});});
  const columns=table=>store.all('PRAGMA table_info('+table+')').map(c=>c.name).join(',');
  for(const table of ['consents','lgpd_requests','lgpd_gate'])assert.ok(store.one("SELECT name FROM sqlite_master WHERE type='table' AND name=?",table),table);
  assert.equal(columns('customers'),'id,name,phone,notes,is_demo,created_at,origin,imported_at');
  assert.equal(columns('messages'),'id,conversation_id,external_id,direction,body,media_id,engine,status,created_at');
  assert.equal(columns('customer_consents'),'customer_id,status,terms_version,token_hash,token_cipher,expires_at,offered_at,accepted_at,memory_enabled,updated_at');
  assert.equal(columns('audit'),'id,actor,action,entity,created_at');
  store.run("INSERT INTO customers(id,name,phone,created_at) VALUES('c1','Alguém','5511900000001',?)",new Date().toISOString());
  store.run("INSERT INTO consents(id,scope,subject_type,subject_id,text_version,text_sha256,text_copy,channel,granted,created_at) VALUES('k1','atendimento','customer','c1','v','h','t','web',1,?)",new Date().toISOString());
  store.db.close();
  store=createStore(dir);
  assert.equal(countOf(store,'consents'),1,'reabrir não recria nem apaga linhas');
  assert.equal(store.one("SELECT name FROM customers WHERE id='c1'").name,'Alguém');
  assert.equal(columns('customers'),'id,name,phone,notes,is_demo,created_at,origin,imported_at');
  for(const table of ['consents','lgpd_requests','lgpd_gate'])assert.equal(store.one('SELECT COUNT(*) n FROM '+table).n,table==='consents'?1:0,table+' não é escrita pelo esquema');
});

test('consents is append-only: no UPDATE, no DELETE; only an authorized erasure may anonymize the meta field',t=>{
  const dir=tmp('motobot-lgpd-append-'),store=createStore(dir);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const insert=()=>store.run("INSERT INTO consents(id,scope,subject_type,subject_id,text_version,text_sha256,text_copy,channel,granted,created_at,meta) VALUES(?,'atendimento','customer','c1','v1','abc','texto','whatsapp',1,?,'{\"ip\":\"1.2.3.0/24\"}')",randomUUID(),new Date().toISOString());
  insert();
  assert.throws(()=>store.run('UPDATE consents SET granted=0'),/append-only/);
  assert.throws(()=>store.run("UPDATE consents SET meta='{}'"),/append-only/,'sem a autorização do apagamento nem o meta muda');
  assert.throws(()=>store.run('DELETE FROM consents'),/append-only/);
  store.run("INSERT INTO lgpd_gate(token) VALUES('erase')");
  assert.throws(()=>store.run('DELETE FROM consents'),/append-only/,'nem o apagamento autorizado apaga linhas do log');
  for(const column of ['granted=0',"text_copy='outro'","text_sha256='x'","subject_id='c2'","scope='marketing'","created_at='2000-01-01'","channel='web'","text_version='v2'","id='novo'","subject_type='user'"])assert.throws(()=>store.run('UPDATE consents SET '+column),/append-only/,column);
  store.run("UPDATE consents SET meta='{\"anonymized\":true}'");
  assert.equal(store.one('SELECT meta FROM consents').meta,'{"anonymized":true}');
  store.run('DELETE FROM lgpd_gate');
  assert.throws(()=>store.run("UPDATE consents SET meta='{}'"),/append-only/,'com a porta fechada volta a ser imutável');
  assert.equal(countOf(store,'consents'),1);
});

// ---------------------------------------------------------------------------------------------------------------------
// 1. Flag OFF: nothing changes
// ---------------------------------------------------------------------------------------------------------------------

const TENANT_ROUTES=(id='x')=>[['GET','/api/lgpd/consents?customer_id='+id],['GET','/api/lgpd/requests'],['GET','/api/lgpd/customers/'+id+'/export'],['POST','/api/lgpd/customers/'+id+'/erase',{confirm:'APAGAR '+id}]];
const MASTER_ROUTES=(id,slug='x')=>[['GET',`/workshops/${id}/lgpd/export`],['POST',`/workshops/${id}/lgpd/erase`,{confirm:'APAGAR EMPRESA '+slug,requesterEmail:'dono@empresa.test'}],['POST',`/workshops/${id}/lgpd/erase/cancel`,{}],['POST',`/workshops/${id}/lgpd/erase/execute`,{confirm:'APAGAR EMPRESA '+slug}],['GET',`/workshops/${id}/lgpd/requests`],['GET',`/workshops/${id}/lgpd/retention-plan`],['POST',`/workshops/${id}/lgpd/retention-run`,{confirm:'EXPURGAR '+slug}]];

async function bootPlatform(t,{flag=true,env={},graceDays}={}){
  const dir=tmp('motobot-lgpd-platform-'),platform=createPlatform(dir,{noAutoStart:true,lgpdGraceDays:graceDays,publicUrl:'https://motobot.example.test',googleFetcher:async()=>({ok:true,status:200,json:async()=>({})}),env:{...(flag?{LGPD_TOOLS:'1'}:{}),...env}}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port,headers={'Content-Type':'application/json',Origin:base};
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:KODEX,password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:KODEX,password:PASSWORD})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const api=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
  const anonymous=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  return {platform,base,dir,api,anonymous,headers,masterId:platform.masterStore.one('SELECT id FROM users').id};
}
function newCompany(platform,name,{modules=['inbox','agenda']}={}){
  const plan=platform.plans.create({name:'Plano '+name,monthly:100,setup_fee:0,trial_days:0,modules,limits:{users:null,bots:null}});
  return platform.provision({name,slug:name.toLowerCase().replaceAll(' ','-'),joined_on:today(),plan_id:plan.id,trial_ends_on:null});
}
const jsonOf=async(response,status=200)=>{const text=await response.text();assert.equal(response.status,status,text.slice(0,400));return JSON.parse(text);};
const errorOf=async(response,status=400)=>{const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data.error;};

test('flag OFF: no LGPD route of the workshop answers (404), nothing is written and the customer is untouched',async t=>{
  const ctx=await bootApp(t,{flag:false}),customer=ctx.core.createCustomer({name:'Cliente Zero',phone:PHONE_A});
  const auditBefore=countOf(ctx.store,'audit');
  for(const label of ['kodex','manager','oldOwner','attendant','mechanic','stock']){
    const call=await ctx.as(label);
    for(const [method,url,body] of TENANT_ROUTES(customer.id)){
      const res=await call(url,method,body);
      assert.equal(res.status,404,`${label} ${method} ${url}`);
      assert.deepEqual(await res.json(),{error:'Rota não encontrada.'},'a mesma resposta de qualquer rota inexistente');
    }
  }
  const unknown=await fetch(ctx.base+'/api/rota-que-nao-existe'),lgpd=await fetch(ctx.base+'/api/lgpd/requests');
  assert.equal(lgpd.status,unknown.status,'sem login a rota LGPD é indistinguível de uma rota inexistente');
  assert.equal(ctx.store.one('SELECT name FROM customers WHERE id=?',customer.id).name,'Cliente Zero');
  for(const table of ['consents','lgpd_requests','lgpd_gate'])assert.equal(countOf(ctx.store,table),0,table+' continua vazia');
  assert.equal(countOf(ctx.store,'audit'),auditBefore,'nenhum evento de auditoria novo');
});

test('flag OFF: the manager still cannot set master-only keys (also the new retention keys) and the master panel rejects them',async t=>{
  const ctx=await bootApp(t,{flag:false}),manager=await ctx.as('manager');
  for(const body of [{retentionMessagesDays:90},{retentionEnforce:true},{name:'Oficina X',retentionAuditDays:60}]){
    const res=await manager('/api/settings','PATCH',body);
    assert.equal(await errorOf(res,400),'Esta configuração é feita no Painel mestre.');
  }
  assert.equal(ctx.store.settings().retentionMessagesDays,undefined);
});

test('flag OFF: the open signup, the master settings and the master LGPD routes behave exactly as before',async t=>{
  const ctx=await bootPlatform(t,{flag:false}),company=newCompany(ctx.platform,'Oficina Desligada');
  const send=body=>fetch(ctx.base+'/cadastro',{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
  const html=await (await fetch(ctx.base+'/cadastro')).text();
  assert.ok(!html.includes('acceptTerms')&&!html.includes('termsVersion')&&!html.includes('RASCUNHO'),'a página não muda com a flag desligada');
  const ok=await send({company:'Oficina Sem Termos',name:'Dona Sem Termos',email:'dona@semtermos.test',password:'senha-bem-longa-1'});
  assert.equal(ok.status,303,'sem a flag o cadastro não exige aceite');
  const extra=await send({company:'Oficina Com Aceite',name:'Dona Com Aceite',email:'dona@comaceite.test',password:'senha-bem-longa-1',acceptTerms:'true',termsVersion:SIGNUP_TERMS.version});
  assert.equal(extra.status,303);
  for(const table of ['consents','lgpd_requests','lgpd_gate','lgpd_tenant_requests','lgpd_tenant_erasures'])assert.equal(countOf(ctx.platform.masterStore,table),0,table);
  for(const [method,url,body] of MASTER_ROUTES(company.id,company.slug)){
    const res=await ctx.api(url,method,body);
    assert.equal(res.status,404,`${method} ${url}`);
    assert.deepEqual(await res.json(),{error:'Rota não encontrada.'});
  }
  const patch=await ctx.api(`/workshops/${company.id}/settings`,'PATCH',{retentionMessagesDays:90});
  assert.equal(patch.status,400,'a chave nova não existe com a flag desligada');
  assert.equal(ctx.platform.getRuntime(company.id).store.settings().retentionMessagesDays,undefined);
  const settings=await jsonOf(await ctx.api(`/workshops/${company.id}/settings`));
  assert.ok(!Object.keys(settings).some(key=>key.startsWith('retention')),'a leitura também não mostra as chaves novas');
  assert.ok(fs.existsSync(path.join(ctx.dir,'tenants',company.id)),'nenhum diretório foi tocado');
});

test('flag OFF: the WhatsApp consent flow writes no consent log, and the bot says exactly the same thing as with the flag on',async t=>{
  const off=await whatsappScenario(t,false),on=await whatsappScenario(t,true);
  assert.equal(off.sent.length,4);
  assert.deepEqual(off.sent,on.sent,'as respostas do bot são idênticas com a flag ligada ou desligada');
  assert.match(off.sent[0],/1 - ACEITAR/);
  assert.match(off.sent[1],/Autorização registrada/);
  assert.match(off.sent[3],/Sua autorização foi retirada/);
  assert.equal(countOf(off.ctx.store,'consents'),0);
  assert.ok(countOf(on.ctx.store,'consents')>=4);
  const actions=ctx=>ctx.store.all('SELECT action FROM audit ORDER BY rowid').map(r=>r.action);
  assert.deepEqual(actions(off.ctx),actions(on.ctx),'a trilha existente é a mesma');
  const statuses=ctx=>ctx.store.all('SELECT status,terms_version,memory_enabled FROM customer_consents');
  assert.deepEqual(statuses(off.ctx),statuses(on.ctx),'a tabela customer_consents é a mesma');
  assert.equal(countOf(off.ctx.store,'lgpd_requests'),0);
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. M2 — consent log
// ---------------------------------------------------------------------------------------------------------------------

test('consent log (flag on): WhatsApp "1", revocation, "2" and the link are each recorded with version, text hash, text copy, channel and truncated IP',async t=>{
  const ctx=await bootApp(t,{flag:true});
  ctx.store.saveSettings({autoReply:true,replyScope:'all'});
  await ctx.runtime.wa.start();
  const customerOf=phone=>ctx.store.one('SELECT id FROM customers WHERE phone=?',phone).id;
  const rowsOf=customerId=>ctx.store.all('SELECT * FROM consents WHERE subject_type=? AND subject_id=? ORDER BY rowid','customer',customerId);
  // A: "1" in the chat, then revokes.
  await say(ctx,'a1','Olá',PHONE_A);await say(ctx,'a2','1',PHONE_A);await say(ctx,'a3','oi',PHONE_A);await say(ctx,'a4','REVOGAR AUTORIZAÇÃO',PHONE_A);
  const a=rowsOf(customerOf(PHONE_A));
  assert.deepEqual(a.map(r=>[r.scope,r.granted,r.channel]),[['atendimento',1,'whatsapp'],['memoria',1,'whatsapp'],['atendimento',0,'whatsapp'],['memoria',0,'whatsapp']]);
  for(const row of a){
    assert.equal(row.text_version,TERMS_VERSION);
    assert.match(row.text_copy,/Termo de atendimento e uso de memória/);
    assert.match(row.text_copy,/Conhecimento geral da oficina/,'a cópia é o texto completo que o cliente pode ler');
    assert.ok(!/<[a-z]/i.test(row.text_copy)&&!/consent\/[A-Za-z0-9_-]{40}/.test(row.text_copy),'texto puro, sem HTML nem o link de uso único');
    assert.equal(row.text_sha256,sha(row.text_copy),'o hash é o SHA-256 da cópia');
    assert.match(row.created_at,/^\d{4}-\d{2}-\d{2}T/);
    assert.equal(typeof JSON.parse(row.meta),'object');
  }
  // B: "2" declines. M8 (approved by the owner): a refusal creates no customer, so there is no subject to log; only the keyed suppression remains and the log does not grow.
  const loggedBefore=countOf(ctx.store,'consents');
  await say(ctx,'b1','Olá',PHONE_B);await say(ctx,'b2','2',PHONE_B);
  assert.equal(ctx.store.one('SELECT id FROM customers WHERE phone=?',PHONE_B),undefined);
  assert.equal(countOf(ctx.store,'consent_suppressions'),1);
  assert.equal(countOf(ctx.store,'consents'),loggedBefore,'a recusa não cria cliente nem registro no log');
  // C: accepts by the link on the web.
  const phoneC='5511966665555',invitation=await say(ctx,'c1','Olá',phoneC),token=/\/consent\/([A-Za-z0-9_-]{40,})/.exec(invitation.content)[1];
  const accepted=await fetch(`${ctx.base}/consent/${token}/accept`,{method:'POST'});
  assert.equal(accepted.status,200);
  const c=rowsOf(customerOf(phoneC));
  assert.deepEqual(c.map(r=>[r.scope,r.granted,r.channel]),[['atendimento',1,'web'],['memoria',1,'web']]);
  assert.equal(JSON.parse(c[0].meta).ip,'127.0.0.0/24','só o /24 do endereço é guardado');
  assert.ok(!JSON.stringify(c.map(r=>r.meta)).includes('127.0.0.1'));
  assert.equal(JSON.parse(c[0].meta).ua,undefined,'o navegador não é guardado por padrão');
  assert.ok(!JSON.stringify(c).includes(token),'o token do link nunca entra no log');
  // the existing state machine is intact.
  assert.equal(ctx.runtime.privacy.accepted(customerOf(phoneC)),true);
  assert.equal(ctx.store.one('SELECT id FROM customers WHERE phone=?',PHONE_B),undefined,'quem recusou segue sem cadastro');
});

test('GET /api/lgpd/consents?customer_id= answers managers and KodeX only, and only about the customer asked',async t=>{
  const ctx=await bootApp(t,{flag:true}),x=ctx.core.createCustomer({name:'Cliente X',phone:PHONE_A}),y=ctx.core.createCustomer({name:'Cliente Y',phone:PHONE_B});
  const log=ctx.runtime.lgpd.consents;
  log.record({scope:'atendimento',subjectType:'customer',subjectId:x.id,textVersion:'v1',text:'Texto de X',channel:'painel',granted:true});
  log.record({scope:'marketing',subjectType:'customer',subjectId:x.id,textVersion:'v1',text:'Promoções de X',channel:'whatsapp',granted:true});
  log.record({scope:'marketing',subjectType:'customer',subjectId:x.id,textVersion:'v1',text:'Promoções de X',channel:'whatsapp',granted:false});
  log.record({scope:'atendimento',subjectType:'customer',subjectId:y.id,textVersion:'v1',text:'Texto de Y',channel:'web',granted:true});
  for(const label of MANAGEMENT){
    const call=await ctx.as(label),body=await jsonOf(await call('/api/lgpd/consents?customer_id='+x.id));
    assert.equal(body.customer_id,x.id,label);
    assert.deepEqual(body.consents.map(c=>[c.scope,c.granted,c.channel]),[['atendimento',true,'painel'],['marketing',true,'whatsapp'],['marketing',false,'whatsapp']]);
    assert.deepEqual(body.current,{atendimento:true,marketing:false},'o estado atual é a última decisão de cada finalidade');
    assert.ok(body.consents.every(c=>c.subject_id===x.id&&typeof c.text_sha256==='string'&&c.text_sha256.length===64&&c.text_copy===undefined),'sem a cópia do texto por padrão');
    assert.ok(!JSON.stringify(body).includes(y.id)&&!JSON.stringify(body).includes('Texto de Y'));
    const withText=await jsonOf(await call(`/api/lgpd/consents?customer_id=${x.id}&include_text=1`));
    assert.equal(withText.consents[0].text_copy,'Texto de X');
    assert.equal(await errorOf(await call('/api/lgpd/consents'),400),'Informe o cliente (customer_id).');
    assert.equal((await jsonOf(await call('/api/lgpd/consents?customer_id=nao-existe'))).consents.length,0);
  }
  for(const label of NOT_MANAGEMENT){
    const res=await (await ctx.as(label))('/api/lgpd/consents?customer_id='+x.id);
    assert.equal(res.status,403,label);
    assert.deepEqual(await res.json(),{error:'Seu perfil não pode realizar esta ação.'});
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. M1 — acceptance of the terms at /cadastro
// ---------------------------------------------------------------------------------------------------------------------

test('signup (flag on): the terms are required with the current version, and the acceptance is recorded without personal data',async t=>{
  const ctx=await bootPlatform(t,{flag:true,env:{SIGNUP_LIMIT_PER_HOUR:'100',SIGNUP_GLOBAL_LIMIT_PER_HOUR:'100'}}),master=ctx.platform.masterStore;
  const send=body=>fetch(ctx.base+'/cadastro',{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
  const form={company:'Oficina Termos',name:'Dona Termos',email:'dona@termos.test',password:'senha-bem-longa-1'};
  const workshops=()=>master.all("SELECT id FROM workshops WHERE id<>'legacy'").length;
  const html=await (await fetch(ctx.base+'/cadastro')).text();
  assert.ok(html.includes('name="acceptTerms"')&&html.includes('name="termsVersion" value="'+SIGNUP_TERMS.version+'"'),'a página oferece o aceite e envia a versão');
  assert.match(html,/RASCUNHO — aguardando aprovação do dono\/advogado/);

  for(const extra of [{},{termsVersion:SIGNUP_TERMS.version},{acceptTerms:'false',termsVersion:SIGNUP_TERMS.version},{acceptTerms:'no',termsVersion:SIGNUP_TERMS.version},{acceptTerms:''}]){
    const res=await send({...form,...extra});
    assert.equal(res.status,400,JSON.stringify(extra));
    assert.match(await res.text(),/aceite os Termos de Uso e a Política de Privacidade/);
  }
  const stale=await send({...form,acceptTerms:'true',termsVersion:'versao-antiga'});
  assert.equal(stale.status,400);
  assert.match(await stale.text(),/termos foram atualizados/);
  assert.equal((await send({...form,acceptTerms:'true'})).status,400,'sem a versão não vale');
  assert.equal(workshops(),0,'nenhuma empresa foi criada sem aceite válido');
  assert.equal(countOf(master,'consents'),0);

  const ok=await send({...form,acceptTerms:'true',termsVersion:SIGNUP_TERMS.version});
  assert.equal(ok.status,303);
  const w=master.one("SELECT * FROM workshops WHERE id<>'legacy'");
  const rows=master.all('SELECT * FROM consents ORDER BY scope');
  assert.deepEqual(rows.map(r=>[r.scope,r.subject_type,r.subject_id,r.granted,r.channel,r.text_version]),[['privacidade','workshop',w.id,1,'web',SIGNUP_TERMS.version],['termos_saas','workshop',w.id,1,'web',SIGNUP_TERMS.version]]);
  for(const row of rows){
    assert.equal(row.text_copy,SIGNUP_TERMS.texts[row.scope]);
    assert.equal(row.text_sha256,sha(SIGNUP_TERMS.texts[row.scope]));
    assert.equal(JSON.parse(row.meta).ip,'127.0.0.0/24');
  }
  assert.deepEqual(sweep(master.db,['dona@termos.test','Dona Termos']).filter(hit=>hit.startsWith('consents')),[],'e-mail e nome não entram no log');
  // The browser checkbox (value "on") is also an acceptance.
  const second=await send({company:'Outra Oficina',name:'Outra Dona',email:'outra@termos.test',password:'senha-bem-longa-1',acceptTerms:'on',termsVersion:SIGNUP_TERMS.version});
  assert.equal(second.status,303);
  assert.equal(countOf(master,'consents'),4);
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. M3 / M4 — export and erasure of one data subject (a customer of the workshop)
// ---------------------------------------------------------------------------------------------------------------------

// A customer with something in every table that refers to a customer, including text that carries personal data.
function seedWorld(ctx,{name,phone,plate,records=true}){
  const {store,core,runtime,dir}=ctx,stamp=daysAgo(3),first=name.split(' ')[0],last=name.split(' ').at(-1),uid=()=>randomUUID();
  const customer=core.createCustomer({name,phone,notes:`Observação sigilosa de ${first}`});
  const vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',plate,year:'2022',notes:`Moto de ${name}`});
  const conversation=runtime.bot.conversation(customer.id,'whatsapp',phone+'@c.us');
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({draft:{name}}),conversation.id);
  const mediaId=uid(),storage=mediaId+'.jpg';
  fs.writeFileSync(path.join(dir,'media',storage),Buffer.from('conteudo da foto de '+name));
  store.run('INSERT INTO media VALUES(?,?,?,?,?,?,?,?,?)',mediaId,customer.id,conversation.id,null,'image/jpeg','foto-'+first+'.jpg',30,storage,stamp);
  const bodies=[`Mensagem sigilosa de ${name}: minha placa é ${plate}`,`Resposta da Lara para ${first}`];
  runtime.bot.message(conversation.id,'in',bodies[0],{mediaId,externalId:'ext-'+uid()});
  runtime.bot.message(conversation.id,'out',bodies[1]);
  const world={customer,vehicle,conversation,mediaId,storage,bodies,name,first,last,phone,plate,appointments:{},needles:[name,first,last,phone,plate,bodies[0],bodies[1]]};
  if(records){
    const appointment=(day,status,notes)=>{const key=uid();store.run('INSERT INTO appointments(id,code,customer_id,vehicle_id,service_id,resource_id,day,start,end,status,notes,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,0,?)',key,'AG-'+key.slice(0,8),customer.id,vehicle.id,'oil','mechanics',day,480,540,status,notes,stamp);store.run('INSERT INTO calendar_links VALUES(?,?,?,?,?)',key,'evt-'+key.slice(0,8),'fp','',stamp);return key;};
    world.appointments.future=appointment('2099-01-05','confirmed',`${name} prefere de manhã`);
    world.appointments.past=appointment('2025-01-05','completed',`Cliente ${first} ${last} da moto ${plate} voltou`);
    const quote=uid(),order=uid();
    store.run('INSERT INTO quotes(id,code,customer_id,vehicle_id,description,lines_json,total,status,version,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,1,0,?)',quote,'ORC-'+quote.slice(0,8),customer.id,vehicle.id,`Revisão da moto ${plate} de ${name}`,JSON.stringify([{kind:'service',description:`Revisão completa da moto de ${name}`,quantity:1,unitPrice:45000}]),45000,'approved',stamp);
    store.run('INSERT INTO orders(id,code,quote_id,customer_id,vehicle_id,status,mechanic,notes,total,paid,payment_method,paid_at,is_demo,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)',order,'OS-'+order.slice(0,8),quote,customer.id,vehicle.id,'delivered','Mecânico Fixo',`Entregue a ${name}`,45000,1,'pix',stamp,stamp,stamp);
    world.quote=quote;world.order=order;
    world.flow=uid();
    store.run('INSERT INTO service_flows(id,conversation_id,customer_id,vehicle_id,service_id,status,review_notes,service_name,service_price,appointment_id,occurrence,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',world.flow,conversation.id,customer.id,vehicle.id,'oil','awaiting_arrival',`Conferido para ${name}`,'Troca de óleo',8000,world.appointments.future,`Ocorrência de ${first}`,stamp,stamp);
    store.run('INSERT INTO flow_notifications(id,flow_id,dedupe,body,created_at) VALUES(?,?,?,?,?)',uid(),world.flow,'d-'+uid(),`Olá ${first}, sua moto está em atendimento`,stamp);
  }
  const part=uid();
  store.run('INSERT INTO parts(id,name,sku,compatibility,stock,price,minimum,is_demo) VALUES(?,?,?,?,?,?,?,0)',part,'Peça de teste','sku-'+part,'',10,1000,1);
  store.run('INSERT INTO reservations(id,code,part_id,customer_id,quantity,expires_at,status,is_demo,created_at) VALUES(?,?,?,?,?,?,?,0,?)',uid(),'RES-'+part.slice(0,8),part,customer.id,1,daysAgo(-1),'active',stamp);
  store.run('INSERT INTO oil_changes(id,customer_id,vehicle_id,performed_on,next_due_on,odometer,notes,created_at) VALUES(?,?,?,?,?,?,?,?)',uid(),customer.id,vehicle.id,'2026-06-01','2026-12-01',12000,`Óleo da moto ${plate}`,stamp);
  runtime.growth.preference(customer.id,{marketing:true},'whatsapp');
  store.run("INSERT INTO customer_profiles(customer_id,status,confirmed_at) VALUES(?,'confirmed',?)",customer.id,stamp);
  store.run('INSERT INTO jobs(id,dedupe,kind,customer_id,body,due_at,created_at) VALUES(?,?,?,?,?,?,?)',uid(),'job-'+uid(),'reminder',customer.id,`Lembrete para ${first}`,stamp,stamp);
  const campaign=uid();
  store.run('INSERT INTO campaigns(id,title,body,segment,customer_ids_json,status,created_at) VALUES(?,?,?,?,?,?,?)',campaign,'Promoção','Oferta para clientes','all','[]','draft',stamp);
  store.run('INSERT INTO campaign_recipients(id,campaign_id,customer_id,body,status) VALUES(?,?,?,?,?)',uid(),campaign,customer.id,`Oi ${first}, temos uma oferta`,'pending');
  store.run("INSERT INTO customer_memories(id,customer_id,fingerprint,fact,status,created_at,updated_at) VALUES(?,?,?,?,'approved',?,?)",uid(),customer.id,'fp-'+uid(),`${first} prefere atendimento à tarde`,stamp,stamp);
  store.run('INSERT INTO knowledge_candidates(id,customer_id,fingerprint,fact,created_at) VALUES(?,?,?,?,?)',uid(),customer.id,'fp-'+uid(),`Sugestão geral vinda de ${first}`,stamp);
  store.run("INSERT INTO learning_reviews(id,kind,status,customer_id,fingerprint,trigger_text,reply_text,detail,created_at) VALUES(?,?,'approved',?,?,?,?,?,?)",uid(),'unmatched',customer.id,'fp-'+uid(),bodies[0],bodies[1],`Falha com ${first}`,stamp);
  const link=runtime.privacy.invitation(customer.id);
  runtime.privacy.accept(new URL(link).pathname.split('/').at(-1));
  store.audit('customer:'+customer.id,'registration_confirmed',conversation.id);
  if(records)store.audit(ctx.ids.manager,'appointment_saved',world.appointments.future);
  return world;
}
const ALFA={name:'Joana Quintanilha',phone:PHONE_A,plate:'QWE1R23'},BETA={name:'Rogério Vasconcelos',phone:PHONE_B,plate:'ZXC9V88'};
const CUSTOMER_TABLES=['vehicles','conversations','media','appointments','quotes','orders','reservations','customer_profiles','customer_consents','customer_memories','knowledge_candidates','learning_reviews','jobs','oil_changes','contact_preferences','campaign_recipients','service_flows'];
// Everything the database holds about one customer, as text: used to prove that another customer was not touched.
function snapshot(store,world){
  const id=world.customer.id,out={customer:store.one('SELECT * FROM customers WHERE id=?',id)};
  for(const table of CUSTOMER_TABLES.filter(t=>t!=='service_flows'))out[table]=store.all('SELECT * FROM '+table+' WHERE customer_id=? ORDER BY rowid',id);
  out.service_flows=store.all('SELECT * FROM service_flows WHERE customer_id=? ORDER BY rowid',id);
  out.flow_notifications=store.all('SELECT * FROM flow_notifications WHERE flow_id IN (SELECT id FROM service_flows WHERE customer_id=?) ORDER BY rowid',id);
  out.messages=store.all('SELECT * FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE customer_id=?) ORDER BY rowid',id);
  out.consents=store.all("SELECT * FROM consents WHERE subject_type='customer' AND subject_id=? ORDER BY rowid",id);
  out.calendar=store.all('SELECT * FROM calendar_links WHERE appointment_id IN (SELECT id FROM appointments WHERE customer_id=?) ORDER BY appointment_id',id);
  out.file=fs.existsSync(path.join(store.dir,'media',world.storage));
  return JSON.stringify(out);
}

test('export of one customer (flag on): complete, structured, isolated from other customers, free of secrets and audited',async t=>{
  const ctx=await bootApp(t,{flag:true});
  ctx.store.saveSettings({aiKey:'sk-segredo-que-nao-pode-sair-1234'});
  const a=seedWorld(ctx,ALFA),b=seedWorld(ctx,BETA),auditBefore=countOf(ctx.store,'audit');
  const call=await ctx.as('manager'),res=await call(`/api/lgpd/customers/${a.customer.id}/export`);
  assert.equal(res.status,200);
  assert.match(res.headers.get('content-disposition')||'',/attachment/);
  const text=await res.text(),data=JSON.parse(text);
  assert.equal(data.kind,'lgpd_customer_export');
  assert.equal(data.version,1);
  assert.match(data.exportedAt,/^\d{4}-\d{2}-\d{2}T/);
  assert.equal(typeof data.protocol,'string');
  assert.deepEqual([data.customer.id,data.customer.name,data.customer.phone],[a.customer.id,ALFA.name,PHONE_A]);
  assert.equal(data.customer.notes,`Observação sigilosa de Joana`);
  assert.deepEqual(data.vehicles.map(v=>[v.plate,v.model]),[[ALFA.plate,'Honda CG 160']]);
  assert.equal(data.conversations.length,1);
  assert.deepEqual(data.conversations[0].messages.map(m=>[m.direction,m.body]),[['in',a.bodies[0]],['out',a.bodies[1]]]);
  assert.deepEqual(data.media.map(m=>[m.id,m.mime,m.size]),[[a.mediaId,'image/jpeg',30]]);
  assert.equal(data.appointments.length,2);
  assert.equal(data.quotes.length,1);assert.equal(data.quotes[0].lines[0].unitPrice,45000);
  assert.equal(data.orders.length,1);assert.equal(data.orders[0].paid,1);
  assert.equal(data.reservations.length,1);
  assert.equal(data.serviceFlows.length,1);assert.equal(data.serviceFlows[0].notifications.length,1);
  assert.equal(data.oilChanges.length,1);
  assert.equal(data.contactPreferences.marketing,1);
  assert.equal(data.memory.memories.length,1);assert.equal(data.memory.candidates.length,1);assert.equal(data.memory.reviews.length,1);
  assert.equal(data.consent.status,'accepted');
  assert.ok(data.consentLog.length>=2&&data.consentLog.every(c=>c.subject_id===a.customer.id));
  assert.ok(data.audit.some(e=>e.action==='registration_confirmed'),'a trilha relacionada ao cliente vem junto');
  assert.ok(data.audit.some(e=>e.action==='appointment_saved'),'inclusive eventos que citam os registros dele');
  assert.ok(data.audit.every(e=>!('id' in e)||typeof e.id==='string'));
  // isolation: nothing of the other customer
  for(const needle of [BETA.name,'Rogério',PHONE_B,BETA.plate,b.customer.id,b.bodies[0],b.mediaId,...Object.values(b.appointments)])assert.ok(!text.includes(needle),'vazou: '+needle);
  // secrets
  for(const secret of ['token_hash','token_cipher','password_hash','sk-segredo','master.key','aiKey'])assert.ok(!text.includes(secret),'segredo no pacote: '+secret);
  // audit and request protocol
  const event=ctx.store.one("SELECT * FROM audit WHERE action='lgpd_export'");
  assert.deepEqual([event.actor,event.entity],[ctx.ids.manager,a.customer.id]);
  assert.equal(countOf(ctx.store,'audit'),auditBefore+1);
  const request=ctx.store.one("SELECT * FROM lgpd_requests WHERE type='export'");
  assert.deepEqual([request.id,request.subject,request.requester,request.status],[data.protocol,a.customer.id,ctx.ids.manager,'done']);
  assert.ok(request.done_at);
  assert.ok(!request.details.includes('Joana')&&!request.details.includes(PHONE_A),'a solicitação não guarda dado pessoal');
  // KodeX may export too; an unknown customer is a 404 and nothing is audited for it
  assert.equal((await (await ctx.as('kodex'))(`/api/lgpd/customers/${a.customer.id}/export`)).status,200);
  assert.equal(await errorOf(await call('/api/lgpd/customers/nao-existe/export'),404),'Cliente não encontrado.');
});

test('erase (flag on): the confirmation phrase, the mode and the profile are validated before anything is touched',async t=>{
  const ctx=await bootApp(t,{flag:true}),a=seedWorld(ctx,ALFA),b=seedWorld(ctx,BETA),before=snapshot(ctx.store,a),url=`/api/lgpd/customers/${a.customer.id}/erase`;
  const call=await ctx.as('manager');
  for(const body of [{},{confirm:''},{confirm:'APAGAR'},{confirm:'apagar '+a.customer.id},{confirm:'APAGAR '+b.customer.id},{confirm:'APAGAR '+a.customer.id+' '},{confirm:'APAGAR '+a.customer.id,mode:'destroy'},{confirm:'APAGAR '+a.customer.id,extra:true},{confirm:123}]){
    const res=await call(url,'POST',body);
    assert.equal(res.status,400,JSON.stringify(body));
  }
  assert.equal(await errorOf(await call('/api/lgpd/customers/nao-existe/erase','POST',{confirm:'APAGAR nao-existe'}),404),'Cliente não encontrado.');
  for(const label of NOT_MANAGEMENT)assert.equal((await (await ctx.as(label))(url,'POST',{confirm:'APAGAR '+a.customer.id})).status,403,label);
  assert.equal(snapshot(ctx.store,a),before,'nada mudou');
  assert.equal(countOf(ctx.store,'lgpd_requests'),0);
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM audit WHERE action='lgpd_erase'").n,0);
  assert.ok(snapshot(ctx.store,b).length>0);
});

test('erase anonymize (default): the customer becomes unrecoverable in every table and on disk, records are kept, others are untouched, Google events are removed',async t=>{
  const removed=[],ctx=await bootApp(t,{flag:true,calendarRemove:async ids=>{removed.push([...ids].sort());return {removed:ids,failed:[]};}});
  const a=seedWorld(ctx,ALFA),b=seedWorld(ctx,BETA),beforeB=snapshot(ctx.store,b),consentsBefore=ctx.store.all("SELECT id,scope,text_sha256 FROM consents WHERE subject_id=? ORDER BY rowid",a.customer.id);
  assert.ok(consentsBefore.length>=2);
  assert.ok(sweep(ctx.store.db,ALFA.name.split(' ')).length>0,'a varredura enxerga os dados antes do apagamento');
  const quoteBefore=ctx.store.one('SELECT total,status FROM quotes WHERE id=?',a.quote),orderBefore=ctx.store.one('SELECT total,paid,payment_method,status FROM orders WHERE id=?',a.order);
  const call=await ctx.as('manager'),res=await call(`/api/lgpd/customers/${a.customer.id}/erase`,'POST',{confirm:'APAGAR '+a.customer.id});
  const out=await jsonOf(res);
  assert.deepEqual([out.status,out.mode,out.alreadyErased,out.cancelledAppointments],['done','anonymize',false,1]);
  assert.equal(typeof out.protocol,'string');
  assert.deepEqual(out.google,{removed:2,pending:0});
  assert.deepEqual(out.files,{removed:1,missing:0,rejected:0,failed:0});
  assert.deepEqual(removed,[[a.appointments.future,a.appointments.past].sort()],'os eventos do Google dos dois agendamentos foram pedidos');
  const short=a.customer.id.slice(0,8),row=ctx.store.one('SELECT * FROM customers WHERE id=?',a.customer.id);
  assert.equal(row.name,`Cliente removido #${short}`);
  assert.ok(row.phone.startsWith('removido:')&&!row.phone.includes(PHONE_A));
  assert.equal(row.notes,'');
  const vehicle=ctx.store.one('SELECT * FROM vehicles WHERE id=?',a.vehicle.id);
  assert.deepEqual([vehicle.plate,vehicle.model,vehicle.year],['','Honda CG 160','2022'],'a placa sai, o modelo fica');
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM messages WHERE conversation_id=?',a.conversation.id).n,0);
  const conversation=ctx.store.one('SELECT * FROM conversations WHERE id=?',a.conversation.id);
  assert.deepEqual([conversation.external_id,conversation.state_json],[null,'{}'],'a conversa fica vazia: sem o número do WhatsApp e sem o rascunho');
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM media WHERE customer_id=?',a.customer.id).n,0);
  assert.ok(!fs.existsSync(path.join(ctx.dir,'media',a.storage)),'o arquivo de mídia foi apagado do disco');
  for(const table of ['customer_profiles','customer_consents','customer_memories','knowledge_candidates','learning_reviews','jobs','contact_preferences','campaign_recipients'])assert.equal(ctx.store.one('SELECT COUNT(*) n FROM '+table+' WHERE customer_id=?',a.customer.id).n,0,table);
  // records that must survive, with the personal data replaced
  assert.equal(ctx.store.one('SELECT status FROM appointments WHERE id=?',a.appointments.future).status,'cancelled','o agendamento futuro confirmado foi cancelado');
  assert.equal(ctx.store.one('SELECT status FROM appointments WHERE id=?',a.appointments.past).status,'completed','o concluído é mantido');
  assert.match(ctx.store.one('SELECT notes FROM appointments WHERE id=?',a.appointments.past).notes,/da moto .* voltou/,'o texto útil fica, o dado pessoal sai');
  assert.deepEqual(ctx.store.one('SELECT total,status FROM quotes WHERE id=?',a.quote),quoteBefore);
  assert.deepEqual(ctx.store.one('SELECT total,paid,payment_method,status FROM orders WHERE id=?',a.order),orderBefore,'o financeiro é preservado');
  assert.equal(ctx.store.one('SELECT status FROM service_flows WHERE id=?',a.flow).status,'closed');
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM reservations WHERE customer_id=?',a.customer.id).n,1);
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM oil_changes WHERE customer_id=?',a.customer.id).n,1);
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM calendar_links WHERE appointment_id IN (?,?)',a.appointments.future,a.appointments.past).n,0,'os vínculos do Google do titular foram removidos');
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM calendar_links WHERE appointment_id IN (SELECT id FROM appointments WHERE customer_id=?)',b.customer.id).n,2,'os do outro cliente continuam');
  // the consent log is kept (hash and ids), with the meta anonymized
  assert.deepEqual(ctx.store.all("SELECT id,scope,text_sha256 FROM consents WHERE subject_id=? ORDER BY rowid",a.customer.id),consentsBefore);
  assert.ok(ctx.store.all('SELECT meta FROM consents WHERE subject_id=?',a.customer.id).every(r=>r.meta==='{"anonymized":true}'));
  // unrecoverable: no table holds any of the personal data
  assert.deepEqual(sweep(ctx.store.db,a.needles),[],'nenhuma tabela do tenant guarda o dado do titular');
  ctx.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  for(const file of ['motobot.sqlite','motobot.sqlite-wal']){
    const target=path.join(ctx.dir,file);
    if(!fs.existsSync(target))continue;
    const bytes=fs.readFileSync(target);
    for(const needle of [ALFA.name,'Quintanilha',PHONE_A,ALFA.plate,a.bodies[0],a.bodies[1]])assert.ok(!bytes.includes(Buffer.from(needle)),`${file} ainda contém ${needle} (páginas apagadas)`);
  }
  // the other customer is intact, file included
  assert.equal(snapshot(ctx.store,b),beforeB);
  // request, audit
  const request=ctx.store.one("SELECT * FROM lgpd_requests WHERE type='erase'");
  assert.deepEqual([request.id,request.subject,request.requester,request.status],[out.protocol,a.customer.id,ctx.ids.manager,'done']);
  assert.ok(request.done_at);
  for(const needle of a.needles)assert.ok(!request.details.includes(needle),'a solicitação guarda dado pessoal: '+needle);
  const event=ctx.store.one("SELECT * FROM audit WHERE action='lgpd_erase'");
  assert.deepEqual([event.actor,event.entity],[ctx.ids.manager,a.customer.id]);
  // the customer can no longer be exported with personal data
  const exported=await (await call(`/api/lgpd/customers/${a.customer.id}/export`)).text();
  for(const needle of a.needles)assert.ok(!exported.includes(needle),'exportação após o apagamento: '+needle);
});

test('erase is idempotent: asking again changes nothing, creates no second request and calls Google no more',async t=>{
  const calls=[],ctx=await bootApp(t,{flag:true,calendarRemove:async ids=>{calls.push(ids);return {removed:ids,failed:[]};}}),a=seedWorld(ctx,ALFA),call=await ctx.as('manager');
  const body={confirm:'APAGAR '+a.customer.id},url=`/api/lgpd/customers/${a.customer.id}/erase`;
  const first=await jsonOf(await call(url,'POST',body)),afterFirst=snapshot(ctx.store,a);
  const second=await jsonOf(await call(url,'POST',body));
  assert.deepEqual([second.status,second.alreadyErased,second.protocol],['done',true,first.protocol]);
  assert.equal(snapshot(ctx.store,a),afterFirst);
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM lgpd_requests WHERE type='erase'").n,1);
  assert.equal(calls.length,1);
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM audit WHERE action='lgpd_erase'").n,1);
});

test('erase does not abort when Google fails: the customer is anonymized, the pending events are recorded and a retry finishes them',async t=>{
  let down=true;const attempts=[];
  const ctx=await bootApp(t,{flag:true,calendarRemove:async ids=>{attempts.push(ids.length);if(down)throw Error('Google fora do ar');return {removed:ids,failed:[]};}});
  const a=seedWorld(ctx,ALFA),call=await ctx.as('manager'),url=`/api/lgpd/customers/${a.customer.id}/erase`,body={confirm:'APAGAR '+a.customer.id};
  const first=await jsonOf(await call(url,'POST',body));
  assert.deepEqual([first.status,first.google],['pending_external',{removed:0,pending:2}]);
  assert.equal(ctx.store.one('SELECT name FROM customers WHERE id=?',a.customer.id).name,`Cliente removido #${a.customer.id.slice(0,8)}`,'a anonimização não foi abortada');
  assert.deepEqual(sweep(ctx.store.db,a.needles),[]);
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM calendar_links WHERE appointment_id IN (?,?)",a.appointments.future,a.appointments.past).n,2,'os vínculos ficam para a nova tentativa');
  const request=ctx.store.one("SELECT * FROM lgpd_requests WHERE type='erase'");
  assert.equal(request.status,'pending_external');
  assert.equal(request.done_at,null);
  assert.deepEqual(JSON.parse(request.details).google_pending.sort(),[a.appointments.future,a.appointments.past].sort(),'só ids, nenhum dado pessoal');
  down=false;
  const retry=await jsonOf(await call(url,'POST',body));
  assert.deepEqual([retry.status,retry.alreadyErased,retry.protocol,retry.google],['done',true,first.protocol,{removed:2,pending:0}]);
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM calendar_links WHERE appointment_id IN (?,?)",a.appointments.future,a.appointments.past).n,0);
  const finished=ctx.store.one("SELECT * FROM lgpd_requests WHERE type='erase'");
  assert.deepEqual([finished.status,JSON.parse(finished.details).google_pending],['done',[]]);
  assert.ok(finished.done_at);
  assert.equal(countOf(ctx.store,'lgpd_requests'),1);
});

test('erase delete mode: only when no appointment, quote or order is linked (409 otherwise); the consent log stays',async t=>{
  const ctx=await bootApp(t,{flag:true}),withRecords=seedWorld(ctx,ALFA),plain=seedWorld(ctx,{...BETA,records:false}),keep=seedWorld(ctx,{name:'Marta Figueiredo',phone:'5511955554444',plate:'MNB4C56',records:false});
  const call=await ctx.as('manager'),keepBefore=snapshot(ctx.store,keep),withBefore=snapshot(ctx.store,withRecords);
  const blocked=await call(`/api/lgpd/customers/${withRecords.customer.id}/erase`,'POST',{confirm:'APAGAR '+withRecords.customer.id,mode:'delete'});
  const message=await errorOf(blocked,409);
  assert.match(message,/agendamento|orçamento|ordem de serviço/);
  assert.match(message,/anonymize/,'a mensagem explica a alternativa');
  assert.equal(snapshot(ctx.store,withRecords),withBefore,'o 409 não muda nada');
  assert.equal(countOf(ctx.store,'lgpd_requests'),0);
  const consentRows=ctx.store.one('SELECT COUNT(*) n FROM consents WHERE subject_id=?',plain.customer.id).n;
  assert.ok(consentRows>=2);
  const out=await jsonOf(await call(`/api/lgpd/customers/${plain.customer.id}/erase`,'POST',{confirm:'APAGAR '+plain.customer.id,mode:'delete'}));
  assert.deepEqual([out.status,out.mode],['done','delete']);
  assert.equal(ctx.store.one('SELECT id FROM customers WHERE id=?',plain.customer.id),undefined,'a linha do cliente foi removida');
  for(const table of CUSTOMER_TABLES.filter(t=>t!=='service_flows'))assert.equal(ctx.store.one('SELECT COUNT(*) n FROM '+table+' WHERE customer_id=?',plain.customer.id).n,0,table);
  assert.deepEqual(sweep(ctx.store.db,plain.needles),[]);
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM consents WHERE subject_id=?',plain.customer.id).n,consentRows,'o log de consentimento é mantido');
  assert.equal(snapshot(ctx.store,keep),keepBefore);
  assert.equal(snapshot(ctx.store,withRecords),withBefore);
  const again=await jsonOf(await call(`/api/lgpd/customers/${plain.customer.id}/erase`,'POST',{confirm:'APAGAR '+plain.customer.id,mode:'delete'}));
  assert.deepEqual([again.status,again.alreadyErased,again.protocol],['done',true,out.protocol],'apagar de novo o que já foi apagado é idempotente, não 404');
});

test('erase never touches a file outside the media folder, even when a media row points there',async t=>{
  const ctx=await bootApp(t,{flag:true}),a=seedWorld(ctx,ALFA),outside=path.join(ctx.dir,'fora-da-midia.txt'),sibling=path.join(ctx.dir,'media','..','master.key');
  fs.writeFileSync(outside,'não apague');
  const keyBefore=fs.readFileSync(path.join(ctx.dir,'master.key'));
  for(const name of ['../fora-da-midia.txt','..\\fora-da-midia.txt','../master.key',path.join(ctx.dir,'fora-da-midia.txt'),'sub/../../fora-da-midia.txt'])
    ctx.store.run('INSERT INTO media VALUES(?,?,?,?,?,?,?,?,?)',randomUUID(),a.customer.id,a.conversation.id,null,'image/jpeg','x.jpg',1,name,daysAgo(1));
  const out=await jsonOf(await (await ctx.as('manager'))(`/api/lgpd/customers/${a.customer.id}/erase`,'POST',{confirm:'APAGAR '+a.customer.id}));
  assert.equal(out.files.rejected,5);
  assert.equal(out.files.removed,1,'o arquivo legítimo foi apagado');
  assert.equal(fs.readFileSync(outside,'utf8'),'não apague');
  assert.ok(fs.existsSync(sibling)&&fs.readFileSync(sibling).equals(keyBefore),'master.key intacta');
  assert.equal(out.status,'done');
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. Profile × route matrix of the new routes (they live in server/lgpd.js and server/lgpd-master.js, outside the matrix of roles.test.js)
// ---------------------------------------------------------------------------------------------------------------------
// roles.test.js reads the /api routes declared in server/app.js and demands a row for each. The LGPD routes are declared in their own modules and
// only answer with the flag on, so the matrix of roles.test.js (flag off) is untouched; this test is the classification of the new routes.

test('profile × route matrix of the workshop LGPD routes: managers and KodeX pass; attendant, mechanic and stock get 403 and nothing changes',async t=>{
  const ctx=await bootApp(t,{flag:true}),callers={};
  for(const [label] of PROFILES)callers[label]=await ctx.as(label);
  let n=0;
  const probes=[
    ['GET /api/lgpd/consents',w=>({url:'/api/lgpd/consents?customer_id='+w.customer.id})],
    ['GET /api/lgpd/requests',()=>({url:'/api/lgpd/requests'})],
    ['GET /api/lgpd/customers/:id/export',w=>({url:`/api/lgpd/customers/${w.customer.id}/export`})],
    ['POST /api/lgpd/customers/:id/erase',w=>({url:`/api/lgpd/customers/${w.customer.id}/erase`,body:{confirm:'APAGAR '+w.customer.id}})]
  ];
  for(const [route,build] of probes){
    for(const [label] of PROFILES){
      const world=seedWorld(ctx,{name:'Pessoa Matriz'+(++n),phone:'55119'+String(50000000+n),plate:'MTX'+n+'A'+String(10+n),records:false}),{url,body}=build(world),[method]=route.split(' ');
      const before=snapshot(ctx.store,world),res=await callers[label](url,method,body),expected=MANAGEMENT.includes(label)?200:403;
      assert.equal(res.status,expected,`${label} ${route}: ${(await res.text()).slice(0,200)}`);
      if(expected===403)assert.equal(snapshot(ctx.store,world),before,`${label} ${route}: o 403 não pode mudar nada`);
    }
  }
  // Unauthenticated callers never reach them.
  for(const [method,url,body] of TENANT_ROUTES('x'))assert.equal((await fetch(ctx.base+url,{method,headers:{'Content-Type':'application/json',Origin:ctx.base},body:body?JSON.stringify(body):undefined})).status,401,url);
});

test('every LGPD route declared in the server code is classified here (a new route without a row breaks this test)',()=>{
  const read=name=>fs.readFileSync(new URL('../server/'+name,import.meta.url),'utf8');
  const tenant=[...read('lgpd.js').matchAll(/\bapp\.(get|post|put|patch|delete)\(\s*'(\/api\/lgpd[^']*)'/g)].map(m=>`${m[1].toUpperCase()} ${m[2]}`).sort();
  assert.deepEqual(tenant,['GET /api/lgpd/consents','GET /api/lgpd/customers/:id/export','GET /api/lgpd/requests','POST /api/lgpd/customers/:id/erase']);
  const master=[...read('lgpd-master.js').matchAll(/\bmaster\.(get|post|put|patch|delete)\(\s*'(\/api\/workshops\/:id\/lgpd[^']*)'/g)].map(m=>`${m[1].toUpperCase()} ${m[2]}`).sort();
  assert.deepEqual(master,['GET /api/workshops/:id/lgpd/export','GET /api/workshops/:id/lgpd/requests','GET /api/workshops/:id/lgpd/retention-plan','POST /api/workshops/:id/lgpd/erase','POST /api/workshops/:id/lgpd/erase/cancel','POST /api/workshops/:id/lgpd/erase/execute','POST /api/workshops/:id/lgpd/retention-run']);
  const app=read('app.js'),roles=fs.readFileSync(new URL('./roles.test.js',import.meta.url),'utf8');
  assert.ok(!/app\.(get|post|put|patch|delete)\(\s*'\/api\/lgpd/.test(app),'app.js só monta o módulo; a matriz de roles.test.js continua valendo para as rotas dele');
  assert.ok(!roles.includes('/api/lgpd'),'a matriz de roles.test.js não foi alterada');
});

// ---------------------------------------------------------------------------------------------------------------------
// 6. M5 — export and erasure of a company (master panel, KodeX only)
// ---------------------------------------------------------------------------------------------------------------------

// A company with data in every place the erasure must reach: customers, files, WhatsApp session, users, bot key, Google link, charge and consent.
function populateCompany(ctx,company,world){
  const runtime=ctx.platform.getRuntime(company.id),store=runtime.store,tenantCtx={store,core:runtime.core,runtime,dir:store.dir,ids:{manager:'gerente-'+company.slug}};
  const seeded=seedWorld(tenantCtx,world);
  store.saveSettings({aiKey:'sk-segredo-'+company.slug+'-1234567890'});
  runtime.auth.createUser({name:'Gerente '+company.slug,email:`gerente@${company.slug}.test`,password:PASSWORD,role:'manager'});
  fs.mkdirSync(path.join(store.dir,'whatsapp','session-oficina','Default'),{recursive:true});
  fs.writeFileSync(path.join(store.dir,'whatsapp','session-oficina','Default','Cookies'),'sessao-whatsapp-'+company.slug);
  const master=ctx.platform.masterStore,[bot]=ctx.platform.bots.list(company.id,ctx.masterId),keyHash=sha('chave-do-bot-'+company.slug);
  master.run("INSERT INTO bot_keys(id,bot_id,workshop_id,prefix,last4,key_hash,status,created_by,created_at) VALUES(?,?,?,'mbk_','wxyz',?,'active',?,?)",randomUUID(),bot.id,company.id,keyHash,ctx.masterId,daysAgo(2));
  master.run('INSERT INTO gcal_connections(workshop_id,account_email,refresh_token_enc,connected_at,connected_by) VALUES(?,?,?,?,?)',company.id,`agenda@${company.slug}.test`,master.encrypt('refresh-segredo-'+company.slug),daysAgo(5),ctx.masterId);
  ctx.platform.charge(company.id,{kind:'extra',description:'Cobrança de teste '+company.slug,amount:5000,due_on:today()});
  master.run("INSERT INTO consents(id,scope,subject_type,subject_id,text_version,text_sha256,text_copy,channel,granted,created_at,meta) VALUES(?,'termos_saas','workshop',?,'v1',?,?,'web',1,?,?)",randomUUID(),company.id,sha('termos'),'termos',daysAgo(9),JSON.stringify({ip:'203.0.113.0/24',user_id:'u1'}));
  return {runtime,store,seeded,keyHash,dir:store.dir};
}
const rowCount=(db,table,where='',...params)=>db.prepare('SELECT COUNT(*) n FROM '+table+(where?' WHERE '+where:'')).get(...params).n;

test('company export (flag on): KodeX only, complete, isolated from other companies and free of secrets, and audited on both trails',async t=>{
  const ctx=await bootPlatform(t,{env:{}}),alfa=newCompany(ctx.platform,'Oficina Alfa'),beta=newCompany(ctx.platform,'Oficina Beta');
  const a=populateCompany(ctx,alfa,ALFA),b=populateCompany(ctx,beta,BETA);
  const res=await ctx.api(`/workshops/${alfa.id}/lgpd/export`);
  assert.equal(res.status,200);
  assert.match(res.headers.get('content-disposition')||'',/attachment/);
  const text=await res.text(),data=JSON.parse(text);
  assert.equal(data.kind,'lgpd_tenant_export');assert.equal(data.version,1);
  assert.deepEqual([data.workshop.id,data.workshop.slug,data.workshop.name],[alfa.id,'oficina-alfa','Oficina Alfa']);
  assert.equal(data.billing.charges.length,1);assert.equal(data.billing.charges[0].amount,5000);
  assert.ok(data.bots.length>=1&&data.bots.every(bot=>!('key_hash' in bot)));
  assert.equal(data.google.connected,true);assert.equal(data.google.account_email,'agenda@oficina-alfa.test');
  assert.equal(data.accountConsents.length,1);
  const tables=data.tenant.tables;
  assert.equal(tables.customers.length,1);assert.equal(tables.customers[0].name,ALFA.name);
  assert.equal(tables.messages.length,2);assert.equal(tables.messages[0].body,a.seeded.bodies[0]);
  for(const table of ['vehicles','conversations','media','appointments','quotes','orders','reservations','customer_memories','oil_changes','service_flows','contact_preferences','audit','consents'])assert.ok(tables[table].length>=1,table);
  assert.ok(!('users' in tables)&&!('sessions' in tables)&&!('password_resets' in tables)&&!('settings' in tables),'usuários, sessões e configuração vêm em seções próprias, sem segredos');
  assert.deepEqual(data.tenant.users.map(u=>[u.email,u.role]),[['gerente@oficina-alfa.test','manager']]);
  assert.ok(data.tenant.users.every(u=>!('password_hash' in u)));
  assert.equal(data.tenant.settings.name,'Oficina Alfa');assert.ok(!('aiKey' in data.tenant.settings));
  const file=data.tenant.media[0];
  assert.deepEqual([file.id,file.size,file.exists,file.sha256],[a.seeded.mediaId,30,true,sha('conteudo da foto de '+ALFA.name)],'o manifesto traz tamanho e SHA-256 do arquivo');
  assert.ok(!text.includes(a.seeded.storage+'/')&&!('content' in file)&&!('base64' in file),'os arquivos não vão dentro do JSON');
  assert.ok(tables.customer_consents.every(c=>!('token_hash' in c)&&!('token_cipher' in c)));
  for(const secret of ['password_hash','sk-segredo','refresh_token','refresh-segredo',a.keyHash,'token_cipher','token_hash','master.key','sessao-whatsapp'])assert.ok(!text.includes(secret),'segredo no pacote: '+secret);
  for(const needle of [BETA.name,PHONE_B,BETA.plate,'beta',b.seeded.customer.id,b.seeded.bodies[0]])assert.ok(!text.toLowerCase().includes(needle.toLowerCase()),'vazou da outra empresa: '+needle);
  const trail=ctx.platform.masterStore.one("SELECT * FROM audit WHERE action='lgpd_tenant_export'"),tenantTrail=a.store.one("SELECT * FROM audit WHERE action='lgpd_tenant_export'");
  assert.deepEqual([trail.actor,trail.entity],[ctx.masterId,alfa.id]);
  assert.equal(tenantTrail.actor,ctx.masterId);
  assert.equal(b.store.one("SELECT COUNT(*) n FROM audit WHERE action='lgpd_tenant_export'").n,0);
  assert.equal((await ctx.anonymous(`/workshops/${alfa.id}/lgpd/export`)).status,401);
  assert.equal(await errorOf(await ctx.api('/workshops/nao-existe/lgpd/export'),404),'Oficina não encontrada.');
});

test('company erasure (flag on): grace period, cancellation, explicit execution after the grace, minimal immutable record, other companies untouched',async t=>{
  const ctx=await bootPlatform(t,{env:{LGPD_ERASE_GRACE_DAYS:'30'},...{}}),alfa=newCompany(ctx.platform,'Oficina Alfa'),beta=newCompany(ctx.platform,'Oficina Beta'),master=ctx.platform.masterStore;
  const a=populateCompany(ctx,alfa,ALFA),b=populateCompany(ctx,beta,BETA),stopped=[];
  a.runtime.wa.stop=async(...args)=>{stopped.push(args);};
  const url=`/workshops/${alfa.id}/lgpd/erase`,confirm='APAGAR EMPRESA oficina-alfa',email='dono@alfa.test';
  // validation
  for(const body of [{},{confirm},{requesterEmail:email},{confirm:'APAGAR EMPRESA oficina-beta',requesterEmail:email},{confirm:'apagar empresa oficina-alfa',requesterEmail:email},{confirm,requesterEmail:'não é e-mail'},{confirm,requesterEmail:'a@b.test,c@d.test'},{confirm,requesterEmail:email,extra:1}])
    assert.equal((await ctx.api(url,'POST',body)).status,400,JSON.stringify(body));
  assert.equal(countOf(master,'lgpd_tenant_requests'),0);
  assert.match(await errorOf(await ctx.api('/workshops/legacy/lgpd/erase','POST',{confirm:'APAGAR EMPRESA principal',requesterEmail:email}),400),/empresa principal/i);
  assert.equal((await ctx.anonymous(url,'POST',{confirm,requesterEmail:email})).status,401);
  // schedule: 30 days by default
  const scheduled=await jsonOf(await ctx.api(url,'POST',{confirm,requesterEmail:email}));
  assert.deepEqual([scheduled.status,scheduled.graceDays],['scheduled',30]);
  assert.ok(Math.abs(Date.parse(scheduled.erase_after)-(Date.now()+30*86400000))<120000,'erase_after = agora + 30 dias');
  const request=master.one('SELECT * FROM lgpd_tenant_requests WHERE id=?',scheduled.id);
  assert.deepEqual([request.workshop_id,request.slug,request.requested_by,request.requester_email,request.status],[alfa.id,'oficina-alfa',ctx.masterId,email,'scheduled']);
  assert.equal((await ctx.api(url,'POST',{confirm,requesterEmail:email})).status,409,'já existe uma solicitação agendada');
  assert.deepEqual((await jsonOf(await ctx.api(`/workshops/${alfa.id}/lgpd/requests`))).requests.map(r=>[r.id,r.status,r.requester_email]),[[scheduled.id,'scheduled',email]]);
  // not before the grace: neither the explicit action nor the scheduler
  const early=await ctx.api(url+'/execute','POST',{confirm});
  assert.match(await errorOf(early,409),/carência/);
  await ctx.platform.tick();
  await ctx.platform.googleIdle();
  const betaBefore=snapshot(b.store,b.seeded);
  assert.ok(fs.existsSync(a.dir)&&master.one('SELECT id FROM workshops WHERE id=?',alfa.id),'nada foi apagado durante a carência');
  // cancel during the grace
  const cancelled=await jsonOf(await ctx.api(url+'/cancel','POST',{}));
  assert.equal(cancelled.status,'cancelled');
  assert.equal(master.one('SELECT status FROM lgpd_tenant_requests WHERE id=?',scheduled.id).status,'cancelled');
  assert.equal((await ctx.api(url+'/cancel','POST',{})).status,409,'não há mais o que cancelar');
  assert.match(await errorOf(await ctx.api(url+'/execute','POST',{confirm}),409),/solicitação/);
  // schedule again; the grace is over (moved back in time in the test database only)
  const second=await jsonOf(await ctx.api(url,'POST',{confirm,requesterEmail:email}));
  assert.notEqual(second.id,scheduled.id);
  master.run('UPDATE lgpd_tenant_requests SET erase_after=? WHERE id=?',daysAgo(1),second.id);
  assert.equal((await ctx.api(url+'/execute','POST',{confirm:'APAGAR EMPRESA oficina-beta'})).status,400,'a frase tem de ser a desta empresa');
  assert.ok(fs.existsSync(a.dir));
  const done=await jsonOf(await ctx.api(url+'/execute','POST',{confirm}));
  assert.equal(done.status,'executed');
  assert.ok(Array.isArray(done.manualPending)&&done.manualPending.some(item=>/backup/i.test(item)),'os backups manuais ficam listados como pendência');
  assert.ok(stopped.length>=1,'o WhatsApp da empresa foi parado');
  // gone
  assert.ok(!fs.existsSync(a.dir),'o diretório do tenant (banco, sessão do WhatsApp, mídia) foi apagado');
  assert.equal(master.one('SELECT id FROM workshops WHERE id=?',alfa.id),undefined);
  for(const table of ['bots','bot_keys','gcal_connections','platform_charges'])assert.equal(rowCount(master.db,table,'workshop_id=?',alfa.id),0,table);
  assert.equal((await fetch(`${ctx.base}/w/oficina-alfa/api/health`)).status,404,'a empresa não responde mais');
  assert.equal((await ctx.api(`/workshops/${alfa.id}/lgpd/export`)).status,404);
  assert.equal(await errorOf(await ctx.api(url+'/execute','POST',{confirm}),404),'Oficina não encontrada.');
  // minimal immutable record, no personal data
  const erasure=master.one('SELECT * FROM lgpd_tenant_erasures');
  assert.deepEqual([erasure.workshop_id,erasure.slug,erasure.requested_by,erasure.executed_by,erasure.request_id],[alfa.id,'oficina-alfa',ctx.masterId,ctx.masterId,second.id]);
  assert.equal(erasure.requester_email_sha256,sha(email));
  assert.match(erasure.inventory_sha256,/^[0-9a-f]{64}$/);
  const categories=JSON.parse(erasure.categories_json);
  assert.deepEqual([categories.customers,categories.messages,categories.media_files],[1,2,1]);
  assert.deepEqual(JSON.parse(erasure.fiscal_json).charges.map(c=>c.amount),[5000],'o que a lei fiscal pode exigir fica resumido, sem descrição');
  assert.ok(erasure.requested_at&&erasure.erase_after&&erasure.executed_at);
  const kept=JSON.stringify(master.all('SELECT * FROM lgpd_tenant_erasures'));
  for(const needle of [email,'gerente@oficina-alfa.test',ALFA.name,PHONE_A,ALFA.plate,'Cobrança de teste','sk-segredo'])assert.ok(!kept.includes(needle),'o registro guarda dado pessoal: '+needle);
  assert.throws(()=>master.run("UPDATE lgpd_tenant_erasures SET slug='x'"),/imutável/);
  assert.throws(()=>master.run('DELETE FROM lgpd_tenant_erasures'),/imutável/);
  const closed=master.one('SELECT * FROM lgpd_tenant_requests WHERE id=?',second.id);
  assert.deepEqual([closed.status,closed.requester_email,closed.executed_by],['executed',null,ctx.masterId],'o e-mail do solicitante deixa de ser guardado');
  assert.deepEqual(master.all("SELECT meta FROM consents WHERE subject_id=?",alfa.id).map(r=>r.meta),['{"anonymized":true}'],'a prova do aceite fica, sem IP');
  const event=master.one("SELECT * FROM audit WHERE action='lgpd_tenant_erased'");
  assert.deepEqual([event.actor,event.entity],[ctx.masterId,alfa.id]);
  // the other company is untouched and still served
  await ctx.platform.googleIdle();
  assert.deepEqual(JSON.parse(snapshot(b.store,b.seeded)),JSON.parse(betaBefore));
  assert.ok(master.one('SELECT id FROM workshops WHERE id=?',beta.id)&&fs.existsSync(path.join(b.dir,'whatsapp','session-oficina','Default','Cookies')));
  assert.equal(rowCount(master.db,'gcal_connections','workshop_id=?',beta.id),1);
  assert.equal((await fetch(`${ctx.base}/w/oficina-beta/api/health`)).status,200);
});

test('company erasure by the scheduler: it runs only after the grace, on the tick',async t=>{
  const ctx=await bootPlatform(t,{graceDays:0}),alfa=newCompany(ctx.platform,'Oficina Alfa'),beta=newCompany(ctx.platform,'Oficina Beta'),master=ctx.platform.masterStore;
  const a=populateCompany(ctx,alfa,ALFA),b=populateCompany(ctx,beta,BETA);
  const scheduled=await jsonOf(await ctx.api(`/workshops/${alfa.id}/lgpd/erase`,'POST',{confirm:'APAGAR EMPRESA oficina-alfa',requesterEmail:'dono@alfa.test'}));
  assert.equal(scheduled.graceDays,0,'LGPD_ERASE_GRACE_DAYS=0 vale em testes');
  await ctx.platform.tick();
  assert.ok(!fs.existsSync(a.dir),'vencida a carência, o tick executa');
  assert.equal(master.one('SELECT id FROM workshops WHERE id=?',alfa.id),undefined);
  assert.equal(master.one('SELECT status FROM lgpd_tenant_requests WHERE id=?',scheduled.id).status,'executed');
  assert.equal(countOf(master,'lgpd_tenant_erasures'),1);
  assert.ok(fs.existsSync(b.dir)&&master.one('SELECT id FROM workshops WHERE id=?',beta.id));
  await ctx.platform.tick();
  assert.equal(countOf(master,'lgpd_tenant_erasures'),1,'o tick não repete');
});

test('company erasure never operates outside the tenant directory: path traversal, absolute paths and links are refused',async t=>{
  const ctx=await bootPlatform(t,{graceDays:0}),master=ctx.platform.masterStore,good=newCompany(ctx.platform,'Oficina Boa'),g=populateCompany(ctx,good,BETA);
  const outside=tmp('motobot-lgpd-outside-'),marker=path.join(ctx.dir,'platform','marcador.txt'),tenantsRoot=path.join(ctx.dir,'tenants');
  t.after(()=>fs.rmSync(outside,{recursive:true,force:true}));
  fs.writeFileSync(path.join(outside,'dado.txt'),'não apague');fs.writeFileSync(marker,'não apague');
  const evil=['../platform','..','.','a/b','..\\platform',ctx.dir,path.join(ctx.dir,'platform'),'x'.repeat(200),'con'+String.fromCharCode(0)+'x'];
  const insert=key=>master.run("INSERT INTO workshops(id,name,slug,joined_on,monthly,setup_fee,modules_json,status,created_at,plan_exempt) VALUES(?,?,?,?,0,0,'[]','canceled',?,1)",key,'Evil','evil-'+randomUUID().slice(0,8),today(),new Date().toISOString());
  for(const key of evil){
    try{insert(key);}catch{continue;}
    const slug=master.one('SELECT slug FROM workshops WHERE id=?',key).slug;
    const res=await ctx.api('/workshops/'+encodeURIComponent(key)+'/lgpd/erase','POST',{confirm:'APAGAR EMPRESA '+slug,requesterEmail:'x@y.test'});
    assert.ok([400,404].includes(res.status),`${JSON.stringify(key)} → ${res.status}`);
    // defense in depth: even a request row planted in the database is refused by the executor
    master.run("INSERT INTO lgpd_tenant_requests(id,workshop_id,slug,requested_by,requester_email,status,erase_after,created_at) VALUES(?,?,?,?,?,'scheduled',?,?)",'plant-'+randomUUID(),key,slug,ctx.masterId,'x@y.test',daysAgo(1),daysAgo(2));
  }
  // a tenant folder that is a link to somewhere else
  const linked=randomUUID(),link=path.join(tenantsRoot,linked);let linkMade=false;
  try{fs.symlinkSync(outside,link,process.platform==='win32'?'junction':'dir');linkMade=true;}catch{}
  if(linkMade){insert(linked);const slug=master.one('SELECT slug FROM workshops WHERE id=?',linked).slug;master.run("INSERT INTO lgpd_tenant_requests(id,workshop_id,slug,requested_by,requester_email,status,erase_after,created_at) VALUES(?,?,?,?,?,'scheduled',?,?)",'plant-link',linked,slug,ctx.masterId,'x@y.test',daysAgo(1),daysAgo(2));}
  for(let round=0;round<3;round++)await ctx.platform.tick();
  assert.ok(fs.existsSync(marker),'o banco do mestre e o diretório platform estão intactos');
  assert.ok(fs.existsSync(path.join(ctx.dir,'platform','motobot.sqlite'))&&fs.existsSync(tenantsRoot)&&fs.existsSync(ctx.dir));
  assert.equal(fs.readFileSync(path.join(outside,'dado.txt'),'utf8'),'não apague','nada fora do tenant foi apagado');
  assert.ok(fs.existsSync(g.dir)&&master.one('SELECT id FROM workshops WHERE id=?',good.id),'as outras empresas seguem intactas');
  assert.equal(countOf(master,'lgpd_tenant_erasures'),0,'nenhuma exclusão foi registrada como executada');
  const planted=master.all("SELECT status FROM lgpd_tenant_requests WHERE id LIKE 'plant-%'");
  assert.ok(planted.length>=1&&planted.every(r=>r.status==='failed'),'as solicitações recusadas ficam como falhas: '+JSON.stringify(planted));
});

test('workshop LGPD routes are isolated per company: a session of one company reaches nothing of another',async t=>{
  const ctx=await bootPlatform(t),alfa=newCompany(ctx.platform,'Oficina Alfa'),beta=newCompany(ctx.platform,'Oficina Beta');
  const a=populateCompany(ctx,alfa,ALFA),b=populateCompany(ctx,beta,BETA);
  const login=async(company)=>{
    const response=await fetch(`${ctx.base}/w/${company.slug}/api/login`,{method:'POST',headers:{'Content-Type':'application/json',Origin:ctx.base},body:JSON.stringify({email:`gerente@${company.slug}.test`,password:PASSWORD})});
    assert.equal(response.status,200);
    const cookie=response.headers.get('set-cookie').split(';')[0];
    return (company2,url,method='GET',body)=>fetch(`${ctx.base}/w/${company2.slug}${url}`,{method,headers:{'Content-Type':'application/json',Origin:ctx.base,Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
  };
  const asAlfa=await login(alfa),asBeta=await login(beta);
  const own=await jsonOf(await asAlfa(alfa,`/api/lgpd/consents?customer_id=${a.seeded.customer.id}`));
  assert.ok(own.consents.length>=2);
  // the cookie of one company is not a session of the other
  assert.equal((await asAlfa(beta,'/api/lgpd/requests')).status,401);
  assert.equal((await asAlfa(beta,`/api/lgpd/customers/${b.seeded.customer.id}/export`)).status,401);
  assert.equal((await asAlfa(beta,`/api/lgpd/customers/${b.seeded.customer.id}/erase`,'POST',{confirm:'APAGAR '+b.seeded.customer.id})).status,401);
  // and a manager of the other company, even knowing the id, finds nothing
  assert.equal(await errorOf(await asBeta(beta,`/api/lgpd/customers/${a.seeded.customer.id}/export`),404),'Cliente não encontrado.');
  assert.equal(await errorOf(await asBeta(beta,`/api/lgpd/customers/${a.seeded.customer.id}/erase`,'POST',{confirm:'APAGAR '+a.seeded.customer.id}),404),'Cliente não encontrado.');
  assert.equal((await jsonOf(await asBeta(beta,`/api/lgpd/consents?customer_id=${a.seeded.customer.id}`))).consents.length,0);
  assert.equal(a.store.one('SELECT name FROM customers WHERE id=?',a.seeded.customer.id).name,ALFA.name,'nada foi apagado');
  assert.equal(countOf(b.store,'lgpd_requests'),0);
});

test('resolveTenantDir builds a path only for a plain folder named by a safe id directly inside <data>/tenants',t=>{
  const root=tmp('motobot-lgpd-resolve-'),outside=tmp('motobot-lgpd-resolve-out-'),good=randomUUID();
  t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true});});
  fs.mkdirSync(path.join(root,'tenants',good),{recursive:true});
  assert.deepEqual(resolveTenantDir(root,good),{dir:path.join(path.resolve(root),'tenants',good),exists:true});
  assert.equal(resolveTenantDir(root,randomUUID()).exists,false,'uma empresa sem pasta não cria nada');
  assert.ok(!fs.existsSync(path.join(root,'tenants',randomUUID())));
  for(const bad of ['legacy','','.','..','../platform','..\\platform','a/b',root,path.join(root,'platform'),'x'.repeat(70),'abc','con\u0000x',' '+good,good+'/','%2e%2e%2fplatform',null,undefined,42,{},[good]])
    assert.throws(()=>resolveTenantDir(root,bad),/inválido/,JSON.stringify(bad));
  const link=randomUUID();
  try{fs.symlinkSync(outside,path.join(root,'tenants',link),process.platform==='win32'?'junction':'dir');}catch{return;}
  assert.throws(()=>resolveTenantDir(root,link),/recusada/,'uma pasta que é um link não é apagada');
  assert.ok(fs.existsSync(outside));
});

// ---------------------------------------------------------------------------------------------------------------------
// 7. M6 — retention with simulation mode
// ---------------------------------------------------------------------------------------------------------------------

const RETENTION={retentionMessagesDays:30,retentionMediaDays:30,retentionInactiveCustomersDays:90,retentionAuditDays:60};
// Customers with a known last activity, all relative to `now`, so the controlled clock decides what is old.
function seedRetention(ctx,now){
  const {store,core,dir}=ctx,ago=days=>new Date(now.getTime()-days*86400000).toISOString(),uid=()=>randomUUID(),world={};
  const customer=(key,name,phone,{created=400,demo=false}={})=>{const c=core.createCustomer({name,phone,is_demo:demo});store.run('UPDATE customers SET created_at=? WHERE id=?',ago(created),c.id);world[key]=c;return c;};
  const conversation=(c,phone,updated)=>{const k=uid();store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,0,?,0,?)',k,c.id,'whatsapp',phone+'@c.us','{}',ago(updated));return k;};
  const message=(conv,days,body,mediaId=null)=>store.run('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',uid(),conv,null,'in',body,mediaId,'whatsapp','received',ago(days));
  const media=(c,conv,days,bytes)=>{const k=uid(),storage=k+'.jpg';fs.writeFileSync(path.join(dir,'media',storage),Buffer.alloc(bytes,1));store.run('INSERT INTO media VALUES(?,?,?,?,?,?,?,?,?)',k,c.id,conv,null,'image/jpeg','f.jpg',bytes,storage,ago(days));return {id:k,storage};};
  const r1=customer('r1','Inativo Sem Registro','5511900000001'),c1=conversation(r1,'5511900000001',300);message(c1,300,'mensagem antiga do R1');world.r1media=media(r1,c1,300,100);
  const r2=customer('r2','Inativo Com Financeiro','5511900000002'),c2=conversation(r2,'5511900000002',300);message(c2,300,'mensagem antiga do R2');
  const v2=core.createVehicle({customer_id:r2.id,model:'Yamaha Fazer',plate:'RTN2B34',year:'2020'}),quote=uid(),order=uid();
  store.run('INSERT INTO quotes(id,code,customer_id,vehicle_id,description,lines_json,total,status,version,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,1,0,?)',quote,'ORC-'+quote.slice(0,8),r2.id,v2.id,'Troca de corrente','[]',30000,'approved',ago(350));
  store.run('INSERT INTO orders(id,code,quote_id,customer_id,vehicle_id,status,mechanic,notes,total,paid,payment_method,paid_at,is_demo,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)',order,'OS-'+order.slice(0,8),quote,r2.id,v2.id,'delivered','','',30000,1,'pix',ago(350),ago(350),ago(350));
  Object.assign(world,{quote,order});
  const r3=customer('r3','Ativo Recente','5511900000003'),c3=conversation(r3,'5511900000003',5);message(c3,100,'mensagem de cem dias do R3');message(c3,5,'mensagem recente do R3');world.r3media=media(r3,c3,2,50);
  const r4=customer('r4','Com Agenda Futura','5511900000004'),v4=core.createVehicle({customer_id:r4.id,model:'Honda Biz',plate:'FUT4R56',year:'2021'}),future=new Date(now.getTime()+30*86400000).toISOString().slice(0,10);
  world.futureAppointment=uid();store.run('INSERT INTO appointments(id,code,customer_id,vehicle_id,service_id,resource_id,day,start,end,status,notes,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,0,?)',world.futureAppointment,'AG-'+uid().slice(0,8),r4.id,v4.id,'oil','mechanics',future,480,540,'confirmed','',ago(350));
  const r5=customer('r5','Demo Antigo','5511900000005',{demo:true}),c5=conversation(r5,'5511900000005',300);message(c5,300,'mensagem antiga de demonstração');
  customer('r6','Cliente removido #abcd1234','5511900000006');
  store.run("UPDATE customers SET name='Cliente removido #abcd1234',phone='removido:abcd1234-0000' WHERE id=?",world.r6.id);
  for(const [actor,action,days] of [['system','whatsapp_receive_failed',100],['u1','lgpd_export',100],['system','evento_recente',1]])store.run('INSERT INTO audit VALUES(?,?,?,?,?)',uid(),actor,action,'x',ago(days));
  return world;
}
const retentionState=store=>({messages:countOf(store,'messages'),media:countOf(store,'media'),customers:countOf(store,'customers'),orders:countOf(store,'orders'),quotes:countOf(store,'quotes'),appointments:countOf(store,'appointments'),audit:countOf(store,'audit'),files:fs.readdirSync(path.join(store.dir,'media')).length});

test('purgePlan with a controlled clock: off by default, safety minimums, dry-run counts, nothing deleted',t=>{
  const dir=tmp('motobot-lgpd-plan-'),store=createStore(dir),core=createCore(store),NOW=new Date();
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  seedRetention({store,core,dir},NOW);
  const before=retentionState(store),empty={messages:0,media:0,mediaBytes:0,inactiveCustomers:{delete:0,anonymize:0},audit:0};
  const off=purgePlan(store,{now:NOW});
  assert.deepEqual([off.dryRun,off.active,off.counts],[true,false,empty],'padrão: tudo desligado');
  assert.deepEqual(off.settings,{messagesDays:null,mediaDays:null,inactiveCustomersDays:null,auditDays:null,enforce:false});
  for(const value of [0,null,10,29,-5,1.5,'90','abc',99999,true]){
    store.saveSettings({retentionMessagesDays:value,retentionMediaDays:value,retentionInactiveCustomersDays:value,retentionAuditDays:value});
    const plan=purgePlan(store,{now:NOW});
    assert.deepEqual([plan.active,plan.counts],[false,empty],'valor fora do permitido é tratado como desligado: '+JSON.stringify(value));
  }
  store.saveSettings(RETENTION);
  const plan=purgePlan(store,{now:NOW});
  assert.equal(plan.dryRun,true);assert.equal(plan.active,true);
  assert.deepEqual(plan.counts,{messages:3,media:1,mediaBytes:100,inactiveCustomers:{delete:1,anonymize:1},audit:1},'mensagens antigas, mídia, clientes inativos (sem e com registros) e auditoria, exceto lgpd_*, demo e já anonimizados');
  assert.deepEqual(plan.cutoffs,{messages:new Date(NOW.getTime()-30*86400000).toISOString(),media:new Date(NOW.getTime()-30*86400000).toISOString(),inactiveCustomers:new Date(NOW.getTime()-90*86400000).toISOString(),audit:new Date(NOW.getTime()-60*86400000).toISOString()});
  assert.deepEqual(retentionState(store),before,'o plano não apaga nada');
  // the same data, a clock two months later: more is old, the plan follows the clock
  const later=purgePlan(store,{now:new Date(NOW.getTime()+60*86400000)});
  assert.ok(later.counts.messages>plan.counts.messages&&later.counts.inactiveCustomers.delete+later.counts.inactiveCustomers.anonymize>=2);
  // a clock in the past: nothing is old yet
  assert.deepEqual(purgePlan(store,{now:new Date(NOW.getTime()-500*86400000)}).counts,empty);
  assert.ok(!JSON.stringify(plan).includes('Inativo'),'o plano traz contagens, nunca nomes');
});

test('retention run (flag on): needs retentionEnforce, never deletes appointments, quotes, orders or payments, and the tick follows the controlled clock',async t=>{
  const NOW=new Date();let clock=NOW;
  const ctx=await bootApp(t,{flag:true,clock:()=>clock}),world=seedRetention(ctx,NOW),retention=ctx.runtime.lgpd.retention;
  ctx.store.saveSettings({...RETENTION,retentionEnforce:false});
  const before=retentionState(ctx.store);
  await assert.rejects(()=>retention.run({actor:'teste'}),/retentionEnforce/);
  await ctx.runtime.tick();
  assert.deepEqual(retentionState(ctx.store),before,'sem retentionEnforce nem o tick nem a execução apagam');
  assert.equal(countOf(ctx.store,'lgpd_requests'),0);
  ctx.store.saveSettings({retentionEnforce:true});
  await ctx.runtime.tick();
  const after=retentionState(ctx.store);
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM messages WHERE body LIKE ?','%R3%').n,1,'só a mensagem recente do R3 ficou');
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM messages WHERE body LIKE ?','%demonstração%').n,1,'demonstração fica fora');
  assert.equal(ctx.store.one('SELECT id FROM customers WHERE id=?',world.r1.id),undefined,'cliente inativo sem registros foi excluído');
  assert.ok(ctx.store.one('SELECT name FROM customers WHERE id=?',world.r2.id).name.startsWith('Cliente removido #'),'cliente inativo com financeiro foi anonimizado');
  assert.equal(ctx.store.one('SELECT total,paid FROM orders WHERE id=?',world.order).paid,1);
  assert.equal(after.orders,before.orders,'ordens/pagamentos preservados');assert.equal(after.quotes,before.quotes);assert.equal(after.appointments,before.appointments);
  assert.equal(ctx.store.one('SELECT status FROM appointments WHERE id=?',world.futureAppointment).status,'confirmed');
  assert.ok(ctx.store.one('SELECT name FROM customers WHERE id=?',world.r3.id).name==='Ativo Recente'&&ctx.store.one('SELECT name FROM customers WHERE id=?',world.r4.id).name==='Com Agenda Futura'&&ctx.store.one('SELECT name FROM customers WHERE id=?',world.r5.id).name==='Demo Antigo');
  assert.ok(!fs.existsSync(path.join(ctx.dir,'media',world.r1media.storage)),'o arquivo de mídia antigo saiu do disco');
  assert.ok(fs.existsSync(path.join(ctx.dir,'media',world.r3media.storage)),'a mídia recente ficou');
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM audit WHERE action='whatsapp_receive_failed'").n,0);
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM audit WHERE action='lgpd_export'").n,1,'a trilha das ações LGPD não é expurgada');
  const run=ctx.store.one("SELECT * FROM lgpd_requests WHERE type='retention'"),details=JSON.parse(run.details);
  assert.deepEqual([run.requester,run.status],['system:retention','done']);
  assert.deepEqual(details.counts,{messages:3,media:1,mediaBytes:100,inactiveCustomers:{delete:1,anonymize:1},audit:1});
  assert.ok(!run.details.includes('Inativo')&&!run.details.includes('5511900000'),'a solicitação não guarda dado pessoal');
  const event=ctx.store.one("SELECT * FROM audit WHERE action='lgpd_retention_run'");
  assert.equal(event.actor,'system:retention');assert.ok(!event.entity.includes('Inativo'));
  // the interval: a second tick on the same instant does not run again; two hours later it does
  const late=uuid=>{const conv=ctx.store.one('SELECT id FROM conversations WHERE customer_id=?',world.r3.id).id;ctx.store.run('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',uuid,conv,null,'in','outra antiga do R3',null,'whatsapp','received',new Date(NOW.getTime()-200*86400000).toISOString());};
  late(randomUUID());await ctx.runtime.tick();
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM messages WHERE body=?','outra antiga do R3').n,1,'o intervalo entre execuções ainda não passou');
  clock=new Date(NOW.getTime()+2*3600*1000);await ctx.runtime.tick();
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM messages WHERE body=?','outra antiga do R3').n,0,'duas horas depois o tick executa de novo');
});

test('retention settings live in the master panel only: validated (off, or at least 30 days), defaults off, the manager is refused',async t=>{
  const ctx=await bootPlatform(t),company=newCompany(ctx.platform,'Oficina Retencao'),url=`/workshops/${company.id}/settings`;
  const read=await jsonOf(await ctx.api(url));
  assert.deepEqual([read.retentionMessagesDays,read.retentionMediaDays,read.retentionInactiveCustomersDays,read.retentionAuditDays,read.retentionEnforce],[null,null,null,null,false],'padrão desligado');
  for(const body of [{retentionMessagesDays:10},{retentionMediaDays:29},{retentionAuditDays:-1},{retentionInactiveCustomersDays:'90'},{retentionMessagesDays:1.5},{retentionMessagesDays:3651},{retentionEnforce:'yes'},{retentionAuditDays:true}])
    assert.equal((await ctx.api(url,'PATCH',body)).status,400,JSON.stringify(body));
  const saved=await jsonOf(await ctx.api(url,'PATCH',{retentionMessagesDays:90,retentionMediaDays:60,retentionInactiveCustomersDays:365,retentionAuditDays:180,retentionEnforce:false}));
  assert.deepEqual([saved.retentionMessagesDays,saved.retentionMediaDays,saved.retentionInactiveCustomersDays,saved.retentionAuditDays,saved.retentionEnforce],[90,60,365,180,false]);
  assert.equal(ctx.platform.getRuntime(company.id).store.settings().retentionMessagesDays,90);
  const off=await jsonOf(await ctx.api(url,'PATCH',{retentionMessagesDays:0,retentionMediaDays:null}));
  assert.deepEqual([off.retentionMessagesDays,off.retentionMediaDays],[0,null],'0 e null desligam');
  const trail=ctx.platform.masterStore.all("SELECT entity FROM audit WHERE action='settings_saved'").map(r=>r.entity);
  assert.ok(trail.some(entity=>entity.includes('retentionMessagesDays')));
  // the workshop's own manager cannot touch any of it
  const runtime=ctx.platform.getRuntime(company.id);
  runtime.auth.createUser({name:'Gerente Retencao',email:'gerente@retencao.test',password:PASSWORD,role:'manager'});
  const login=await fetch(`${ctx.base}/w/${company.slug}/api/login`,{method:'POST',headers:{'Content-Type':'application/json',Origin:ctx.base},body:JSON.stringify({email:'gerente@retencao.test',password:PASSWORD})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  for(const body of [{retentionMessagesDays:30},{retentionEnforce:true},{name:'Outro nome',retentionAuditDays:60}]){
    const res=await fetch(`${ctx.base}/w/${company.slug}/api/settings`,{method:'PATCH',headers:{'Content-Type':'application/json',Origin:ctx.base,Cookie:cookie},body:JSON.stringify(body)});
    assert.equal(await errorOf(res,400),'Esta configuração é feita no Painel mestre.');
  }
  assert.equal(runtime.store.settings().retentionMessagesDays,0,'nada mudou pelo gerente');
});

test('master retention routes: the plan is a dry-run, the real run needs the flag, retentionEnforce and the confirmation, and only touches that company',async t=>{
  const ctx=await bootPlatform(t),alfa=newCompany(ctx.platform,'Oficina Alfa'),beta=newCompany(ctx.platform,'Oficina Beta');
  const old=(company)=>{const rt=ctx.platform.getRuntime(company.id),c=rt.core.createCustomer({name:'Cliente '+company.slug,phone:company===alfa?PHONE_A:PHONE_B}),conv=rt.bot.conversation(c.id,'whatsapp',c.phone+'@c.us');for(let i=0;i<2;i++)rt.store.run('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',randomUUID(),conv.id,null,'in','mensagem antiga '+i,null,'whatsapp','received',daysAgo(300));return rt.store;};
  const a=old(alfa),b=old(beta),url=`/workshops/${alfa.id}/lgpd`,confirm='EXPURGAR oficina-alfa';
  assert.equal((await jsonOf(await ctx.api(url+'/retention-plan'))).counts.messages,0,'sem configuração nada é candidato');
  await jsonOf(await ctx.api(`/workshops/${alfa.id}/settings`,'PATCH',{retentionMessagesDays:30}));
  const plan=await jsonOf(await ctx.api(url+'/retention-plan'));
  assert.deepEqual([plan.dryRun,plan.counts.messages,plan.settings.enforce],[true,2,false]);
  assert.equal(countOf(a,'messages'),2,'o plano não apaga');
  assert.equal((await jsonOf(await ctx.api(`/workshops/${beta.id}/lgpd/retention-plan`))).counts.messages,0,'outra empresa, outra configuração');
  assert.equal((await ctx.anonymous(url+'/retention-plan')).status,401);
  assert.equal((await ctx.api(url+'/retention-run','POST',{})).status,400,'sem confirmação');
  assert.equal((await ctx.api(url+'/retention-run','POST',{confirm:'EXPURGAR oficina-beta'})).status,400,'confirmação de outra empresa');
  assert.match(await errorOf(await ctx.api(url+'/retention-run','POST',{confirm}),409),/retentionEnforce/);
  assert.equal(countOf(a,'messages'),2);
  await jsonOf(await ctx.api(`/workshops/${alfa.id}/settings`,'PATCH',{retentionEnforce:true}));
  const done=await jsonOf(await ctx.api(url+'/retention-run','POST',{confirm}));
  assert.equal(done.counts.messages,2);assert.equal(done.dryRun,false);
  assert.equal(countOf(a,'messages'),0);
  assert.equal(countOf(b,'messages'),2,'a outra empresa não foi tocada');
  const trail=ctx.platform.masterStore.one("SELECT * FROM audit WHERE action='lgpd_retention_run'");
  assert.deepEqual([trail.actor,trail.entity.startsWith(alfa.id)],[ctx.masterId,true]);
  assert.equal(a.one("SELECT COUNT(*) n FROM audit WHERE action='lgpd_retention_run'").n,1,'também na trilha da empresa');
});

// ---------------------------------------------------------------------------------------------------------------------
// 8. Independent security review: M1–M7 and the minor items
// ---------------------------------------------------------------------------------------------------------------------

// The workshop tools without HTTP: a store, a core and the LGPD tools with a controlled clock (and, when asked, controlled purge limits).
function lgpdUnit(t,{clock,calendarRemove,purgeLimits}={}){
  const dir=tmp('motobot-lgpd-unit-'),store=createStore(dir),core=createCore(store),lgpd=createLgpd(store,{env:{LGPD_TOOLS:'1'},clock,calendarRemove,purgeLimits});
  t.after(()=>{try{store.db.close();}catch{}fs.rmSync(dir,{recursive:true,force:true});});
  return {dir,store,core,lgpd,retention:lgpd.retention};
}
const insertMessage=(store,conv,body,at)=>store.run('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',randomUUID(),conv,null,'in',body,null,'whatsapp','received',at);
function messagesOf(store,core,{count,at,phone='5511900001111',name='Cliente Volume'}){
  const customer=core.createCustomer({name,phone}),conv=randomUUID();
  store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,0,?,0,?)',conv,customer.id,'whatsapp',phone+'@c.us','{}',at);
  for(let i=0;i<count;i++)insertMessage(store,conv,'mensagem '+i,at);
  return {customer,conv};
}
const OTHERS=[{name:'Marta Figueiredo',phone:'5511955554444',plate:'MNB4C56'},{name:'Paulo Nogueira',phone:'5511944443333',plate:'PQR5D67'},{name:'Sônia Albuquerque',phone:'5511933332222',plate:'STU6E78'}];

// ----- M1 -----
test('M1: anonymizing a customer with an unpaid or open order, or an approved quote in progress, is a 409 unless force:true, which is audited without personal data',async t=>{
  const ctx=await bootApp(t,{flag:true}),call=await ctx.as('manager'),worlds=OTHERS.map(person=>seedWorld(ctx,person));
  ctx.store.run('UPDATE orders SET paid=0,paid_at=NULL,payment_method=NULL WHERE id=?',worlds[0].order);   // delivered, never paid: a debtor
  ctx.store.run("UPDATE orders SET status='in_progress' WHERE id=?",worlds[1].order);                     // paid, but the service is open
  ctx.store.run('DELETE FROM orders WHERE id=?',worlds[2].order);                                         // approved quote that did not become an order yet
  for(const world of worlds){
    const url=`/api/lgpd/customers/${world.customer.id}/erase`,before=snapshot(ctx.store,world);
    const message=await errorOf(await call(url,'POST',{confirm:'APAGAR '+world.customer.id}),409);
    assert.match(message,/force/);assert.match(message,/ordem|orçamento/);
    assert.equal(snapshot(ctx.store,world),before,'o 409 não muda nada');
    assert.equal(ctx.store.one('SELECT COUNT(*) n FROM lgpd_requests WHERE subject=?',world.customer.id).n,0);
    assert.equal((await call(url,'POST',{confirm:'APAGAR '+world.customer.id,force:'sim'})).status,400,'force é booleano');
    assert.equal(snapshot(ctx.store,world),before);
  }
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM audit WHERE action IN ('lgpd_erase','lgpd_erase_forced')").n,0);
  const [debtor,...rest]=worlds,out=await jsonOf(await call(`/api/lgpd/customers/${debtor.customer.id}/erase`,'POST',{confirm:'APAGAR '+debtor.customer.id,force:true}));
  assert.equal(out.status,'done');
  const request=ctx.store.one("SELECT * FROM lgpd_requests WHERE type='erase' AND subject=?",debtor.customer.id),details=JSON.parse(request.details);
  assert.deepEqual([details.forced,details.forced_by],[true,ctx.ids.manager],'quem forçou fica registrado');
  for(const needle of debtor.needles)assert.ok(!request.details.includes(needle),'a solicitação guarda dado pessoal: '+needle);
  const forced=ctx.store.one("SELECT * FROM audit WHERE action='lgpd_erase_forced'");
  assert.deepEqual([forced.actor,forced.entity],[ctx.ids.manager,debtor.customer.id]);
  assert.ok(LGPD_AUDIT_CODES.includes('lgpd_erase_forced'));
  assert.deepEqual(sweep(ctx.store.db,debtor.needles),[]);
  assert.equal(ctx.store.one('SELECT paid FROM orders WHERE id=?',debtor.order).paid,0,'a dívida continua registrada, só a identidade saiu');
  for(const world of rest)assert.equal((await jsonOf(await call(`/api/lgpd/customers/${world.customer.id}/erase`,'POST',{confirm:'APAGAR '+world.customer.id,force:true}))).status,'done');
  // without open records nothing is forced and nothing says so
  const plain=seedWorld(ctx,{name:'Edson Valadares',phone:'5511922221111',plate:'VWX7F89'});
  await jsonOf(await call(`/api/lgpd/customers/${plain.customer.id}/erase`,'POST',{confirm:'APAGAR '+plain.customer.id}));
  assert.equal(JSON.parse(ctx.store.one("SELECT details FROM lgpd_requests WHERE subject=?",plain.customer.id).details).forced,undefined);
  assert.equal(ctx.store.one("SELECT COUNT(*) n FROM audit WHERE action='lgpd_erase_forced'").n,3);
});

test('M1: retention never processes an inactive customer with an unpaid or open order or an approved quote in progress (skipped_open_records)',async t=>{
  const NOW=new Date(),ctx=await bootApp(t,{flag:true,clock:()=>NOW}),world=seedRetention(ctx,NOW),retention=ctx.runtime.lgpd.retention;
  ctx.store.run('UPDATE orders SET paid=0,paid_at=NULL WHERE id=?',world.order);
  ctx.store.saveSettings({...RETENTION,retentionEnforce:true});
  const plan=purgePlan(ctx.store,{now:NOW});
  assert.equal(plan.skipped_open_records,1);
  assert.deepEqual(plan.counts.inactiveCustomers,{delete:1,anonymize:0},'o devedor não entra no plano');
  const first=await retention.run({actor:'teste'});
  assert.equal(first.skipped_open_records,1);
  assert.deepEqual(first.counts.inactiveCustomers,{delete:1,anonymize:0});
  assert.equal(ctx.store.one('SELECT name FROM customers WHERE id=?',world.r2.id).name,'Inativo Com Financeiro');
  assert.equal(ctx.store.one('SELECT paid FROM orders WHERE id=?',world.order).paid,0);
  assert.equal(JSON.parse(ctx.store.one("SELECT details FROM lgpd_requests WHERE type='retention'").details).skipped_open_records,1,'a execução registra quantos foram pulados');
  // an order still open (service not delivered), even if paid
  ctx.store.run("UPDATE orders SET paid=1,status='in_progress' WHERE id=?",world.order);
  assert.equal((await retention.run({actor:'teste'})).skipped_open_records,1);
  assert.equal(ctx.store.one('SELECT name FROM customers WHERE id=?',world.r2.id).name,'Inativo Com Financeiro');
  // an approved quote that never became an order
  ctx.store.run('DELETE FROM orders WHERE id=?',world.order);
  assert.equal((await retention.run({actor:'teste'})).skipped_open_records,1);
  assert.equal(ctx.store.one('SELECT name FROM customers WHERE id=?',world.r2.id).name,'Inativo Com Financeiro');
  // closed and paid: the usual anonymization
  const closed=ctx.store.one('SELECT id FROM quotes WHERE id=?',world.quote);
  ctx.store.run("UPDATE quotes SET status='rejected' WHERE id=?",closed.id);
  const last=await retention.run({actor:'teste'});
  assert.equal(last.skipped_open_records??0,0);
  assert.ok(ctx.store.one('SELECT name FROM customers WHERE id=?',world.r2.id).name.startsWith('Cliente removido #'));
});

// ----- M2 -----
test('M2: audit retention purges only a short inclusion list of operational events; payment, quote, order, consent, LGPD and settings trails stay',async t=>{
  const NOW=new Date(),{store,retention}=lgpdUnit(t,{clock:()=>NOW}),ago=days=>new Date(NOW.getTime()-days*86400000).toISOString();
  const keep=['payment_recorded','quote_saved','quote_sent','order_delivered','order_ready','privacy_consent_accepted','privacy_consent_declined','privacy_consent_revoked','privacy_consent_link_sent','lgpd_erase','lgpd_erase_forced','lgpd_export','lgpd_tenant_erased','lgpd_retention_run','settings_saved','setup_completed','password_reset','platform_receipt_recorded','platform_charge_created','registration_confirmed','appointment_saved','bot_key_created','workshop_created','customer_memory_cleared','evento_desconhecido','consent_given'];
  const purge=['whatsapp_receive_failed','ai_reply_failed','media_receive_failed','google_sync_failed','scheduler_failed'];
  assert.ok(Array.isArray(LGPD.RETENTION_AUDIT_PURGEABLE)&&LGPD.RETENTION_AUDIT_PURGEABLE.length>0,'a lista de inclusão existe');
  for(const action of purge)assert.ok(LGPD.RETENTION_AUDIT_PURGEABLE.includes(action),action);
  for(const action of [...keep,...LGPD_AUDIT_CODES])assert.ok(!LGPD.RETENTION_AUDIT_PURGEABLE.includes(action),action+' não pode ser expurgado');
  for(const action of LGPD.RETENTION_AUDIT_PURGEABLE)assert.doesNotMatch(action,/^(payment|quote|order|privacy_consent|consent|lgpd|settings|user|login|platform|setup|password|registration|bot_key|workshop)/,action);
  for(const action of [...keep,...purge])store.run('INSERT INTO audit VALUES(?,?,?,?,?)',randomUUID(),'u1',action,'x',ago(100));
  store.run('INSERT INTO audit VALUES(?,?,?,?,?)',randomUUID(),'system','whatsapp_receive_failed','recente',ago(1));
  store.saveSettings({retentionAuditDays:60,retentionEnforce:true});
  assert.equal(retention.plan().counts.audit,purge.length,'o plano conta só a lista de inclusão');
  const result=await retention.run({actor:'teste'});
  assert.equal(result.counts.audit,purge.length);
  for(const action of keep)assert.equal(store.one("SELECT COUNT(*) n FROM audit WHERE action=? AND entity='x'",action).n,1,action+' permanece');
  for(const action of purge)assert.equal(store.one('SELECT COUNT(*) n FROM audit WHERE action=? AND entity=?',action,'x').n,0,action+' antigo foi expurgado');
  assert.equal(store.one("SELECT COUNT(*) n FROM audit WHERE entity='recente'").n,1,'o recente fica');
});

// ----- M3 -----
test('M3: retention refuses to run with a clock behind the newest record seen (more than a day) or outside 2024–2100, and the tick does not purge either',async t=>{
  const NOW=new Date();let clock=NOW;
  const {store,core,retention}=lgpdUnit(t,{clock:()=>clock}),{conv}=messagesOf(store,core,{count:3,at:new Date(NOW.getTime()-200*86400000).toISOString()});
  insertMessage(store,conv,'recente',NOW.toISOString());
  store.saveSettings({retentionMessagesDays:30,retentionEnforce:true});
  const before=countOf(store,'messages');
  for(const [label,at,code] of [['atrasado 3 dias',new Date(NOW.getTime()-3*86400000),'clock_behind'],['antes de 2024',new Date('2023-12-31T00:00:00Z'),'clock_out_of_range'],['depois de 2100',new Date('2101-01-01T00:00:00Z'),'clock_out_of_range'],['inválido',new Date('não é data'),'clock_out_of_range']]){
    clock=at;
    await assert.rejects(()=>retention.run({actor:'teste'}),error=>error.status===409&&error.code===code&&/relógio/i.test(error.message),label);
    assert.equal(countOf(store,'messages'),before,label+': nada foi apagado');
  }
  clock=new Date(NOW.getTime()-3*86400000);
  await retention.tick();
  assert.equal(countOf(store,'messages'),before,'o tick também recusa');
  assert.equal(store.one("SELECT entity FROM audit WHERE action='lgpd_retention_failed'").entity,'clock_behind','e deixa o alerta na trilha');
  clock=new Date(NOW.getTime()-12*3600*1000);
  const result=await retention.run({actor:'teste'});
  assert.equal(result.counts.messages,3,'dentro da tolerância de um dia a execução segue');
});

test('M3: a purge above half of a table, or above the absolute ceiling, is refused with its plan; the manual run needs confirmLargePurge:true and the tick never purges it',async t=>{
  const NOW=new Date(),old=new Date(NOW.getTime()-200*86400000).toISOString();
  const share=lgpdUnit(t,{clock:()=>NOW,purgeLimits:{maxShare:0.5,minRowsForShare:4,absolute:1000}}),{store,core,retention}=share,{conv}=messagesOf(store,core,{count:8,at:old});
  for(let i=0;i<2;i++)insertMessage(store,conv,'recente '+i,NOW.toISOString());
  store.saveSettings({retentionMessagesDays:30,retentionEnforce:true});
  await assert.rejects(()=>retention.run({actor:'teste'}),error=>error.status===409&&error.code==='large_purge'&&error.plan?.messages===8&&/confirmLargePurge/.test(error.message));
  await assert.rejects(()=>retention.run({actor:'teste',confirmLargePurge:'true'}),error=>error.code==='large_purge','só o booleano true confirma');
  assert.equal(countOf(store,'messages'),10);
  await retention.tick();
  assert.equal(countOf(store,'messages'),10,'o tick nunca executa uma limpeza grande');
  assert.equal(store.one("SELECT entity FROM audit WHERE action='lgpd_retention_failed'").entity,'large_purge');
  const done=await retention.run({actor:'teste',confirmLargePurge:true});
  assert.equal(done.counts.messages,8);assert.equal(countOf(store,'messages'),2);
  // the absolute ceiling, even with a share that would pass
  const ceiling=lgpdUnit(t,{clock:()=>NOW,purgeLimits:{maxShare:1,minRowsForShare:4,absolute:5}}),other=messagesOf(ceiling.store,ceiling.core,{count:8,at:old});
  for(let i=0;i<20;i++)insertMessage(ceiling.store,other.conv,'recente '+i,NOW.toISOString());
  ceiling.store.saveSettings({retentionMessagesDays:30,retentionEnforce:true});
  await ceiling.retention.tick();
  assert.equal(countOf(ceiling.store,'messages'),28,'acima do teto absoluto o tick não executa');
  await assert.rejects(()=>ceiling.retention.run({actor:'teste'}),error=>error.code==='large_purge');
  assert.equal((await ceiling.retention.run({actor:'teste',confirmLargePurge:true})).counts.messages,8);
  assert.ok(Number.isInteger(LGPD.PURGE_LIMITS.absolute)&&LGPD.PURGE_LIMITS.maxShare===0.5,'o teto e a proporção são constantes exportadas');
});

test('M3: the master retention-run route answers 409 with the plan for a large purge and accepts confirmLargePurge:true',async t=>{
  const ctx=await bootPlatform(t),alfa=newCompany(ctx.platform,'Oficina Alfa'),rt=ctx.platform.getRuntime(alfa.id),url=`/workshops/${alfa.id}/lgpd/retention-run`,confirm='EXPURGAR oficina-alfa';
  const customer=rt.core.createCustomer({name:'Cliente Volume',phone:PHONE_A}),conv=rt.bot.conversation(customer.id,'whatsapp',customer.phone+'@c.us');
  for(let i=0;i<25;i++)insertMessage(rt.store,conv.id,'antiga '+i,daysAgo(300));
  insertMessage(rt.store,conv.id,'recente',new Date().toISOString());
  await jsonOf(await ctx.api(`/workshops/${alfa.id}/settings`,'PATCH',{retentionMessagesDays:30,retentionEnforce:true}));
  const refused=await ctx.api(url,'POST',{confirm}),data=await refused.json();
  assert.equal(refused.status,409);assert.match(data.error,/confirmLargePurge/);assert.equal(data.plan.messages,25);
  assert.equal(countOf(rt.store,'messages'),26);
  assert.equal((await ctx.api(url,'POST',{confirm,confirmLargePurge:'sim'})).status,400);
  assert.equal(countOf(rt.store,'messages'),26);
  const done=await jsonOf(await ctx.api(url,'POST',{confirm,confirmLargePurge:true}));
  assert.equal(done.counts.messages,25);assert.equal(countOf(rt.store,'messages'),1);
});

// ----- M4 -----
const BOOM="CREATE TRIGGER boom BEFORE DELETE ON workshops BEGIN SELECT RAISE(ABORT,'falha simulada dono@pessoa.test'); END";
async function scheduleErasure(ctx,company){
  return (await jsonOf(await ctx.api(`/workshops/${company.id}/lgpd/erase`,'POST',{confirm:'APAGAR EMPRESA '+company.slug,requesterEmail:`dono@${company.slug}.test`}))).id;
}
const requestOf=(master,key)=>{const row=master.one('SELECT * FROM lgpd_tenant_requests WHERE id=?',key);return {...row,info:JSON.parse(row.details)};};
const rewind=(master,key,hours)=>{const {info}=requestOf(master,key);master.run('UPDATE lgpd_tenant_requests SET details=? WHERE id=?',JSON.stringify({...info,last_attempt_at:new Date(Date.now()-hours*3600000).toISOString()}),key);};

test('M4: the request is "executing" (company blocked) before the files go; a failure after rmSync leaves it "failed" without personal data and the scheduler retries it after 1 h',async t=>{
  const ctx=await bootPlatform(t,{graceDays:0}),alfa=newCompany(ctx.platform,'Oficina Alfa'),master=ctx.platform.masterStore,a=populateCompany(ctx,alfa,ALFA),seen=[];
  a.runtime.wa.stop=async()=>{seen.push({request:master.one('SELECT status FROM lgpd_tenant_requests WHERE workshop_id=?',alfa.id).status,workshop:master.one('SELECT status FROM workshops WHERE id=?',alfa.id).status,dir:fs.existsSync(a.dir)});};
  const key=await scheduleErasure(ctx,alfa);
  master.db.exec(BOOM);
  const res=await ctx.api(`/workshops/${alfa.id}/lgpd/erase/execute`,'POST',{confirm:'APAGAR EMPRESA oficina-alfa'});
  assert.notEqual(res.status,200,'a falha não é escondida');
  assert.deepEqual(seen,[{request:'executing',workshop:'canceled',dir:true}],'marcada como executing e a empresa bloqueada ANTES de apagar');
  assert.ok(!fs.existsSync(a.dir),'a falha simulada veio depois do rmSync');
  const failed=requestOf(master,key);
  assert.deepEqual([failed.status,failed.info.attempts],['failed',1]);
  assert.ok(typeof failed.info.error==='string'&&failed.info.error.length>0&&!/pessoa|simulada|dono@|Alfa/i.test(failed.details),'erro sem dado pessoal: '+failed.details);
  assert.equal(master.one('SELECT status FROM workshops WHERE id=?',alfa.id).status,'canceled','a empresa continua bloqueada');
  assert.equal(countOf(master,'lgpd_tenant_erasures'),0);
  assert.equal(master.one("SELECT COUNT(*) n FROM audit WHERE action='lgpd_tenant_erase_failed'").n,1);
  // within the hour the scheduler leaves it alone, even with the cause fixed
  master.db.exec('DROP TRIGGER boom');
  await ctx.platform.tick();
  assert.deepEqual([requestOf(master,key).status,requestOf(master,key).info.attempts],['failed',1],'backoff de 1 hora');
  rewind(master,key,2);
  await ctx.platform.tick();
  assert.equal(requestOf(master,key).status,'executed','passada 1 hora o tick conclui');
  assert.equal(master.one('SELECT id FROM workshops WHERE id=?',alfa.id),undefined);
  const erasure=master.one('SELECT * FROM lgpd_tenant_erasures');
  assert.deepEqual([erasure.request_id,JSON.parse(erasure.categories_json).customers],[key,1],'o inventário da primeira tentativa foi guardado e reaproveitado');
  assert.equal(requestOf(master,key).requester_email,null);
});

test('M4: after 5 failed attempts the scheduler stops retrying and raises lgpd_tenant_erase_failed with the max_attempts marker',async t=>{
  const ctx=await bootPlatform(t,{graceDays:0}),alfa=newCompany(ctx.platform,'Oficina Alfa'),master=ctx.platform.masterStore;
  ctx.platform.getRuntime(alfa.id);
  const key=await scheduleErasure(ctx,alfa);
  master.db.exec(BOOM);
  for(let round=1;round<=8;round++){if(round>1)rewind(master,key,2);await ctx.platform.tick();}
  const row=requestOf(master,key);
  assert.deepEqual([row.status,row.info.attempts],['failed',5],'no máximo 5 tentativas');
  const trail=master.all("SELECT entity FROM audit WHERE action='lgpd_tenant_erase_failed' ORDER BY rowid").map(r=>r.entity);
  assert.equal(trail.length,6,'uma linha por falha e o alerta final');
  assert.equal(trail.filter(entity=>entity.endsWith(':max_attempts')).length,1);
  assert.ok(trail.every(entity=>entity.startsWith(alfa.id)));
  assert.equal(countOf(master,'lgpd_tenant_erasures'),0);
});

test('M4: a request left "executing" by a crash is picked up again by the scheduler after an hour, never earlier',async t=>{
  const ctx=await bootPlatform(t,{graceDays:0}),alfa=newCompany(ctx.platform,'Oficina Alfa'),master=ctx.platform.masterStore;
  ctx.platform.getRuntime(alfa.id);
  const key=await scheduleErasure(ctx,alfa);
  master.run("UPDATE lgpd_tenant_requests SET status='executing',details=? WHERE id=?",JSON.stringify({attempts:1,last_attempt_at:new Date().toISOString()}),key);
  await ctx.platform.tick();
  assert.equal(requestOf(master,key).status,'executing','recente demais: pode estar em andamento');
  rewind(master,key,2);
  await ctx.platform.tick();
  assert.equal(requestOf(master,key).status,'executed');
});

test('M4: two executions of the same company never overlap (second answers 409) and the files are removed once',async t=>{
  const ctx=await bootPlatform(t,{graceDays:0}),alfa=newCompany(ctx.platform,'Oficina Alfa'),master=ctx.platform.masterStore,a=populateCompany(ctx,alfa,ALFA);
  let release,started,stops=0;const gate=new Promise(resolve=>{release=resolve;}),begun=new Promise(resolve=>{started=resolve;});
  a.runtime.wa.stop=async()=>{stops++;started();await Promise.race([gate,new Promise(resolve=>setTimeout(resolve,3000))]);};
  await scheduleErasure(ctx,alfa);
  const url=`/workshops/${alfa.id}/lgpd/erase/execute`,body={confirm:'APAGAR EMPRESA oficina-alfa'},first=ctx.api(url,'POST',body);
  await begun;
  const second=await ctx.api(url,'POST',body);
  assert.equal(second.status,409);
  assert.match((await second.json()).error,/andamento/);
  assert.ok(fs.existsSync(a.dir),'a segunda chamada não apagou nada');
  release();
  assert.equal((await jsonOf(await first)).status,'executed');
  assert.equal(stops,1,'o WhatsApp foi parado uma vez só');
  assert.equal(countOf(master,'lgpd_tenant_erasures'),1);
  assert.ok(!fs.existsSync(a.dir));
});

test('M4: the older lgpd_tenant_requests table (without the "executing" status) is upgraded in place, keeping rows and index',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE lgpd_tenant_requests(id TEXT PRIMARY KEY,workshop_id TEXT NOT NULL,slug TEXT NOT NULL,requested_by TEXT NOT NULL,requester_email TEXT,status TEXT NOT NULL CHECK(status IN('scheduled','cancelled','executed','failed')),erase_after TEXT NOT NULL,created_at TEXT NOT NULL,cancelled_at TEXT,cancelled_by TEXT,executed_at TEXT,executed_by TEXT,details TEXT NOT NULL DEFAULT '{}');CREATE INDEX lgpd_tenant_requests_workshop ON lgpd_tenant_requests(workshop_id,status);");
  db.prepare("INSERT INTO lgpd_tenant_requests(id,workshop_id,slug,requested_by,requester_email,status,erase_after,created_at) VALUES('r1','w1','s','u','a@b.test','scheduled','2030-01-01','2029-01-01')").run();
  assert.throws(()=>db.prepare("UPDATE lgpd_tenant_requests SET status='executing'").run(),/CHECK/);
  for(let round=0;round<2;round++){
    db.exec(LGPD_SCHEMAS.LGPD_MASTER_SCHEMA);LGPD_SCHEMAS.upgradeMasterSchema(db);
    db.prepare("UPDATE lgpd_tenant_requests SET status='executing'").run();
    db.prepare("UPDATE lgpd_tenant_requests SET status='scheduled'").run();
  }
  assert.deepEqual(db.prepare('SELECT id,requester_email,status FROM lgpd_tenant_requests').all().map(r=>({...r})),[{id:'r1',requester_email:'a@b.test',status:'scheduled'}]);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='lgpd_tenant_requests_workshop'").get());
  assert.throws(()=>db.prepare("UPDATE lgpd_tenant_requests SET status='qualquer'").run(),/CHECK/,'o resto da restrição continua');
});

// ----- M5 -----
test('M5: LGPD_ERASE_GRACE_DAYS below 7 never shortens the grace; only an explicit injected override does (no environment backdoor)',async t=>{
  for(const raw of ['0','1','6'])assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS:raw}),7,raw);
  assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS:'45'}),45);
  assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS:'0'},{override:0}),0,'a injeção explícita vale (testes)');
  assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS:'0',NODE_ENV:'test'}),7,'NODE_ENV não abre exceção');
  assert.equal(eraseGraceDays({LGPD_ERASE_GRACE_DAYS_TEST_ONLY:'0',NODE_ENV:'test'}),30,'nenhuma variável de ambiente anula a carência');
  assert.equal(eraseGraceDays({},{override:-1}),30);assert.equal(eraseGraceDays({},{override:'0'}),30);
  const ctx=await bootPlatform(t,{env:{LGPD_ERASE_GRACE_DAYS:'0'}}),alfa=newCompany(ctx.platform,'Oficina Alfa'),url=`/workshops/${alfa.id}/lgpd/erase`,confirm='APAGAR EMPRESA oficina-alfa';
  const scheduled=await jsonOf(await ctx.api(url,'POST',{confirm,requesterEmail:'dono@alfa.test'}));
  assert.equal(scheduled.graceDays,7);
  assert.ok(Math.abs(Date.parse(scheduled.erase_after)-(Date.now()+7*86400000))<120000);
  assert.match(await errorOf(await ctx.api(url+'/execute','POST',{confirm}),409),/carência/);
  assert.match(fs.readFileSync(new URL('../.env.example',import.meta.url),'utf8'),/(minimum|mínimo)[^\r\n]*\b7\b|\b7\b[^\r\n]*(minimum|mínimo)/i,'o mínimo está documentado');
});

// ----- M6 -----
test('M6: structured lines lose only the full name, phone and plate (never a lone word, never name/sku/code); free text also loses e-mail and CPF/CNPJ',()=>{
  const scrub=makeScrubber({name:'João Silva',phone:'5511988887777',plates:['QWE1R23'],label:'Cliente removido #x'});
  const lines=scrub.lines([
    {kind:'part',partId:'p1',description:'Filtro Silva de óleo',quantity:1,unitPrice:100},
    {kind:'service',description:'Revisão para João Silva, moto QWE-1R23, fone (11) 98888-7777',quantity:1,unitPrice:5},
    {kind:'part',name:'Silva',sku:'SILVA-QWE1R23',code:'João Silva',partId:'João Silva',description:'Peça',quantity:1,unitPrice:1}
  ]);
  assert.equal(lines[0].description,'Filtro Silva de óleo','"Silva" sozinho não é o cliente');
  assert.doesNotMatch(lines[1].description,/João|Silva|QWE|98888/);assert.match(lines[1].description,/Cliente removido #x/);
  assert.deepEqual([lines[2].name,lines[2].sku,lines[2].code,lines[2].partId],['Silva','SILVA-QWE1R23','João Silva','João Silva'],'campos de identificação de peça não são tocados');
  const note=scrub.text('Contato joao.silva@example.com CPF 123.456.789-09 ou 12345678909 CNPJ 12.345.678/0001-95 fone 11 98888-7777 placa QWE1R23');
  assert.doesNotMatch(note,/@|123\.456|12345678909|12\.345\.678|98888|QWE/);
  assert.match(scrub.text('Cliente João Silva voltou'),/Cliente removido #x voltou/);
});

test('M6: erasing "João Silva" keeps "Filtro Silva de óleo" in the quote lines and removes the e-mail and CPF from the notes',async t=>{
  const {store,core,lgpd}=lgpdUnit(t),customer=core.createCustomer({name:'João Silva',phone:'5511988887777'}),vehicle=core.createVehicle({customer_id:customer.id,model:'CG 160',plate:'QWE1R23',year:'2020'}),stamp=daysAgo(3),quote=randomUUID(),order=randomUUID();
  const lines=[{kind:'part',description:'Filtro Silva de óleo',quantity:1,unitPrice:3500},{kind:'service',description:'Revisão do João Silva',quantity:1,unitPrice:9000}];
  store.run('INSERT INTO quotes(id,code,customer_id,vehicle_id,description,lines_json,total,status,version,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,1,0,?)',quote,'ORC-'+quote.slice(0,8),customer.id,vehicle.id,'Revisão geral',JSON.stringify(lines),12500,'approved',stamp);
  store.run('INSERT INTO orders(id,code,quote_id,customer_id,vehicle_id,status,mechanic,notes,total,paid,payment_method,paid_at,is_demo,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)',order,'OS-'+order.slice(0,8),quote,customer.id,vehicle.id,'delivered','','Contato joao.silva@example.com, CPF 123.456.789-09, CNPJ 12.345.678/0001-95',12500,1,'pix',stamp,stamp,stamp);
  const out=await lgpd.eraseCustomer(customer.id,{actor:'teste'});
  assert.equal(out.status,'done');
  const kept=JSON.parse(store.one('SELECT lines_json FROM quotes WHERE id=?',quote).lines_json);
  assert.equal(kept[0].description,'Filtro Silva de óleo','o nome de peça não foi corrompido');
  assert.doesNotMatch(kept[1].description,/João|Silva/);
  const notes=store.one('SELECT notes FROM orders WHERE id=?',order).notes;
  assert.doesNotMatch(notes,/@|joao\.silva|123\.456|12\.345\.678/);
  assert.deepEqual(sweep(store.db,['joao.silva@example.com','123.456.789-09','12.345.678/0001-95','5511988887777','QWE1R23']),[]);
});

// ----- M7 -----
test('M7: retention rechecks each customer right before erasing it and skips who had activity after the cutoff meanwhile',async t=>{
  const NOW=new Date(),old=new Date(NOW.getTime()-400*86400000).toISOString(),unit={};let touched=0;
  Object.assign(unit,lgpdUnit(t,{clock:()=>NOW,calendarRemove:async ids=>{
    if(!touched++)insertMessage(unit.store,unit.second.conv,'voltei hoje',new Date(NOW.getTime()-3600000).toISOString());
    return {removed:ids,failed:[]};
  }}));
  const {store,core,retention}=unit,inactive=(name,phone,plate,linked)=>{
    const customer=core.createCustomer({name,phone}),vehicle=core.createVehicle({customer_id:customer.id,model:'Biz',plate,year:'2019'}),conv=randomUUID(),appointment=randomUUID();
    store.run('UPDATE customers SET created_at=? WHERE id=?',old,customer.id);
    store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,0,?,0,?)',conv,customer.id,'whatsapp',phone+'@c.us','{}',old);
    store.run('INSERT INTO appointments(id,code,customer_id,vehicle_id,service_id,resource_id,day,start,end,status,notes,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,0,?)',appointment,'AG-'+appointment.slice(0,8),customer.id,vehicle.id,'oil','mechanics','2020-01-05',480,540,'completed','',old);
    if(linked)store.run('INSERT INTO calendar_links VALUES(?,?,?,?,?)',appointment,'evt-'+appointment.slice(0,8),'fp','',old);
    return {customer,conv};
  };
  const first=inactive('Primeiro Inativo','5511900003001','ABC1D23',true);unit.second=inactive('Segundo Que Voltou','5511900003002','DEF2G34',false);
  store.saveSettings({retentionInactiveCustomersDays:90,retentionEnforce:true});
  assert.deepEqual(retention.plan().counts.inactiveCustomers,{delete:0,anonymize:2},'no momento do plano os dois estavam inativos');
  const result=await retention.run({actor:'teste'});
  assert.equal(touched,1,'a atividade apareceu no meio da execução');
  assert.deepEqual(result.counts.inactiveCustomers,{delete:0,anonymize:1});
  assert.equal(result.skipped_recent_activity,1);
  assert.ok(store.one('SELECT name FROM customers WHERE id=?',first.customer.id).name.startsWith('Cliente removido #'));
  assert.equal(store.one('SELECT name FROM customers WHERE id=?',unit.second.customer.id).name,'Segundo Que Voltou','quem voltou não foi anonimizado');
  assert.equal(store.one("SELECT COUNT(*) n FROM messages WHERE body='voltei hoje'").n,1);
});

// ----- minor items -----
test('minor (a): erasing a customer lists what the application cannot reach (backups, WhatsApp Web profile, owner device); company lists calendar events and an unconfirmed revocation',async t=>{
  const ctx=await bootApp(t,{flag:true}),a=seedWorld(ctx,ALFA),call=await ctx.as('manager'),url=`/api/lgpd/customers/${a.customer.id}/erase`,body={confirm:'APAGAR '+a.customer.id};
  const out=await jsonOf(await call(url,'POST',body));
  assert.ok(Array.isArray(out.manualPending));
  for(const pattern of [/backup/i,/whatsapp\/session-oficina/,/aparelho/i])assert.ok(out.manualPending.some(item=>pattern.test(item)),String(pattern));
  const again=await jsonOf(await call(url,'POST',body));
  assert.deepEqual([again.alreadyErased,Array.isArray(again.manualPending)&&again.manualPending.length>0],[true,true],'também na resposta idempotente');
  const root=tmp('motobot-lgpd-pending-');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const LGPD_MASTER=await import('../server/lgpd-master.js');
  for(const revoked of [false,null,undefined])assert.ok(LGPD_MASTER.manualPending(root,'a'.repeat(12),revoked).some(item=>/myaccount\.google\.com/.test(item)),'revogação não confirmada: '+String(revoked));
  assert.ok(!LGPD_MASTER.manualPending(root,'a'.repeat(12),true).some(item=>/myaccount\.google\.com/.test(item)));
  for(const revoked of [true,false,null])assert.ok(LGPD_MASTER.manualPending(root,'a'.repeat(12),revoked).some(item=>/Google Calendar/.test(item)&&/permanec/.test(item)),'os eventos já criados no Google Calendar permanecem');
});

test('minor (b): retention counts as removed only the files that really went; one that fails stays (row included) and counts as mediaFailed',async t=>{
  const NOW=new Date(),{store,core,dir,retention}=lgpdUnit(t,{clock:()=>NOW}),{customer,conv}=messagesOf(store,core,{count:0,at:daysAgo(300),phone:'5511900004001',name:'Cliente Midia'}),media=[];
  for(const [label,bytes] of [['ok',100],['gone',70],['stuck',50]]){const key=randomUUID(),storage=`${label}-${key}.jpg`;store.run('INSERT INTO media VALUES(?,?,?,?,?,?,?,?,?)',key,customer.id,conv,null,'image/jpeg','f.jpg',bytes,storage,daysAgo(100));media.push({label,key,storage});}
  const file=label=>path.join(dir,'media',media.find(m=>m.label===label).storage);
  fs.writeFileSync(file('ok'),Buffer.alloc(100,1));fs.mkdirSync(file('stuck'));
  store.saveSettings({retentionMediaDays:30,retentionEnforce:true});
  const result=await retention.run({actor:'teste'});
  assert.equal(result.counts.media,1,'só o arquivo realmente apagado');
  assert.equal(result.counts.mediaBytes,100);
  assert.equal(result.counts.mediaFailed,1);
  assert.ok(!fs.existsSync(file('ok'))&&fs.existsSync(file('stuck')));
  assert.deepEqual(store.all('SELECT id FROM media').map(r=>r.id),[media.find(m=>m.label==='stuck').key],'a linha do que falhou fica para a próxima execução');
  assert.equal(JSON.parse(store.one("SELECT details FROM lgpd_requests WHERE type='retention'").details).counts.mediaFailed,1);
});

test('minor (c): the tick retries a pending_external erasure at most once an hour (flag on)',async t=>{
  let down=true,clock=new Date();const attempts=[];
  const ctx=await bootApp(t,{flag:true,clock:()=>clock,calendarRemove:async ids=>{attempts.push(ids.length);if(down)throw Error('Google fora do ar');return {removed:ids,failed:[]};}});
  const a=seedWorld(ctx,ALFA),call=await ctx.as('manager'),first=await jsonOf(await call(`/api/lgpd/customers/${a.customer.id}/erase`,'POST',{confirm:'APAGAR '+a.customer.id}));
  assert.equal(first.status,'pending_external');assert.equal(attempts.length,1);
  await ctx.runtime.tick();
  assert.equal(attempts.length,2,'o tick tenta de novo');
  down=false;
  await ctx.runtime.tick();
  assert.equal(attempts.length,2,'dentro da mesma hora não repete');
  clock=new Date(clock.getTime()+2*3600*1000);
  await ctx.runtime.tick();
  assert.equal(attempts.length,3);
  const request=ctx.store.one("SELECT * FROM lgpd_requests WHERE type='erase'");
  assert.deepEqual([request.status,JSON.parse(request.details).google_pending,countOf(ctx.store,'lgpd_requests')],['done',[],1]);
  assert.equal(ctx.store.one('SELECT COUNT(*) n FROM calendar_links WHERE appointment_id IN (?,?)',a.appointments.future,a.appointments.past).n,0);
});

test('minor (c): with the flag off the tick retries nothing',async t=>{
  const attempts=[],ctx=await bootApp(t,{flag:false,calendarRemove:async ids=>{attempts.push(ids);return {removed:ids,failed:[]};}});
  const a=seedWorld(ctx,ALFA);
  ctx.store.run("INSERT INTO lgpd_requests(id,type,subject,requester,status,created_at,details) VALUES('p1','erase',?,'u','pending_external',?,?)",a.customer.id,daysAgo(1),JSON.stringify({mode:'anonymize',google_pending:[a.appointments.future],files_pending:[]}));
  await ctx.runtime.tick();
  assert.equal(attempts.length,0);
  assert.equal(ctx.store.one("SELECT status FROM lgpd_requests WHERE id='p1'").status,'pending_external');
});

test('minor (d): cancelling a company erasure drops the requester e-mail in clear text without changing what the route returns',async t=>{
  const ctx=await bootPlatform(t),alfa=newCompany(ctx.platform,'Oficina Alfa'),master=ctx.platform.masterStore,url=`/workshops/${alfa.id}/lgpd`,email='dono@alfa.test';
  const key=(await jsonOf(await ctx.api(url+'/erase','POST',{confirm:'APAGAR EMPRESA oficina-alfa',requesterEmail:email}))).id;
  assert.equal(master.one('SELECT requester_email FROM lgpd_tenant_requests WHERE id=?',key).requester_email,email,'agendada: o e-mail é necessário');
  assert.equal((await jsonOf(await ctx.api(url+'/erase/cancel','POST',{}))).status,'cancelled');
  assert.ok(!JSON.stringify(master.all('SELECT * FROM lgpd_tenant_requests')).includes(email),'cancelada: o e-mail em texto claro sumiu');
  const listed=(await jsonOf(await ctx.api(url+'/requests'))).requests;
  assert.deepEqual(listed.map(r=>[r.id,r.status]),[[key,'cancelled']]);
  assert.ok('requester_email' in listed[0],'o formato da resposta não mudou');
});
