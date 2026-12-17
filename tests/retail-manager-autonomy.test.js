import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createStore} from '../server/db.js';
import {createApp} from '../server/app.js';
import {createAuth} from '../server/auth.js';

const PASSWORD='senha-bem-longa-1';
class FakeClient extends EventEmitter{async initialize(){}async destroy(){}async logout(){}}

async function boot(t){
  const before=process.env.KODEX_ADMIN_EMAILS;process.env.KODEX_ADMIN_EMAILS='kodex@kodex.test';
  t.after(()=>{if(before===undefined)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=before;});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-autonomy-')),store=createStore(dir,{env:{}});
  store.saveSettings({name:'Drogaria Nacional',business:{segment:'drogaria'}});
  const auth=createAuth(store);
  auth.createUser({name:'Gerente',email:'gerente@loja.test',password:PASSWORD,role:'manager'});
  auth.createUser({name:'Atendente',email:'atendente@loja.test',password:PASSWORD,role:'attendant'});
  const runtime=createApp(store,{clientFactory:()=>new FakeClient()}),server=createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await runtime.wa.stop();await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  async function as(email){
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password:PASSWORD})});
    assert.equal(login.status,200,email);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    return (url,method='GET',body)=>fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  }
  return {as,store,bot:runtime.bot};
}

const week=(sundayOpen=false)=>Array.from({length:7},(_,day)=>day===0&&!sundayOpen
  ?{day,open:false,opening:null,closing:null,lunchStart:null,lunchEnd:null}
  :{day,open:true,opening:450,closing:1140,lunchStart:null,lunchEnd:null});

test('gerente da drogaria edita horários e feriados; atendente não; Lara responde o horário novo',async t=>{
  const {as,store,bot}=await boot(t),manager=await as('gerente@loja.test'),attendant=await as('atendente@loja.test');
  const patch={businessHours:week(true),closedDates:[{date:'2027-01-01',reason:'Ano Novo'}]};
  assert.equal((await attendant('/api/settings','PATCH',patch)).status,403,'atendente não edita horário');
  const saved=await manager('/api/settings','PATCH',patch);
  assert.equal(saved.status,200,await saved.clone().text());
  const settings=store.settings();
  assert.equal(settings.businessHours[0].open,true,'domingo aberto');
  assert.equal(settings.businessHours[1].opening,450);
  assert.equal(settings.businessHours[1].lunchStart,null,'sem pausa de almoço');
  assert.deepEqual(settings.closedDates,[{date:'2027-01-01',reason:'Ano Novo'}]);
  // Lara (simulador) responde com a mesma fonte de dados
  const demo=await (await manager('/api/demo','POST',{})).json();
  const sim=await manager('/api/simulator','POST',{customer_id:demo.customer_id,text:'vocês abrem no domingo?'});
  assert.equal(sim.status,200,await sim.clone().text());
  const state=await (await manager('/api/state')).json();
  const conversation=state.conversations.find(c=>c.is_demo);
  assert.ok(conversation,'conversa demo criada');
  const messages=await (await manager(`/api/conversations/${conversation.id}/messages`)).json();
  const reply=messages.messages.filter(m=>m.direction==='out').at(-1);
  assert.match(reply.body,/domingo/i);
  assert.match(reply.body,/07:30|7:30/);
  assert.doesNotMatch(reply.body,/fechada/i);
  // validação: fim antes do início e data inválida são recusados sem salvar
  const bad=week();bad[1]={day:1,open:true,opening:1140,closing:450,lunchStart:null,lunchEnd:null};
  assert.equal((await manager('/api/settings','PATCH',{businessHours:bad})).status,400);
  assert.equal((await manager('/api/settings','PATCH',{closedDates:[{date:'2027-02-30',reason:'x'}]})).status,400);
  assert.equal(store.settings().businessHours[1].opening,450,'nada foi salvo nas tentativas inválidas');
  // AI continua só no mestre
  assert.equal((await manager('/api/settings','PATCH',{aiEnabled:true})).status,400);
  assert.equal((await manager('/api/settings','PATCH',{autoReply:true})).status,400);
});

test('gerente da drogaria cria, revisa e cancela campanha; atendente recebe 403 em tudo',async t=>{
  const {as}=await boot(t),manager=await as('gerente@loja.test'),attendant=await as('atendente@loja.test');
  assert.equal((await attendant('/api/campaigns')).status,403);
  assert.equal((await attendant('/api/campaigns','POST',{title:'Teste',body:'Olá {nome}',segment:'consenting'})).status,403);
  const created=await manager('/api/campaigns','POST',{title:'Recompra',body:'Olá {nome}! Novidade na {loja}.',segment:'buyers'});
  assert.equal(created.status,200,await created.clone().text());
  const campaign=await created.json();
  assert.equal((await attendant(`/api/campaigns/${campaign.id}/preview`,'POST',{})).status,403);
  assert.equal((await attendant(`/api/campaigns/${campaign.id}/launch`,'POST',{previewToken:'x'.repeat(64),confirmation:'ENVIAR'})).status,403);
  assert.equal((await attendant(`/api/campaigns/${campaign.id}/cancel`,'POST',{})).status,403);
  const preview=await manager(`/api/campaigns/${campaign.id}/preview`,'POST',{});
  assert.equal(preview.status,200,await preview.clone().text());
  assert.equal((await preview.json()).recipients.length,0,'sem cliente com aceite, público vazio');
  // lançar sem WhatsApp conectado continua bloqueado mesmo para o gerente
  const launch=await manager(`/api/campaigns/${campaign.id}/launch`,'POST',{previewToken:'x'.repeat(64),confirmation:'ENVIAR'});
  assert.equal(launch.status,400);
  assert.match((await launch.json()).error,/WhatsApp/);
  assert.equal((await manager(`/api/campaigns/${campaign.id}/cancel`,'POST',{})).status,200);
  const list=await (await manager('/api/campaigns')).json();
  assert.equal(list.campaigns.find(c=>c.id===campaign.id).status,'cancelled');
});
