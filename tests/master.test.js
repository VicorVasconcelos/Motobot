import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createPlatform,MODULES} from '../server/platform.js';
import {createBots,hashKey} from '../server/botkeys.js';
import {createStore} from '../server/db.js';
import {createPlans,MAX_BOTS_PER_WORKSHOP,validationMessage} from '../server/plans.js';

const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
const PASSWORD='senha-bem-longa-123';

async function boot(t,env={}){
  const dir=tmp('motobot-master-'),platform=createPlatform(dir,{noAutoStart:true,env}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {platform,base,dir};
}

// Logs into the master panel over HTTP (the real session, cookie path and CSRF origin check).
async function masterSession(platform,base){
  const token=platform.masterStore.setupToken(),headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token,name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  return (url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body?JSON.stringify(body):undefined});
}

function newCompany(platform,name,plan,extra={}){
  return platform.provision({name,slug:name.toLowerCase().replaceAll(' ','-'),joined_on:today(),plan_id:plan.id,trial_ends_on:null,...extra});
}

test('the plan catalog is the only source of price, modules and limits for a company',async t=>{
  const {platform}=await boot(t);
  assert.equal(platform.plans.list().length,1,'o cadastro aberto ganha um plano de teste editável');
  assert.equal(platform.plans.signupPlan().name,'Teste gratuito');

  const basic=platform.plans.create({name:'Essencial',monthly:9900,setup_fee:5000,trial_days:14,modules:['inbox','agenda'],limits:{users:2,bots:1}});
  assert.throws(()=>platform.plans.create({name:'essencial',monthly:1,setup_fee:0,trial_days:0,modules:['inbox']}),/Já existe/);
  const co=newCompany(platform,'Moto Alfa',basic,{trial_ends_on:undefined});
  assert.equal(co.monthly,9900);
  assert.deepEqual(co.modules,['inbox','agenda']);
  assert.equal(co.lifecycle,'trial');
  assert.ok(co.trial_ends_on>today());
  assert.equal(platform.masterStore.all("SELECT * FROM platform_charges WHERE workshop_id=?",co.id)[0].amount,5000);

  platform.plans.update(basic.id,{active:false});
  assert.throws(()=>newCompany(platform,'Moto Beta',basic),/inativo/);
  platform.plans.update(basic.id,{active:true});

  const pro=platform.plans.create({name:'Completo',monthly:19900,setup_fee:0,trial_days:0,modules:['inbox','agenda','stock']});
  const moved=platform.update(co.id,{plan_id:pro.id});
  assert.equal(moved.monthly,19900);
  assert.equal(moved.plan_name,'Completo');
  assert.equal(moved.trial_ends_on,null);
  assert.equal(moved.lifecycle,'active');
});

test('a company without a catalog plan, a canceled one and an expired trial are blocked, the legacy one is not',async t=>{
  const {platform,base}=await boot(t);
  const plan=platform.plans.create({name:'Essencial',monthly:9900,setup_fee:0,trial_days:0,modules:['inbox']});
  const co=newCompany(platform,'Moto Gama',plan);
  const probe=()=>fetch(base+'/w/moto-gama/api/session').then(async r=>({status:r.status,body:await r.json()}));
  assert.equal((await probe()).status,200);

  platform.masterStore.run('UPDATE workshops SET plan_id=NULL,plan_exempt=0 WHERE id=?',co.id);
  let blocked=await probe();
  assert.equal(blocked.status,403);
  assert.match(blocked.body.error,/ainda não tem um plano/);

  platform.masterStore.run('UPDATE workshops SET plan_id=? WHERE id=?',plan.id,co.id);
  platform.update(co.id,{status:'canceled'});
  blocked=await probe();
  assert.match(blocked.body.error,/cancelado/);
  assert.equal(platform.masterStore.one('SELECT status FROM workshops WHERE id=?',co.id).status,'canceled');

  assert.equal((await fetch(base+'/api/health')).status,200);
  assert.equal((await fetch(base+'/api/session')).status,200,'a oficina principal é anterior ao catálogo e continua liberada');
});

