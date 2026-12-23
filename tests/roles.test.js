import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createStore} from '../server/db.js';
import {createApp} from '../server/app.js';
import {createAuth,effectiveRole,isKodex} from '../server/auth.js';
import {createPlatform} from '../server/platform.js';

const PASSWORD='senha-bem-longa-123';
const KODEX='kodex@kodex.test',OLD_OWNER='antigo@oficina.test',MANAGER='gerente@oficina.test',ATTENDANT='atendente@oficina.test',MECHANIC='mecanico@oficina.test',STOCK='estoque@oficina.test';
const AI_FIELDS=['aiProvider','aiModel','aiKey','aiEnabled','hasApiKey','personality','autoReply','replyScope','testPhone'];
const COMPANY={name:'Oficina Nova',phone:'11999990000',address:'Rua das Flores, 100',opening:480,closing:1080,lunchStart:720,lunchEnd:780,workingDays:[1,2,3,4,5]};

class FakeClient extends EventEmitter{
  async initialize(){}
  async destroy(){}
  async logout(){}
}

const until=async(check,{tries:limit=100,ms=20}={})=>{for(let i=0;i<limit;i++){const value=await check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,ms));}throw Error('A condição não foi atendida a tempo.');};
const nextWorkday=(core,serviceId)=>{for(let i=1;i<30;i++){const day=new Date(Date.now()+i*86400000).toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});if(core.slots(serviceId,day).length)return day;}throw Error('Sem dia útil para o teste.');};

function setKodexList(t,value){
  const before=process.env.KODEX_ADMIN_EMAILS;
  if(value===null)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=value;
  t.after(()=>{if(before===undefined)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=before;});
}

// One workshop with every profile. OLD_OWNER is a stored 'admin' that is not on the KodeX list (a workshop owner from before the profile split).
async function boot(t,{kodexList=KODEX}={}){
  setKodexList(t,kodexList);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-roles-')),store=createStore(dir),auth=createAuth(store),clients=[];
  auth.createUser({name:'Equipe KodeX',email:KODEX,password:PASSWORD,role:'admin'},{allowKodex:true});
  for(const [email,role] of [[OLD_OWNER,'admin'],[MANAGER,'manager'],[ATTENDANT,'attendant'],[MECHANIC,'mechanic'],[STOCK,'stock']])auth.createUser({name:role+' '+email.split('@')[0],email,password:PASSWORD,role});
  const runtime=createApp(store,{clientFactory:()=>{const client=new FakeClient();clients.push(client);return client;}}),server=createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await runtime.wa.stop();await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  async function as(email){
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password:PASSWORD})});
    assert.equal(login.status,200,email);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    return (url,method='GET',body)=>fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  }
  return {as,store,core:runtime.core,bot:runtime.bot,wa:runtime.wa,clients,base};
}

async function bootPlatform(t,env={}){
  setKodexList(t,null);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-roles-platform-')),platform=createPlatform(dir,{noAutoStart:true,env}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {platform,base,post:(url,body)=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(body)})};
}

test('an admin that is not on the KodeX list acts as manager; KodeX stays admin',async t=>{
  const {as,store,base}=await boot(t);
  const legacy=await as(OLD_OWNER),kodex=await as(KODEX);
  assert.equal((await (await legacy('/api/session')).json()).user.role,'manager');
  const state=await (await legacy('/api/state')).json();
  assert.equal(state.user.role,'manager');
  assert.equal(state.user.kodex,false);
  assert.equal((await (await kodex('/api/session')).json()).user.role,'admin');
  assert.equal((await (await kodex('/api/state')).json()).user.kodex,true);
  assert.equal(store.one('SELECT role FROM users WHERE email=?',OLD_OWNER).role,'admin','nada é migrado no banco');
  const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email:OLD_OWNER,password:PASSWORD})});
  assert.equal((await login.json()).user.role,'manager','o login devolve o perfil efetivo');
  assert.equal((await legacy('/api/whatsapp/disconnect','POST',{})).status,200,'o dono (gerente) desconecta o WhatsApp');
  assert.equal((await legacy('/api/export')).status,200,'o perfil efetivo gerente continua com a gestão');

  assert.equal(effectiveRole({role:'admin',email:'dono@oficina.test'}),'manager');
  assert.equal(effectiveRole({role:'admin',email:KODEX}),'admin');
  assert.equal(effectiveRole({role:'attendant',email:KODEX}),'attendant');
  assert.equal(isKodex({role:'manager',email:KODEX}),false);
});

test('without KODEX_ADMIN_EMAILS (development) every admin keeps counting as KodeX',async t=>{
  const {as}=await boot(t,{kodexList:null});
  const owner=await as(OLD_OWNER),state=await (await owner('/api/state')).json();
  assert.equal(state.user.role,'admin');
  assert.equal(state.user.kodex,true);
  assert.equal((await owner('/api/whatsapp/disconnect','POST',{})).status,200);
});

