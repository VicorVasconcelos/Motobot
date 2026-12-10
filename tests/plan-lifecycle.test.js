import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createPlatform} from '../server/platform.js';

const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
const PASSWORD='senha-bem-longa-123';

async function boot(t,options={}){
  const dir=tmp('motobot-plans-'),platform=createPlatform(dir,{noAutoStart:true,env:{},...options}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {platform,base,dir};
}

async function masterSession(platform,base){
  const token=platform.masterStore.setupToken(),headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token,name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  return (url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body?JSON.stringify(body):undefined});
}

// A signed-in administrator of one company (real cookie name and path rules, CSRF origin check included).
function tenantSession(platform,company,base,email){
  const {auth}=platform.getRuntime(company.id);
  auth.createUser({name:'Administrador',email,password:PASSWORD,role:'admin'},{allowKodex:true});
  const cookie=`motobot_${company.id.replaceAll('-','')}=${auth.login(email,PASSWORD).token}`;
  return (url,method='GET',body)=>fetch(`${base}/w/${company.slug}/api${url}`,{method,headers:{'Content-Type':'application/json',Origin:base,Cookie:cookie},body:body?JSON.stringify(body):undefined});
}

const newCompany=(platform,name,plan,extra={})=>platform.provision({name,slug:name.toLowerCase().replaceAll(' ','-'),joined_on:today(),plan_id:plan.id,...extra});
const stored=(platform,key)=>platform.masterStore.one('SELECT * FROM workshops WHERE id=?',key);

test('an expired trial is lifecycle trial_expired and the company is blocked',async t=>{
  const {platform,base}=await boot(t);
  const trial=platform.plans.create({name:'Teste de uma semana',monthly:0,setup_fee:0,trial_days:7,modules:['inbox','agenda']});
  const company=newCompany(platform,'Oficina Teste',trial);
  assert.equal(company.lifecycle,'trial');
  const probe=()=>fetch(base+'/w/oficina-teste/api/session').then(async r=>({status:r.status,body:await r.json()}));
  assert.equal((await probe()).status,200);

  assert.equal(platform.update(company.id,{trial_ends_on:today()}).lifecycle,'trial','o último dia ainda é teste');
  const expired=platform.update(company.id,{trial_ends_on:'2000-01-01'});
  assert.equal(expired.lifecycle,'trial_expired');
  const blocked=await probe();
  assert.equal(blocked.status,403);assert.equal(blocked.body.blocked,true);
  assert.match(blocked.body.error,/período de teste/);

  const master=await masterSession(platform,base),detail=await (await master(`/workshops/${company.id}`)).json();
  assert.equal(detail.workshop.lifecycle,'trial_expired');
  assert.ok(detail.workshop.access);
  assert.equal(platform.update(company.id,{trial_ends_on:null}).lifecycle,'active');
});

