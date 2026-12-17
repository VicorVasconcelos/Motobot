import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {createPlatform} from '../server/platform.js';
import {hashPassword,hashToken} from '../server/auth.js';

// Per-company administration inside the master panel (server/master-admin.js): users, Lara learning, backup, full configuration, audit.
// Every request goes over HTTP with a real master session (cookie path, origin check, rate limit); tenants are reached through /w/<slug>.
const PASSWORD='senha-bem-longa-123',NEW_PASSWORD='outra-senha-bem-longa-456';
const KODEX='equipe@kodex.test';
const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
const until=async(check,{tries=100,ms=20}={})=>{for(let i=0;i<tries;i++){const value=await check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,ms));}throw Error('A condição não foi atendida a tempo.');};

function setKodexList(t,value){
  const before=process.env.KODEX_ADMIN_EMAILS;
  if(value===null)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=value;
  t.after(()=>{if(before===undefined)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=before;});
}

async function boot(t,{kodexList=null}={}){
  setKodexList(t,kodexList);
  const dir=tmp('motobot-master-admin-'),platform=createPlatform(dir,{noAutoStart:true,env:{}}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const headers={'Content-Type':'application/json',Origin:base},token=platform.masterStore.setupToken();
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token,name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const api=(url,method='GET',body,extra={})=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie,...extra},body:body===undefined?undefined:JSON.stringify(body)});
  const masterId=platform.masterStore.one('SELECT id FROM users').id;
  return {platform,base,dir,api,masterId};
}

function newCompany(platform,name,limits={users:null,bots:null}){
  const plan=platform.plans.create({name:'Plano '+name,monthly:100,setup_fee:0,trial_days:0,modules:['inbox'],limits});
  return platform.provision({name,slug:name.toLowerCase().replaceAll(' ','-'),joined_on:today(),plan_id:plan.id,trial_ends_on:null});
}

// Tenant side, over HTTP: login and a session probe, to prove what really changes for the company's people.
const tenantLogin=(base,company,email,password)=>fetch(`${base}/w/${company.slug}/api/login`,{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password})});
async function tenantCookie(base,company,email,password=PASSWORD){
  const response=await tenantLogin(base,company,email,password);
  assert.equal(response.status,200,email);
  return response.headers.get('set-cookie').split(';')[0];
}
const tenantUser=async(base,company,cookie)=>(await (await fetch(`${base}/w/${company.slug}/api/session`,{headers:{Cookie:cookie}})).json()).user;
const body=async(response,status=200)=>{const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;};
const errorOf=async(response,status=400)=>{const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data.error;};
const newUser=(api,company,email,role='attendant',extra={})=>api(`/workshops/${company.id}/users`,'POST',{name:'Pessoa '+email.split('@')[0],email,password:PASSWORD,role,...extra});

function seedLearning(runtime,suffix=''){
  const customerId=randomUUID(),stamp=new Date().toISOString();
  runtime.store.run('INSERT INTO customers(id,name,phone,created_at) VALUES(?,?,?,?)',customerId,'Cliente '+suffix,'5511'+String(Math.floor(Math.random()*1e8)).padStart(8,'0'),stamp);
  const ids={customerId,memoryId:randomUUID(),candidateId:randomUUID(),knowledgeId:randomUUID()};
  runtime.store.run("INSERT INTO customer_memories(id,customer_id,fingerprint,fact,status,created_at,updated_at) VALUES(?,?,?,?,'pending',?,?)",ids.memoryId,customerId,'fp-memory-'+suffix,'Prefere atendimento no período da tarde.',stamp,stamp);
  runtime.store.run('INSERT INTO knowledge_candidates(id,customer_id,fingerprint,fact,created_at) VALUES(?,?,?,?,?)',ids.candidateId,customerId,'fp-candidate-'+suffix,'A oficina atende também aos sábados pela manhã.',stamp);
  runtime.store.run('INSERT INTO workshop_knowledge(id,fingerprint,fact,approved_at,approved_by) VALUES(?,?,?,?,?)',ids.knowledgeId,'fp-knowledge-'+suffix,'O orçamento é gratuito para revisões simples.',stamp,'auto');
  runtime.memory.reportIssue({customer_id:customerId},{kind:'unmatched',detail:'Sem regra para esta pergunta.'});
  ids.reviewId=runtime.memory.listForStaff().reviews[0].id;
  return ids;
}

test('every master administration route sits behind the master session and the origin check, and exists',async t=>{
  const {base,platform,api}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id;
  const routes=[['GET',`/workshops/${id}/users`],['POST',`/workshops/${id}/users`,{}],['PATCH',`/workshops/${id}/users/x`,{active:false}],['POST',`/workshops/${id}/users/x/password`,{password:NEW_PASSWORD}],
    ['GET',`/workshops/${id}/memory`],['PATCH',`/workshops/${id}/memory/candidates/x`,{status:'approved'}],['PATCH',`/workshops/${id}/memory/memories/x`,{status:'approved'}],['PATCH',`/workshops/${id}/memory/reviews/x`,{status:'rejected'}],
    ['DELETE',`/workshops/${id}/memory/lessons/x`],['DELETE',`/workshops/${id}/memory/customers/x`],['DELETE',`/workshops/${id}/memory/knowledge/x`],
    ['GET',`/workshops/${id}/backup`],['GET',`/workshops/${id}/settings`],['PATCH',`/workshops/${id}/settings`,{welcome:'Olá, tudo bem?'}],['GET',`/workshops/${id}/audit`]];
  for(const [method,url,payload] of routes){
    const anonymous=await fetch(base+'/master/api'+url,{method,headers:{'Content-Type':'application/json',Origin:base},body:payload===undefined?undefined:JSON.stringify(payload)});
    assert.equal(anonymous.status,401,`${method} ${url} sem sessão`);
    const bogus=await api(url.replace(id,'empresa-que-nao-existe'),method,payload);
    assert.equal(bogus.status,400,`${method} ${url} precisa existir (não pode cair no 404 genérico)`);
    assert.match(await errorOf(bogus),/Oficina não encontrada/);
  }
  // A cross-site request is refused before anything is created; a same-origin one works.
  const hostile=await api(`/workshops/${id}/users`,'POST',{name:'Intruso',email:'intruso@oficina.test',password:PASSWORD,role:'manager'},{Origin:'https://evil.test'});
  assert.equal(hostile.status,403);
  const crossSite=await api(`/workshops/${id}/users`,'POST',{name:'Intruso',email:'intruso@oficina.test',password:PASSWORD,role:'manager'},{'Sec-Fetch-Site':'cross-site'});
  assert.equal(crossSite.status,403);
  assert.equal(platform.getRuntime(id).store.one('SELECT COUNT(*) n FROM users').n,0);
  assert.equal((await newUser(api,company,'gerente@oficina.test','manager')).status,200);
});