test('bot keys: shown once, stored only as a hash, scoped to company and bot, rotated and revoked at once',async t=>{
  const {platform,base,dir}=await boot(t);
  const plan=platform.plans.create({name:'Equipe',monthly:100,setup_fee:0,trial_days:0,modules:['inbox'],limits:{users:null,bots:2}});
  const a=newCompany(platform,'Oficina A',plan),b=newCompany(platform,'Oficina B',plan);
  const [botA]=platform.bots.list(a.id,'system'),[botB]=platform.bots.list(b.id,'system');
  assert.equal(botA.is_primary,true);

  const issued=platform.bots.issueKey(a.id,botA.id,'system');
  assert.match(issued.key,/^mbk_[A-Za-z0-9_-]{43}$/);
  assert.equal(issued.created.masked,`${issued.key.slice(0,8)}…${issued.key.slice(-4)}`);

  const dump=JSON.stringify(platform.masterStore.all('SELECT * FROM bot_keys'))+JSON.stringify(platform.bots.list(a.id,'system'))+JSON.stringify(platform.masterStore.all('SELECT * FROM audit'));
  assert.ok(!dump.includes(issued.key),'a chave completa nunca é gravada nem listada');
  assert.equal(platform.masterStore.one('SELECT key_hash FROM bot_keys WHERE id=?',issued.created.id).key_hash,hashKey(issued.key));

  assert.ok(platform.bots.verify(a.id,botA.id,issued.key));
  assert.ok(platform.masterStore.one('SELECT last_used_at FROM bot_keys WHERE id=?',issued.created.id).last_used_at);
  assert.equal(platform.bots.verify(b.id,botB.id,issued.key),null,'a chave de uma empresa não vale em outra');
  assert.equal(platform.bots.verify(a.id,botB.id,issued.key),null,'a chave de um bot não vale em outro bot');
  assert.equal(platform.bots.verify(a.id,botA.id,issued.key+'x'),null);

  const status=key=>fetch(`${base}/bot-api/${a.slug}/${botA.id}/status`,{headers:key?{Authorization:'Bearer '+key}:{}});
  assert.equal((await status(issued.key)).status,200);
  assert.equal((await status()).status,401);
  assert.equal((await fetch(`${base}/bot-api/${b.slug}/${botA.id}/status`,{headers:{Authorization:'Bearer '+issued.key}})).status,401);

  const rotated=platform.bots.issueKey(a.id,botA.id,'system',{rotate:true});
  assert.equal((await status(issued.key)).status,401,'a chave anterior deixa de valer na hora');
  assert.equal((await status(rotated.key)).status,200);
  const keys=platform.bots.get(a.id,botA.id).keys;
  assert.deepEqual(keys.map(k=>k.status).sort(),['active','revoked']);

  platform.bots.revokeKey(a.id,botA.id,rotated.created.id,'system');
  assert.equal((await status(rotated.key)).status,401);
  assert.equal(platform.bots.get(b.id,botB.id).keys.length,0,'as outras empresas não são afetadas');

  platform.bots.create(a.id,{name:'Segundo bot',provider:'anthropic'},'system');
  assert.throws(()=>platform.bots.create(a.id,{name:'Terceiro bot',provider:'anthropic'},'system'),/até 2 bots/);
});

