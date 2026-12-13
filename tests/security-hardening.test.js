import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {assertProductionConfig,publicBase,isValidEmail,createAuth} from '../server/auth.js';
import {createStore} from '../server/db.js';
import {createApp} from '../server/app.js';
import {createPlatform} from '../server/platform.js';
import {GOOGLE_ERROR_CODES} from '../server/gcal.js';
import {createMailer,mailConfigIssues} from '../server/mailer.js';
import {welcomeText} from '../server/signup.js';
import {httpsLink,createBilling} from '../server/billing.js';

const root=fileURLToPath(new URL('..',import.meta.url));
const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const quiet=t=>{t.mock.method(console,'error',()=>{});t.mock.method(console,'warn',()=>{});};
function setEnv(t,key,value){
  const before=process.env[key];
  process.env[key]=value;
  t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before;});
}
async function listen(t,app,after=async()=>{}){
  const server=createServer(app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await after();});
  return `http://127.0.0.1:${server.address().port}`;
}
async function bootPlatform(t,{env={},mailer}={}){
  const dir=tmp('motobot-sec-'),platform=createPlatform(dir,{noAutoStart:true,env,mailer});
  const base=await listen(t,platform.app,async()=>{await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {platform,base};
}
const signup=(base,body)=>fetch(base+'/cadastro',{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
const form=(n,extra={})=>({company:'Oficina Teste '+n,name:'Pessoa '+n,email:`pessoa${n}@oficina.test`,password:'senha-bem-longa-1',...extra});
const workshops=platform=>platform.masterStore.all("SELECT id,slug,status FROM workshops WHERE id<>'legacy'");

// ---------- production configuration ----------

test('production refuses to start without the KodeX staff list or the public URL',async t=>{
  assert.doesNotThrow(()=>assertProductionConfig({}));
  assert.doesNotThrow(()=>assertProductionConfig({NODE_ENV:'development'}));
  assert.throws(()=>assertProductionConfig({NODE_ENV:'production'}),/KODEX_ADMIN_EMAILS[\s\S]*PUBLIC_URL/);
  assert.throws(()=>assertProductionConfig({NODE_ENV:'production',PUBLIC_URL:'https://app.test'}),/KODEX_ADMIN_EMAILS/);
  assert.throws(()=>assertProductionConfig({NODE_ENV:'production',KODEX_ADMIN_EMAILS:' , ',PUBLIC_URL:'https://app.test'}),/KODEX_ADMIN_EMAILS/);
  assert.throws(()=>assertProductionConfig({NODE_ENV:'production',KODEX_ADMIN_EMAILS:'eq@kodex.test'}),/PUBLIC_URL/);
  assert.throws(()=>assertProductionConfig({NODE_ENV:'production',KODEX_ADMIN_EMAILS:'eq@kodex.test',PUBLIC_URL:'isto não é url'}),/PUBLIC_URL/);
  assert.doesNotThrow(()=>assertProductionConfig({NODE_ENV:'production',KODEX_ADMIN_EMAILS:'eq@kodex.test',PUBLIC_URL:'https://app.test'}));

  // The real entry point must exit before creating anything.
  const dir=tmp('motobot-sec-boot-');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const run=spawnSync(process.execPath,['server/index.js'],{cwd:root,encoding:'utf8',timeout:20000,killSignal:'SIGKILL',env:{...process.env,NODE_ENV:'production',KODEX_ADMIN_EMAILS:'',PUBLIC_URL:'',DATA_DIR:dir,PORT:'0',HOST:'127.0.0.1'}});
  assert.equal(run.status,1,run.stderr);
  assert.match(run.stderr,/KODEX_ADMIN_EMAILS/);
  assert.match(run.stderr,/PUBLIC_URL/);
  assert.deepEqual(fs.readdirSync(dir),[],'nada deve ser criado quando a configuração é insegura');
});

test('publicBase never trusts the Host header in production',()=>{
  const evil={protocol:'http',get:name=>name.toLowerCase()==='host'?'evil.test':undefined};
  assert.equal(publicBase(evil,{PUBLIC_URL:'https://app.motobot.test/qualquer/caminho'}),'https://app.motobot.test');
  assert.equal(publicBase(evil,{NODE_ENV:'production',PUBLIC_URL:'https://app.motobot.test'}),'https://app.motobot.test');
  assert.throws(()=>publicBase(evil,{NODE_ENV:'production'}),/PUBLIC_URL/);
  assert.equal(publicBase(evil,{}),'http://evil.test','fora de produção o host da requisição é aceito');
});

// ---------- e-mail address validation ----------

const BAD_EMAILS=['a@b.co,c@d.co','a@b.co;c@d.co','a@b.co\r\nBcc: x@y.co','a@b.co\nBcc: x@y.co','a@b.co\r','a<b>@c.co','<a@b.co>','a>@b.co','"a"@b.co','a"b@c.co',"Nome <a@b.co>",'a@b.co c@d.co','a@b.co\0','',' ','nao-e-email','a@b','@b.co','a@@b.co'];

test('isValidEmail accepts a single plain address only',()=>{
  for(const ok of ['ana@oficina.test','a.b+c@sub.dominio.com.br','a@b.co'])assert.equal(isValidEmail(ok),true,ok);
  for(const bad of BAD_EMAILS)assert.equal(isValidEmail(bad),false,JSON.stringify(bad));
  for(const bad of [null,undefined,42,{},['a@b.co']])assert.equal(isValidEmail(bad),false);
  assert.equal(isValidEmail('a'.repeat(65)+'@b.co'),false);
  assert.equal(isValidEmail('a@'+'b'.repeat(250)+'.co'),false);
});

test('createUser rejects lists, line breaks, angle brackets and quotes in the e-mail',t=>{
  const dir=tmp('motobot-sec-user-'),store=createStore(dir),auth=createAuth(store);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  // createUser trims the address, so a bare trailing CR/space is legitimately stored without it; everything else must be refused.
  for(const email of BAD_EMAILS.filter(x=>!isValidEmail(x.trim())&&x.trim()))assert.throws(()=>auth.createUser({name:'Ana',email,password:'senha-bem-longa-1',role:'admin'}),/E-mail inválido/,JSON.stringify(email));
  assert.equal(store.one('SELECT COUNT(*) n FROM users').n,0);
  assert.equal(auth.createUser({name:'Ana',email:'  Ana@Oficina.Test ',password:'senha-bem-longa-1',role:'admin'}).role,'admin');
  assert.equal(store.one('SELECT email FROM users').email,'ana@oficina.test');
});

// ---------- mailer ----------

const SMTP={SMTP_HOST:'smtp.exemplo.test',SMTP_USER:'usuario@exemplo.test',SMTP_PASS:'segredo-super-secreto-123',MAIL_FROM:'MotoBot <usuario@exemplo.test>'};
const logger=()=>{const warns=[],errors=[];return {warns,errors,warn:m=>warns.push(String(m)),error:m=>errors.push(String(m))};};

test('the mailer refuses several recipients, display names and line breaks (SMTP and API)',async()=>{
  const sent=[],factory=()=>({sendMail:async m=>{sent.push(m);}});
  const smtp=createMailer(SMTP,fetch,factory,logger());
  const calls=[],api=createMailer({MAIL_API_URL:'https://api.exemplo.test/send',MAIL_API_KEY:'chave',MAIL_FROM:'a@b.co'},async(...args)=>{calls.push(args);return {ok:true};},factory,logger());
  for(const mailer of [smtp,api]){
    assert.equal(mailer.configured,true);
    for(const to of ['a@b.co,c@d.co','a@b.co\r\nBcc: x@y.co','Ana <a@b.co>','a@b.co;c@d.co','',undefined,['a@b.co']])
      await assert.rejects(()=>mailer.send({to,subject:'Oi',text:'x'}),/Destinatário/,JSON.stringify(to));
    await assert.rejects(()=>mailer.send({to:'a@b.co',subject:'Oi\r\nBcc: x@y.co',text:'x'}),/Assunto/);
    await assert.rejects(()=>mailer.send({to:'a@b.co',subject:'Oi\nX',text:'x'}),/Assunto/);
  }
  assert.equal(sent.length,0,'nada chegou ao transporte SMTP');
  assert.equal(calls.length,0,'nada chegou ao provedor por API');
  await smtp.send({to:'a@b.co',subject:'Oi',text:'x'});
  await api.send({to:'a@b.co',subject:'Oi',text:'x'});
  assert.equal(sent.length,1);
  assert.equal(calls.length,1);
});

test('SMTP options: implicit TLS on 465, mandatory STARTTLS on 587 and bounded timeouts',()=>{
  const seen=[],factory=options=>{seen.push(options);return {sendMail:async()=>{}};};
  createMailer(SMTP,fetch,factory,logger());
  createMailer({...SMTP,SMTP_PORT:'587'},fetch,factory,logger());
  createMailer({...SMTP,SMTP_PORT:'2525'},fetch,factory,logger());
  const [p465,p587,other]=seen;
  assert.equal(p465.port,465);assert.equal(p465.secure,true);assert.equal(p465.requireTLS,false);
  assert.equal(p587.port,587);assert.equal(p587.secure,false);assert.equal(p587.requireTLS,true);
  assert.equal(other.secure,false);assert.equal(other.requireTLS,true,'qualquer porta diferente de 465 exige STARTTLS');
  for(const o of seen)for(const key of ['connectionTimeout','greetingTimeout','socketTimeout']){
    assert.ok(Number.isFinite(o[key])&&o[key]>0&&o[key]<=60000,`${key} precisa ser finito e limitado`);
  }
});

test('partial mail configuration warns once, naming what is missing and never printing values',()=>{
  const log=logger();
  createMailer({SMTP_HOST:'smtp.exemplo.test',SMTP_USER:'usuario@exemplo.test',SMTP_PASS:'segredo-super-secreto-123'},fetch,()=>({}),log);
  assert.equal(log.warns.length,1);
  assert.match(log.warns[0],/MAIL_FROM/);
  assert.match(log.warns[0],/desativado/);
  for(const value of ['smtp.exemplo.test','usuario@exemplo.test','segredo-super-secreto-123'])assert.ok(!log.warns[0].includes(value),'o aviso não pode conter valores');
  createMailer({SMTP_HOST:'smtp.exemplo.test',SMTP_USER:'usuario@exemplo.test',SMTP_PASS:'segredo-super-secreto-123'},fetch,()=>({}),log);
  assert.equal(log.warns.length,1,'o mesmo aviso não se repete');

  const api=logger();
  const mailer=createMailer({MAIL_API_URL:'http://inseguro.exemplo.test/send',MAIL_API_KEY:'chave-secreta-xyz',MAIL_FROM:'a@b.co'},fetch,()=>({}),api);
  assert.equal(mailer.configured,false);
  assert.equal(api.warns.length,1);
  assert.match(api.warns[0],/https/);
  assert.ok(!api.warns[0].includes('chave-secreta-xyz')&&!api.warns[0].includes('inseguro.exemplo.test'));

  const onlyFrom=logger();
  createMailer({MAIL_FROM:'a@b.co'},fetch,()=>({}),onlyFrom);
  assert.equal(onlyFrom.warns.length,1);

  for(const env of [{},SMTP,{MAIL_API_URL:'https://api.exemplo.test/send',MAIL_API_KEY:'k',MAIL_FROM:'a@b.co'}]){
    const quietLog=logger();
    createMailer(env,fetch,()=>({sendMail:async()=>{}}),quietLog);
    assert.equal(quietLog.warns.length,0,'configuração vazia ou completa não gera aviso');
    assert.deepEqual(mailConfigIssues(env),[]);
  }
});

test('a failing mail API is reported without leaking the key or the URL',async()=>{
  const log=logger();
  const mailer=createMailer({MAIL_API_URL:'https://api.exemplo.test/send?token=abc',MAIL_API_KEY:'chave-secreta-xyz',MAIL_FROM:'a@b.co'},async()=>({ok:false,status:401,text:async()=>'chave inválida chave-secreta-xyz em https://api.exemplo.test/send?token=abc'}),()=>({}),log);
  await assert.rejects(()=>mailer.send({to:'a@b.co',subject:'Oi',text:'x'}),error=>/401/.test(error.message)&&!error.message.includes('chave-secreta-xyz'));
  assert.equal(log.errors.length,1);
  assert.ok(!log.errors[0].includes('chave-secreta-xyz')&&!log.errors[0].includes('token=abc'));
});

// ---------- payment link ----------

test('httpsLink only accepts plain https links',async()=>{
  assert.equal(httpsLink('https://pagamento.exemplo.test/c/123?x=1'),'https://pagamento.exemplo.test/c/123?x=1');
  assert.equal(httpsLink('  https://pagamento.exemplo.test/c/1  '),'https://pagamento.exemplo.test/c/1');
  for(const bad of ['javascript:alert(1)','JavaScript:alert(document.cookie)','http://pagamento.exemplo.test/c/1','data:text/html,<script>1</script>','ftp://x.test/a','//x.test/a','https://user:senha@x.test/a','https://x.test/'+'a'.repeat(1001),'','   ','não é url',null,undefined,42,{},['https://x.test']])
    assert.equal(httpsLink(bad),null,String(bad).slice(0,40));

  const reply=body=>async()=>({ok:true,json:async()=>body});
  const billing=body=>createBilling({BILLING_PROVIDER:'asaas',BILLING_API_URL:'https://cobranca.exemplo.test/c',BILLING_API_KEY:'k'},reply(body));
  assert.deepEqual(await billing({reference:'r1',url:'javascript:alert(1)'}).createCharge({amount:100}),{reference:'r1',url:null});
  assert.deepEqual(await billing({reference:'r2',url:'http://x.test/p'}).createCharge({amount:100}),{reference:'r2',url:null});
  await assert.rejects(()=>billing({url:'javascript:alert(1)'}).createCharge({amount:100}),/https/);
  assert.equal((await billing({url:'https://pay.exemplo.test/1'}).createCharge({amount:100})).url,'https://pay.exemplo.test/1');
});

// ---------- open signup ----------

test('signup refuses KodeX staff e-mails with a generic message and creates nothing',async t=>{
  quiet(t);
  setEnv(t,'KODEX_ADMIN_EMAILS','equipe@kodex.test, Dono@Kodex.Test');
  const sent=[],{platform,base}=await bootPlatform(t,{mailer:{configured:true,send:async m=>{sent.push(m);}}});
  for(const email of ['equipe@kodex.test','EQUIPE@kodex.test','  dono@kodex.test  ']){
    const response=await signup(base,form(1,{email}));
    const html=await response.text();
    assert.equal(response.status,400,email);
    assert.ok(html.includes('Não foi possível criar a conta com este e-mail'),email);
    assert.ok(!/reservad|administrador|equipe da|staff/i.test(html.replace(/value="[^"]*"/g,'')),'a mensagem não revela a lista KodeX');
    assert.equal(response.headers.get('set-cookie'),null);
  }
  assert.deepEqual(workshops(platform),[],'nenhuma oficina criada');
  assert.equal(sent.length,0);
  const ok=await signup(base,form(2));
  assert.equal(ok.status,303,'e-mail comum continua funcionando');
  assert.equal(workshops(platform).length,1);
});

test('signup has a global hourly ceiling that counts only successful signups',async t=>{
  quiet(t);
  const {platform,base}=await bootPlatform(t,{env:{SIGNUP_GLOBAL_LIMIT_PER_HOUR:'2',SIGNUP_LIMIT_PER_HOUR:'100'}});
  for(let i=0;i<4;i++)assert.equal((await signup(base,form(i,{password:'curta'}))).status,400,'tentativas inválidas não gastam o limite');
  assert.equal((await signup(base,form(10))).status,303);
  assert.equal((await signup(base,form(11))).status,303);
  const blocked=await signup(base,form(12));
  assert.equal(blocked.status,429);
  assert.ok((await blocked.text()).includes('Muitas tentativas'));
  assert.equal(workshops(platform).length,2,'a terceira oficina não foi criada');
});

test('signup per-address limit stays in force',async t=>{
  quiet(t);
  const {base}=await bootPlatform(t,{env:{SIGNUP_LIMIT_PER_HOUR:'2',SIGNUP_GLOBAL_LIMIT_PER_HOUR:'100'}});
  assert.equal((await signup(base,form(20))).status,303);
  assert.equal((await signup(base,form(21))).status,303);
  assert.equal((await signup(base,form(22))).status,429);
});

test('the welcome e-mail is fixed text and never echoes the company or the name typed in the form',async t=>{
  quiet(t);
  const sent=[],{platform,base}=await bootPlatform(t,{mailer:{configured:true,send:async m=>{sent.push(m);}}});
  const company='Golpe Premiado Ganhe R$ 1000 agora',name='Fulano Golpista Silva';
  const response=await signup(base,form(30,{company,name}));
  assert.equal(response.status,303);
  assert.equal(sent.length,1);
  const [mail]=sent,slug=workshops(platform)[0].slug;
  assert.equal(mail.to,'pessoa30@oficina.test');
  assert.equal(mail.subject,'Bem-vindo ao MotoBot');
  assert.ok(mail.text.includes(`/w/${slug}/`));
  assert.ok(!mail.text.includes(company)&&!mail.text.includes('Golpe')&&!mail.text.includes(name)&&!mail.text.includes('Golpista')&&!mail.text.includes('Fulano'));
  assert.ok(!mail.text.includes('senha-bem-longa-1'));

  const text=welcomeText({url:'https://app.test/w/x/',planName:'Teste gratuito',trialDays:7,phone:'(61) 9-0000-0000',company:'EMPRESA-INJETADA',name:'NOME-INJETADO'});
  assert.ok(text.includes('https://app.test/w/x/')&&text.includes('Teste gratuito')&&text.includes('7 dias'));
  assert.ok(!text.includes('EMPRESA-INJETADA')&&!text.includes('NOME-INJETADO'));
});

test('a mail failure never suspends or cancels the new account',async t=>{
  quiet(t);
  const modes={
    rejects:()=>Promise.reject(new Error('SMTP caiu')),
    throws:()=>{throw new Error('falha síncrona');},
    hangs:()=>new Promise(()=>{})
  };
  for(const [mode,send] of Object.entries(modes)){
    let attempts=0;
    const {platform,base}=await bootPlatform(t,{mailer:{configured:true,send:async(...a)=>{attempts++;return send(...a);}}});
    const response=await signup(base,form(40));
    assert.equal(response.status,303,mode);
    assert.match(response.headers.get('location'),/^\/w\//,mode);
    const cookie=response.headers.get('set-cookie').split(';')[0];
    await sleep(60);
    assert.equal(attempts,1,mode);
    const [w]=workshops(platform);
    assert.equal(w.status,'active',mode+': a conta continua ativa');
    const session=await (await fetch(base+response.headers.get('location')+'api/session',{headers:{Cookie:cookie}})).json();
    assert.equal(session.user?.email,'pessoa40@oficina.test',mode+': o dono continua logado');
    if(mode!=='hangs')assert.ok(platform.masterStore.all("SELECT action FROM audit WHERE action='welcome_mail_failed'").length>=1,mode+': a falha foi auditada');
    assert.equal(platform.masterStore.all("SELECT action FROM audit WHERE action IN ('workshop_self_signup_failed','signup_workshop_canceled')").length,0,mode);
  }
});

test('a missing public URL in production refuses the signup (origin cannot be verified) and sends nothing',async t=>{
  quiet(t);
  const sent=[],{platform,base}=await bootPlatform(t,{env:{NODE_ENV:'production'},mailer:{configured:true,send:async m=>{sent.push(m);}}});
  const response=await signup(base,form(50));
  assert.equal(response.status,403,'sem PUBLIC_URL a origem não pode ser conferida: falha fechada (o servidor de produção nem inicia assim)');
  assert.equal(sent.length,0,'sem PUBLIC_URL nenhum e-mail com link do host da requisição é enviado');
  assert.deepEqual(workshops(platform),[]);
});

// ---------- password recovery ----------

async function bootRecovery(t,mailer){
  const dir=tmp('motobot-sec-recovery-'),store=createStore(dir);
  createAuth(store).createUser({name:'Dona Ana',email:'ana@oficina.test',password:'senha-antiga-123',role:'admin'});
  const {app}=createApp(store,{mailer});
  const base=await listen(t,app,()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const forgot=async email=>{const response=await fetch(base+'/api/password/forgot',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email}),signal:AbortSignal.timeout(3000)});return {status:response.status,body:await response.text()};};
  return {store,forgot};
}

test('password forgot answers the same for known and unknown e-mails, whatever the mail provider does',async t=>{
  quiet(t);
  const modes={
    works:async()=>{},
    rejects:()=>Promise.reject(new Error('SMTP caiu')),
    throws:()=>{throw new Error('falha síncrona');},
    hangs:()=>new Promise(()=>{})
  };
  for(const [mode,behaviour] of Object.entries(modes)){
    const sent=[],{store,forgot}=await bootRecovery(t,{configured:true,send:async m=>{sent.push(m);return behaviour(m);}});
    const known=await forgot('ana@oficina.test'),unknown=await forgot('ninguem@oficina.test'),list=await forgot('ana@oficina.test,ninguem@oficina.test'),mixed=await forgot('  ANA@Oficina.test ');
    assert.equal(known.status,200,mode);
    assert.deepEqual(unknown,known,mode+': e-mail inexistente responde igual');
    assert.deepEqual(list,known,mode+': lista de e-mails responde igual');
    assert.deepEqual(mixed,known,mode);
    assert.deepEqual(JSON.parse(known.body),{ok:true});
    await sleep(60);
    assert.equal(sent.length,2,mode+': só o e-mail existente (2 pedidos) recebe mensagem, nunca a lista');
    assert.ok(sent.every(m=>m.to==='ana@oficina.test'));
    assert.equal(store.all('SELECT * FROM password_resets').length,1);
    if(mode==='rejects'||mode==='throws')assert.ok(store.all("SELECT action FROM audit WHERE action='password_reset_mail_failed'").length>=1,mode+': falha auditada');
  }
});

test('password forgot without a configured mailer answers the same too',async t=>{
  const {forgot}=await bootRecovery(t,{configured:false,send:async()=>{throw Error('não deve ser chamado');}});
  const known=await forgot('ana@oficina.test');
  assert.equal(known.status,200);
  assert.deepEqual(await forgot('ninguem@oficina.test'),known);
});

// ---------- cross-site requests ----------

test('Sec-Fetch-Site other than same-origin is rejected on the master panel and on a workshop',async t=>{
  const {base}=await bootPlatform(t);
  const post=(url,site,body={email:'x@y.co',password:'senha-bem-longa-1'})=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',Origin:base,...(site?{'Sec-Fetch-Site':site}:{})},body:JSON.stringify(body)});
  for(const url of ['/master/api/login','/api/login'])for(const site of ['cross-site','same-site','none']){
    const response=await post(url,site);
    assert.equal(response.status,403,`${url} ${site}`);
    assert.match((await response.json()).error,/Origem/);
  }
  for(const url of ['/master/api/login','/api/login']){
    assert.notEqual((await post(url,'same-origin')).status,403,url+' same-origin');
    assert.notEqual((await post(url,undefined)).status,403,url+' sem o cabeçalho (clientes que não são navegador)');
  }
  const wrongOrigin=await fetch(base+'/master/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://evil.test','Sec-Fetch-Site':'same-origin'},body:'{}'});
  assert.equal(wrongOrigin.status,403,'o cabeçalho Origin continua sendo conferido');
});

// ---------- hardening round 2 ----------

test('production refuses a PUBLIC_URL that is not https',()=>{
  const env=PUBLIC_URL=>({NODE_ENV:'production',KODEX_ADMIN_EMAILS:'eq@kodex.test',PUBLIC_URL});
  assert.throws(()=>assertProductionConfig(env('http://app.test')),/PUBLIC_URL[\s\S]*https/);
  assert.throws(()=>assertProductionConfig(env('ftp://app.test')),/PUBLIC_URL/);
  assert.doesNotThrow(()=>assertProductionConfig(env('https://app.test')));
  assert.doesNotThrow(()=>assertProductionConfig({NODE_ENV:'development',PUBLIC_URL:'http://127.0.0.1:3011'}),'fora de produção http continua valendo');
});

test('createUser refuses a KodeX e-mail unless the caller explicitly allows it',t=>{
  setEnv(t,'KODEX_ADMIN_EMAILS','equipe@kodex.test, Dono@Kodex.Test');
  const dir=tmp('motobot-sec-kodex-'),store=createStore(dir),auth=createAuth(store);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const input=email=>({name:'Ana',email,password:'senha-bem-longa-1',role:'admin'});
  for(const email of ['equipe@kodex.test','  EQUIPE@Kodex.Test ','dono@kodex.test']){
    assert.throws(()=>auth.createUser(input(email)),/Não foi possível criar a conta com este e-mail/,email);
    assert.throws(()=>auth.createUser(input(email),{}),/com este e-mail/,email+' sem permissão explícita');
    assert.throws(()=>auth.createUser(input(email),{allowKodex:'true'}),/com este e-mail/,email+' só true literal vale');
  }
  assert.equal(store.all('SELECT id FROM users').length,0,'nada foi gravado');
  assert.equal(auth.createUser(input('equipe@kodex.test'),{allowKodex:true}).role,'admin');
  assert.equal(auth.createUser(input('cliente@oficina.test')).role,'admin','e-mail comum não precisa de permissão');
  try{auth.createUser(input('dono@kodex.test'));}catch(e){assert.ok(!/lista|KODEX_ADMIN|equipe@/i.test(e.message),'a mensagem não revela a lista');}
});

test('setup of a customer workshop refuses KodeX e-mails; the main workshop and the master panel still accept them',async t=>{
  quiet(t);
  setEnv(t,'KODEX_ADMIN_EMAILS','equipe@kodex.test, Dono@Kodex.Test');
  const {platform,base}=await bootPlatform(t);
  const plan=platform.plans.create({name:'Completo',monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda']});
  const company=platform.provision({name:'Moto Sigma',slug:'moto-sigma',joined_on:new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo'}).format(new Date()),plan_id:plan.id,trial_ends_on:null});
  const post=(url,body)=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(body)});
  const tenant=platform.getRuntime(company.id).store,token=tenant.setupToken();
  const admin=email=>({token,name:'Dona Ana',email,password:'senha-bem-longa-1'});

  for(const email of ['equipe@kodex.test','EQUIPE@kodex.test','  dono@kodex.test  ']){
    const response=await post('/w/moto-sigma/api/setup',admin(email)),text=await response.text();
    assert.equal(response.status,400,email);
    assert.match(text,/Não foi possível criar a conta com este e-mail/);
    assert.ok(!/kodex/i.test(text),'a resposta não revela a lista KodeX');
  }
  assert.equal(tenant.all('SELECT id FROM users').length,0,'nenhum usuário criado na empresa cliente');
  assert.equal((await post('/w/moto-sigma/api/setup',admin('dona@oficina.test'))).status,200,'e-mail comum ativa a empresa com o mesmo código');

  // The main workshop is KodeX's own: its first user is an admin (KodeX) and may be on the list.
  const legacy=await post('/api/setup',{token:platform.legacyStore.setupToken(),name:'Equipe KodeX',email:'equipe@kodex.test',password:'senha-bem-longa-1'});
  assert.equal(legacy.status,200,await legacy.clone().text());
  assert.equal((await legacy.json()).user.role,'admin');
  assert.equal(platform.legacyStore.one('SELECT role FROM users').role,'admin');
  assert.equal(tenant.one('SELECT role FROM users').role,'manager','a oficina cliente nasce com gerente, nunca com administrador');
  // /api/users no longer exists in a workshop (user management is only in the master panel).
  const login=await post('/api/login',{email:'equipe@kodex.test',password:'senha-bem-longa-1'});
  assert.equal(login.status,200);
  const cookie=login.headers.getSetCookie()[0].split(';')[0];
  const added=await fetch(base+'/api/users',{method:'POST',headers:{'Content-Type':'application/json',Origin:base,Cookie:cookie},body:JSON.stringify({name:'Colega',email:'dono@kodex.test',password:'senha-bem-longa-1',role:'admin'})});
  assert.equal(added.status,404);

  // The master panel setup is the KodeX team itself.
  const master=await post('/master/api/setup',{token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:'equipe@kodex.test',password:'senha-bem-longa-1'});
  assert.equal(master.status,200,await master.clone().text());
});

test('SMTP requires STARTTLS on every port other than 465',()=>{
  const seen=[],factory=options=>{seen.push(options);return {sendMail:async()=>{}};};
  for(const port of ['25','587','2525','2587'])createMailer({...SMTP,SMTP_PORT:port},fetch,factory,logger());
  createMailer({...SMTP,SMTP_PORT:'465'},fetch,factory,logger());
  for(const o of seen.slice(0,4))assert.equal(o.requireTLS,true,'porta '+o.port);
  assert.equal(seen[4].secure,true);assert.equal(seen[4].requireTLS,false);
});

test('POST /cadastro applies the same Sec-Fetch-Site / Origin rule as the authenticated routes',async t=>{
  quiet(t);
  const {platform,base}=await bootPlatform(t,{env:{SIGNUP_LIMIT_PER_HOUR:'100',SIGNUP_GLOBAL_LIMIT_PER_HOUR:'100'}});
  const send=(n,headers)=>fetch(base+'/cadastro',{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(form(n))});
  const refused=[['Origin de outro site',{Origin:'https://evil.test'}],['Origin null',{Origin:'null'}],['Origin de outro site com same-origin',{Origin:'https://evil.test','Sec-Fetch-Site':'same-origin'}],['cross-site',{Origin:base,'Sec-Fetch-Site':'cross-site'}],['same-site',{Origin:base,'Sec-Fetch-Site':'same-site'}],['none',{Origin:base,'Sec-Fetch-Site':'none'}],['same-origin sem Origin',{'Sec-Fetch-Site':'same-origin'}]];
  let n=60;
  for(const [label,headers] of refused){
    const response=await send(n++,headers);
    assert.equal(response.status,403,label);
    assert.ok((await response.text()).includes('Origem da solicitação inválida'),label);
    assert.equal(response.headers.get('set-cookie'),null,label);
  }
  assert.deepEqual(workshops(platform),[],'nenhuma oficina criada por requisição de origem inválida');
  assert.equal((await send(80,{Origin:base,'Sec-Fetch-Site':'same-origin'})).status,303,'formulário do próprio site (navegador)');
  assert.equal((await send(81,{Origin:base})).status,303,'Origin correto sem Sec-Fetch-Site');
  assert.equal((await send(82,{})).status,303,'cliente sem Origin e sem Sec-Fetch-Site continua aceito');
  assert.equal(workshops(platform).length,3);
});

test('the Google callback only redirects with a code from a closed list and the front end shows fixed messages',async t=>{
  quiet(t);
  const {base}=await bootPlatform(t);
  const callback=query=>fetch(`${base}/master/api/google/callback?${query}`,{redirect:'manual'});
  const codes=location=>new URL(location,'http://x.test').searchParams.get('google_erro');
  const attack='<script>alert(1)</script> Sua senha expirou, ligue para 0800';
  const denied=await callback('error='+encodeURIComponent(attack));
  assert.equal(denied.headers.get('location'),'/master/empresas?google_erro=cancelado','o texto da URL nunca volta no redirecionamento');
  const bad=await callback('code=abc&state='+encodeURIComponent(attack));
  assert.equal(bad.status,303);
  assert.equal(codes(bad.headers.get('location')),'estado_invalido');
  assert.ok(GOOGLE_ERROR_CODES.includes('falha'));
  for(const response of [denied,bad])assert.ok(GOOGLE_ERROR_CODES.includes(codes(response.headers.get('location'))));

  const source=fs.readFileSync(path.join(root,'src','Master.jsx'),'utf8');
  for(const code of GOOGLE_ERROR_CODES)assert.ok(new RegExp(`\\b${code}:'`).test(source),`Master.jsx precisa de mensagem fixa para ${code}`);
  assert.ok(/Object\.hasOwn\(GOOGLE_ERRORS,code\)/.test(source),'código desconhecido cai na mensagem genérica');
  assert.ok(!/failure\.slice|message:failure[,}]/.test(source),'o texto de google_erro não pode ir direto para a tela');
});

// ---------- AI provider checks live only in the master panel ----------

const TYPED_KEY='sk-ant-digitada-no-formulario-111';
const SAVED_KEY='sk-ant-guardada-na-empresa-222';
const BAD_KEY='sk-ant-chave-recusada-333333';
const MASTER_PASSWORD='senha-bem-longa-123';
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});

// A fake provider API: no network. It records what it was asked and echoes a rejected key in its error text, like some real providers do.
function fakeProvider(){
  const calls=[];
  const reply=(status,payload)=>({ok:status<400,status,json:async()=>payload,text:async()=>JSON.stringify(payload)});
  const fetcher=async(url,options={})=>{
    const body=options.body?JSON.parse(options.body):null,key=options.headers?.['x-api-key']||'';
    calls.push({url:String(url),key,body});
    if(key===BAD_KEY)return reply(401,{error:{message:'invalid x-api-key '+BAD_KEY}});
    if(String(url).endsWith('/v1/models?limit=1000'))return reply(200,{data:[{id:'claude-haiku-teste'},{id:'claude-sonnet-teste'},{id:'embed-nao-e-chat'}]});
    if(String(url).endsWith('/v1/messages')){
      const flow=String(body.system||'').includes('CENÁRIO SINTÉTICO DE TESTE');
      return reply(200,{stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(flow?{action:'service_request',serviceId:'oil',vehicleId:'vehicle-qa'}:{action:'reply',text:'OK'})}]});
    }
    return reply(404,{error:{message:'rota desconhecida'}});
  };
  return {fetcher,calls};
}
async function bootMasterWithProvider(t,{fetcher}={}){
  const provider=fakeProvider(),dir=tmp('motobot-ai-master-'),platform=createPlatform(dir,{noAutoStart:true,env:{},fetcher:fetcher||provider.fetcher});
  const base=await listen(t,platform.app,async()=>{await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:'master@kodex.test',password:MASTER_PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:MASTER_PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const master=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body?JSON.stringify(body):undefined});
  const plan=platform.plans.create({name:'Completo',monthly:9900,setup_fee:0,trial_days:0,modules:['inbox','ai','whatsapp']});
  const company=platform.provision({name:'Moto IA',slug:'moto-ia',joined_on:today(),plan_id:plan.id,trial_ends_on:null});
  const [primary]=platform.bots.list(company.id,'system');
  return {platform,base,master,provider,company,primary,path:name=>`/workshops/${company.id}/bots/${primary.id}/${name}`};
}