test('KodeX creates a user of every profile; admin is only for e-mails on the KodeX list and never leaks a hash',async t=>{
  const {base,platform,api}=await boot(t,{kodexList:KODEX}),company=newCompany(platform,'Oficina Alfa'),id=company.id;
  for(const role of ['manager','attendant','mechanic','stock']){
    const email=`${role}@oficina.test`,created=await body(await newUser(api,company,email,role));
    assert.equal(created.role,role);assert.equal(created.email,email);assert.equal(created.active,true);
    assert.ok(created.id&&created.created_at);
    assert.ok(!('password' in created)&&!('password_hash' in created));
    const user=await tenantUser(base,company,await tenantCookie(base,company,email));
    assert.equal(user.role,role,'a pessoa entra na empresa com o perfil escolhido');
  }
  // admin: only the KodeX list. Anyone else is refused with a clear message, nothing is stored.
  assert.match(await errorOf(await newUser(api,company,'dono@oficina.test','admin')),/exclusivo da equipe KodeX/);
  assert.equal(platform.getRuntime(id).store.one('SELECT id FROM users WHERE email=?','dono@oficina.test'),undefined);
  const staff=await body(await newUser(api,company,KODEX.toUpperCase(),'admin'));
  assert.equal(staff.role,'admin');assert.equal(staff.email,KODEX);
  // A KodeX address never gets a regular profile, and the refusal says so clearly (same wording as when changing the profile of an existing user).
  assert.match(await errorOf(await newUser(api,company,'outro@kodex.test','admin')),/exclusivo da equipe KodeX/);
  const other=newCompany(platform,'Oficina Beta');
  for(const role of ['manager','attendant','mechanic','stock'])assert.match(await errorOf(await newUser(api,other,KODEX,role)),/Este e-mail pertence à equipe KodeX e só pode ter o perfil Administrador/,role);
  assert.equal(platform.getRuntime(other.id).store.one('SELECT id FROM users WHERE email=?',KODEX),undefined);
  // Input validation.
  assert.equal((await newUser(api,company,'curta@oficina.test','attendant',{password:'curta'})).status,400);
  assert.equal((await newUser(api,company,'estranho@oficina.test','dono')).status,400);
  assert.equal((await newUser(api,company,'nao-e-email','attendant')).status,400);
  assert.equal((await newUser(api,company,'attendant@oficina.test','attendant')).status,400,'e-mail repetido na empresa');
  // The list never carries a hash or a password.
  const listResponse=await api(`/workshops/${id}/users`),text=await listResponse.text(),list=JSON.parse(text);
  assert.doesNotMatch(text,/password|hash|scrypt/i);
  assert.deepEqual(list.users.map(u=>u.role).sort(),['admin','attendant','manager','mechanic','stock']);
  for(const u of list.users)assert.deepEqual(Object.keys(u).sort(),['active','counts_seat','created_at','effective_role','email','id','name','role']);
  assert.deepEqual(list.users.map(u=>[u.role,u.effective_role]).sort(),[['admin','admin'],['attendant','attendant'],['manager','manager'],['mechanic','mechanic'],['stock','stock']]);
  assert.equal(list.users.find(u=>u.email===KODEX).counts_seat,false);
  // Audit: in the company's trail and in the master trail, by the master user.
  const created=platform.getRuntime(id).store.all("SELECT actor FROM audit WHERE action='user_created'");
  assert.equal(created.length,5);assert.ok(created.every(e=>e.actor===platform.masterStore.one('SELECT id FROM users').id));
  assert.equal(platform.masterStore.all("SELECT id FROM audit WHERE action='user_created'").length,5);
});

test('a provisional password replaces the old one, ends the person\'s sessions and is never stored in clear or audited',async t=>{
  const {base,platform,api}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id);
  const person=await body(await newUser(api,company,'ana@oficina.test','attendant')),bystander=await body(await newUser(api,company,'bia@oficina.test','attendant'));
  const oldCookie=await tenantCookie(base,company,'ana@oficina.test'),bystanderCookie=await tenantCookie(base,company,'bia@oficina.test');
  assert.equal((await tenantUser(base,company,oldCookie)).email,'ana@oficina.test');
  const before=runtime.store.one('SELECT password_hash FROM users WHERE id=?',person.id).password_hash;

  assert.equal((await api(`/workshops/${id}/users/${person.id}/password`,'POST',{password:'curta'})).status,400);
  assert.equal((await api(`/workshops/${id}/users/${person.id}/password`,'POST',{})).status,400);
  assert.equal(runtime.store.one('SELECT password_hash FROM users WHERE id=?',person.id).password_hash,before,'senha recusada não muda nada');
  assert.match(await errorOf(await api(`/workshops/${id}/users/nao-existe/password`,'POST',{password:NEW_PASSWORD})),/não encontrado/);

  const response=await api(`/workshops/${id}/users/${person.id}/password`,'POST',{password:NEW_PASSWORD}),result=await response.text();
  assert.equal(response.status,200);assert.doesNotMatch(result,new RegExp(NEW_PASSWORD));
  assert.equal((await tenantLogin(base,company,'ana@oficina.test',PASSWORD)).status,401,'a senha antiga deixa de valer');
  assert.equal((await tenantLogin(base,company,'ana@oficina.test',NEW_PASSWORD)).status,200,'a nova senha funciona');
  assert.equal(await tenantUser(base,company,oldCookie),null,'a sessão antiga caiu');
  assert.equal((await tenantUser(base,company,bystanderCookie)).email,'bia@oficina.test','a sessão de outra pessoa continua');
  assert.notEqual(runtime.store.one('SELECT password_hash FROM users WHERE id=?',person.id).password_hash,before);
  assert.equal(runtime.store.one('SELECT password_hash FROM users WHERE id=?',bystander.id).password_hash.includes(NEW_PASSWORD),false);

  // Audited without the secret, in both trails.
  assert.equal(runtime.store.all("SELECT entity FROM audit WHERE action='user_password_reset'").length,1);
  assert.equal(platform.masterStore.all("SELECT entity FROM audit WHERE action='user_password_reset'").length,1);
  const dump=JSON.stringify([runtime.store.all('SELECT * FROM audit'),platform.masterStore.all('SELECT * FROM audit')]);
  assert.doesNotMatch(dump,new RegExp(NEW_PASSWORD));assert.doesNotMatch(dump,new RegExp(PASSWORD));
});

