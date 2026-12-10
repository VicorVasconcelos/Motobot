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
  const {app}=createApp(store),server=createServer(app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  async function as(email){
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password:PASSWORD})});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    return (url,method='GET',body)=>fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  }
  return {as};
}

const CONFIG_ROUTES=[
  ['PATCH','/api/settings',{aiProvider:'openai'}],
  ['POST','/api/ai/models',{provider:'anthropic',key:'x'}],
  ['POST','/api/ai/test',{provider:'anthropic',model:'m',key:'x'}],
  ['POST','/api/ai/test-flow',{}],
  ['GET','/api/memory'],
  ['POST','/api/users',{name:'Novo',email:'novo@x.co',password:PASSWORD,role:'attendant'}],
  ['PATCH','/api/users/qualquer',{active:false}],
  ['POST','/api/services',{name:'Servico',duration:30,price:1000,resource_id:'x'}],
  ['PATCH','/api/resources/qualquer',{capacity:2}],
  ['POST','/api/whatsapp/disconnect',{}],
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
  assert.deepEqual(state.users,[]);
  assert.deepEqual(state.audit,[]);
  assert.ok(state.settings.name&&state.settings.profile);
});

test('configuration, AI and platform routes answer 403 to clients and attendants, and work for KodeX',async t=>{
  const {as}=await boot(t),owner=await as('dono@oficina.test'),attendant=await as('atendente@oficina.test'),kodex=await as('kodex@kodex.test');
  for(const [method,url,body] of CONFIG_ROUTES){
    for(const [who,call] of [['dono',owner],['atendente',attendant]]){
      const response=await call(url,method,body),text=await response.text();
      assert.equal(response.status,403,`${who} ${method} ${url}`);
      assert.ok(!text.includes(SECRET)&&!/Error:|at \S+\.js/.test(text),`${who} ${method} ${url} resposta técnica`);
    }
  }
  const state=await (await kodex('/api/state')).json();
  assert.equal(state.user.kodex,true);
  assert.equal(state.settings.aiProvider,'anthropic');
  assert.equal(state.settings.hasApiKey,true);
  assert.ok(!JSON.stringify(state).includes(SECRET));
  assert.equal((await kodex('/api/memory')).status,200);
  assert.equal((await kodex('/api/backup')).status,200);
  assert.ok(state.users.length>=3);
});
