import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createStore} from '../server/db.js';
import {createApp} from '../server/app.js';
import {createAuth} from '../server/auth.js';

const SECRET='sk-ant-segredo-do-provedor-123456';
const PASSWORD='senha-bem-longa-123';

async function boot(t){
  process.env.KODEX_ADMIN_EMAILS='kodex@kodex.test';
  t.after(()=>{delete process.env.KODEX_ADMIN_EMAILS;});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-sep-')),store=createStore(dir),auth=createAuth(store);
  store.saveSettings({aiProvider:'anthropic',aiModel:'claude-secreto-modelo',aiKey:SECRET,personality:'REGRA-SECRETA-DA-ASSISTENTE',aiEnabled:false});
  auth.createUser({name:'Equipe KodeX',email:'kodex@kodex.test',password:PASSWORD,role:'admin'},{allowKodex:true});
  auth.createUser({name:'Dono da Oficina',email:'dono@oficina.test',password:PASSWORD,role:'admin'});
  auth.createUser({name:'Atendente',email:'atendente@oficina.test',password:PASSWORD,role:'attendant'});
  const {app,core}=createApp(store),server=createServer(app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  async function as(email){
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password:PASSWORD})});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    return (url,method='GET',body)=>fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  }
  return {as,store,core};
}

const CONFIG_ROUTES=[
  ['PATCH','/api/settings',{name:'Outro nome'}],
  ['POST','/api/whatsapp/disconnect',{}]
];
// Served only by the master panel now: the workshop answers 404 to everybody, KodeX included.
const MASTER_ONLY_ROUTES=[
  ['GET','/api/memory'],
  ['POST','/api/users',{name:'Novo',email:'novo@x.co',password:PASSWORD,role:'attendant'}],
  ['PATCH','/api/users/qualquer',{active:false}],
  ['GET','/api/backup']
];

test('a client administrator never receives AI provider, model, key flag, persona or user lists',async t=>{
  const {as}=await boot(t),client=await as('dono@oficina.test');
  for(const url of ['/api/state','/api/export']){
    const response=await client(url),text=await response.text();
    assert.equal(response.status,200,url);
    for(const secret of [SECRET,'claude-secreto-modelo','REGRA-SECRETA-DA-ASSISTENTE','hasApiKey','aiProvider','aiModel','personality','replyScope'])assert.ok(!text.includes(secret),`${url} vazou ${secret}`);
  }
  const state=await (await client('/api/state')).json();
  assert.equal(state.user.kodex,false);
  assert.equal(state.user.role,'manager','um administrador que não é da equipe KodeX age como gerente');
  assert.deepEqual(state.users,[]);
  assert.ok(Array.isArray(state.audit),'o gerente recebe a trilha de atividade');
  assert.ok(state.settings.name&&state.settings.profile);
});

test('KodeX-only routes answer 403 to the owner and the attendant, and the master-only routes no longer exist in the workshop',async t=>{
  const {as}=await boot(t),owner=await as('dono@oficina.test'),attendant=await as('atendente@oficina.test'),kodex=await as('kodex@kodex.test');
  for(const [method,url,body] of CONFIG_ROUTES){
    for(const [who,call] of [['atendente',attendant],...(url==='/api/whatsapp/disconnect'?[['dono',owner]]:[])]){
      const response=await call(url,method,body),text=await response.text();
      assert.equal(response.status,403,`${who} ${method} ${url}`);
      assert.ok(!text.includes(SECRET)&&!/Error:|at \S+\.js/.test(text),`${who} ${method} ${url} resposta técnica`);
    }
  }
  for(const [method,url,body] of MASTER_ONLY_ROUTES)for(const [who,call] of [['dono',owner],['atendente',attendant],['KodeX',kodex]])assert.equal((await call(url,method,body)).status,404,`${who} ${method} ${url} não existe mais na oficina`);
  const state=await (await kodex('/api/state')).json();
  assert.equal(state.user.kodex,true);
  const settingsText=JSON.stringify(state.settings);
  for(const field of ['aiProvider','aiModel','aiKey','aiEnabled','hasApiKey','personality','autoReply','replyScope','testPhone'])assert.ok(!(field in state.settings),`nem a KodeX recebe ${field} na oficina`);
  for(const secret of [SECRET,'claude-secreto-modelo','REGRA-SECRETA-DA-ASSISTENTE'])assert.ok(!settingsText.includes(secret),'a configuração de IA não aparece na oficina');
  assert.equal(state.settings.name.length>0,true,'o restante da configuração continua visível para a KodeX');
  assert.ok(!JSON.stringify(state).includes(SECRET));
  assert.deepEqual(state.users,[],'a gestão de usuários é só do Painel mestre');
});