test('the plan cap counts on create and on reactivation, deactivating signs the person out, and KodeX accounts do not use a seat',async t=>{
  const {base,platform,api}=await boot(t,{kodexList:KODEX}),company=newCompany(platform,'Oficina Alfa',{users:2,bots:null}),id=company.id,runtime=platform.getRuntime(id);
  const staff=await body(await newUser(api,company,KODEX,'admin')),first=await body(await newUser(api,company,'a@oficina.test')),second=await body(await newUser(api,company,'b@oficina.test'));
  assert.match(await errorOf(await newUser(api,company,'c@oficina.test')),/plano permite até 2 usuários ativos/);
  assert.deepEqual((await body(await api(`/workshops/${id}/users`))).seats,{used:2,limit:2},'a conta KodeX não ocupa vaga');

  const session=await tenantCookie(base,company,'a@oficina.test');
  const off=await body(await api(`/workshops/${id}/users/${first.id}`,'PATCH',{active:false}));
  assert.equal(off.active,false);
  assert.equal(await tenantUser(base,company,session),null,'desativar encerra as sessões');
  assert.equal((await tenantLogin(base,company,'a@oficina.test',PASSWORD)).status,401);
  assert.equal(runtime.store.one('SELECT COUNT(*) n FROM sessions WHERE user_id=?',first.id).n,0);

  const third=await body(await newUser(api,company,'c@oficina.test'));
  const blocked=await api(`/workshops/${id}/users/${first.id}`,'PATCH',{active:true});
  assert.match(await errorOf(blocked),/plano permite até 2 usuários ativos/);
  assert.equal(runtime.store.one('SELECT active FROM users WHERE id=?',first.id).active,0,'a reativação recusada não altera nada');
  assert.equal((await api(`/workshops/${id}/users/${third.id}`,'PATCH',{active:false})).status,200);
  const back=await body(await api(`/workshops/${id}/users/${first.id}`,'PATCH',{active:true}));
  assert.equal(back.active,true);
  assert.equal((await tenantLogin(base,company,'a@oficina.test',PASSWORD)).status,200);
  // KodeX staff can be switched off and on at full capacity.
  assert.equal((await api(`/workshops/${id}/users/${staff.id}`,'PATCH',{active:false})).status,200);
  assert.equal((await api(`/workshops/${id}/users/${staff.id}`,'PATCH',{active:true})).status,200);
  assert.equal(runtime.store.one('SELECT COUNT(*) n FROM users WHERE active=1').n,3);
  assert.equal((await api(`/workshops/${id}/users/${second.id}`,'PATCH',{})).status,400,'sem nada para alterar');
  assert.match(await errorOf(await api(`/workshops/${id}/users/nao-existe`,'PATCH',{active:true})),/não encontrado/);
  assert.ok(runtime.store.all("SELECT id FROM audit WHERE action='user_access_changed'").length>=4);
  assert.ok(platform.masterStore.all("SELECT id FROM audit WHERE action='user_access_changed'").length>=4);
});

// A user written straight to the company's database, the way it was before the profile split (no rule of the master panel applies to it).
const insertUser=(runtime,{email,role,active=1})=>{const key=randomUUID();runtime.store.run('INSERT INTO users(id,name,email,password_hash,role,active,created_at) VALUES(?,?,?,?,?,?,?)',key,'Pessoa '+email.split('@')[0],email,hashPassword(PASSWORD),role,active,new Date().toISOString());return key;};

test('without the KodeX list in development an admin written to the database takes a seat like everybody else',async t=>{
  const {platform,api}=await boot(t),company=newCompany(platform,'Oficina Dev',{users:2,bots:null}),id=company.id,runtime=platform.getRuntime(id);
  insertUser(runtime,{email:'adm@dev.test',role:'admin'});
  const first=await body(await api(`/workshops/${id}/users`));
  assert.equal(first.seats.used,1,'sem a lista, o admin conta na vaga');
  assert.deepEqual([first.users[0].counts_seat,first.users[0].role,first.users[0].effective_role],[true,'admin','admin']);
  assert.equal((await newUser(api,company,'dono@dev.test','manager')).status,200);
  assert.deepEqual((await body(await api(`/workshops/${id}/users`))).seats,{used:2,limit:2});
  assert.match(await errorOf(await newUser(api,company,'outro@dev.test','attendant')),/plano permite até 2 usuários ativos/,'o teto de 2 já está ocupado pelo admin e pelo gerente');
  assert.match(await errorOf(await newUser(api,company,'adm2@dev.test','admin')),/exclusivo da equipe KodeX/,'sem a lista, ninguém recebe o perfil admin pelo mestre');
});

test('an old owner (stored admin outside the KodeX list) is the responsible manager: keeps a seat, cannot be deactivated, can be moved to manager',async t=>{
  const {platform,api}=await boot(t,{kodexList:KODEX}),company=newCompany(platform,'Oficina Alfa',{users:2,bots:null}),id=company.id,runtime=platform.getRuntime(id);
  const ownerId=insertUser(runtime,{email:'antigo@oficina.test',role:'admin'});
  const listed=await body(await api(`/workshops/${id}/users`)),owner=listed.users.find(u=>u.id===ownerId);
  assert.deepEqual([owner.role,owner.effective_role,owner.counts_seat],['admin','manager',true]);
  assert.equal(listed.seats.used,1);
  // The only responsible person: neither deactivation nor demotion.
  assert.match(await errorOf(await api(`/workshops/${id}/users/${ownerId}`,'PATCH',{active:false})),/única pessoa responsável/);
  assert.match(await errorOf(await api(`/workshops/${id}/users/${ownerId}`,'PATCH',{role:'attendant'})),/única pessoa responsável/);
  assert.deepEqual(Object.values(runtime.store.one('SELECT role,active FROM users WHERE id=?',ownerId)),['admin',1],'as recusas não alteram nada');
  // Moving to manager is allowed: the profile becomes explicit and nothing else changes.
  const moved=await body(await api(`/workshops/${id}/users/${ownerId}`,'PATCH',{role:'manager'}));
  assert.deepEqual([moved.role,moved.effective_role,moved.counts_seat,moved.active],['manager','manager',true,true]);
  assert.equal(runtime.store.one('SELECT role FROM users WHERE id=?',ownerId).role,'manager');
  assert.equal(runtime.store.all("SELECT id FROM audit WHERE action='user_role_changed'").length,1);
  assert.equal((await body(await api(`/workshops/${id}/users`))).seats.used,1);
});

