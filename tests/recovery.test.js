import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createStore} from '../server/db.js';
import {createApp} from '../server/app.js';
import {createAuth} from '../server/auth.js';
import {createMailer} from '../server/mailer.js';

async function boot(t,mailer){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-recovery-')),store=createStore(dir);
  createAuth(store).createUser({name:'Dona Ana',email:'ana@oficina.test',password:'senha-antiga-123',role:'admin'});
  const {app}=createApp(store,{mailer}),server=createServer(app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const post=(url,body)=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(body)});
  return {base,post};
}

test('password recovery sends a single-use link, hides unknown e-mails and revokes old sessions',async t=>{
  const sent=[],mailer={configured:true,send:async m=>{sent.push(m);}};
  const {base,post}=await boot(t,mailer);
  const login=await post('/api/login',{email:'ana@oficina.test',password:'senha-antiga-123'});
  const oldCookie=login.headers.get('set-cookie').split(';')[0];

  assert.equal((await post('/api/password/forgot',{email:'ninguem@oficina.test'})).status,200);
  assert.equal(sent.length,0);
  assert.equal((await post('/api/password/forgot',{email:'ana@oficina.test'})).status,200);
  assert.equal(sent.length,1);
  const token=/#reset=([a-f0-9]{64})/.exec(sent[0].text)?.[1];
  assert.ok(token);

  assert.equal((await post('/api/password/reset',{token,password:'curta'})).status,400);
  assert.equal((await post('/api/password/reset',{token,password:'senha-nova-456789'})).status,200);
  assert.equal((await post('/api/password/reset',{token,password:'outra-senha-456789'})).status,400);
  assert.equal((await post('/api/login',{email:'ana@oficina.test',password:'senha-antiga-123'})).status,401);
  assert.equal((await post('/api/login',{email:'ana@oficina.test',password:'senha-nova-456789'})).status,200);
  const session=await fetch(base+'/api/session',{headers:{Cookie:oldCookie}});
  assert.equal((await session.json()).user,null);
});

test('without a configured mailer recovery is unavailable and no link is produced',async t=>{
  const {base,post}=await boot(t,createMailer({}));
  assert.equal((await (await fetch(base+'/api/session')).json()).recovery,false);
  assert.equal((await post('/api/password/forgot',{email:'ana@oficina.test'})).status,200);
  assert.equal(createMailer({MAIL_API_URL:'http://inseguro.test',MAIL_API_KEY:'k',MAIL_FROM:'a@b.co'}).configured,false);
  assert.equal(createMailer({MAIL_API_URL:'https://api.test/send',MAIL_API_KEY:'k',MAIL_FROM:'a@b.co'}).configured,true);
});

test('the public presentation page uses only the workshop settings and escapes content',async t=>{
  const {base}=await boot(t,createMailer({}));
  const {renderPresentation,whatsappLink}=await import('../server/presentation.js');
  assert.equal(whatsappLink('(11) 98888-7777','oi'),'https://wa.me/5511988887777?text=oi');
  assert.equal(whatsappLink('123','oi'),null);
  const html=renderPresentation({settings:{name:'<b>Moto & Cia</b>',phone:'11988887777',address:'Rua "A", 1',profile:{assistantName:'Lara'}},services:[{name:'Troca de óleo',duration:30,price:8000},{name:'Diagnóstico',duration:20,price:0}]});
  assert.ok(html.includes('&lt;b&gt;Moto &amp; Cia&lt;/b&gt;')&&!html.includes('<b>Moto'));
  assert.ok(html.includes('R$')&&html.includes('Sob consulta')&&html.includes('https://wa.me/5511988887777'));
  const live=await fetch(base+'/apresentacao');
  assert.equal(live.status,200);
  assert.match(live.headers.get('content-type'),/html/);
  assert.ok(!(await live.text()).includes('ana@oficina.test'));
});