test('the master lists models and tests a company bot with the typed or the saved key and never returns the key',async t=>{
  const {platform,master,provider,company,primary,path}=await bootMasterWithProvider(t);
  const auditText=()=>JSON.stringify(platform.masterStore.all('SELECT * FROM audit'));
  const tenant=()=>platform.getRuntime(company.id).store;

  const typed=await master(path('models'),'POST',{provider:'anthropic',apiKey:TYPED_KEY});
  assert.equal(typed.status,200);
  const typedText=await typed.text();
  assert.deepEqual(JSON.parse(typedText).models,['claude-haiku-teste','claude-sonnet-teste'],'só modelos de conversa, ordenados');
  assert.ok(!typedText.includes(TYPED_KEY));
  assert.equal(provider.calls.at(-1).key,TYPED_KEY,'a chave digitada foi usada no provedor');
  assert.ok(!tenant().settings().aiKey,'listar modelos não grava a chave digitada');

  const saved=await master(`/workshops/${company.id}/bots/${primary.id}`,'PATCH',{provider:'anthropic',model:'claude-haiku-teste',provider_key:SAVED_KEY});
  assert.equal(saved.status,200);
  const fromSaved=await master(path('models'),'POST',{});
  assert.equal(fromSaved.status,200);
  assert.ok(!(await fromSaved.text()).includes(SAVED_KEY));
  assert.equal(provider.calls.at(-1).key,SAVED_KEY,'sem chave digitada, vale a chave já guardada na empresa');

  const tested=await master(path('test'),'POST',{provider:'anthropic',model:'claude-sonnet-teste'});
  assert.equal(tested.status,200);
  const testedText=await tested.text(),result=JSON.parse(testedText);
  assert.equal(result.ok,true);
  assert.equal(result.model,'claude-sonnet-teste');
  assert.match(result.response,/Protocolo operacional validado/);
  assert.ok(!testedText.includes(SAVED_KEY));
  assert.equal(provider.calls.at(-1).body.model,'claude-sonnet-teste');
  assert.equal(provider.calls.at(-1).key,SAVED_KEY);

  const withTyped=await master(path('test'),'POST',{provider:'anthropic',apiKey:TYPED_KEY,model:'claude-haiku-teste'});
  assert.equal(withTyped.status,200);
  assert.equal(provider.calls.at(-1).key,TYPED_KEY);
  assert.equal(tenant().settings().aiKey,SAVED_KEY,'testar com outra chave não substitui a guardada');

  const flow=await master(path('test-flow'),'POST',{provider:'anthropic',model:'claude-haiku-teste'});
  assert.equal(flow.status,200);
  const flowText=await flow.text();
  assert.match(JSON.parse(flowText).response,/Lara validada/);
  assert.ok(!flowText.includes(SAVED_KEY));

  const audit=auditText();
  assert.ok(audit.includes('bot_provider_tested')&&audit.includes('bot_flow_tested'),'os testes ficam no registro');
  for(const secret of [TYPED_KEY,SAVED_KEY])assert.ok(!audit.includes(secret),'o registro nunca guarda a chave');
});