test('a pending reset link stops working once KodeX sets a password or deactivates the person',async t=>{
  const {base,platform,api}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id);
  const ana=await body(await newUser(api,company,'ana@oficina.test','attendant')),bia=await body(await newUser(api,company,'bia@oficina.test','attendant')),cris=await body(await newUser(api,company,'cris@oficina.test','attendant'));
  await body(await newUser(api,company,'gerente@oficina.test','manager'));
  const issue=userId=>{const raw=randomBytes(32).toString('hex');runtime.store.run('INSERT INTO password_resets VALUES(?,?,?)',hashToken(raw),userId,new Date(Date.now()+30*60000).toISOString());return raw;};
  const useLink=(raw,password)=>fetch(`${base}/w/${company.slug}/api/password/reset`,{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({token:raw,password})});
  const pending=userId=>runtime.store.one('SELECT COUNT(*) n FROM password_resets WHERE user_id=?',userId).n;
  const anaLink=issue(ana.id),biaLink=issue(bia.id),crisLink=issue(cris.id);
  assert.deepEqual([pending(ana.id),pending(bia.id),pending(cris.id)],[1,1,1]);

  // A new password from KodeX kills Ana's link; the link of somebody else stays.
  await body(await api(`/workshops/${id}/users/${ana.id}/password`,'POST',{password:NEW_PASSWORD}));
  assert.deepEqual([pending(ana.id),pending(bia.id)],[0,1]);
  assert.match(await errorOf(await useLink(anaLink,'terceira-senha-bem-longa-789')),/Link inválido ou expirado/);
  assert.equal((await tenantLogin(base,company,'ana@oficina.test','terceira-senha-bem-longa-789')).status,401,'o link antigo não troca a senha');
  assert.equal((await tenantLogin(base,company,'ana@oficina.test',NEW_PASSWORD)).status,200);

  // Deactivating Cris also kills her link, so it cannot be used later to change the password of a switched-off account.
  await body(await api(`/workshops/${id}/users/${cris.id}`,'PATCH',{active:false}));
  assert.equal(pending(cris.id),0);
  assert.match(await errorOf(await useLink(crisLink,'terceira-senha-bem-longa-789')),/Link inválido ou expirado/);
  assert.equal(runtime.store.one('SELECT active FROM users WHERE id=?',cris.id).active,0);

  assert.equal((await useLink(biaLink,'senha-nova-da-bia-123')).status,200,'o link de outra pessoa continua valendo');
});

test('heavy master reads have their own per-user ceilings: 5 backups and 60 audit/learning reads in 10 minutes',async t=>{
  const {platform,api}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id;
  const statuses=[];
  for(let i=0;i<6;i++){const response=await api(`/workshops/${id}/backup`);statuses.push(response.status);await response.arrayBuffer();}
  assert.deepEqual(statuses,[200,200,200,200,200,429],'o 6º backup em 10 minutos é barrado');
  const blocked=await api(`/workshops/${id}/backup`);
  assert.match(await errorOf(blocked,429),/Muitos backups seguidos/);
  assert.equal((await api(`/workshops/${id}/audit`)).status,200,'o teto do backup não vale para a leitura da trilha');
  for(let i=1;i<60;i++)assert.equal((await api(`/workshops/${id}/audit`)).status,200,'consulta '+(i+1));
  assert.match(await errorOf(await api(`/workshops/${id}/memory`),429),/Muitas consultas seguidas/,'trilha e aprendizado dividem o teto de 60');
  assert.equal((await api(`/workshops/${id}/users`)).status,200,'as demais leituras seguem livres');
  assert.equal((await api(`/workshops/${id}/settings`)).status,200);
});

test('a file-system failure in the master panel never shows server paths; the detail only goes to the log',async t=>{
  const {platform,api,dir}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id);
  const secretPath=path.join(runtime.store.dir,'backups','download-ABC123');
  t.mock.method(fs,'mkdtempSync',()=>{throw Object.assign(Error(`ENOENT: no such file or directory, mkdtemp '${secretPath}'`),{code:'ENOENT',syscall:'mkdtemp',path:secretPath});});
  const logged=t.mock.method(console,'error',()=>{});
  const response=await api(`/workshops/${id}/backup`),text=await response.text();
  assert.equal(response.status,400);
  assert.equal(JSON.parse(text).error,'Não foi possível concluir a operação.');
  for(const leak of [secretPath,dir,'download-','mkdtemp','ENOENT'])assert.ok(!text.includes(leak),'vazou: '+leak);
  assert.equal(logged.mock.callCount(),1);
  const line=logged.mock.calls[0].arguments.join(' ');
  assert.match(line,/ENOENT/);assert.ok(!line.includes(secretPath),'o log leva só código e chamada, não o caminho');
  assert.equal(runtime.store.all("SELECT id FROM audit WHERE action='database_backup'").length,0);
});