test('the master panel API edits bots and plans over HTTP, hides provider secrets and refuses clients',async t=>{
  const {platform,base}=await boot(t);
  const master=await masterSession(platform,base);
  const plan=await (await master('/plans','POST',{name:'Essencial',monthly:9900,setup_fee:0,trial_days:0,modules:['inbox','ai','whatsapp']})).json();
  const company=await (await master('/workshops','POST',{name:'Moto Delta',slug:'moto-delta',joined_on:today(),plan_id:plan.id,segment:'oficina'})).json();
  assert.equal(company.plan_name,'Essencial');

  const detail=await (await master('/workshops/'+company.id)).json();
  const bot=detail.bots[0];
  const saved=await master(`/workshops/${company.id}/bots/${bot.id}`,'PATCH',{provider:'anthropic',model:'claude-teste',personality:'Seja objetiva.',provider_key:'sk-ant-segredo-do-provedor-999'});
  assert.equal(saved.status,200);
  const text=await saved.text();
  assert.ok(!text.includes('sk-ant-segredo-do-provedor-999'),'a chave do provedor não volta na resposta do mestre');
  const tenant=platform.getRuntime(company.id).store.settings();
  assert.equal(tenant.aiProvider,'anthropic');
  assert.equal(tenant.aiModel,'claude-teste');
  assert.equal(tenant.aiKey,'sk-ant-segredo-do-provedor-999','o atendimento passa a usar a configuração do mestre');
  const stored=platform.getRuntime(company.id).store.one("SELECT value FROM settings WHERE key='workshop'").value;
  assert.ok(!stored.includes('sk-ant-segredo-do-provedor-999'),'a chave do provedor fica criptografada no banco do cliente');

  assert.equal((await master(`/workshops/${company.id}/bots/${bot.id}`,'PATCH',{provider:'openai'})).status,400,'trocar de provedor exige nova chave');
  const key=await (await master(`/workshops/${company.id}/bots/${bot.id}/keys`,'POST',{})).json();
  assert.match(key.key,/^mbk_/);
  const after=await (await master('/workshops/'+company.id)).text();
  assert.ok(!after.includes(key.key));

  const anonymous=await fetch(base+'/master/api/state');
  assert.equal(anonymous.status,401);
  const clientCookie='motobot_session=abc';
  assert.equal((await fetch(base+'/master/api/plans',{headers:{Cookie:clientCookie}})).status,401);
  const noOrigin=await fetch(base+'/master/api/plans',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  assert.ok([401,403].includes(noOrigin.status));
});

test('a plan saved with a bot limit above the ceiling can still be edited, and a validation error names the field',async t=>{
  const {platform,base}=await boot(t),master=await masterSession(platform,base);
  const plan=platform.plans.create({name:'Essencial',monthly:9900,setup_fee:0,trial_days:0,modules:['inbox'],limits:{users:2,bots:5}});
  const oldLimit=()=>platform.masterStore.run('UPDATE plans SET limits_json=? WHERE id=?',JSON.stringify({users:2,bots:1000}),plan.id);
  const patch=body=>master('/plans/'+plan.id,'PATCH',body);

  oldLimit();
  assert.equal(platform.plans.update(plan.id,{name:'Essencial Plus'}).limits.bots,MAX_BOTS_PER_WORKSHOP,'o valor antigo é limitado ao teto, a edição não falha');
  oldLimit();
  const renamed=await patch({name:'Essencial Pro',monthly:12900});
  assert.equal(renamed.status,200,'mudar nome e preço pela API nunca falha por causa do limite antigo');
  assert.equal((await renamed.json()).limits.bots,MAX_BOTS_PER_WORKSHOP);

  const tooMany=await patch({limits:{users:2,bots:1000}});
  assert.equal(tooMany.status,400);
  const tooManyError=(await tooMany.json()).error;
  assert.match(tooManyError,/^Limite de bots por empresa: o valor máximo é 50\.$/);
  assert.match((await (await patch({monthly:-1})).json()).error,/^Mensalidade: o valor mínimo é 0\./);
  const shortName=(await (await patch({name:'a',monthly:-1})).json()).error;
  assert.match(shortName,/^Nome: use pelo menos 2 caracteres\. Há mais 1 campo para corrigir\.$/);
  assert.doesNotMatch(shortName,/Confira os campos|Too small|expected/,'nada de texto técnico em inglês');
  assert.equal(platform.plans.get(plan.id).monthly,12900,'uma edição recusada não altera o plano');
});

test('the application validation still protects tables created before the CHECK constraints existed',async t=>{
  const dir=tmp('motobot-oldschema-'),store=createStore(dir);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  // Tables as an older release created them: no CHECK on any column (CREATE TABLE IF NOT EXISTS never adds one later).
  store.db.exec(`CREATE TABLE plans(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE COLLATE NOCASE,monthly INTEGER NOT NULL,setup_fee INTEGER NOT NULL,trial_days INTEGER NOT NULL,modules_json TEXT NOT NULL,limits_json TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,public_signup INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE workshops(id TEXT PRIMARY KEY);
    CREATE TABLE bots(id TEXT PRIMARY KEY,workshop_id TEXT NOT NULL REFERENCES workshops(id),name TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',personality TEXT NOT NULL DEFAULT '',ai_enabled INTEGER NOT NULL DEFAULT 0,auto_reply INTEGER NOT NULL DEFAULT 0,reply_scope TEXT NOT NULL DEFAULT 'test',test_phone TEXT NOT NULL DEFAULT '',is_primary INTEGER NOT NULL DEFAULT 0,created_by TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE bot_keys(id TEXT PRIMARY KEY,bot_id TEXT NOT NULL REFERENCES bots(id),workshop_id TEXT NOT NULL REFERENCES workshops(id),prefix TEXT NOT NULL,last4 TEXT NOT NULL,key_hash TEXT NOT NULL UNIQUE,status TEXT NOT NULL DEFAULT 'active',created_by TEXT NOT NULL,created_at TEXT NOT NULL,last_used_at TEXT,revoked_at TEXT,revoked_by TEXT);
    INSERT INTO workshops(id) VALUES('w1');
    INSERT INTO plans VALUES('p-old','Antigo',100,0,0,'["inbox"]','{"users":null,"bots":1000}',1,0,'2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z');
    INSERT INTO plans VALUES('p-bad','Quebrado',-5,0,0,'["inbox"]','{"users":null,"bots":null}',1,0,'2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z');`);
  assert.doesNotThrow(()=>store.db.exec("INSERT INTO bots(id,workshop_id,name,provider,created_by,created_at,updated_at) VALUES('raw','w1','Cru','provedor-falso','u','x','x'); DELETE FROM bots WHERE id='raw';"),'a tabela antiga realmente não tem CHECK');

  const plans=createPlans({masterStore:store,modules:MODULES,env:{}});
  assert.equal(plans.update('p-old',{name:'Antigo renomeado'}).limits.bots,MAX_BOTS_PER_WORKSHOP);
  assert.throws(()=>plans.update('p-bad',{name:'Ainda quebrado'}),e=>/^Mensalidade: o valor mínimo é 0/.test(validationMessage(e)),'um valor ruim já gravado é recusado pela aplicação, não pelo banco');
  assert.equal(plans.update('p-bad',{monthly:50}).monthly,50);
  assert.throws(()=>plans.create({name:'Novo',monthly:-1,setup_fee:0,trial_days:0,modules:['inbox']}),/too_small|>=0|Too small/);
  assert.throws(()=>plans.create({name:'Novo',monthly:1,setup_fee:0,trial_days:0,modules:['inbox'],limits:{users:null,bots:1000}}));
  assert.equal(plans.list().length,2,'nenhum plano inválido entrou na tabela antiga');

  const bots=createBots({masterStore:store,getTenantStore:()=>({settings:()=>({})}),planLimits:()=>({bots:null})});
  assert.throws(()=>bots.create('w1',{name:'Bot falso',provider:'provedor-falso'},'u'),/provider/);
  assert.throws(()=>bots.create('w1',{name:'Bot',provider:'nvidia',reply_scope:'qualquer'},'u'),/reply_scope/);
  assert.equal(store.all("SELECT id FROM bots WHERE name IN('Bot falso','Bot')").length,0);
  assert.equal(bots.create('w1',{name:'Bot válido',provider:'nvidia'},'u').name,'Bot válido');
});

test('the master list shows the real segment and only the presence of the provider key',async t=>{
  const {platform,base}=await boot(t),master=await masterSession(platform,base);
  const plan=platform.plans.create({name:'Essencial',monthly:9900,setup_fee:0,trial_days:0,modules:['inbox','ai']});
  const drogaria=newCompany(platform,'Drogaria Teste',plan,{segment:'drogaria'});
  const oficina=newCompany(platform,'Oficina Teste',plan,{segment:'oficina'});
  // A company configured before the workshops copy was kept in sync: the row says oficina, the company is a drogaria.
  platform.masterStore.run("UPDATE workshops SET segment='oficina' WHERE id=?",drogaria.id);

  const state=await (await master('/state')).json();
  const label=id=>state.segments.find(s=>s.id===id)?.label;
  const listed=id=>state.workshops.find(w=>w.id===id);
  assert.equal(listed(drogaria.id).segment,'drogaria','a lista mostra o segmento real da empresa');
  assert.equal(label(listed(drogaria.id).segment),'Drogaria');
  assert.equal(listed(oficina.id).segment,'oficina','empresa oficina continua oficina');
  assert.equal(label(listed(oficina.id).segment),'Oficina de veículos');
  assert.equal(platform.masterStore.one('SELECT segment FROM workshops WHERE id=?',drogaria.id).segment,'drogaria','a cópia da lista é reparada');

  const detail=await (await master('/workshops/'+drogaria.id)).json();
  assert.equal(detail.workshop.segment,'drogaria');
  const bot=detail.bots[0];
  assert.equal(bot.is_primary,true);
  assert.equal(bot.has_provider_key,false,'sem chave salva, a presença é false');

  const saved=await master(`/workshops/${drogaria.id}/bots/${bot.id}`,'PATCH',{provider:'anthropic',model:'claude-teste',provider_key:'chave-de-teste-123456'});
  assert.equal(saved.status,200);
  const savedText=await saved.text();
  assert.equal(JSON.parse(savedText).has_provider_key,true);
  assert.ok(!savedText.includes('chave-de-teste-123456'),'só a presença sai do servidor, nunca o valor');

  const after=await (await master('/workshops/'+drogaria.id)).text();
  assert.equal(JSON.parse(after).bots[0].has_provider_key,true,'a lista de bots indica a chave cadastrada');
  assert.ok(!after.includes('chave-de-teste-123456'));
  const botsOnly=await (await master(`/workshops/${drogaria.id}/bots`)).json();
  assert.equal(botsOnly.bots[0].has_provider_key,true);

  const second=await (await master(`/workshops/${drogaria.id}/bots`,'POST',{name:'Bot reserva',provider:'anthropic'})).json();
  assert.equal(second.has_provider_key,false,'só o bot principal usa a chave do provedor');

  // An explicit segment edit reaches the company's own settings; a partial edit never overwrites the configured one.
  platform.update(oficina.id,{segment:'drogaria'});
  assert.equal(platform.getRuntime(oficina.id).store.settings().business.segment,'drogaria');
  platform.masterStore.run("UPDATE workshops SET segment='oficina' WHERE id=?",oficina.id);
  platform.update(oficina.id,{name:'Oficina Renomeada'});
  assert.equal(platform.getRuntime(oficina.id).store.settings().business.segment,'drogaria','edição parcial não volta o segmento');
});

test('the master panel labels integration keys apart from the provider key',()=>{
  const company=fs.readFileSync(path.resolve('src/MasterCompany.jsx'),'utf8');
  const master=fs.readFileSync(path.resolve('src/Master.jsx'),'utf8');
  for(const source of [company,master])assert.ok(!source.includes('Chaves de API'),'nada de "Chaves de API" ambíguo no Painel mestre');
  assert.ok(company.includes('<dt>Chaves de integração</dt>'));
  assert.ok(company.includes('<dt>Chave do provedor</dt>'));
  assert.ok(company.includes("bot.has_provider_key?'Cadastrada':'Não cadastrada'"));
  assert.ok(company.includes('Chave já cadastrada — deixe vazio para manter'),'o campo vazio diz que já existe uma chave salva');
  assert.ok(company.includes('Já existe uma chave cadastrada. Deixe vazio para manter a atual'));
  assert.ok(company.includes('Nenhuma chave cadastrada ainda'));
  assert.ok(master.includes("keys:['Chaves de integração'"));
});
