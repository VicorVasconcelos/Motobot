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