test('an older company with the removed demo-mode fields stored can still be renamed, and those fields are refused',async t=>{
  const {platform,api}=await boot(t),company=newCompany(platform,'Oficina Antiga'),id=company.id,runtime=platform.getRuntime(id);
  runtime.store.saveSettings({demoWhatsApp:true,demoCustomerId:'qualquer',replyScope:'all',testPhone:''});
  const renamed=await body(await api(`/workshops/${id}/settings`,'PATCH',{name:'Oficina Antiga Motos'}));
  assert.equal(renamed.name,'Oficina Antiga Motos');
  assert.ok(!('demoWhatsApp' in renamed)&&!('demoCustomerId' in renamed),'os campos removidos não voltam na configuração');
  assert.equal((await body(await api(`/workshops/${id}/settings`,'PATCH',{reminderHours:10,welcome:'Olá! Seja bem-vindo.'}))).reminderHours,10,'outros campos também');
  // The removed fields are unknown keys now: refused, and nothing is saved.
  for(const patch of [{demoWhatsApp:true},{demoWhatsApp:false},{demoCustomerId:'qualquer'},{name:'Nome que não grava',demoWhatsApp:true}]){
    assert.equal((await api(`/workshops/${id}/settings`,'PATCH',patch)).status,400,JSON.stringify(patch));
  }
  assert.equal(runtime.store.settings().name,'Oficina Antiga Motos');
  assert.ok(!('demoWhatsApp' in runtime.store.settings())&&!('demoCustomerId' in runtime.store.settings()));
});

test('the last active manager of a company cannot be deactivated or demoted; role changes follow the KodeX rule',async t=>{
  const {platform,api}=await boot(t,{kodexList:KODEX}),company=newCompany(platform,'Oficina Alfa'),id=company.id;
  const only=await body(await newUser(api,company,'dona@oficina.test','manager')),clerk=await body(await newUser(api,company,'balcao@oficina.test','attendant'));
  assert.match(await errorOf(await api(`/workshops/${id}/users/${only.id}`,'PATCH',{active:false})),/única pessoa responsável/);
  assert.match(await errorOf(await api(`/workshops/${id}/users/${only.id}`,'PATCH',{role:'attendant'})),/única pessoa responsável/);
  assert.equal(platform.getRuntime(id).store.one('SELECT role,active FROM users WHERE id=?',only.id).active,1);
  // A second manager frees the first one.
  const second=await body(await newUser(api,company,'socio@oficina.test','manager'));
  assert.equal((await api(`/workshops/${id}/users/${only.id}`,'PATCH',{active:false})).status,200);
  assert.match(await errorOf(await api(`/workshops/${id}/users/${second.id}`,'PATCH',{active:false})),/única pessoa responsável/);
  assert.equal((await api(`/workshops/${id}/users/${only.id}`,'PATCH',{active:true})).status,200,'reativar um gerente sempre pode');
  // Non-managers are free to go; role changes are audited.
  assert.equal((await api(`/workshops/${id}/users/${clerk.id}`,'PATCH',{active:false})).status,200);
  const changed=await body(await api(`/workshops/${id}/users/${clerk.id}`,'PATCH',{role:'mechanic'}));
  assert.equal(changed.role,'mechanic');assert.equal(changed.active,false);
  assert.equal(platform.getRuntime(id).store.all("SELECT id FROM audit WHERE action='user_role_changed'").length,1);
  // admin is for the KodeX list only, in both directions.
  assert.match(await errorOf(await api(`/workshops/${id}/users/${clerk.id}`,'PATCH',{role:'admin'})),/exclusivo da equipe KodeX/);
  const staff=await body(await newUser(api,company,KODEX,'admin'));
  assert.match(await errorOf(await api(`/workshops/${id}/users/${staff.id}`,'PATCH',{role:'manager'})),/só pode ter o perfil Administrador/);
  assert.equal((await api(`/workshops/${id}/users/${staff.id}`,'PATCH',{active:false})).status,200,'a conta KodeX não é a pessoa responsável da empresa');
});

test('Lara learning: list, decide candidates and memories, review with a lesson, delete lessons, customer memory and knowledge',async t=>{
  const {platform,api,masterId}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id),seed=seedLearning(runtime,'a');
  const listed=await body(await api(`/workshops/${id}/memory`));
  assert.deepEqual(listed.memories.map(m=>[m.id,m.status]),[[seed.memoryId,'pending']]);
  assert.equal(listed.reviews.length,1);assert.deepEqual(listed.knowledge.map(k=>k.id),[seed.knowledgeId]);

  // Candidates and memories.
  assert.equal((await api(`/workshops/${id}/memory/candidates/${seed.candidateId}`,'PATCH',{status:'maybe'})).status,400);
  assert.equal((await api(`/workshops/${id}/memory/candidates/${seed.candidateId}`,'PATCH',{status:'approved'})).status,200);
  assert.equal((await body(await api(`/workshops/${id}/memory`))).knowledge.length,2,'a sugestão aprovada virou conhecimento da oficina');
  assert.equal(runtime.store.one('SELECT id FROM knowledge_candidates WHERE id=?',seed.candidateId),undefined);
  assert.equal((await api(`/workshops/${id}/memory/memories/${seed.memoryId}`,'PATCH',{status:'approved'})).status,200);
  assert.equal(runtime.store.one('SELECT status FROM customer_memories WHERE id=?',seed.memoryId).status,'approved');
  assert.match(await errorOf(await api(`/workshops/${id}/memory/candidates/nao-existe`,'PATCH',{status:'approved'})),/não encontrada/);

  // Review: the lesson is limited to 400 characters and must be safe.
  assert.equal((await api(`/workshops/${id}/memory/reviews/${seed.reviewId}`,'PATCH',{status:'approved',lesson:'a'.repeat(401)})).status,400);
  assert.match(await errorOf(await api(`/workshops/${id}/memory/reviews/${seed.reviewId}`,'PATCH',{status:'approved',lesson:'curta'})),/10 a 400 caracteres/);
  const lesson='Sempre confirmar a placa do veículo antes de agendar o serviço.';
  assert.equal((await api(`/workshops/${id}/memory/reviews/${seed.reviewId}`,'PATCH',{status:'approved',lesson})).status,200);
  const afterReview=await body(await api(`/workshops/${id}/memory`));
  assert.deepEqual(afterReview.lessons.map(l=>[l.id,l.lesson]),[[seed.reviewId,lesson]]);assert.equal(afterReview.reviews.length,0);

  // Deletions.
  assert.equal((await api(`/workshops/${id}/memory/lessons/${seed.reviewId}`,'DELETE')).status,200);
  assert.match(await errorOf(await api(`/workshops/${id}/memory/lessons/${seed.reviewId}`,'DELETE')),/não encontrada/);
  assert.equal((await api(`/workshops/${id}/memory/knowledge/${seed.knowledgeId}`,'DELETE')).status,200);
  assert.equal((await api(`/workshops/${id}/memory/customers/${seed.customerId}`,'DELETE')).status,200);
  assert.equal(runtime.store.one('SELECT id FROM customer_memories WHERE customer_id=?',seed.customerId),undefined);
  assert.match(await errorOf(await api(`/workshops/${id}/memory/customers/nao-existe`,'DELETE')),/Registro não encontrado|não encontrad/i);
  const final=await body(await api(`/workshops/${id}/memory`));
  assert.deepEqual([final.memories.length,final.reviews.length,final.lessons.length,final.knowledge.length],[0,0,0,1],'só restou o conhecimento aprovado da sugestão');

  // Every decision is in the company's trail, by the master user.
  const actions=runtime.store.all('SELECT actor,action FROM audit').filter(e=>e.actor===masterId).map(e=>e.action);
  for(const action of ['workshop_knowledge_approved','customer_memory_approved','learning_review_approved','learning_lesson_deleted','workshop_knowledge_deleted','customer_memory_cleared'])assert.ok(actions.includes(action),action);
});