test('master provider checks scrub the key from provider errors and refuse what cannot work',async t=>{
  const {platform,base,master,provider,company,primary,path}=await bootMasterWithProvider(t);
  const rejected=await master(path('models'),'POST',{provider:'anthropic',apiKey:BAD_KEY});
  assert.equal(rejected.status,400);
  const rejectedText=await rejected.text();
  assert.ok(!rejectedText.includes(BAD_KEY),'a chave que o provedor repetiu no erro não volta ao navegador');
  assert.ok(JSON.parse(rejectedText).error.length>0);
  const rejectedTest=await master(path('test'),'POST',{provider:'anthropic',apiKey:BAD_KEY,model:'claude-haiku-teste'});
  assert.equal(rejectedTest.status,400);
  assert.ok(!(await rejectedTest.text()).includes(BAD_KEY));

  const asked=provider.calls.length;
  assert.match((await (await master(path('models'),'POST',{provider:'anthropic'})).json()).error,/chave/i,'sem chave digitada nem guardada');
  assert.equal((await master(path('models'),'POST',{provider:'openai'})).status,400);
  for(const body of [{provider:'outro'},{provider:'anthropic',apiKey:'curta'},{provider:'anthropic',apiKey:'k'.repeat(501)},{provider:'anthropic',apiKey:TYPED_KEY,model:'modelo com espaço'},{provider:'anthropic',apiKey:TYPED_KEY,model:'m'.repeat(201)}]){
    for(const route of ['models','test','test-flow'])assert.equal((await master(path(route),'POST',body)).status,400,`${route} ${JSON.stringify(body).slice(0,60)}`);
  }
  assert.equal(provider.calls.length,asked,'entrada inválida nunca chega ao provedor');

  const second=platform.bots.create(company.id,{name:'Bot secundário',provider:'anthropic'},'system');
  for(const route of ['models','test','test-flow']){
    const response=await master(`/workshops/${company.id}/bots/${second.id}/${route}`,'POST',{provider:'anthropic',apiKey:TYPED_KEY,model:'claude-haiku-teste'});
    assert.equal(response.status,400,route);
    assert.match((await response.json()).error,/bot principal/);
  }
  assert.equal((await master(`/workshops/${company.id}/bots/inexistente/models`,'POST',{})).status,400);
  assert.equal((await master(`/workshops/inexistente/bots/${primary.id}/models`,'POST',{})).status,400);
  assert.equal(provider.calls.length,asked,'bot secundário ou inexistente nunca chega ao provedor');

  for(const route of ['models','test','test-flow']){
    const anonymous=await fetch(base+'/master/api'+path(route),{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:'{}'});
    assert.equal(anonymous.status,401,route);
  }
});