test('the workshop refuses every AI setting, even from KodeX, and keeps what the master saved',async t=>{
  const {as,store}=await boot(t),kodex=await as('kodex@kodex.test'),owner=await as('dono@oficina.test');
  const before=store.settings();
  const attempts={aiEnabled:true,aiProvider:'openai',aiKey:'sk-nova-chave-0123456789',aiModel:'outro-modelo',personality:'Nova regra',autoReply:true,replyScope:'all',testPhone:'5511999990000'};
  for(const [field,value] of Object.entries(attempts)){
    const alone=await kodex('/api/settings','PATCH',{[field]:value}),mixed=await kodex('/api/settings','PATCH',{name:'Nome que não deve gravar',[field]:value});
    for(const response of [alone,mixed]){
      assert.equal(response.status,400,field);
      const text=await response.text();
      assert.match(JSON.parse(text).error,/Painel mestre/,field);
      assert.ok(!text.includes(SECRET)&&!text.includes('sk-nova-chave'),'a resposta não repete chaves');
    }
  }
  assert.deepEqual(store.settings(),before,'nada foi gravado pelas tentativas');

  const saved=await kodex('/api/settings','PATCH',{name:'Oficina Renomeada'});
  assert.equal(saved.status,200);
  const body=await saved.json();
  assert.equal(body.name,'Oficina Renomeada');
  for(const field of ['aiProvider','aiModel','aiKey','aiEnabled','hasApiKey','personality','autoReply','replyScope','testPhone'])assert.ok(!(field in body),`a resposta não traz ${field}`);
  const after=store.settings();
  assert.equal(after.name,'Oficina Renomeada');
  for(const field of ['aiProvider','aiModel','aiKey','aiEnabled','personality','autoReply','replyScope','testPhone'])assert.equal(after[field],before[field],`${field} segue como o mestre gravou`);
  const operational=await kodex('/api/settings','PATCH',{name:'Outro nome',welcome:'Olá! Bem-vindo à oficina.',reminderHours:5});
  assert.equal(operational.status,400,'mensagens e lembretes também são do Painel mestre');
  assert.match((await operational.json()).error,/Painel mestre/);
  assert.equal(store.settings().name,'Oficina Renomeada');
  assert.equal(store.settings().reminderHours,before.reminderHours);

  for(const [who,call] of [['KodeX',kodex],['dono',owner]])for(const url of ['/api/ai/models','/api/ai/test','/api/ai/test-flow']){
    const response=await call(url,'POST',{provider:'anthropic',apiKey:'sk-qualquer-chave-123456',model:'m'});
    assert.equal(response.status,404,`${who} ${url} não existe mais na oficina`);
  }
});

test('the presentation mode is set only in the master panel: the workshop refuses it and never changes the master-set scope',async t=>{
  const {as,store,core}=await boot(t),kodex=await as('kodex@kodex.test'),owner=await as('dono@oficina.test');
  const demo=core.createCustomer({name:'Cliente Demo',phone:'5511900000000',is_demo:true});
  store.saveSettings({testPhone:'5511999990000',replyScope:'test'});   // what the master panel saves
  const before=store.settings();

  for(const [who,call] of [['KodeX',kodex],['dono',owner]]){
    for(const body of [{demoWhatsApp:true,demoCustomerId:demo.id},{demoWhatsApp:false},{demoCustomerId:demo.id}]){
      const response=await call('/api/settings','PATCH',body);
      assert.equal(response.status,400,`${who} ${JSON.stringify(body)}`);
      assert.match((await response.json()).error,/Painel mestre/);
    }
  }
  assert.deepEqual(store.settings(),before,'nada foi gravado pelas tentativas');

  store.saveSettings({replyScope:'all',demoWhatsApp:true,demoCustomerId:demo.id});   // the master changes it later: the workshop keeps saving its own data
  const unrelated=await kodex('/api/settings','PATCH',{name:'Oficina com novo nome'});
  assert.equal(unrelated.status,200);
  const kept=store.settings();
  assert.equal(kept.name,'Oficina com novo nome');
  assert.equal(kept.replyScope,'all','a oficina não força o alcance de volta');
  assert.equal(kept.testPhone,'5511999990000');
  assert.equal(kept.demoWhatsApp,true,'a oficina não desliga a apresentação');
  assert.equal(kept.demoCustomerId,demo.id);
  assert.equal(kept.aiKey,SECRET);
});