test('a review can be rejected and a rejected memory disappears',async t=>{
  const {platform,api}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id),seed=seedLearning(runtime,'r');
  assert.equal((await api(`/workshops/${id}/memory/reviews/${seed.reviewId}`,'PATCH',{status:'rejected'})).status,200);
  assert.equal((await api(`/workshops/${id}/memory/memories/${seed.memoryId}`,'PATCH',{status:'rejected'})).status,200);
  assert.equal((await api(`/workshops/${id}/memory/candidates/${seed.candidateId}`,'PATCH',{status:'rejected'})).status,200);
  const listed=await body(await api(`/workshops/${id}/memory`));
  assert.deepEqual([listed.memories.length,listed.reviews.length,listed.lessons.length,listed.knowledge.length],[0,0,0,1]);
});

test('backup: a valid SQLite copy of the company, private temporary file removed afterwards, audited, never cached',async t=>{
  const {platform,api,dir}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id);
  await body(await newUser(api,company,'gerente@oficina.test','manager'));
  const response=await api(`/workshops/${id}/backup`);
  assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'),/no-store/);
  assert.match(response.headers.get('content-disposition'),/attachment; filename="?motobot-oficina-alfa\.sqlite"?/);
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0,16).toString('latin1'),'SQLite format 3\0');
  const copy=path.join(dir,'conferencia.sqlite');fs.writeFileSync(copy,bytes);
  const database=new DatabaseSync(copy,{readOnly:true});
  try{assert.deepEqual(database.prepare('SELECT email FROM users').all().map(u=>u.email),['gerente@oficina.test']);}finally{database.close();}
  await until(()=>fs.readdirSync(path.join(runtime.store.dir,'backups')).length===0);
  assert.deepEqual(fs.readdirSync(path.join(runtime.store.dir,'backups')),[],'sem sobras em disco');
  assert.equal(runtime.store.all("SELECT id FROM audit WHERE action='database_backup'").length,1);
  assert.equal(platform.masterStore.all("SELECT entity FROM audit WHERE action='database_backup'").length,1);
});

test('backup: a failure while preparing the copy still leaves nothing on disk and sends no file',async t=>{
  const {platform,api}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id);
  const original=fs.chmodSync;
  t.mock.method(fs,'chmodSync',(...args)=>{if(String(args[0]).includes('download-'))throw Error('sem permissão');return original(...args);});
  const response=await api(`/workshops/${id}/backup`);
  assert.equal(response.status,400);assert.doesNotMatch(response.headers.get('content-type'),/octet|sqlite/);
  assert.deepEqual(fs.readdirSync(path.join(runtime.store.dir,'backups')),[]);
  assert.equal(runtime.store.all("SELECT id FROM audit WHERE action='database_backup'").length,0,'sem arquivo, sem registro de backup');
});

test('full configuration: every field that left the workshop is edited here, AI fields are not',async t=>{
  const {platform,api,masterId}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id);
  const view=await body(await api(`/workshops/${id}/settings`));
  for(const key of ['name','phone','address','opening','closing','lunchStart','lunchEnd','workingDays','welcome','reminderHours','followupDays','automations','business','profile'])assert.ok(key in view,key);
  for(const key of ['aiKey','hasApiKey','aiModel','aiProvider','aiEnabled','personality','autoReply','replyScope','testPhone','demoWhatsApp','demoCustomerId'])assert.ok(!(key in view),'campo fora da configuração: '+key);
  const aiBefore=Object.fromEntries(['aiProvider','aiModel','aiEnabled','personality','autoReply','replyScope','testPhone'].map(k=>[k,runtime.store.settings()[k]]));

  const patch={welcome:'Olá! Aqui é a Oficina Alfa, como podemos ajudar?',reminderHours:12,followupDays:5,automations:true,
    business:{assistantName:'Lara',desiredImprovements:'Mais agilidade na triagem dos orçamentos.'},
    name:'Oficina Alfa Motos',phone:'11988887777',address:'Rua das Flores, 100',opening:540,closing:1020,lunchStart:720,lunchEnd:780,workingDays:[1,2,3,4,5]};
  const saved=await body(await api(`/workshops/${id}/settings`,'PATCH',patch));
  const stored=runtime.store.settings();
  for(const key of Object.keys(patch).filter(k=>k!=='business'))assert.deepEqual(stored[key],patch[key],key);
  assert.equal(stored.business.assistantName,'Lara');assert.equal(stored.business.desiredImprovements,patch.business.desiredImprovements);assert.equal(stored.business.segment,'oficina');
  assert.equal(saved.reminderHours,12);assert.equal(saved.profile.assistantName,'Lara');
  assert.deepEqual(Object.fromEntries(Object.keys(aiBefore).map(k=>[k,stored[k]])),aiBefore,'a IA continua como estava');

  // A partial change leaves the rest; an empty assistant name goes back to the default.
  await body(await api(`/workshops/${id}/settings`,'PATCH',{followupDays:7,business:{assistantName:''}}));
  const partial=runtime.store.settings();
  assert.equal(partial.followupDays,7);assert.equal(partial.reminderHours,12);assert.equal(partial.welcome,patch.welcome);
  assert.ok(!('assistantName' in partial.business));assert.equal(partial.business.desiredImprovements,patch.business.desiredImprovements);

  // Refusals change nothing.
  const refusals=[{reminderHours:0},{followupDays:31},{automations:'sim'},{opening:1100},{lunchStart:800,lunchEnd:700},{workingDays:[]},{welcome:'x'},{business:{assistantName:'A'}},{business:{segment:'padaria'}},{business:{navigation:{}}},{naoExiste:1}];
  for(const payload of refusals)assert.equal((await api(`/workshops/${id}/settings`,'PATCH',payload)).status,400,JSON.stringify(payload));
  for(const payload of [{personality:'Fale como pirata.'},{aiKey:'segredo-segredo'},{aiEnabled:true},{replyScope:'all'},{testPhone:'5511999990000'},{autoReply:true},{aiModel:'x'},{aiProvider:'openai'}])assert.match(await errorOf(await api(`/workshops/${id}/settings`,'PATCH',payload)),/bot principal/,JSON.stringify(payload));
  assert.equal((await api(`/workshops/${id}/settings`,'PATCH',[1])).status,400);
  assert.deepEqual(runtime.store.settings(),partial,'nada mudou com as recusas');

  // Audited in both trails by the master user, with field names only.
  const entry=runtime.store.all("SELECT actor,entity FROM audit WHERE action='settings_saved' ORDER BY created_at").at(-1);
  assert.equal(entry.actor,masterId);assert.match(entry.entity,/followupDays/);assert.doesNotMatch(entry.entity,/Alfa|Lara/);
  assert.equal(platform.masterStore.all("SELECT id FROM audit WHERE action='settings_saved'").length,2);
});

