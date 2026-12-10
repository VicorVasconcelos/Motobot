import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import v8 from 'node:v8';
import vm from 'node:vm';
import {createPlatform} from '../server/platform.js';

// Database integrity of the master database: migration of old databases, uniqueness rules, limits and the bot/tenant sync.
// Everything runs in temporary directories that are removed at the end.

const today=new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
const masterFile=dir=>path.join(dir,'platform','motobot.sqlite');
const EMPTY_PLAN_INPUT={monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda']};

// A temporary directory plus every platform opened in it; whatever is still open is closed before the directory is removed.
function workspace(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-integrity-')),open=new Set(),servers=new Set();
  t.after(async()=>{
    for(const s of servers)await new Promise(resolve=>s.close(resolve));
    for(const p of open)await p.close().catch(()=>{});
    // A createPlatform() that threw (test b) cannot be closed by the caller: its connections are released by the garbage collector.
    v8.setFlagsFromString('--expose-gc');const collect=vm.runInNewContext('gc');
    for(let i=0;i<5;i++){collect();await new Promise(resolve=>setImmediate(resolve));}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  return {
    dir,
    open:(env={})=>{const p=createPlatform(dir,{noAutoStart:true,env});open.add(p);return p;},
    close:async p=>{open.delete(p);await p.close();},
    listen:async app=>{const server=createServer(app);servers.add(server);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${server.address().port}`;}
  };
}

// Runs SQL straight on the master file with a short-lived connection.
function rawMaster(dir,fn){const db=new DatabaseSync(masterFile(dir));try{return fn(db);}finally{db.close();}}

// The master database as it was before the plan catalog: workshops without plan_id/plan_exempt.
function writeOldMaster(dir,rows){
  fs.mkdirSync(path.join(dir,'platform'),{recursive:true});
  rawMaster(dir,db=>{
    db.exec("CREATE TABLE workshops(id TEXT PRIMARY KEY,name TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,joined_on TEXT NOT NULL,monthly INTEGER NOT NULL,setup_fee INTEGER NOT NULL,modules_json TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,segment TEXT NOT NULL DEFAULT 'oficina',plan_name TEXT NOT NULL DEFAULT '',trial_ends_on TEXT)");
    const insert=db.prepare('INSERT INTO workshops(id,name,slug,joined_on,monthly,setup_fee,modules_json,status,created_at,trial_ends_on) VALUES(?,?,?,?,?,?,?,?,?,?)');
    for(const r of rows)insert.run(r.id,r.name,r.id,'2025-01-10',r.monthly??0,0,JSON.stringify(['inbox','agenda']),r.status??'active','2025-01-10T00:00:00.000Z',r.trial??null);
  });
}
const OLD_ROWS=[
  {id:'old-ativa',name:'Oficina Ativa',monthly:9900},
  {id:'old-teste-valido',name:'Oficina Teste Valido',trial:'2999-12-31'},
  {id:'old-teste-vencido',name:'Oficina Teste Vencido',trial:'2000-01-01'},
  {id:'old-suspensa',name:'Oficina Suspensa',status:'suspended'}
];
const columnsOf=(db,table)=>db.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name);

// Issues a key to the company's primary bot and asks the public bot-api whether the company still has access.
async function botApiStatus(platform,base,companyId){
  const slug=platform.masterStore.one('SELECT slug FROM workshops WHERE id=?',companyId).slug;
  const [primary]=platform.bots.list(companyId,'system'),{key}=platform.bots.issueKey(companyId,primary.id,'system',{rotate:true});
  return (await fetch(`${base}/bot-api/${slug}/${primary.id}/status`,{headers:{Authorization:'Bearer '+key}})).status;
}

function companyWithPlan(platform,{planName='Equipe',limits={users:null,bots:null},slug='empresa-teste'}={}){
  const plan=platform.plans.create({...EMPTY_PLAN_INPUT,name:planName,limits});
  const company=platform.provision({name:'Empresa '+slug,slug,joined_on:today,plan_id:plan.id,trial_ends_on:null});
  return {plan,company};
}

test('(a) an old master database is migrated: existing companies become plan_exempt and keep their access; a second open changes nothing',async t=>{
  const ws=workspace(t);
  writeOldMaster(ws.dir,OLD_ROWS);
  rawMaster(ws.dir,db=>{assert.ok(!columnsOf(db,'workshops').includes('plan_id'));assert.ok(!columnsOf(db,'workshops').includes('plan_exempt'));});

  const platform=ws.open();
  const base=await ws.listen(platform.app);
  const rows=()=>Object.fromEntries(platform.masterStore.all('SELECT id,plan_id,plan_exempt FROM workshops').map(r=>[r.id,r]));
  for(const row of OLD_ROWS){assert.equal(rows()[row.id].plan_exempt,1,row.id+' continua isenta da regra "precisa de plano"');assert.equal(rows()[row.id].plan_id,null);}
  assert.equal(rows().legacy.plan_exempt,1);

  assert.equal(await botApiStatus(platform,base,'old-ativa'),200,'empresa antiga ativa continua com acesso');
  assert.equal(await botApiStatus(platform,base,'old-teste-valido'),200,'teste ainda válido continua com acesso');
  assert.equal(await botApiStatus(platform,base,'old-teste-vencido'),401,'teste vencido continua bloqueado como antes');
  assert.equal(await botApiStatus(platform,base,'old-suspensa'),401,'suspensa continua bloqueada');
  assert.equal(platform.update('old-ativa',{}).lifecycle,'active','não aparece como "sem plano"');

  // The migrated column still enforces the catalog reference.
  assert.throws(()=>platform.masterStore.run("UPDATE workshops SET plan_id='plano-que-nao-existe' WHERE id='old-ativa'"),/FOREIGN KEY/);

  // Idempotent: an explicit plan_exempt=0 (e.g. set by KodeX) must survive a restart, and the data stays the same.
  platform.masterStore.run("UPDATE workshops SET plan_exempt=0 WHERE id='old-ativa'");
  const before=platform.masterStore.all('SELECT * FROM workshops ORDER BY id');
  await ws.close(platform);
  const again=ws.open(),after=again.masterStore.all('SELECT * FROM workshops ORDER BY id');
  assert.deepEqual(after,before,'reabrir não altera nenhuma linha');
  assert.equal(after.find(r=>r.id==='old-ativa').plan_exempt,0);
  assert.equal(after.find(r=>r.id==='old-teste-valido').plan_exempt,1);
  assert.equal(again.update('old-ativa',{}).lifecycle,'no_plan','a isenção só é concedida uma vez, na criação da coluna');
});

test('(b) a failure between the ALTER and the UPDATE of plan_exempt rolls the whole migration back, and the next start finishes it',async t=>{
  const ws=workspace(t);
  writeOldMaster(ws.dir,OLD_ROWS);
  rawMaster(ws.dir,db=>db.exec("CREATE TRIGGER fail_workshop_update BEFORE UPDATE ON workshops BEGIN SELECT RAISE(ABORT,'falha simulada no UPDATE'); END;"));

  assert.throws(()=>ws.open(),/falha simulada/);
  rawMaster(ws.dir,db=>{
    const columns=columnsOf(db,'workshops');
    assert.ok(!columns.includes('plan_exempt'),'a coluna plan_exempt foi desfeita junto com o UPDATE que falhou');
    assert.ok(!columns.includes('plan_id'),'o ALTER de plan_id também foi desfeito');
    db.exec('DROP TRIGGER fail_workshop_update');
  });

  const platform=ws.open();
  const rows=platform.masterStore.all('SELECT id,plan_exempt FROM workshops');
  assert.equal(rows.length,OLD_ROWS.length+1);
  assert.ok(rows.every(r=>r.plan_exempt===1),'todas as empresas existentes ficam isentas depois da reabertura: '+JSON.stringify(rows));
});

test('(c) there is a single primary bot per company: the index rejects a second one and list() never duplicates it',async t=>{
  const ws=workspace(t),platform=ws.open();
  const {company}=companyWithPlan(platform);
  const first=platform.bots.list(company.id,'system');
  for(let i=0;i<3;i++)platform.bots.list(company.id,'system');
  const rows=()=>platform.masterStore.all('SELECT id,is_primary FROM bots WHERE workshop_id=?',company.id);
  assert.equal(rows().length,1);
  assert.equal(rows()[0].id,first[0].id,'o mesmo bot principal é reaproveitado');

  const insertPrimary=()=>platform.masterStore.run("INSERT INTO bots(id,workshop_id,name,provider,is_primary,created_by,created_at,updated_at) VALUES('dup',?,'Duplicado','nvidia',1,'system','x','x')",company.id);
  assert.throws(insertPrimary,/UNIQUE/,'o índice recusa o segundo principal');
  platform.masterStore.run("INSERT INTO bots(id,workshop_id,name,provider,is_primary,created_by,created_at,updated_at) VALUES('sec',?,'Secundário','nvidia',0,'system','x','x')",company.id);
  assert.throws(()=>platform.masterStore.run("UPDATE bots SET is_primary=1 WHERE id='sec'"),/UNIQUE/,'promover um secundário também é recusado');

  // A database that already holds two primaries (created before the index) is repaired on the next start, keeping the oldest.
  platform.masterStore.run('DROP INDEX bots_one_primary');
  insertPrimary();
  assert.equal(rows().filter(r=>r.is_primary).length,2);
  await ws.close(platform);
  const again=ws.open();
  const primaries=again.masterStore.all('SELECT id FROM bots WHERE workshop_id=? AND is_primary=1',company.id);
  assert.deepEqual(primaries.map(r=>r.id),[first[0].id],'sobra o principal mais antigo');
  assert.throws(()=>again.masterStore.run("UPDATE bots SET is_primary=1 WHERE id='dup'"),/UNIQUE/,'o índice voltou a existir');
  assert.equal(again.bots.list(company.id,'system').filter(b=>b.is_primary).length,1);
});

test('(d) plans: the open signup plan must be active and only one plan can be public',async t=>{
  const ws=workspace(t),platform=ws.open();
  const seed=platform.plans.signupPlan();
  assert.ok(seed&&seed.public_signup);

  assert.throws(()=>platform.plans.create({...EMPTY_PLAN_INPUT,name:'Publico inativo',active:false,public_signup:true}),/cadastro aberto/);
  assert.equal(platform.plans.list().find(p=>p.name==='Publico inativo'),undefined,'nada foi gravado');
  assert.throws(()=>platform.plans.update(seed.id,{active:false}),/cadastro aberto/);
  assert.equal(platform.plans.get(seed.id).active,true);
  assert.equal(platform.plans.signupPlan().id,seed.id);

  const inactive=platform.plans.create({...EMPTY_PLAN_INPUT,name:'Reserva',active:false});
  assert.throws(()=>platform.plans.update(inactive.id,{public_signup:true}),/cadastro aberto/,'um plano inativo não vira o do cadastro aberto');
  platform.plans.update(seed.id,{public_signup:false,active:false});
  assert.ok(!platform.plans.signupPlan(),'sem plano público ativo o cadastro aberto não tem plano');
  platform.plans.update(seed.id,{active:true,public_signup:true});

  const second=platform.plans.create({...EMPTY_PLAN_INPUT,name:'Novo publico',public_signup:true});
  const publics=platform.plans.list().filter(p=>p.public_signup);
  assert.deepEqual(publics.map(p=>p.id),[second.id],'criar um novo público tira o público do anterior');
  assert.equal(platform.plans.signupPlan().id,second.id);

  // The database itself refuses what the application layer would refuse.
  assert.throws(()=>platform.masterStore.run('UPDATE plans SET public_signup=1 WHERE id=?',seed.id),/UNIQUE/);
  assert.throws(()=>platform.masterStore.run('UPDATE plans SET public_signup=2 WHERE id=?',seed.id),/CHECK/);
  assert.throws(()=>platform.masterStore.run('UPDATE plans SET monthly=-1 WHERE id=?',seed.id),/CHECK/);
  assert.throws(()=>platform.masterStore.run("UPDATE plans SET limits_json='nao-e-json' WHERE id=?",seed.id),/CHECK/);

  // A catalog that already holds two public plans (created before the index) keeps only the most recently edited one.
  platform.masterStore.run('DROP INDEX plans_public_signup');
  platform.masterStore.run("UPDATE plans SET public_signup=1,updated_at='2020-01-01T00:00:00.000Z' WHERE id=?",seed.id);
  platform.masterStore.run("UPDATE plans SET updated_at='2030-01-01T00:00:00.000Z' WHERE id=?",second.id);
  assert.equal(platform.masterStore.all('SELECT id FROM plans WHERE public_signup=1').length,2);
  await ws.close(platform);
  const again=ws.open();
  assert.deepEqual(again.masterStore.all('SELECT id FROM plans WHERE public_signup=1').map(r=>r.id),[second.id]);
  assert.throws(()=>again.masterStore.run('UPDATE plans SET public_signup=1 WHERE id=?',seed.id),/UNIQUE/);
});

test('(e) verify() does not rewrite last_used_at within 60 seconds, and does when it is empty or older',async t=>{
  const ws=workspace(t),platform=ws.open();
  const {company}=companyWithPlan(platform);
  const [bot]=platform.bots.list(company.id,'system'),{key,created}=platform.bots.issueKey(company.id,bot.id,'system');
  const stored=()=>platform.masterStore.one('SELECT last_used_at FROM bot_keys WHERE id=?',created.id).last_used_at;
  const set=value=>platform.masterStore.run('UPDATE bot_keys SET last_used_at=? WHERE id=?',value,created.id);

  assert.equal(stored(),null);
  assert.ok(platform.bots.verify(company.id,bot.id,key));
  assert.ok(stored(),'o primeiro uso grava');

  const recent=new Date(Date.now()-30000).toISOString();
  set(recent);
  for(let i=0;i<3;i++)assert.ok(platform.bots.verify(company.id,bot.id,key));
  assert.equal(stored(),recent,'dentro de 60 s não regrava');

  const old=new Date(Date.now()-120000).toISOString();
  set(old);
  assert.ok(platform.bots.verify(company.id,bot.id,key));
  assert.ok(stored()>old&&stored()>=new Date(Date.now()-5000).toISOString(),'com mais de 60 s volta a gravar');

  set(null);
  assert.ok(platform.bots.verify(company.id,bot.id,key));
  assert.ok(stored(),'NULL volta a gravar');
  assert.equal(platform.bots.verify(company.id,'outro-bot',key),null,'a chave continua valendo só para o seu bot');
});

test('(f) bot ceiling: the plan limit applies and no company ever has more than 50 bots',async t=>{
  const ws=workspace(t),platform=ws.open();

  const small=companyWithPlan(platform,{planName:'Pequeno',limits:{users:null,bots:2},slug:'pequena'});
  platform.bots.create(small.company.id,{name:'Segundo bot',provider:'anthropic'},'system');
  assert.throws(()=>platform.bots.create(small.company.id,{name:'Terceiro bot',provider:'anthropic'},'system'),/até 2 bots/);
  assert.equal(platform.masterStore.one('SELECT COUNT(*) n FROM bots WHERE workshop_id=?',small.company.id).n,2);

  assert.throws(()=>platform.plans.create({...EMPTY_PLAN_INPUT,name:'Ilimitado demais',limits:{users:null,bots:51}}));
  const big=companyWithPlan(platform,{planName:'Sem limite',limits:{users:null,bots:null},slug:'grande'});
  for(let i=2;i<=50;i++)platform.bots.create(big.company.id,{name:'Bot '+i,provider:'anthropic'},'system');
  assert.equal(platform.masterStore.one('SELECT COUNT(*) n FROM bots WHERE workshop_id=?',big.company.id).n,50,'o principal conta no total');
  assert.throws(()=>platform.bots.create(big.company.id,{name:'Bot 51',provider:'anthropic'},'system'),/50/,'plano sem limite também tem o teto de 50');

  // A limit larger than the ceiling stored directly in the database (bypassing the schema) is still capped.
  platform.masterStore.run('UPDATE plans SET limits_json=? WHERE id=?',JSON.stringify({users:null,bots:500}),big.plan.id);
  assert.throws(()=>platform.bots.create(big.company.id,{name:'Bot 51',provider:'anthropic'},'system'),/50/);
  assert.equal(platform.masterStore.one('SELECT COUNT(*) n FROM bots WHERE workshop_id=?',big.company.id).n,50);

  // The legacy company has no plan at all: same ceiling.
  for(let i=2;i<=50;i++)platform.bots.create('legacy',{name:'Legado '+i,provider:'anthropic'},'system');
  assert.throws(()=>platform.bots.create('legacy',{name:'Legado 51',provider:'anthropic'},'system'),/50/);
});

test('(g) a secondary bot refuses provider key, AI and auto-reply; a partial PATCH of the primary writes only what changed to the tenant',async t=>{
  const ws=workspace(t),platform=ws.open();
  const {company}=companyWithPlan(platform);
  const tenant=platform.getRuntime(company.id).store;
  const [primary]=platform.bots.list(company.id,'system');
  const secondary=platform.bots.create(company.id,{name:'Segundo bot',provider:'anthropic'},'system');
  const tenantBefore=JSON.stringify(tenant.settings());

  assert.throws(()=>platform.bots.update(company.id,secondary.id,{name:'Segundo bot'},'sk-ant-chave-qualquer','system'),/Só o bot principal usa a chave/);
  assert.throws(()=>platform.bots.update(company.id,secondary.id,{ai_enabled:true},undefined,'system'),/Só o bot principal pode ativar/);
  assert.throws(()=>platform.bots.update(company.id,secondary.id,{auto_reply:true},undefined,'system'),/Só o bot principal pode ativar/);
  const row=platform.masterStore.one('SELECT * FROM bots WHERE id=?',secondary.id);
  assert.equal(row.ai_enabled,0);assert.equal(row.auto_reply,0);
  assert.equal(JSON.stringify(tenant.settings()),tenantBefore,'nada vazou para a configuração da empresa');
  const renamed=platform.bots.update(company.id,secondary.id,{name:'Segundo renomeado',ai_enabled:false,auto_reply:false},'','system');
  assert.equal(renamed.name,'Segundo renomeado');

  // Primary: the tenant is the source of truth for fields the form did not touch.
  tenant.saveSettings({personality:'Persona A',testPhone:'5511999990000'});
  platform.bots.list(company.id,'system');
  tenant.saveSettings({personality:'Persona B',testPhone:'5511988887777'});   // edited in the company after the bot row was synced
  const calls=[],realSave=tenant.saveSettings;
  tenant.saveSettings=patch=>{calls.push(patch);return realSave(patch);};
  try{
    const named=platform.bots.update(company.id,primary.id,{name:'Principal renomeado'},undefined,'system');
    assert.equal(named.name,'Principal renomeado');
    assert.equal(tenant.settings().personality,'Persona B','persona antiga não volta ao tenant');
    assert.equal(tenant.settings().testPhone,'5511988887777','telefone de teste antigo não volta ao tenant');
    assert.deepEqual(calls,[],'sem mudança de configuração nada é gravado no tenant');
    assert.equal(named.personality,'Persona B');

    platform.bots.update(company.id,primary.id,{personality:'Persona C'},undefined,'system');
    assert.deepEqual(calls,[{personality:'Persona C'}],'só o campo alterado vai ao tenant');
    assert.equal(tenant.settings().testPhone,'5511988887777');
  }finally{tenant.saveSettings=realSave;}

  // If the master write fails after the tenant was written, the tenant goes back to what it had.
  platform.masterStore.db.exec("CREATE TRIGGER fail_bot_update BEFORE UPDATE ON bots BEGIN SELECT RAISE(ABORT,'falha simulada no mestre'); END;");
  assert.throws(()=>platform.bots.update(company.id,primary.id,{personality:'Persona D'},undefined,'system'),/falha simulada/);
  platform.masterStore.db.exec('DROP TRIGGER fail_bot_update');
  assert.equal(tenant.settings().personality,'Persona C','tenant desfeito quando o mestre falha');
});
