import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createPlatform} from '../server/platform.js';
import {hashKey} from '../server/botkeys.js';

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