test('the main bot scope is free: a DEMO simulator customer does not lock it, and the removed demo-mode fields are refused',async t=>{
  const {platform,api}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id);
  const stamp=new Date().toISOString(),demoId=randomUUID();
  runtime.store.run('INSERT INTO customers(id,name,phone,is_demo,created_at) VALUES(?,?,?,1,?)',demoId,'Cliente Demonstração','5511900000001',stamp);
  runtime.store.saveSettings({replyScope:'test',testPhone:'5511999990000'});

  // The removed fields cannot be set any more, with or without a DEMO customer.
  for(const patch of [{demoWhatsApp:true,demoCustomerId:demoId},{demoWhatsApp:true},{demoWhatsApp:false},{demoCustomerId:demoId}]){
    assert.equal((await api(`/workshops/${id}/settings`,'PATCH',patch)).status,400,JSON.stringify(patch));
  }
  assert.ok(!('demoWhatsApp' in runtime.store.settings())&&!('demoCustomerId' in runtime.store.settings()));

  // Nothing locks the main bot to the test scope: widening it and clearing the test phone both work.
  const bots=(await body(await api(`/workshops/${id}/bots`))).bots,primary=bots.find(b=>b.is_primary);
  assert.equal((await api(`/workshops/${id}/bots/${primary.id}`,'PATCH',{reply_scope:'all'})).status,200);
  assert.equal(runtime.store.settings().replyScope,'all');
  assert.equal((await api(`/workshops/${id}/bots/${primary.id}`,'PATCH',{test_phone:''})).status,200);
  assert.equal(runtime.store.settings().testPhone,'');
  // Unrelated bot edits keep working, and the DEMO customer stays for the simulator.
  assert.equal((await api(`/workshops/${id}/bots/${primary.id}`,'PATCH',{personality:'Seja objetivo e cordial.'})).status,200);
  assert.equal(runtime.store.one('SELECT is_demo FROM customers WHERE id=?',demoId).is_demo,1);
});

test('companies are isolated: an id from another company never reaches its users, learning, settings, audit or backup',async t=>{
  const {base,platform,api}=await boot(t),alpha=newCompany(platform,'Oficina Alfa'),beta=newCompany(platform,'Oficina Beta');
  const runtimeA=platform.getRuntime(alpha.id),runtimeB=platform.getRuntime(beta.id);
  const userA=await body(await newUser(api,alpha,'ana@alfa.test','manager')),userB=await body(await newUser(api,beta,'bruno@beta.test','manager'));
  await body(await newUser(api,alpha,'extra@alfa.test','attendant'));
  const seedA=seedLearning(runtimeA,'alfa');seedLearning(runtimeB,'beta');

  // Users: another company's id is "not found" and nothing changes.
  assert.match(await errorOf(await api(`/workshops/${beta.id}/users/${userA.id}`,'PATCH',{role:'stock'})),/não encontrado/);
  assert.match(await errorOf(await api(`/workshops/${beta.id}/users/${userA.id}/password`,'POST',{password:NEW_PASSWORD})),/não encontrado/);
  assert.equal(runtimeA.store.one('SELECT role FROM users WHERE id=?',userA.id).role,'manager');
  assert.equal((await tenantLogin(base,alpha,'ana@alfa.test',PASSWORD)).status,200,'a senha de A continua valendo');
  assert.deepEqual((await body(await api(`/workshops/${alpha.id}/users`))).users.map(u=>u.email).sort(),['ana@alfa.test','extra@alfa.test']);
  assert.deepEqual((await body(await api(`/workshops/${beta.id}/users`))).users.map(u=>u.email),['bruno@beta.test']);
  // Learning.
  assert.match(await errorOf(await api(`/workshops/${beta.id}/memory/reviews/${seedA.reviewId}`,'PATCH',{status:'rejected'})),/não encontrada/);
  assert.match(await errorOf(await api(`/workshops/${beta.id}/memory/customers/${seedA.customerId}`,'DELETE')),/não encontrad/i);
  assert.equal((await api(`/workshops/${beta.id}/memory/knowledge/${seedA.knowledgeId}`,'DELETE')).status,400);
  assert.equal(runtimeA.store.all('SELECT id FROM learning_reviews').length,1);assert.equal(runtimeA.store.all('SELECT id FROM workshop_knowledge').length,1);
  assert.equal(runtimeA.store.all('SELECT id FROM customer_memories').length,1);
  // Settings.
  await body(await api(`/workshops/${beta.id}/settings`,'PATCH',{welcome:'Mensagem exclusiva da Beta.',reminderHours:48}));
  assert.notEqual(runtimeA.store.settings().welcome,'Mensagem exclusiva da Beta.');assert.equal(runtimeA.store.settings().reminderHours,24);
  // Audit trail: only the company's own events.
  const auditA=(await body(await api(`/workshops/${alpha.id}/audit`))).audit,auditB=(await body(await api(`/workshops/${beta.id}/audit`))).audit;
  assert.ok(auditA.some(e=>e.entity===userA.id)&&!auditA.some(e=>e.entity===userB.id));
  assert.ok(auditB.some(e=>e.entity===userB.id)&&!auditB.some(e=>e.entity===userA.id));
  // Backup: only the company's own data.
  const bytes=Buffer.from(await (await api(`/workshops/${alpha.id}/backup`)).arrayBuffer()),copy=path.join(platform.masterStore.dir,'isolamento.sqlite');
  fs.writeFileSync(copy,bytes);
  const database=new DatabaseSync(copy,{readOnly:true});
  try{assert.deepEqual(database.prepare('SELECT email FROM users ORDER BY email').all().map(u=>u.email),['ana@alfa.test','extra@alfa.test']);}finally{database.close();fs.rmSync(copy,{force:true});}
});

