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
import {can} from '../src/permissions.js';

// The front end (src/permissions.js) decides which buttons and routes a person sees; the server decides what is really allowed.
// This test logs in as every profile, performs each mapped action over HTTP and compares the real answer (refused with 403 or not)
// with can(user, action), where "user" is exactly the object the front end receives from /api/state. Any divergence fails here.
const PASSWORD='senha-bem-longa-123';
const KODEX='kodex@kodex.test';
const OLD_OWNER_LABEL='admin fora da lista KodeX (dono antigo)';
const PROFILES=[
  ['KodeX',KODEX,'admin'],
  ['gerente','gerente@oficina.test','manager'],
  [OLD_OWNER_LABEL,'antigo@oficina.test','admin'],
  ['atendente','atendente@oficina.test','attendant'],
  ['mecânico','mecanico@oficina.test','mechanic'],
  ['estoque','estoque@oficina.test','stock']
];

class FakeClient extends EventEmitter{
  async initialize(){}
  async destroy(){}
  async logout(){}
}

async function boot(t){
  const before=process.env.KODEX_ADMIN_EMAILS;
  process.env.KODEX_ADMIN_EMAILS=KODEX;
  t.after(()=>{if(before===undefined)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=before;});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-parity-')),store=createStore(dir),auth=createAuth(store);
  for(const [label,email,role] of PROFILES)auth.createUser({name:'Pessoa '+label,email,password:PASSWORD,role},{allowKodex:email===KODEX});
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
  return {as,store};
}

let seq=0;
const unique=()=>(++seq)+'-'+Math.random().toString(36).slice(2,8);
// Each probe returns the HTTP response of one action; the payloads are valid, so an allowed profile gets 200 and anyone else 403.
const HOURS_WEEK=[0,1,2,3,4,5,6].map(day=>day===0?{day,open:false,opening:null,closing:null,lunchStart:null,lunchEnd:null}:{day,open:true,opening:480,closing:1080,lunchStart:720,lunchEnd:780});
const ACTIONS={
  whatsappConnect:[call=>call('/api/whatsapp'),call=>call('/api/whatsapp/disconnect','POST',{}),call=>call('/api/whatsapp/resume','POST',{}),call=>call('/api/whatsapp/activate','POST',{})],
  // The company data and, in its own request, the hours per weekday and the closed dates (the Empresa screen sends them separately).
  companyEdit:[call=>call('/api/settings','PATCH',{name:'Oficina '+unique()}),call=>call('/api/settings','PATCH',{businessHours:HOURS_WEEK,closedDates:[{date:'2099-12-25',reason:'Natal'}]})],
  serviceEdit:[
    call=>call('/api/services','POST',{name:'Serviço '+unique(),duration:30,price:3000,resource_id:'mechanics'}),
    call=>call('/api/resources','POST',{name:'Tipo '+unique(),capacity:2})
  ],
  partEdit:[call=>call('/api/parts','POST',{name:'Peça '+unique(),sku:'par-'+unique(),compatibility:'CG 160',stock:5,price:1500,minimum:1})],
  customerEdit:[call=>call('/api/customers','POST',{name:'Cliente '+unique(),phone:'55119'+String(70000000+(++seq)),notes:''})]
};

test('can(user, action) in src/permissions.js agrees with what the server really allows, for every profile and mapped action',async t=>{
  const {as,store}=await boot(t);
  store.audit('system','evento_de_paridade','x');
  const outcomes=new Map(),divergences=[];
  const note=(action,allowed)=>outcomes.set(action,(outcomes.get(action)||new Set()).add(allowed));
  for(const [label,email] of PROFILES){
    const call=await as(email);
    const state=await (await call('/api/state')).json(),user=state.user;
    assert.ok(user&&typeof user.role==='string',label);
    // Everybody reads the hours (the screen shows them read-only to whoever cannot edit): the week, the closed dates, the text and "open now".
    const hours=state.settings;
    assert.ok(Array.isArray(hours?.businessHours)&&hours.businessHours.length===7&&Array.isArray(hours.closedDates)&&typeof hours.hoursText==='string'&&typeof hours.openStatus?.text==='string',`${label}: o estado não traz o horário de funcionamento`);
    for(const [action,probes] of Object.entries(ACTIONS)){
      const expected=can(user,action);
      for(const probe of probes){
        const status=(await probe(call)).status;
        assert.ok(status===200||status===403,`${label} · ${action}: resposta inesperada ${status}`);
        const allowed=status===200;
        if(allowed!==expected)divergences.push(`${label} · ${action}: o front diz ${expected?'permitido':'negado'}, o servidor respondeu ${status}`);
        note(action,allowed);
      }
    }
    // activityView: the audit trail reaches the front end only for whoever may see it.
    const trail=(await (await call('/api/state')).json()).audit,shown=Array.isArray(trail)&&trail.length>0;
    if(shown!==can(user,'activityView'))divergences.push(`${label} · activityView: o front diz ${can(user,'activityView')?'permitido':'negado'}, o servidor entregou ${trail?.length} evento(s)`);
    note('activityView',shown);
  }
  assert.deepEqual(divergences,[],'o front e o servidor divergem');
  // The comparison is not vacuous: every action is allowed to somebody and refused to somebody else.
  for(const action of [...Object.keys(ACTIONS),'activityView'])assert.deepEqual([...outcomes.get(action)].sort(),[false,true],`${action} precisa ter perfis permitidos e negados`);
});

test('the users the front end holds carry the profile the server reports: KodeX is admin, the old owner acts as manager',async t=>{
  const {as}=await boot(t);
  const users={};
  for(const [label,email] of PROFILES)users[label]=(await (await (await as(email))('/api/state')).json()).user;
  assert.deepEqual([users.KodeX.role,users.KodeX.kodex],['admin',true]);
  const owner=users[OLD_OWNER_LABEL];
  assert.deepEqual([owner.role,owner.kodex],['manager',false]);
  assert.equal(can(owner,'whatsappConnect'),true,'o dono (gerente) conecta e desconecta o WhatsApp');
  assert.equal(can(owner,'companyEdit'),true);
});