test('trial_ends_on must be a real calendar day; an empty field means no trial',async t=>{
  const {platform,base}=await boot(t);
  const plan=platform.plans.create({name:'Plano pago',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  const company=newCompany(platform,'Oficina Data',plan,{trial_ends_on:null});
  for(const bad of ['31/12/2030','2030-13-01','2030-02-30','2030-1-5','abc','20301231']){
    assert.throws(()=>platform.update(company.id,{trial_ends_on:bad}),undefined,bad);
    assert.throws(()=>newCompany(platform,'Outra '+bad.replace(/\W/g,''),plan,{trial_ends_on:bad}),undefined,bad);
  }
  assert.equal(stored(platform,company.id).trial_ends_on,null,'nada foi gravado');
  platform.update(company.id,{trial_ends_on:'2030-12-31'});
  assert.equal(stored(platform,company.id).trial_ends_on,'2030-12-31');
  assert.equal(platform.update(company.id,{trial_ends_on:''}).trial_ends_on,null);

  const master=await masterSession(platform,base);
  assert.equal((await master(`/workshops/${company.id}`,'PATCH',{trial_ends_on:'31/12/2030'})).status,400);
  assert.equal((await master(`/workshops/${company.id}`,'PATCH',{trial_ends_on:'2031-01-15'})).status,200);
  assert.equal(stored(platform,company.id).trial_ends_on,'2031-01-15');
});

test('changing plans never grants a new trial to a company that already had a plan or a trial (A to B to A)',async t=>{
  const {platform}=await boot(t);
  const a=platform.plans.create({name:'Plano A com teste',monthly:0,setup_fee:0,trial_days:7,modules:['inbox']});
  const b=platform.plans.create({name:'Plano B pago',monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda']});
  const company=newCompany(platform,'Oficina Troca',a);
  const original=stored(platform,company.id).trial_ends_on;
  assert.ok(original>today());

  assert.equal(platform.update(company.id,{plan_id:b.id}).trial_ends_on,null);
  assert.equal(platform.update(company.id,{plan_id:a.id}).trial_ends_on,null,'voltar ao plano A não renova o teste');
  assert.equal(platform.update(company.id,{trial_ends_on:'2031-01-15'}).trial_ends_on,'2031-01-15','a equipe ainda pode definir o fim do teste à mão');

  // A company with no history at all still gets the trial of its first plan.
  const fresh=newCompany(platform,'Oficina Nova',b,{trial_ends_on:null});
  platform.masterStore.run('UPDATE workshops SET plan_id=NULL,plan_exempt=0,trial_ends_on=NULL WHERE id=?',fresh.id);
  assert.ok(platform.update(fresh.id,{plan_id:a.id}).trial_ends_on>today());
});

test('editing a plan is one step: companies follow it, a failure changes nothing, and losing whatsapp stops their WhatsApp',async t=>{
  t.mock.method(console,'error',()=>{});
  const {platform,base}=await boot(t);
  const master=await masterSession(platform,base);
  const plan=platform.plans.create({name:'Com WhatsApp',monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda','whatsapp']});
  const alfa=newCompany(platform,'Oficina Alfa',plan,{trial_ends_on:null}),beta=newCompany(platform,'Oficina Beta',plan,{trial_ends_on:null});
  const stops={};
  for(const company of [alfa,beta]){stops[company.id]=0;platform.getRuntime(company.id).wa.stop=async()=>{stops[company.id]++;};}
  const stopped=()=>[stops[alfa.id],stops[beta.id]];

  assert.equal((await master(`/plans/${plan.id}`,'PATCH',{monthly:150})).status,200);
  assert.deepEqual(stopped(),[0,0],'com o módulo mantido o WhatsApp segue ligado');
  assert.equal(stored(platform,alfa.id).monthly,150);

  platform.masterStore.db.exec("CREATE TRIGGER falha_no_meio BEFORE UPDATE OF modules_json ON workshops BEGIN SELECT RAISE(ABORT,'falha simulada'); END");
  assert.equal((await master(`/plans/${plan.id}`,'PATCH',{monthly:999})).status,400);
  assert.equal(platform.plans.get(plan.id).monthly,150,'se as empresas não puderam ser atualizadas, o plano também não muda');
  assert.deepEqual(stopped(),[0,0]);
  platform.masterStore.db.exec('DROP TRIGGER falha_no_meio');

  assert.equal((await master(`/plans/${plan.id}`,'PATCH',{modules:['inbox','agenda']})).status,200);
  assert.deepEqual(stopped(),[1,1]);
  assert.deepEqual(JSON.parse(stored(platform,alfa.id).modules_json),['inbox','agenda']);
  assert.deepEqual(JSON.parse(stored(platform,beta.id).modules_json),['inbox','agenda']);
});

test('the user cap also applies when reactivating a user, and KodeX staff accounts do not use up a seat',async t=>{
  const {platform,base}=await boot(t);
  const plan=platform.plans.create({name:'Equipe pequena',monthly:100,setup_fee:0,trial_days:0,modules:['inbox'],limits:{users:2,bots:null}});
  const create=(request,email)=>request('/users','POST',{name:'Pessoa '+email.split('@')[0],email,password:PASSWORD,role:'attendant'});
  const message=async response=>(await response.json()).error;

  // Without KODEX_ADMIN_EMAILS (development) every admin counts as KodeX, so here everybody is counted.
  const dev=newCompany(platform,'Oficina Dev',plan,{trial_ends_on:null}),devAdmin=tenantSession(platform,dev,base,'dono@dev.test');
  const first=await (await create(devAdmin,'um@dev.test')).json();
  assert.equal((await create(devAdmin,'dois@dev.test')).status,400);
  assert.equal((await devAdmin(`/users/${first.id}`,'PATCH',{active:false})).status,200);
  const second=await (await create(devAdmin,'dois@dev.test')).json();
  const blocked=await devAdmin(`/users/${first.id}`,'PATCH',{active:true});
  assert.equal(blocked.status,400);assert.match(await message(blocked),/plano permite até 2 usuários ativos/);
  assert.equal((await devAdmin(`/users/${second.id}`,'PATCH',{active:false})).status,200);
  assert.equal((await devAdmin(`/users/${first.id}`,'PATCH',{active:true})).status,200,'havendo vaga, reativar funciona');
  assert.match(await message(await devAdmin('/users/nao-existe','PATCH',{active:true})),/não encontrado/);

  // With the staff list configured, KodeX accounts are ours and never count.
  const before=process.env.KODEX_ADMIN_EMAILS;process.env.KODEX_ADMIN_EMAILS='equipe@kodex.test';
  t.after(()=>{if(before===undefined)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=before;});
  const shop=newCompany(platform,'Oficina Cliente',plan,{trial_ends_on:null}),staff=tenantSession(platform,shop,base,'equipe@kodex.test');
  const one=await (await create(staff,'a@cliente.test')).json();
  assert.equal((await create(staff,'b@cliente.test')).status,200,'a conta KodeX não ocupa vaga');
  assert.equal((await create(staff,'c@cliente.test')).status,400);
  assert.equal((await staff(`/users/${one.id}`,'PATCH',{active:false})).status,200);
  assert.equal((await staff(`/users/${one.id}`,'PATCH',{active:true})).status,200);
  assert.equal(platform.getRuntime(shop.id).store.one('SELECT COUNT(*) n FROM users WHERE active=1').n,3);
});

test('the scheduler skips blocked companies, stops their WhatsApp, and one failing company does not stop the others',async t=>{
  t.mock.method(console,'error',()=>{});
  const {platform}=await boot(t);
  const plan=platform.plans.create({name:'Plano comum',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  const names=['Ativa','Vencida','Suspensa','Quebrada'],companies=Object.fromEntries(names.map(name=>[name,newCompany(platform,'Oficina '+name,plan,{trial_ends_on:null})]));
  platform.update(companies.Vencida.id,{trial_ends_on:'2000-01-01'});
  platform.update(companies.Suspensa.id,{status:'suspended'});
  const count={};let thrown=false;
  for(const name of names){
    const runtime=platform.getRuntime(companies[name].id);count[name]={tick:0,stop:0};
    runtime.tick=async()=>{count[name].tick++;if(name==='Quebrada')throw Error('falha simulada');};
    runtime.wa.stop=async()=>{count[name].stop++;if(name==='Vencida'&&!thrown){thrown=true;throw Error('falha ao parar');}};
  }
  await platform.tick();
  assert.equal(count.Ativa.tick,1);
  assert.equal(count.Quebrada.tick,1,'a empresa com erro foi tentada');
  assert.equal(count.Vencida.tick,0);assert.equal(count.Suspensa.tick,0);
  assert.ok(count.Vencida.stop>=1&&count.Suspensa.stop>=1,'o WhatsApp das bloqueadas é parado, mesmo quando o stop falha uma vez');
  assert.equal(platform.masterStore.all("SELECT id FROM audit WHERE action='workshop_scheduler_failed' AND entity=?",companies.Quebrada.id).length,1);
  await platform.tick();
  assert.equal(count.Ativa.tick,2,'o ciclo seguinte roda normalmente');
});

test('a suspended legacy company still serves the files the master panel needs, but not its pages or API; /master is never blocked',async t=>{
  const dist=tmp('motobot-dist-');
  for(const [name,content] of Object.entries({'index.html':'<!doctype html><title>x</title>','logo-kodex.png':'png','theme-init.js':'void 0','favicon.ico':'ico','favicon-32.png':'png','apple-touch-icon.png':'png'}))fs.writeFileSync(path.join(dist,name),content);
  fs.mkdirSync(path.join(dist,'assets'));fs.writeFileSync(path.join(dist,'assets','app.js'),'void 0');
  t.after(()=>fs.rmSync(dist,{recursive:true,force:true}));
  const {platform,base}=await boot(t,{dist});
  const master=await masterSession(platform,base);
  platform.masterStore.run("UPDATE workshops SET status='suspended' WHERE id='legacy'");

  for(const file of ['/logo-kodex.png','/theme-init.js','/favicon.ico','/favicon-32.png','/apple-touch-icon.png','/assets/app.js'])assert.equal((await fetch(base+file)).status,200,file);
  const page=await fetch(base+'/');
  assert.equal(page.status,403);assert.match(await page.text(),/Acesso bloqueado/);
  const api=await fetch(base+'/api/session');
  assert.equal(api.status,403);assert.equal((await api.json()).blocked,true);
  assert.equal((await fetch(base+'/api/health')).status,200);

  assert.equal((await master('/session')).status,200,'o painel mestre não depende da empresa principal');
  assert.equal((await fetch(base+'/master/')).status,200);
});