test('the audit trail route shows the last 100 events of the company with who did each one',async t=>{
  const {platform,api}=await boot(t),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id);
  const person=await body(await newUser(api,company,'gerente@oficina.test','manager'));
  const first=(await body(await api(`/workshops/${id}/audit`))).audit;
  const created=first.find(e=>e.action==='user_created');
  assert.equal(created.entity,person.id);assert.equal(created.actor_name,'Equipe KodeX (KodeX)');
  runtime.store.audit(person.id,'settings_saved');runtime.store.audit('system','whatsapp_phone_unresolved');
  for(let i=0;i<120;i++)runtime.store.audit('system','ai_reply_failed','lote-'+i);
  const trail=(await body(await api(`/workshops/${id}/audit`))).audit;
  assert.equal(trail.length,100);
  assert.deepEqual(Object.keys(trail[0]).sort(),['action','actor','actor_name','created_at','entity','id']);
  assert.ok(trail.every((e,i)=>i===0||trail[i-1].created_at>=e.created_at),'do mais novo para o mais antigo');
  const named=(await body(await api(`/workshops/${id}/audit`))).audit;
  assert.ok(named.every(e=>e.actor_name));
  runtime.store.audit(person.id,'settings_saved','nome');
  assert.equal((await body(await api(`/workshops/${id}/audit`))).audit.find(e=>e.entity==='nome').actor_name,'Pessoa gerente');
});

test('creating users and setting passwords are rate limited per master user',async t=>{
  const {platform,api}=await boot(t),company=newCompany(platform,'Oficina Alfa');
  let blocked=null;
  for(let i=1;i<=31&&!blocked;i++){const response=await api(`/workshops/${company.id}/users/x/password`,'POST',{password:5});if(response.status===429)blocked=i;else assert.equal(response.status,400);}
  assert.equal(blocked,31,'a 31ª tentativa em 10 minutos é barrada');
  assert.equal((await newUser(api,company,'gerente@oficina.test','manager')).status,429,'o teto vale também para criar usuários');
  assert.equal((await api(`/workshops/${company.id}/users`)).status,200,'a leitura não é limitada');
});

test('exclusão definitiva de usuário: some da lista, sessões morrem, proteções e auditoria sem nome',async t=>{
  const {base,platform,api,masterId}=await boot(t,{kodexList:KODEX}),company=newCompany(platform,'Oficina Alfa'),id=company.id,runtime=platform.getRuntime(id);
  await body(await newUser(api,company,'gerente@oficina.test','manager'));
  const person=await body(await newUser(api,company,'saiu@oficina.test','attendant'));
  const cookie=await tenantCookie(base,company,'saiu@oficina.test');
  assert.equal((await tenantUser(base,company,cookie)).email,'saiu@oficina.test');
  runtime.store.run('INSERT INTO password_resets VALUES(?,?,?)',hashToken(randomBytes(32).toString('hex')),person.id,new Date(Date.now()+60000).toISOString());
  runtime.store.audit(person.id,'user_created',person.id);
  // Proteções: e-mail de confirmação errado e excluir a si mesmo (mesmo e-mail do mestre).
  assert.match(await errorOf(await api(`/workshops/${id}/users/${person.id}`,'DELETE',{confirmEmail:'outro@oficina.test'})),/digite o e-mail exato/);
  const self=await body(await newUser(api,company,'master@kodex.test','attendant'));
  assert.match(await errorOf(await api(`/workshops/${id}/users/${self.id}`,'DELETE',{confirmEmail:'master@kodex.test'})),/seu próprio acesso/);
  await body(await api(`/workshops/${id}/users/${self.id}`,'PATCH',{active:false}));
  // Último Gerente responsável não pode ser excluído.
  const manager=(await body(await api(`/workshops/${id}/users`))).users.find(u=>u.email==='gerente@oficina.test');
  assert.match(await errorOf(await api(`/workshops/${id}/users/${manager.id}`,'DELETE',{confirmEmail:'gerente@oficina.test'})),/única pessoa responsável/);
  // Exclusão de verdade.
  const result=await body(await api(`/workshops/${id}/users/${person.id}`,'DELETE',{confirmEmail:'saiu@oficina.test'}));
  assert.equal(result.ok,true);
  const listed=await body(await api(`/workshops/${id}/users`));
  assert.ok(!listed.users.some(u=>u.email==='saiu@oficina.test'),'não aparece mais na lista');
  assert.equal(runtime.store.one('SELECT COUNT(*) n FROM sessions WHERE user_id=?',person.id).n,0,'sessões revogadas');
  assert.equal(runtime.store.one('SELECT COUNT(*) n FROM password_resets WHERE user_id=?',person.id).n,0);
  assert.equal(await tenantUser(base,company,cookie),null,'cookie antigo não entra mais');
  assert.equal((await tenantLogin(base,company,'saiu@oficina.test',PASSWORD)).status,401);
  const audit=await body(await api(`/workshops/${id}/audit`));
  const deletion=audit.audit.find(e=>e.action==='user_deleted');
  assert.ok(deletion,'auditoria registra a exclusão');
  assert.ok(!JSON.stringify(audit).includes('saiu@oficina.test'),'auditoria sem e-mail do excluído');
  assert.ok(!JSON.stringify(audit).includes(person.name),'auditoria sem nome do excluído');
  assert.ok(audit.audit.some(e=>e.actor_name==='Usuário excluído'),'histórico antigo sem nome');
  assert.ok(masterId);});