test('the first user is a manager in customer workshops (setup and open signup) and an admin in the main workshop',async t=>{
  const {platform,base,post}=await bootPlatform(t,{SIGNUP_TRIAL_DAYS:'7'});
  const plan=platform.plans.create({name:'Completo',monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda']});
  const company=platform.provision({name:'Moto Sigma',slug:'moto-sigma',joined_on:new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo'}).format(new Date()),plan_id:plan.id,trial_ends_on:null});
  const tenant=platform.getRuntime(company.id).store;

  const setup=await post('/w/moto-sigma/api/setup',{token:tenant.setupToken(),name:'Dona Ana',email:'dona@oficina.test',password:'senha-bem-longa-1'});
  assert.equal(setup.status,200,await setup.clone().text());
  assert.equal((await setup.json()).user.role,'manager');
  assert.equal(tenant.one('SELECT role FROM users WHERE email=?','dona@oficina.test').role,'manager');
  const login=await post('/w/moto-sigma/api/login',{email:'dona@oficina.test',password:'senha-bem-longa-1'});
  const cookie=login.headers.getSetCookie()[0].split(';')[0];
  assert.equal((await (await fetch(base+'/w/moto-sigma/api/session',{headers:{Cookie:cookie}})).json()).user.role,'manager');
  assert.equal((await (await fetch(base+'/w/moto-sigma/api/state',{headers:{Cookie:cookie}})).json()).user.kodex,false);

  const legacy=await post('/api/setup',{token:platform.legacyStore.setupToken(),name:'Equipe KodeX',email:'equipe@kodex.test',password:'senha-bem-longa-1'});
  assert.equal(legacy.status,200,await legacy.clone().text());
  assert.equal((await legacy.json()).user.role,'admin');
  assert.equal(platform.legacyStore.one('SELECT role FROM users').role,'admin');

  const signup=await fetch(base+'/cadastro',{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({company:'Moto Peças São João',name:'João',email:'joao@oficina.test',password:'senha-bem-longa-1'})});
  assert.equal(signup.status,303);
  const signed=platform.masterStore.one('SELECT id FROM workshops WHERE slug=?','moto-pecas-sao-joao');
  assert.equal(platform.getRuntime(signed.id).store.one('SELECT role FROM users WHERE email=?','joao@oficina.test').role,'manager');
  const session=await (await fetch(base+'/w/moto-pecas-sao-joao/api/session',{headers:{Cookie:signup.headers.get('set-cookie').split(';')[0]}})).json();
  assert.equal(session.user.role,'manager');
});

test('the attendant reads the QR and starts, restarts or disconnects WhatsApp; mechanic and stock cannot touch it',async t=>{
  const {as,clients,store}=await boot(t);
  const attendant=await as(ATTENDANT),manager=await as(MANAGER),kodex=await as(KODEX),mechanic=await as(MECHANIC),stock=await as(STOCK);

  assert.equal((await attendant('/api/whatsapp')).status,200);
  const started=await attendant('/api/whatsapp/start','POST',{});
  assert.equal(started.status,200);
  assert.equal(clients.length,1);
  clients[0].emit('qr','codigo-qr-de-teste');
  const qr=await until(async()=>{const status=await (await attendant('/api/whatsapp')).json();return status.qr?status:null;});
  assert.equal(qr.status,'qr');
  assert.match(qr.qr,/^data:image\/png;base64,/,'o atendente lê o QR');
  const state=await (await attendant('/api/state')).json();
  assert.equal(state.whatsapp.status,'qr','o status continua visível no estado');
  assert.ok(!('qr' in state.whatsapp)&&!JSON.stringify(state).includes('data:image'),'o QR nunca vai em /api/state');

  const restarted=await attendant('/api/whatsapp/restart','POST',{});
  assert.equal(restarted.status,200);
  // Production 23/12: a restart while a QR is live must coalesce into the
  // owner instead of killing the QR and creating a second client.
  assert.equal(clients.length,1,'reinício com QR vivo coalesce no dono, sem segunda conexão');
  assert.equal((await restarted.json()).status,'qr','QR continua visível após o restart');
  assert.ok(store.all("SELECT action FROM audit WHERE action IN ('whatsapp_start','whatsapp_restart')").length>=2);

  for(const call of [manager,kodex]){
    assert.equal((await call('/api/whatsapp')).status,200);
    assert.equal((await call('/api/whatsapp/start','POST',{})).status,200);
    assert.equal((await call('/api/whatsapp/restart','POST',{})).status,200);
  }
  for(const call of [mechanic,stock])for(const [url,method] of [['/api/whatsapp','GET'],['/api/whatsapp/start','POST'],['/api/whatsapp/restart','POST'],['/api/whatsapp/disconnect','POST']])assert.equal((await call(url,method,method==='POST'?{}:undefined)).status,403,`${method} ${url}`);

  for(const call of [attendant,manager])assert.equal((await call('/api/whatsapp/disconnect','POST',{})).status,200,'quem conecta também desconecta');
  assert.equal((await kodex('/api/whatsapp/disconnect','POST',{})).status,200);
  assert.equal((await (await attendant('/api/whatsapp')).json()).status,'disconnected');
});

test('the manager and KodeX edit company data and hours; anything else answers 400 and nothing is saved',async t=>{
  const {as,store}=await boot(t);
  store.saveSettings({aiProvider:'anthropic',aiKey:'sk-ant-segredo-roles-123456',aiModel:'modelo-secreto',personality:'REGRA-SECRETA',autoReply:true,replyScope:'test',testPhone:'5511999990000',welcome:'Mensagem do mestre',reminderHours:7,followupDays:9,automations:true});
  const manager=await as(MANAGER),kodex=await as(KODEX),before=store.settings();

  const saved=await manager('/api/settings','PATCH',COMPANY);
  assert.equal(saved.status,200,await saved.clone().text());
  const body=await saved.json();
  for(const [key,value] of Object.entries(COMPANY))assert.deepEqual(body[key],value,key);
  for(const field of AI_FIELDS)assert.ok(!(field in body),`a resposta não traz ${field}`);
  const after=store.settings();
  for(const [key,value] of Object.entries(COMPANY))assert.deepEqual(after[key],value,key);
  for(const field of [...AI_FIELDS.filter(x=>x!=='hasApiKey'),'welcome','reminderHours','followupDays','automations','business'])assert.deepEqual(after[field],before[field],`${field} segue como o mestre gravou`);
  assert.ok(store.all("SELECT id FROM audit WHERE action='settings_saved'").length>=1);

  assert.equal((await manager('/api/settings','PATCH',{phone:'11988887777'})).status,200,'um campo só também vale');
  assert.equal(store.settings().phone,'11988887777');
  assert.equal(store.settings().name,COMPANY.name);
  assert.equal((await kodex('/api/settings','PATCH',{address:'Av. Central, 5'})).status,200,'a KodeX também edita');

  const snapshot=store.settings();
  for(const bad of [{opening:1080,closing:480},{opening:600,closing:600},{lunchStart:800,lunchEnd:700},{opening:'8'},{workingDays:[]},{workingDays:[7]},{name:'x'}]){
    const response=await manager('/api/settings','PATCH',bad);
    assert.equal(response.status,400,JSON.stringify(bad));
    assert.ok(!/Painel mestre/.test((await response.json()).error),'erro de validação, não de permissão');
  }
  const forbidden={welcome:'Outra mensagem',reminderHours:3,followupDays:2,automations:false,demoWhatsApp:true,demoCustomerId:'x',business:{segment:'moto',assistantName:'Zé'},profile:{},aiEnabled:true,aiProvider:'openai',aiKey:'sk-nova-chave-0123456789',aiModel:'outro',personality:'Nova regra',autoReply:false,replyScope:'all',testPhone:'5511000000000',desconhecido:1};
  for(const [field,value] of Object.entries(forbidden))for(const call of [manager,kodex])for(const payload of [{[field]:value},{name:'Nome que não deve gravar',[field]:value}]){
    const response=await call('/api/settings','PATCH',payload),text=await response.text();
    assert.equal(response.status,400,JSON.stringify(payload));
    assert.equal(JSON.parse(text).error,'Esta configuração é feita no Painel mestre.');
    assert.ok(!text.includes('sk-nova-chave'),'a resposta não repete chaves');
  }
  assert.deepEqual(store.settings(),snapshot,'nada foi gravado pelas tentativas');
});

test('attendant, mechanic and stock cannot edit company data (403) but the attendant and everyone read it',async t=>{
  const {as,store}=await boot(t);
  store.saveSettings({...COMPANY,welcome:'Mensagem do mestre',reminderHours:7,aiKey:'sk-ant-segredo-roles-123456',personality:'REGRA-SECRETA'});
  const before=store.settings();
  for(const email of [ATTENDANT,MECHANIC,STOCK]){
    const call=await as(email);
    const denied=await call('/api/settings','PATCH',{name:'Invasão',opening:300});
    assert.equal(denied.status,403,email);
    assert.deepEqual(store.settings(),before,'nada foi gravado');
    const state=await (await call('/api/state')).json(),text=JSON.stringify(state);
    for(const [key,value] of Object.entries(COMPANY))assert.deepEqual(state.settings[key],value,`${email} lê ${key}`);
    assert.ok(state.settings.profile&&state.settings.business,'perfil do segmento continua disponível');
    assert.ok(Object.keys(state.settings.business).every(key=>['assistantName','segment'].includes(key)),'só o segmento e o nome da assistente');
    for(const field of [...AI_FIELDS,'welcome','reminderHours','followupDays','automations','demoWhatsApp','demoCustomerId'])assert.ok(!(field in state.settings),`${email} não recebe ${field}`);
    assert.ok(!text.includes('sk-ant-segredo')&&!text.includes('REGRA-SECRETA'));
  }
  const kodex=await as(KODEX),full=(await (await kodex('/api/state')).json()).settings;
  assert.equal(full.welcome,'Mensagem do mestre','a KodeX segue lendo o restante');
  for(const field of AI_FIELDS)assert.ok(!(field in full),`nem a KodeX recebe ${field}`);
});

test('audit and automatic sends reach only the manager and KodeX; users is empty for everybody',async t=>{
  const {as,store,core}=await boot(t);
  const customer=core.createCustomer({name:'Cliente Teste',phone:'5511999990001'});
  store.run('INSERT INTO jobs(id,dedupe,kind,customer_id,body,due_at,created_at) VALUES(?,?,?,?,?,?,?)','job-roles-1','followup:roles','followup',customer.id,'Olá!','2030-01-01T00:00:00.000Z','2030-01-01T00:00:00.000Z');
  store.audit('system','evento_de_teste','x');
  for(const email of [MANAGER,OLD_OWNER,KODEX]){
    const state=await (await (await as(email))('/api/state')).json();
    assert.ok(state.audit.length>=1,`${email} recebe a trilha`);
    assert.equal(state.jobs.length,1,`${email} recebe os envios`);
    assert.equal(state.jobs[0].customer,'Cliente Teste');
    assert.deepEqual(state.users,[],`${email} não recebe usuários`);
  }
  for(const email of [ATTENDANT,MECHANIC,STOCK]){
    const state=await (await (await as(email))('/api/state')).json();
    assert.deepEqual(state.audit,[],`${email} não recebe a trilha`);
    assert.deepEqual(state.jobs,[],`${email} não recebe os envios`);
    assert.deepEqual(state.users,[],`${email} não recebe usuários`);
  }
});

test('user management, Lara learning and database backup no longer exist in the workshop, while the export remains',async t=>{
  const {as,store}=await boot(t);
  const before=store.one('SELECT COUNT(*) n FROM users').n;
  const routes=[['POST','/api/users',{name:'Novo',email:'novo@x.co',password:PASSWORD,role:'attendant'}],['PATCH','/api/users/qualquer',{active:false}],['GET','/api/memory'],['PATCH','/api/memory/candidates/x',{status:'approved'}],['PATCH','/api/memory/memories/x',{status:'approved'}],['PATCH','/api/memory/reviews/x',{status:'approved'}],['DELETE','/api/memory/lessons/x'],['DELETE','/api/memory/customers/x'],['DELETE','/api/memory/knowledge/x'],['GET','/api/backup']];
  for(const email of [KODEX,OLD_OWNER,MANAGER,ATTENDANT,MECHANIC,STOCK]){
    const call=await as(email);
    for(const [method,url,body] of routes)assert.equal((await call(url,method,body)).status,404,`${email} ${method} ${url}`);
  }
  assert.equal(store.one('SELECT COUNT(*) n FROM users').n,before,'nenhum usuário foi criado');
  for(const email of [MANAGER,OLD_OWNER,KODEX]){
    const response=await (await as(email))('/api/export');
    assert.equal(response.status,200,email);
    const data=await response.json();
    assert.ok(Array.isArray(data.customers)&&Array.isArray(data.services)&&data.settings.name);
    assert.ok(!('users' in data));
  }
  for(const email of [ATTENDANT,MECHANIC,STOCK])assert.equal((await (await as(email))('/api/export')).status,403,email);
});

test('attendant, manager and KodeX create and change services and appointment types; mechanic and stock cannot; nothing can be deleted',async t=>{
  const {as,store}=await boot(t);
  let n=0;
  for(const email of [ATTENDANT,MANAGER,OLD_OWNER,KODEX]){
    const call=await as(email),tag=String(++n);
    const type=await call('/api/resources','POST',{name:'Tipo '+tag,capacity:2});
    assert.equal(type.status,200,`${email} cria tipo: ${await type.clone().text()}`);
    const resourceId=(await type.json()).id;
    assert.match(resourceId,/^[0-9a-f-]{8,}$/,'o id é gerado');
    assert.deepEqual({...store.one('SELECT name,capacity FROM resources WHERE id=?',resourceId)},{name:'Tipo '+tag,capacity:2});
    assert.equal((await call('/api/resources/'+resourceId,'PATCH',{name:'Tipo '+tag+' ampliado',capacity:3})).status,200,email);
    assert.deepEqual({...store.one('SELECT name,capacity FROM resources WHERE id=?',resourceId)},{name:'Tipo '+tag+' ampliado',capacity:3});

    const service=await call('/api/services','POST',{name:'Serviço '+tag,duration:45,price:5000,resource_id:resourceId});
    assert.equal(service.status,200,`${email} cria serviço: ${await service.clone().text()}`);
    const serviceId=(await service.json()).id;
    assert.equal(store.one('SELECT active FROM services WHERE id=?',serviceId).active,1);
    const changed=await call('/api/services','POST',{id:serviceId,name:'Serviço '+tag+' revisto',duration:60,price:7000,resource_id:resourceId,active:false});
    assert.equal(changed.status,200,email);
    assert.deepEqual({...store.one('SELECT name,duration,price,resource_id,active FROM services WHERE id=?',serviceId)},{name:'Serviço '+tag+' revisto',duration:60,price:7000,resource_id:resourceId,active:0},'alterar e desativar');
    assert.equal((await call('/api/services','POST',{id:serviceId,name:'Serviço '+tag+' revisto',duration:60,price:7000,resource_id:resourceId,active:true})).status,200,'reativar');
    assert.equal(store.one('SELECT active FROM services WHERE id=?',serviceId).active,1);
    const state=await (await call('/api/state')).json();
    assert.ok(state.resources.some(r=>r.id===resourceId)&&state.services.some(s=>s.id===serviceId));
  }
  assert.ok(store.all("SELECT id FROM audit WHERE action='resource_saved'").length>=8);
  assert.ok(store.all("SELECT id FROM audit WHERE action='service_saved'").length>=12);

  const resources=store.one('SELECT COUNT(*) n FROM resources').n,services=store.one('SELECT COUNT(*) n FROM services').n,snapshot=JSON.stringify(store.all('SELECT * FROM resources ORDER BY id'));
  for(const email of [MECHANIC,STOCK]){
    const call=await as(email);
    assert.equal((await call('/api/resources','POST',{name:'Intruso',capacity:1})).status,403,email);
    assert.equal((await call('/api/resources/mechanics','PATCH',{name:'Intruso',capacity:9})).status,403,email);
    assert.equal((await call('/api/services','POST',{name:'Intruso',duration:30,price:1,resource_id:'mechanics'})).status,403,email);
  }
  assert.equal(store.one('SELECT COUNT(*) n FROM resources').n,resources);
  assert.equal(store.one('SELECT COUNT(*) n FROM services').n,services);
  assert.equal(JSON.stringify(store.all('SELECT * FROM resources ORDER BY id')),snapshot);

  const manager=await as(MANAGER);
  assert.equal((await manager('/api/resources/mechanics','DELETE')).status,404,'não há exclusão de tipos');
  assert.equal((await manager('/api/services/oil','DELETE')).status,404,'não há exclusão de serviços');
});

test('appointment types and services are validated: bad input, duplicate names, unknown links and the type limit',async t=>{
  const {as,store}=await boot(t);
  const call=await as(ATTENDANT),manager=await as(MANAGER);
  for(const bad of [{name:'Box',capacity:0},{name:'Box',capacity:31},{name:'Box',capacity:1.5},{name:'Box',capacity:'2'},{name:'B',capacity:2},{name:'  ',capacity:2},{capacity:2},{name:'Box'},{}]){
    assert.equal((await call('/api/resources','POST',bad)).status,400,JSON.stringify(bad));
  }
  assert.equal((await call('/api/resources','POST',{name:'  Lavagem ',capacity:2})).status,400,'nome repetido (sem diferenciar maiúsculas)');
  assert.equal((await call('/api/resources','POST',{name:'LAVAGEM',capacity:2})).status,400);
  assert.equal((await call('/api/resources/mechanics','PATCH',{name:'Lavagem',capacity:2})).status,400,'renomear para um nome existente');
  assert.equal((await call('/api/resources/mechanics','PATCH',{name:'Bancadas de manutenção',capacity:4})).status,200,'manter o próprio nome vale');
  assert.equal((await call('/api/resources/inexistente','PATCH',{name:'Qualquer',capacity:1})).status,400);
  assert.equal((await call('/api/services','POST',{name:'Serviço',duration:30,price:1000,resource_id:'inexistente'})).status,400);
  assert.equal((await call('/api/services','POST',{id:'inexistente',name:'Serviço',duration:30,price:1000,resource_id:'wash'})).status,400,'id desconhecido não cria serviço com id escolhido');
  assert.equal((await call('/api/services','POST',{id:{x:1},name:'Serviço',duration:30,price:1000,resource_id:'wash'})).status,400);
  assert.equal((await call('/api/services','POST',{name:'Serviço',duration:5,price:1000,resource_id:'wash'})).status,400);
  assert.equal((await call('/api/services','POST',{name:'Serviço',duration:30,price:-1,resource_id:'wash'})).status,400);

  while(store.one('SELECT COUNT(*) n FROM resources').n<30)assert.equal((await manager('/api/resources','POST',{name:'Tipo extra '+store.one('SELECT COUNT(*) n FROM resources').n,capacity:1})).status,200);
  assert.equal((await manager('/api/resources','POST',{name:'Um a mais',capacity:1})).status,400,'há um limite de tipos');
  assert.equal(store.one('SELECT COUNT(*) n FROM resources').n,30);
});

test('an older database with duplicated type names can still edit the capacity of one of them, but not rename it to a taken name',async t=>{
  const {as,store}=await boot(t);
  const call=await as(ATTENDANT);
  store.run("INSERT INTO resources(id,name,capacity) VALUES('dup-a','Rampa',1),('dup-b','Rampa',2)");
  assert.equal((await call('/api/resources/dup-a','PATCH',{name:'Rampa',capacity:3})).status,200,'só a capacidade mudou: o nome repetido não bloqueia');
  assert.equal((await call('/api/resources/dup-b','PATCH',{name:'Rampa',capacity:4})).status,200);
  assert.deepEqual(store.all("SELECT id,capacity FROM resources WHERE name='Rampa' ORDER BY id").map(r=>[r.id,r.capacity]),[['dup-a',3],['dup-b',4]]);
  assert.equal((await call('/api/resources/dup-a','PATCH',{name:'Lavagem',capacity:3})).status,400,'renomear para um nome de outro tipo continua recusado');
  assert.equal((await call('/api/resources/dup-a','PATCH',{name:'rampa',capacity:3})).status,400,'mudar o nome para o de outro tipo (outra caixa) também');
  assert.equal(store.one("SELECT name FROM resources WHERE id='dup-a'").name,'Rampa');
  assert.equal((await call('/api/resources','POST',{name:'RAMPA',capacity:1})).status,400,'criar outro com o mesmo nome continua recusado');
});

test('changing services and appointment types never corrupts existing appointments',async t=>{
  const {as,store,core}=await boot(t);
  const call=await as(ATTENDANT);
  const customer=core.createCustomer({name:'Cliente Agenda',phone:'5511999990002'}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',plate:'ABC1D23',year:'2024'});
  const day=nextWorkday(core,'oil'),time=core.slots('oil',day)[0].time;
  const booked=core.book({customer_id:customer.id,vehicle_id:vehicle.id,service_id:'oil',day,time});
  const row=()=>({...store.one('SELECT * FROM appointments WHERE id=?',booked.id)});
  const original=row();
  assert.equal(original.resource_id,'mechanics');

  // The service has an upcoming booking: moving it to another type would make the capacity check stop counting that booking.
  const moved=await call('/api/services','POST',{id:'oil',name:'Troca de óleo',duration:60,price:9000,resource_id:'wash',active:true});
  assert.equal(moved.status,400);
  assert.match((await moved.json()).error,/agendamentos futuros/);
  assert.equal(store.one('SELECT resource_id FROM services WHERE id=?','oil').resource_id,'mechanics');
  assert.equal(store.one('SELECT price FROM services WHERE id=?','oil').price,8000,'nada foi gravado');

  // Price, name and duration changes and deactivation are safe: the booking keeps its own times.
  assert.equal((await call('/api/services','POST',{id:'oil',name:'Troca de óleo premium',duration:90,price:9000,resource_id:'mechanics',active:false})).status,200);
  assert.deepEqual(row(),original);
  const state=await (await call('/api/state')).json(),listed=state.appointments.find(a=>a.id===booked.id);
  assert.equal(listed.service,'Troca de óleo premium');
  assert.equal(listed.resource,'Bancadas de manutenção');
  assert.equal(listed.status,'confirmed');
  await call('/api/services','POST',{id:'oil',name:'Troca de óleo',duration:60,price:8000,resource_id:'mechanics',active:true});

  // Lowering capacity keeps the existing booking and only stops new ones from overbooking.
  assert.equal((await call('/api/resources/mechanics','PATCH',{name:'Bancadas de manutenção',capacity:1})).status,200);
  assert.deepEqual(row(),original);
  assert.ok(!core.slots('review',day).some(slot=>slot.start>=original.start&&slot.start<original.end),'a vaga ocupada não é oferecida de novo');
  assert.throws(()=>core.book({customer_id:customer.id,vehicle_id:core.createVehicle({customer_id:customer.id,model:'Yamaha MT-03',plate:'XYZ9K88',year:'2023'}).id,service_id:'oil',day,time}),/não está mais disponível/);

  // A service without upcoming bookings may change type; once the booking is cancelled the service that had it may as well.
  assert.equal((await call('/api/services','POST',{id:'review',name:'Revisão',duration:120,price:45000,resource_id:'wash',active:true})).status,200);
  assert.equal(store.one('SELECT resource_id FROM services WHERE id=?','review').resource_id,'wash');
  assert.equal((await call('/api/appointments/'+booked.id,'PATCH',{status:'cancelled'})).status,200);
  assert.equal((await call('/api/services','POST',{id:'oil',name:'Troca de óleo',duration:60,price:8000,resource_id:'wash',active:true})).status,200);
  assert.equal(store.one('SELECT status,resource_id FROM appointments WHERE id=?',booked.id).status,'cancelled');
});

// ---------------------------------------------------------------------------------------------------------------------
// Matriz perfil × rota. Cada célula é uma chamada HTTP real, com a sessão do perfil: o esperado é o status da rota (200, ou 400 quando a
// regra de negócio recusa o corpo depois de o perfil passar pela guarda) para quem tem acesso e 403 para quem não tem.
// kodex = KodeX (admin na lista), manager = gerente, owner = admin antigo fora da lista (age como gerente), attendant, mechanic, stock.
// ---------------------------------------------------------------------------------------------------------------------
const PROFILES=['kodex','manager','owner','attendant','mechanic','stock'];
const EMAIL_OF={kodex:KODEX,manager:MANAGER,owner:OLD_OWNER,attendant:ATTENDANT,mechanic:MECHANIC,stock:STOCK};
const MANAGEMENT=['kodex','manager','owner'];                 // gestão: gerente, dono e KodeX
const FRONT=[...MANAGEMENT,'attendant'];                      // operação do balcão: atendente + tudo o que a gestão tem
const FLOOR=[...FRONT,'mechanic'];                            // balcão + mecânico
const INVENTORY=[...FRONT,'stock'];                           // balcão + estoque
const KODEX_ONLY=['kodex'];
const EVERYONE=[...PROFILES];

// Dados novos a cada chamada: as rotas gastam vagas, estoque e vínculos, então nenhuma célula reaproveita o que outra consumiu.
function fixtures({core,bot,store}){
  let seq=0;
  const f={};
  f.customer=(extra={})=>core.createCustomer({name:'Cliente Matriz '+(++seq),phone:'55119'+String(80000000+seq),...extra});
  f.vehicle=customer=>core.createVehicle({customer_id:customer.id,model:'Honda CG 160',plate:'MTX'+seq+'Z'+(++seq),year:'2024'});
  f.part=(stock=10)=>{const key=randomUUID();store.run('INSERT INTO parts(id,name,sku,compatibility,stock,price,minimum,is_demo) VALUES(?,?,?,?,?,?,?,?)',key,'Peça Matriz '+(++seq),'MTX-'+seq,'',stock,5000,2,0);return store.one('SELECT * FROM parts WHERE id=?',key);};
  f.quote=({demo=false,lines=true}={})=>{const customer=f.customer({is_demo:demo}),vehicle=f.vehicle(customer);return core.saveQuote({customer_id:customer.id,vehicle_id:vehicle.id,description:'Orçamento da matriz de perfis',lines:lines?[{kind:'service',description:'Revisão',quantity:1,unitPrice:5000}]:[]});};
  f.order=()=>{const q=f.quote({demo:true});store.run("UPDATE quotes SET status='sent' WHERE id=?",q.id);return core.approveQuote(q.id,q.customer_id,'demo');};
  f.appointment=()=>{const customer=f.customer(),vehicle=f.vehicle(customer),day=nextWorkday(core,'oil'),time=core.slots('oil',day)[0].time;return {customer,vehicle,day,time,row:core.book({customer_id:customer.id,vehicle_id:vehicle.id,service_id:'oil',day,time})};};
  f.conversation=()=>bot.conversation(f.customer({is_demo:true}).id,'demo');
  f.reservation=()=>core.reserve(f.part().id,f.customer().id,1);
  f.resource=()=>{const key=randomUUID();store.run('INSERT INTO resources(id,name,capacity) VALUES(?,?,?)',key,'Tipo Matriz '+(++seq),2);return key;};
  f.nextSlot=()=>{const customer=f.customer(),vehicle=f.vehicle(customer),day=nextWorkday(core,'oil'),time=core.slots('oil',day)[0].time;return {customer,vehicle,day,time};};
  return f;
}

// [rota, quem tem acesso, status esperado para quem tem acesso, corpo/URL]. Cabe ao teste de cobertura garantir que toda rota /api de server/app.js está aqui.
const ROUTES=[
  // --- operação: tudo o que o atendente faz ---
  ['GET /api/slots',EVERYONE,200,()=>({url:'/api/slots?service_id=oil&day=2099-01-05'})],
  ['POST /api/customers',FRONT,200,()=>({url:'/api/customers',body:{name:'Cliente Novo',phone:'55119'+String(60000000+Math.floor(Math.random()*9999999)),notes:''}})],
  ['PATCH /api/customers/:id',FRONT,200,f=>({url:'/api/customers/'+f.customer().id,body:{name:'Cliente Renomeado',notes:'obs'}})],
  ['POST /api/vehicles',FRONT,200,f=>({url:'/api/vehicles',body:{customer_id:f.customer().id,model:'Yamaha Fazer 250',plate:'MTY'+randomUUID().replace(/[^a-z0-9]/g,'').slice(0,4).toUpperCase(),year:'2022'}})],
  ['POST /api/services',FRONT,200,f=>({url:'/api/services',body:{name:'Serviço '+randomUUID().slice(0,8),duration:30,price:3000,resource_id:'mechanics'}})],
  ['POST /api/resources',FRONT,200,()=>({url:'/api/resources',body:{name:'Tipo '+randomUUID().slice(0,8),capacity:2}})],
  ['PATCH /api/resources/:id',FRONT,200,f=>({url:'/api/resources/'+f.resource(),body:{name:'Tipo '+randomUUID().slice(0,8),capacity:3}})],
  ['POST /api/parts',INVENTORY,200,()=>({url:'/api/parts',body:{name:'Peça '+randomUUID().slice(0,8),sku:'sku-'+randomUUID().slice(0,8),compatibility:'CG 160',stock:5,price:1500,minimum:1}})],
  ['POST /api/products',INVENTORY,400,()=>({url:'/api/products',body:{name:'Produto teste',sku:'TEST-'+randomUUID().slice(0,8),category:'',stock:2,price:100,minimum:1}})],
  ['POST /api/products/import',MANAGEMENT,400,()=>({url:'/api/products/import',body:{csv:'name,sku,price,stock,minimum\nProduto,SKU-TEST,1.00,2,1'}})],
  ['PATCH /api/retail-settings',MANAGEMENT,400,()=>({url:'/api/retail-settings',body:{deliveryEnabled:true,deliveryFeeAmount:500,pickupEnabled:true}})],
  ['PATCH /api/retail-orders/:id',MANAGEMENT,400,()=>({url:'/api/retail-orders/inexistente',body:{status:'separating'}})],
  ['PATCH /api/confeitaria-settings',MANAGEMENT,400,()=>({url:'/api/confeitaria-settings',body:{}})],
  ['POST /api/confeitaria-orders',MANAGEMENT,400,()=>({url:'/api/confeitaria-orders',body:{}})],
  ['PATCH /api/confeitaria-orders/:id',MANAGEMENT,400,()=>({url:'/api/confeitaria-orders/inexistente',body:{status:'confirmada'}})],
  ['POST /api/reservations',FRONT,200,f=>({url:'/api/reservations',body:{part_id:f.part().id,customer_id:f.customer().id,quantity:1}})],
  ['PATCH /api/reservations/:id',FRONT,200,f=>({url:'/api/reservations/'+f.reservation().id,body:{}})],
  ['POST /api/appointments',FRONT,200,f=>{const s=f.nextSlot();return {url:'/api/appointments',body:{customer_id:s.customer.id,vehicle_id:s.vehicle.id,service_id:'oil',day:s.day,time:s.time}};}],
  ['PATCH /api/appointments/:id',FRONT,200,f=>({url:'/api/appointments/'+f.appointment().row.id,body:{status:'cancelled'}})],
  ['POST /api/quotes',FLOOR,200,f=>({url:'/api/quotes',body:{customer_id:f.customer().id,description:'Orçamento criado pela matriz',lines:[]}})],
  ['POST /api/quotes/:id/send',FRONT,400,f=>({url:'/api/quotes/'+f.quote({lines:false}).id+'/send',body:{}})],
  ['POST /api/quotes/:id/demo-approve',FRONT,400,f=>({url:'/api/quotes/'+f.quote().id+'/demo-approve',body:{}})],
  ['PATCH /api/orders/:id',FLOOR,200,f=>({url:'/api/orders/'+f.order().id,body:{status:'in_progress'}})],
  ['POST /api/service-flow/:id/review',FRONT,400,()=>({url:'/api/service-flow/inexistente/review',body:{}})],
  ['POST /api/service-flow/:id/action',FLOOR,400,()=>({url:'/api/service-flow/inexistente/action',body:{}})],
  ['GET /api/conversations/:id/messages',FRONT,200,f=>({url:'/api/conversations/'+f.conversation().id+'/messages'})],
  ['PATCH /api/conversations/:id',FRONT,200,f=>({url:'/api/conversations/'+f.conversation().id,body:{human:true}})],
  ['POST /api/conversations/:id/send',FRONT,400,f=>({url:'/api/conversations/'+f.conversation().id+'/send',body:{text:''}})],
  ['POST /api/simulator/open',FRONT,400,f=>({url:'/api/simulator/open',body:{customer_id:f.customer().id}})],
  ['POST /api/simulator',FRONT,400,f=>({url:'/api/simulator',body:{customer_id:f.customer().id,text:'oi'}})],
  ['POST /api/simulator/new',FRONT,400,f=>({url:'/api/simulator/new',body:{customer_id:f.customer().id}})],
  ['DELETE /api/simulator/conversations/:id',FRONT,400,()=>({method:'DELETE',url:'/api/simulator/conversations/inexistente'})],
  ['GET /api/oil-changes',FRONT,200,()=>({url:'/api/oil-changes'})],
  ['POST /api/oil-changes',FRONT,400,()=>({url:'/api/oil-changes',body:{}})],
  ['GET /api/media/:id',FLOOR,404,()=>({url:'/api/media/inexistente'})],
  ['GET /api/whatsapp',FRONT,200,()=>({url:'/api/whatsapp'})],
  ['POST /api/whatsapp/start',FRONT,200,()=>({url:'/api/whatsapp/start',body:{}})],
  ['POST /api/whatsapp/restart',FRONT,200,()=>({url:'/api/whatsapp/restart',body:{}})],
  ['POST /api/whatsapp/disconnect',FRONT,200,()=>({url:'/api/whatsapp/disconnect',body:{}})],
  ['POST /api/whatsapp/resume',FRONT,200,()=>({url:'/api/whatsapp/resume',body:{}})],
  ['POST /api/whatsapp/activate',FRONT,200,()=>({url:'/api/whatsapp/activate',body:{}})],
  // --- gestão e configuração: o atendente NÃO entra ---
  ['PATCH /api/settings',MANAGEMENT,200,()=>({url:'/api/settings',body:COMPANY})],
  ['GET /api/insights',MANAGEMENT,200,()=>({url:'/api/insights'})],
  ['GET /api/campaigns',MANAGEMENT,200,()=>({url:'/api/campaigns'})],
  ['POST /api/campaigns',MANAGEMENT,400,()=>({url:'/api/campaigns',body:{}})],
  ['POST /api/campaigns/suggest',MANAGEMENT,400,()=>({url:'/api/campaigns/suggest',body:{}})],
  ['POST /api/campaigns/:id/preview',MANAGEMENT,400,()=>({url:'/api/campaigns/inexistente/preview',body:{}})],
  ['POST /api/campaigns/:id/launch',MANAGEMENT,400,()=>({url:'/api/campaigns/inexistente/launch',body:{}})],
  ['POST /api/campaigns/:id/cancel',MANAGEMENT,400,()=>({url:'/api/campaigns/inexistente/cancel',body:{}})],
  ['PATCH /api/contact-preferences/:id',MANAGEMENT,400,()=>({url:'/api/contact-preferences/inexistente',body:{}})],
  ['POST /api/customers/import/preview',MANAGEMENT,200,()=>({url:'/api/customers/import/preview',body:{content:'nome;telefone\nMatriz;61988881111',format:'csv'}})],
  ['POST /api/customers/import',MANAGEMENT,200,()=>({url:'/api/customers/import',body:{content:'nome;telefone\nMatriz;619'+String(10000000+Math.floor(Math.random()*89999999)),format:'csv'}})],
  ['POST /api/orders/:id/payment',MANAGEMENT,200,f=>({url:'/api/orders/'+f.order().id+'/payment',body:{method:'pix'}})],
  ['GET /api/export',MANAGEMENT,200,()=>({url:'/api/export'})],
  ['POST /api/demo',FRONT,200,()=>({url:'/api/demo',body:{}})]
];
// Rotas /api que não pedem perfil: públicas, de sessão ou de leitura do estado (o conteúdo do /api/state por perfil é testado à parte).
const OPEN_ROUTES=['GET /api/health','GET /api/session','POST /api/setup','POST /api/login','POST /api/logout','POST /api/password/forgot','POST /api/password/reset','POST /api/support/accept','GET /api/state','GET /api/public/catalogo'];
const GESTAO=ROUTES.filter(([route])=>/\/(settings|insights|campaigns|contact-preferences|payment|export|products\/import|customers\/import|retail-orders|retail-settings|confeitaria-orders|confeitaria-settings)\b/.test(route)).map(([route])=>route);

async function runMatrix(t,routes){
  const world=await boot(t),f=fixtures(world),callers={};
  for(const p of PROFILES)callers[p]=await world.as(EMAIL_OF[p]);
  for(const [route,who,okStatus,build] of routes){
    const [method]=route.split(' ');
    for(const p of PROFILES){
      const {url,body}=build(f),res=await callers[p](url,method,body),expected=who.includes(p)?okStatus:403;
      assert.equal(res.status,expected,`${p} ${route} → esperado ${expected}, veio ${res.status}: ${(await res.clone().text()).slice(0,200)}`);
    }
  }
  return world;
}

test('matriz perfil × rota (operação): atendente, gerente, dono e KodeX operam; mecânico e estoque só o que já podiam',async t=>{
  const operation=ROUTES.filter(([route])=>!GESTAO.includes(route)&&route!=='POST /api/demo');
  await runMatrix(t,operation);
});

test('matriz perfil × rota (gestão e configuração): o atendente recebe 403 em tudo; gerente, dono e KodeX passam',async t=>{
  const management=ROUTES.filter(([route])=>GESTAO.includes(route)||route==='POST /api/demo');
  const world=await runMatrix(t,management);
  // O atendente barrado não alterou nada: a empresa, as campanhas e a trilha continuam como estavam.
  assert.equal(world.store.one("SELECT COUNT(*) n FROM audit WHERE action='business_export'").n,3,'só kodex, gerente e dono exportaram');
  assert.equal(world.store.one("SELECT COUNT(*) n FROM audit WHERE action='payment_recorded'").n,3);
});

test('gerente, dono e KodeX têm tudo o que o atendente tem em toda rota (gerente ⊇ atendente), e o atendente nunca recebe rota de gestão',()=>{
  for(const [route,who] of ROUTES){
    if(who.includes('attendant'))for(const p of MANAGEMENT)assert.ok(who.includes(p),`${p} não pode ter menos que o atendente em ${route}`);
    assert.ok(who.includes('kodex'),`a KodeX tem tudo na oficina: ${route}`);
  }
  assert.ok(GESTAO.length>=9,'a lista de rotas de gestão foi reconhecida');
  for(const route of GESTAO)assert.ok(!ROUTES.find(([r])=>r===route)[1].includes('attendant'),`o atendente não entra em ${route}`);
  assert.deepEqual(ROUTES.find(([r])=>r==='POST /api/whatsapp/disconnect')[1],FRONT,'desconectar segue a regra de conectar');
  assert.deepEqual(ROUTES.find(([r])=>r==='POST /api/whatsapp/resume')[1],FRONT,'reativar segue a regra de conectar');
  assert.deepEqual(ROUTES.find(([r])=>r==='POST /api/whatsapp/activate')[1],FRONT,'ativar segue a regra de conectar');
});

test('toda rota /api de server/app.js está classificada na matriz perfil × rota (uma rota nova sem classificação derruba este teste)',()=>{
  const source=fs.readFileSync(new URL('../server/app.js',import.meta.url),'utf8');
  const found=[...source.matchAll(/app\.(get|post|put|patch|delete)\(\s*'(\/api[^']*)'/g)].map(m=>`${m[1].toUpperCase()} ${m[2]}`);
  assert.ok(found.length>=45,'as rotas foram lidas');
  const known=new Set([...ROUTES.map(([route])=>route),...OPEN_ROUTES]);
  assert.deepEqual(found.filter(route=>!known.has(route)),[],'rotas sem classificação na matriz');
  const declared=new Set(found);
  assert.deepEqual(ROUTES.map(([route])=>route).filter(route=>!declared.has(route)),[],'linhas da matriz sem rota correspondente');
});

test('peças: o atendente cadastra e altera; o estoque, o gerente, o dono e a KodeX também; o mecânico não e nada é gravado',async t=>{
  const {as,store}=await boot(t);
  let n=0;
  for(const email of [ATTENDANT,STOCK,MANAGER,OLD_OWNER,KODEX]){
    const call=await as(email),tag=String(++n);
    const created=await call('/api/parts','POST',{name:'Corrente '+tag,sku:'cor-'+tag,compatibility:'CG 160',stock:5,price:12000,minimum:1});
    assert.equal(created.status,200,`${email} cadastra peça: ${await created.clone().text()}`);
    const row=store.one('SELECT * FROM parts WHERE sku=?','COR-'+tag);
    assert.ok(row,'a peça foi gravada com o SKU em maiúsculas');
    assert.equal(row.stock,5);
    assert.equal(store.one('SELECT delta FROM stock_moves WHERE part_id=?',row.id).delta,5,'o saldo inicial entra como movimento');
    const changed=await call('/api/parts','POST',{id:row.id,name:'Corrente '+tag+' reforçada',sku:'cor-'+tag,compatibility:'CG 160',stock:8,price:13000,minimum:2});
    assert.equal(changed.status,200,`${email} altera peça`);
    assert.deepEqual({...store.one('SELECT name,stock,price,minimum FROM parts WHERE id=?',row.id)},{name:'Corrente '+tag+' reforçada',stock:8,price:13000,minimum:2});
    const state=await (await call('/api/state')).json();
    assert.equal(state.parts.find(p=>p.id===row.id)?.available,8,'a peça aparece no estado com o saldo disponível');
    assert.equal((await call('/api/parts','POST',{name:'Inválida',sku:'x-'+tag,stock:-1,price:1})).status,400,'saldo negativo é recusado');
    assert.equal((await call('/api/parts','POST',{id:row.id,name:'Demo',sku:'cor-'+tag,stock:8,price:13000,is_demo:true})).status,400,'a categoria DEMO não muda');
  }
  assert.ok(store.all("SELECT id FROM audit WHERE action='part_saved'").length>=10);
  const parts=store.one('SELECT COUNT(*) n FROM parts').n,moves=store.one('SELECT COUNT(*) n FROM stock_moves').n;
  const mechanic=await as(MECHANIC);
  assert.equal((await mechanic('/api/parts','POST',{name:'Intruso',sku:'int-1',stock:1,price:1})).status,403);
  const existing=store.one('SELECT id,stock FROM parts LIMIT 1');
  assert.equal((await mechanic('/api/parts','POST',{id:existing.id,name:'Intruso',sku:'int-2',stock:999,price:1})).status,403);
  assert.equal(store.one('SELECT COUNT(*) n FROM parts').n,parts);
  assert.equal(store.one('SELECT COUNT(*) n FROM stock_moves').n,moves);
  assert.equal(store.one('SELECT stock FROM parts WHERE id=?',existing.id).stock,existing.stock);
});

test('o /api/state entrega ao atendente tudo o que ele opera e ao mecânico e ao estoque somente o que já entregava',async t=>{
  const world=await boot(t),f=fixtures(world),{as}=world;
  const customer=f.customer(),vehicle=f.vehicle(customer),part=f.part(),reservation=f.reservation(),booked=f.appointment(),quote=f.quote(),order=f.order(),conversation=f.conversation();
  const manager=await as(MANAGER);
  assert.equal((await manager('/api/parts','POST',{name:'Peça para a trilha',sku:'trilha-1',stock:1,price:1})).status,200,'gera um evento na trilha');
  const states={};
  for(const p of PROFILES)states[p]=await (await (await as(EMAIL_OF[p]))('/api/state')).json();

  for(const p of FRONT){
    const s=states[p];
    assert.ok(s.customers.some(x=>x.id===customer.id),`${p} vê clientes`);
    assert.ok(s.vehicles.some(x=>x.id===vehicle.id),`${p} vê motos`);
    assert.ok(s.parts.some(x=>x.id===part.id&&typeof x.available==='number'),`${p} vê peças com saldo disponível`);
    assert.ok(s.reservations.some(x=>x.id===reservation.id),`${p} vê reservas`);
    assert.ok(s.appointments.some(x=>x.id===booked.row.id),`${p} vê a agenda`);
    assert.ok(s.quotes.some(x=>x.id===quote.id),`${p} vê orçamentos`);
    assert.ok(s.orders.some(x=>x.id===order.id),`${p} vê ordens de serviço`);
    assert.ok(s.conversations.some(x=>x.id===conversation.id),`${p} vê conversas`);
    assert.ok(Array.isArray(s.serviceFlows),`${p} recebe os fluxos de serviço`);
    assert.ok(s.resources.length&&s.services.length,`${p} vê serviços e tipos de agendamento`);
    assert.notEqual(s.attendance,null,`${p} recebe o resumo do atendimento`);
    assert.ok('qr' in s.whatsapp===false&&s.whatsapp.status,`${p} vê o status do WhatsApp, nunca o QR`);
  }
  // Gestão: trilha de atividade só para gerente, dono e KodeX; o atendente não recebe.
  for(const p of MANAGEMENT)assert.ok(states[p].audit.length>=1,`${p} recebe a trilha`);
  for(const p of ['attendant','mechanic','stock']){assert.deepEqual(states[p].audit,[],`${p} não recebe a trilha`);assert.deepEqual(states[p].jobs,[],`${p} não recebe os envios automáticos`);}
  // Mecânico e estoque: sem conversas nem resumo de atendimento; o estoque não recebe fluxos; o mecânico recebe os fluxos (como hoje).
  for(const p of ['mechanic','stock']){assert.deepEqual(states[p].conversations,[],`${p} não recebe conversas`);assert.equal(states[p].attendance,null,`${p} não recebe o resumo do atendimento`);}
  assert.deepEqual(states.stock.serviceFlows,[]);
  assert.ok(Array.isArray(states.mechanic.serviceFlows));
  for(const p of ['mechanic','stock'])assert.ok(states[p].parts.some(x=>x.id===part.id)&&states[p].orders.some(x=>x.id===order.id),`${p} continua lendo peças e ordens como antes`);
});