test('master provider checks: a 401/403 always gets one fixed sentence and other errors lose anything that looks like a key',async t=>{
  const reply=(status,payload)=>({ok:false,status,json:async()=>payload,text:async()=>JSON.stringify(payload)});
  const PARTIAL='sk-ant-digi*****-111',GOOGLE_PARTIAL='AIzaSyPartialKey1234',BEARER='Bearer abcdefghijkl1234';
  const answers={
    'chave-recusada-401':reply(401,{error:{message:'Incorrect API key provided: '+PARTIAL+'. Conta secreta-da-empresa'}}),
    'chave-recusada-403':reply(403,{error:{message:'permissão negada para o projeto projeto-confidencial'}}),
    'chave-erro-5xx-ab':reply(500,{error:{message:`falha interna perto de ${PARTIAL}, ${GOOGLE_PARTIAL} e Authorization: ${BEARER}`}}),
    'chave-limite-429x':reply(429,{error:{message:'cota excedida'}})
  };
  const fetcher=async(url,options={})=>answers[options.headers?.['x-api-key']]||reply(404,{error:{message:'rota desconhecida'}});
  const {master,path}=await bootMasterWithProvider(t,{fetcher});
  const failure=async(route,apiKey)=>{const response=await master(path(route),'POST',{provider:'anthropic',apiKey,model:'claude-haiku-teste'});assert.equal(response.status,400,`${route} ${apiKey}`);return (await response.json()).error;};
  for(const route of ['models','test','test-flow']){
    for(const apiKey of ['chave-recusada-401','chave-recusada-403'])assert.equal(await failure(route,apiKey),'O provedor recusou a chave informada.',`${route} ${apiKey}: frase fixa, sem texto do provedor`);
    const server=await failure(route,'chave-erro-5xx-ab');
    for(const leak of [PARTIAL,GOOGLE_PARTIAL,BEARER,'abcdefghijkl1234','sk-ant-digi'])assert.ok(!server.includes(leak),`${route}: vazou ${leak} em "${server}"`);
    assert.match(server,/\[chave removida\]/);assert.match(server,/retornou erro 500/,'o resto da explicação continua útil');
    assert.match(await failure(route,'chave-limite-429x'),/atingiu o limite de requisições/,'erros sem chave seguem com a mensagem do provedor');
  }
});

test('master provider checks have a per-user rate limit',async t=>{
  const {master,provider,path}=await bootMasterWithProvider(t);
  const statuses=[];
  for(let n=0;n<31;n++)statuses.push((await master(path('models'),'POST',{provider:'invalido'})).status);
  assert.deepEqual([...new Set(statuses.slice(0,30))],[400],'as 30 primeiras passam pela validação');
  assert.equal(statuses[30],429,'a 31ª é barrada');
  assert.equal(provider.calls.length,0);
  assert.equal((await master('/state')).status,200,'o limite vale só para os testes de provedor');
});
