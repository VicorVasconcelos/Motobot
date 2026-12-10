import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createPlatform} from '../server/platform.js';
import {createGoogleCalendar,minutesToTime} from '../server/gcal.js';

const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const TZ='America/Sao_Paulo';
const PASSWORD='senha-bem-longa-123';
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:TZ});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// In-memory Google. Unlike a toy, it behaves like the real one where it matters: `updated` follows the real clock (never the
// future) and is strictly increasing, updatedMin filters, lists are paginated with nextPageToken, and a deleted event answers
// 404 to PATCH and 410 to DELETE while keeping its id reserved (POST with that id is a 409).
function fakeGoogle(){
  const events=new Map(),calls=[],listCalls=[],writes=[];let last=0;
  const api={events,calls,listCalls,writes,pageSize:250,email:'oficina@gmail.com',fail:null,gate:null,calendarPages:false};
  const stamp=()=>{last=Math.max(Date.now(),last+1);return new Date(last).toISOString();};
  const json=(status,body)=>({ok:status>=200&&status<300,status,json:async()=>body});
  api.json=json;api.problem=(status,reason)=>json(status,{error:{code:status,errors:[{reason}]}});
  api.fetcher=async(url,options={})=>{
    const u=new URL(url),method=options.method||'GET',raw=options.body,body=typeof raw==='string'?JSON.parse(raw):{};
    calls.push(`${method} ${u.pathname}`);
    const injected=api.fail?.(method,u,body);
    if(injected instanceof Error)throw injected;
    if(injected)return injected;
    if(u.pathname==='/token')return json(200,new URLSearchParams(raw).get('grant_type')==='authorization_code'?{access_token:'at-1',refresh_token:'rt-segredo-1',expires_in:3600}:{access_token:'at-2',expires_in:3600});
    if(u.pathname==='/revoke')return json(200,{});
    if(u.pathname==='/v1/userinfo')return json(200,{email:api.email});
    if(u.pathname.endsWith('/calendarList')){
      if(!api.calendarPages)return json(200,{items:[{id:'primary',summary:'oficina@gmail.com',primary:true},{id:'cal-2',summary:'Agenda da oficina'}]});
      return u.searchParams.get('pageToken')==='p2'?json(200,{items:[{id:'cal-2',summary:'Agenda da oficina'}]}):json(200,{items:[{id:'primary',summary:'oficina@gmail.com',primary:true}],nextPageToken:'p2'});
    }
    const m=u.pathname.match(/\/calendars\/([^/]+)\/events(?:\/(.+))?$/);
    if(!m)return json(404,{});
    const eventId=m[2];
    if(method==='GET'&&!eventId){
      if(api.gate)await api.gate;
      const min=u.searchParams.get('updatedMin'),token=u.searchParams.get('pageToken')||'',start=Number(token||0),size=Math.min(api.pageSize,Number(u.searchParams.get('maxResults')||250));
      listCalls.push({updatedMin:min,pageToken:token});
      const matching=[...events.values()].filter(e=>e.updated>=min&&(e.status!=='cancelled'||u.searchParams.get('showDeleted')==='true')).sort((a,b)=>a.updated<b.updated?-1:1);
      return json(200,{items:matching.slice(start,start+size),...(start+size<matching.length?{nextPageToken:String(start+size)}:{})});
    }
    if(method==='POST'){writes.push({method,body});if(events.has(body.id))return api.problem(409,'duplicate');const e={...body,status:body.status||'confirmed',updated:stamp()};events.set(e.id,e);return json(200,e);}
    if(method==='PATCH'){writes.push({method,body});const e=events.get(eventId);if(!e||e.status==='cancelled')return api.problem(404,'notFound');Object.assign(e,body,{status:body.status||'confirmed',updated:stamp()});return json(200,e);}
    if(method==='DELETE'){const e=events.get(eventId);if(!e||e.status==='cancelled')return api.problem(410,'deleted');e.status='cancelled';e.updated=stamp();return json(204,{});}
    return json(405,{});
  };
  api.edit=(eventId,change)=>{Object.assign(events.get(eventId),change,{updated:stamp()});};
  api.put=(eventId,extra={})=>events.set(eventId,{id:eventId,status:'confirmed',summary:'Evento de fora',start:{dateTime:'2030-01-10T10:00:00-03:00'},end:{dateTime:'2030-01-10T11:00:00-03:00'},...extra,updated:stamp()});
  api.live=()=>[...events.values()].filter(e=>e.status!=='cancelled');
  return api;
}

async function setup(t,extra={}){
  const google=fakeGoogle(),dir=tmp('motobot-gcalh-');
  const env={GOOGLE_CLIENT_ID:'cid',GOOGLE_CLIENT_SECRET:'csecret',PUBLIC_URL:'https://motobot.test',...extra};
  const platform=createPlatform(dir,{noAutoStart:true,env,googleFetcher:google.fetcher}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const plan=platform.plans.create({name:'Completo',monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda']});
  const company=platform.provision({name:'Moto Sigma',slug:'moto-sigma',joined_on:today(),plan_id:plan.id,trial_ends_on:null});
  const runtime=platform.getRuntime(company.id),{core,store,bot}=runtime;
  const customer=core.createCustomer({name:'Cliente Real',phone:'5511999990000'}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  const slotsFor=(serviceId='oil',from=1)=>{for(let i=from;i<60;i++){const d=new Date(Date.now()+i*86400000).toLocaleDateString('en-CA',{timeZone:TZ}),s=core.slots(serviceId,d);if(s.length>3)return {day:d,slots:s,offset:i};}throw Error('sem horários');};
  const book=(day,time,notes='',existing)=>core.book({customer_id:customer.id,vehicle_id:vehicle.id,service_id:'oil',day,time,notes},existing);
  // n appointments on n different days (first slot of each)
  const appointments=n=>{const out=[];let from=1;while(out.length<n){const {day,slots,offset}=slotsFor('oil',from);out.push(book(day,slots[0].time));from=offset+1;}return out;};
  const connect=async()=>{const url=new URL(platform.google.authUrl(company.id,'u1'));return platform.google.handleCallback('code',url.searchParams.get('state'));};
  const sync=()=>platform.google.sync(company.id,{force:true});
  const row=()=>platform.masterStore.one('SELECT * FROM gcal_connections WHERE workshop_id=?',company.id);
  const links=()=>store.all('SELECT * FROM calendar_links');
  const appointment=appointmentId=>store.one('SELECT * FROM appointments WHERE id=?',appointmentId);
  return {google,platform,company,runtime,core,store,bot,customer,vehicle,slotsFor,book,appointments,connect,sync,row,links,appointment,base};
}

async function masterSession(platform,base){
  const token=platform.masterStore.setupToken(),headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token,name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  return (url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body?JSON.stringify(body):undefined});
}

// Start and end of an event, in the company time zone.
const span=(day,startMinutes,endMinutes)=>({start:{dateTime:`${day}T${minutesToTime(startMinutes)}:00-03:00`,timeZone:TZ},end:{dateTime:`${day}T${minutesToTime(endMinutes)}:00-03:00`,timeZone:TZ}});

test('H1: the OAuth callback works without the master cookie and is authenticated only by its one-time state',async t=>{
  t.mock.method(console,'error',()=>{});
  const {platform,company,google,base}=await setup(t);
  const master=await masterSession(platform,base),me=await (await master('/session')).json();
  const newState=async()=>new URL((await (await master(`/workshops/${company.id}/google/connect`,'POST')).json()).url).searchParams.get('state');
  const callback=query=>fetch(`${base}/master/api/google/callback?${query}`,{redirect:'manual'});

  assert.equal((await fetch(base+'/master/api/state')).status,401,'o restante da API continua exigindo a sessão');
  const state=await newState(),ok=await callback(`code=abc&state=${state}`);
  assert.equal(ok.status,303);
  assert.equal(ok.headers.get('location'),`/master/empresas/${company.id}/integracoes?google=conectado`);
  assert.equal(platform.google.status(company.id).account,'oficina@gmail.com');
  assert.equal(platform.masterStore.one('SELECT connected_by FROM gcal_connections').connected_by,me.user.id,'quem iniciou fica registrado');
  assert.equal(platform.masterStore.all("SELECT id FROM audit WHERE action='google_calendar_connected' AND actor=?",me.user.id).length,1);

  for(const query of [`code=abc&state=${state}`,'code=abc&state=estado-falso','code=abc']){
    const response=await callback(query),location=response.headers.get('location');
    assert.equal(response.status,303,query);
    assert.match(location,/^\/master\/empresas\?google_erro=estado_invalido$/);
  }
  assert.equal(new URL(decodeURIComponent((await callback('error=access_denied')).headers.get('location')),'http://x.test').searchParams.get('google_erro'),'cancelado');

  const second=await newState();
  google.fail=(method,u)=>u.pathname==='/token'?Error('segredo-interno-xyz'):null;
  const generic=decodeURIComponent((await callback(`code=abc&state=${second}`)).headers.get('location'));
  assert.match(generic,/google_erro=falha$/);
  assert.doesNotMatch(generic,/segredo-interno/,'erros que não são de negócio saem genéricos');
});

test('a bad appointment does not block the others; the failure is reported and last_sync_at only moves on full success',async t=>{
  t.mock.method(console,'error',()=>{});
  const {platform,company,google,appointments,connect,sync,row,links}=await setup(t);
  const [,b]=appointments(3);
  await connect();
  google.fail=(method,u,body)=>method==='POST'&&body.start?.dateTime===`${b.day}T${minutesToTime(b.start)}:00`?google.problem(400,'invalid'):null;
  const result=await sync();
  assert.equal(result.pushed,2);
  assert.equal(result.failed,1);
  assert.equal(result.failures[0].code,b.code);
  assert.equal(result.failures[0].appointment_id,b.id);
  assert.equal(google.live().length,2);
  assert.equal(links().length,2);
  assert.match(row().last_error,new RegExp(b.code));
  assert.match(row().last_error,/400 \(invalid\)/,'o código do Google fica no erro');
  assert.equal(row().last_sync_at,null,'rodada com falha não conta como sincronizada');
  assert.ok(row().last_attempt_at,'mas a tentativa é registrada');
  assert.match(platform.google.status(company.id).last_error,/400/);

  google.fail=null;
  const again=await sync();
  assert.equal(again.pushed,1);assert.equal(again.failed,0);
  assert.equal(row().last_error,null);assert.ok(row().last_sync_at);
  assert.equal(google.live().length,3);
});

test('errors that hit every item stop the round: 403 at once, Google down after three in a row',async t=>{
  t.mock.method(console,'error',()=>{});
  const {google,appointments,connect,sync,row}=await setup(t);
  appointments(4);
  await connect();
  google.fail=method=>method==='POST'?google.problem(403,'insufficientPermissions'):null;
  await assert.rejects(sync,/403 \(insufficientPermissions\)/);
  assert.equal(google.calls.filter(c=>c.startsWith('POST /calendar')).length,1,'um 403 não é tentado item a item');
  assert.match(row().last_error,/403/);

  const before=google.calls.length;
  google.fail=method=>method==='POST'?google.problem(500,'backendError'):null;
  await assert.rejects(sync,/500/);
  assert.equal(google.calls.slice(before).filter(c=>c.startsWith('POST /calendar')).length,3,'três falhas seguidas de 5xx encerram a rodada');
});

test('409 followed by PATCH 404 recreates the event with a new id, also without a link, and always writes status confirmed',async t=>{
  const {google,store,appointments,connect,sync,links}=await setup(t);
  appointments(1);
  await connect();await sync();
  const first=google.live()[0];
  // the link was lost and the event was deleted in Google: its id stays reserved there
  google.events.get(first.id).status='cancelled';
  store.run('DELETE FROM calendar_links');
  google.writes.length=0;
  const result=await sync();
  assert.equal(result.pushed,1);assert.equal(result.failed,0);
  assert.equal(google.live().length,1);
  assert.notEqual(google.live()[0].id,first.id);
  assert.equal(links()[0].event_id,google.live()[0].id);
  assert.deepEqual(google.writes.map(w=>w.method),['POST','PATCH','POST']);
  assert.ok(google.writes.every(w=>w.body.status==='confirmed'));
});
test('pagination and watermark: the watermark moves only when every page was read, with a 5 minute margin; no silent page limit',async t=>{
  t.mock.method(console,'error',()=>{});
  const {google,connect,sync,row}=await setup(t);
  await connect();
  const connectedWatermark=row().last_pull_at;
  google.pageSize=1;['x1','x2','x3'].forEach(name=>google.put(name));
  await sync();
  assert.deepEqual(google.listCalls.map(c=>c.pageToken),['','1','2'],'as três páginas foram lidas');
  const advanced=row().last_pull_at;
  assert.ok(advanced<connectedWatermark,'a marca d\'água passa a ser o início da rodada, já sem a folga do vínculo');
  assert.ok(Date.parse(advanced)<=Date.now());

  google.listCalls.length=0;
  await sync();
  assert.equal(Date.parse(advanced)-Date.parse(google.listCalls[0].updatedMin),5*60000,'o updatedMin recua 5 minutos');

  // a page that fails: nothing moves, and the error is kept
  const frozen=row().last_pull_at;
  google.put('x4');
  google.fail=(method,u)=>method==='GET'&&u.pathname.endsWith('/events')&&u.searchParams.get('pageToken')==='1'?google.problem(500,'backendError'):null;
  await assert.rejects(sync,/500/);
  assert.equal(row().last_pull_at,frozen,'paginação incompleta não avança a marca d\'água');
  assert.match(row().last_error,/500 \(backendError\)/);
  google.fail=null;
  await sync();
  assert.ok(row().last_pull_at>frozen);
  assert.equal(row().last_error,null);
});

test('when there are more pages than the limit the watermark stays and last_error says so',async t=>{
  t.mock.method(console,'error',()=>{});
  const {google,connect,sync,row}=await setup(t,{GOOGLE_PULL_MAX_PAGES:'2'});
  await connect();
  const before=row().last_pull_at;
  google.pageSize=1;['y1','y2','y3','y4','y5'].forEach(name=>google.put(name));
  await assert.rejects(sync,/Muitos eventos/);
  assert.equal(row().last_pull_at,before);
  assert.match(row().last_error,/Muitos eventos/);
  assert.equal(google.listCalls.length,2);
});

test('going back from to_google to both does not apply the edits made in Google meanwhile',async t=>{
  const {platform,company,google,store,appointment,slotsFor,book,connect,sync}=await setup(t);
  const {day,slots}=slotsFor(),appt=book(day,slots[0].time);
  await connect();await sync();
  const event=google.live()[0];

  platform.google.configure(company.id,{direction:'to_google'},'u1');
  google.edit(event.id,span(day,slots[1].start,slots[1].start+60));
  await sleep(5);
  platform.google.configure(company.id,{direction:'both'},'u1');
  let result=await sync();
  assert.equal(result.pulled,0,'a edição antiga não é reaplicada');
  assert.equal(appointment(appt.id).start,slots[0].start);

  google.edit(event.id,span(day,slots[2].start,slots[2].start+60));
  result=await sync();
  assert.equal(result.pulled,1,'e as novas voltam a entrar');
  assert.equal(appointment(appt.id).start,slots[2].start);
  assert.ok(store);
});

test('from_google works without creating events: it adopts the events MotoBot wrote before and applies their edits',async t=>{
  const {platform,company,google,store,links,appointment,slotsFor,book,connect,sync}=await setup(t);
  const {day,slots}=slotsFor(),appt=book(day,slots[0].time);
  await connect();await sync();
  const event=google.live()[0];

  platform.google.configure(company.id,{direction:'from_google'},'u1');
  store.run('DELETE FROM calendar_links');
  google.put('de-fora',{extendedProperties:{private:{motobotAppointmentId:'inexistente'}}});
  google.put('sem-marca');
  await sleep(5);
  const callsBefore=google.calls.length;
  google.edit(event.id,span(day,slots[1].start,slots[1].start+60));
  const result=await sync();
  assert.equal(result.pulled,1);
  assert.equal(appointment(appt.id).start,slots[1].start);
  assert.equal(links().length,1,'o vínculo foi criado a partir do evento, não de um envio');
  assert.equal(links()[0].event_id,event.id);
  assert.deepEqual(google.calls.slice(callsBefore).filter(c=>c.includes('/calendars/')&&!c.startsWith('GET')),[],'nada é criado nem alterado no Google');
  assert.equal(google.live().length,3);

  google.edit(event.id,{status:'cancelled'});
  assert.equal((await sync()).pulled,1);
  assert.equal(appointment(appt.id).status,'cancelled');
});

test('reconnecting with another Google account resets the calendar, the watermark and the links; the same account keeps them',async t=>{
  const {platform,company,google,links,appointments,connect,sync,row}=await setup(t);
  appointments(1);
  await connect();
  platform.google.configure(company.id,{calendar_id:'cal-2',calendar_name:'Agenda da oficina'},'u1');
  await sync();
  assert.equal(links().length,1);

  await connect();
  assert.equal(row().calendar_id,'cal-2','a mesma conta mantém o calendário escolhido');
  assert.equal(links().length,1);

  google.email='outra@gmail.com';
  const stamp=Date.now();
  await connect();
  assert.equal(row().account_email,'outra@gmail.com');
  assert.equal(row().calendar_id,'primary');
  assert.equal(row().calendar_name,'Agenda principal');
  assert.equal(links().length,0);
  assert.equal(row().last_sync_at,null);
  assert.ok(Date.parse(row().last_pull_at)>=stamp,'a leitura recomeça de agora');
  assert.ok(google.calls.includes('POST /revoke'),'o acesso da conta anterior é revogado');
});

test('a cancellation coming from Google respects the shop rules: blocked once the service started, audited when applied',async t=>{
  const {platform,company,google,store,bot,customer,vehicle,appointments,appointment,connect,sync,links}=await setup(t);
  const [started,waiting]=appointments(2);
  await connect();await sync();
  assert.equal(links().length,2);
  const conversation=bot.conversation(customer.id,'whatsapp');
  const flow=(appt,status)=>store.run('INSERT INTO service_flows(id,conversation_id,customer_id,vehicle_id,service_id,status,service_name,service_price,appointment_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',`flow-${status}`,conversation.id,customer.id,vehicle.id,'oil',status,'Troca de óleo',5000,appt.id,new Date().toISOString(),new Date().toISOString());
  flow(started,'in_service');flow(waiting,'awaiting_arrival');
  const eventOf=appt=>google.events.get(links().find(l=>l.appointment_id===appt.id).event_id);
  const startedEvent=eventOf(started).id;
  google.edit(startedEvent,{status:'cancelled'});google.edit(eventOf(waiting).id,{status:'cancelled'});

  const result=await sync();
  assert.equal(appointment(started.id).status,'confirmed','serviço iniciado: o cancelamento do Google não vale');
  assert.equal(appointment(waiting.id).status,'cancelled');
  assert.equal(store.one("SELECT status FROM service_flows WHERE id='flow-awaiting_arrival'").status,'closed','o atendimento aguardando chegada é encerrado');
  assert.equal(store.one("SELECT status FROM service_flows WHERE id='flow-in_service'").status,'in_service');
  assert.equal(result.pulled,1);assert.equal(result.conflicts,1);
  assert.match(result.rejected[0].reason,/serviço já foi iniciado/);
  assert.equal(store.all("SELECT entity FROM audit WHERE action='appointment_cancelled_from_google'")[0].entity,waiting.id);
  assert.match(store.all("SELECT entity FROM audit WHERE action='gcal_pull_rejected'")[0].entity,new RegExp(started.code));
  assert.equal(google.live().length,1,'o MotoBot reescreve no Google o evento do serviço em andamento');
  assert.ok(platform&&company);
});

test('a move refused by MotoBot is audited with the reason, returned in the result, and the MotoBot version goes back to Google',async t=>{
  const {google,store,slotsFor,book,connect,sync}=await setup(t);
  const {day,slots}=slotsFor(),appt=book(day,slots[0].time);
  await connect();await sync();
  const event=google.live()[0];

  google.edit(event.id,span(day,180,240));
  let result=await sync();
  assert.equal(result.conflicts,1);
  assert.equal(result.rejected[0].code,appt.code);
  assert.match(result.rejected[0].reason,/dispon/);
  assert.equal(store.all("SELECT entity FROM audit WHERE action='gcal_pull_rejected'").length,1);
  assert.match(store.one("SELECT entity FROM audit WHERE action='gcal_pull_rejected'").entity,new RegExp(appt.code));
  assert.equal(google.live()[0].start.dateTime,`${day}T${slots[0].time}:00`,'o push reescreveu o evento');

  google.edit(event.id,{start:{date:day},end:{date:day}});
  result=await sync();
  assert.equal(result.conflicts,1);
  assert.match(result.rejected[0].reason,/dia inteiro/);
  assert.equal(google.live()[0].start.dateTime,`${day}T${slots[0].time}:00`);
  assert.equal(store.all("SELECT id FROM audit WHERE action='gcal_pull_rejected'").length,2);
});

test('disconnect always removes the connection and says whether Google confirmed the revocation; userinfo must carry an e-mail',async t=>{
  t.mock.method(console,'error',()=>{});
  const {platform,company,google,links,appointments,connect,sync,row}=await setup(t);
  appointments(1);
  await connect();await sync();
  google.fail=(method,u)=>u.pathname==='/revoke'?google.problem(500,'x'):null;
  let result=await platform.google.disconnect(company.id,'u1');
  assert.equal(result.revoked,false);assert.equal(result.connected,false);
  assert.equal(row(),undefined);assert.equal(links().length,0);

  google.fail=null;await connect();
  platform.masterStore.run("UPDATE gcal_connections SET refresh_token_enc='lixo-que-nao-decifra'");
  result=await platform.google.disconnect(company.id,'u1');
  assert.equal(result.revoked,false,'token ilegível não impede a desconexão');
  assert.equal(row(),undefined);

  await connect();
  result=await platform.google.disconnect(company.id,'u1');
  assert.equal(result.revoked,true);

  google.fail=(method,u)=>u.pathname==='/v1/userinfo'?google.problem(500,'x'):null;
  await assert.rejects(connect,/identificar a conta/);
  google.fail=(method,u)=>u.pathname==='/v1/userinfo'?google.json(200,{}):null;
  await assert.rejects(connect,/identificar a conta/);
  assert.equal(row(),undefined,'sem e-mail nada é gravado');
});

test('the calendar list is paginated',async t=>{
  const {platform,company,google,connect}=await setup(t);
  await connect();
  google.calendarPages=true;
  assert.deepEqual((await platform.google.calendars(company.id)).map(c=>c.id),['primary','cal-2']);
});

test('last_attempt_at is added to an older table by an idempotent migration',async t=>{
  const {platform}=await setup(t);
  const columns=()=>platform.masterStore.db.prepare('PRAGMA table_info(gcal_connections)').all().map(c=>c.name);
  assert.ok(columns().includes('last_attempt_at'));
  platform.masterStore.db.exec('ALTER TABLE gcal_connections DROP COLUMN last_attempt_at');
  assert.ok(!columns().includes('last_attempt_at'));
  createGoogleCalendar({masterStore:platform.masterStore,getRuntime:platform.getRuntime,env:{}});
  createGoogleCalendar({masterStore:platform.masterStore,getRuntime:platform.getRuntime,env:{}});
  assert.ok(columns().includes('last_attempt_at'));
});

test('the scheduler starts Google rounds apart from the tick and audits a failure only when the error changes',async t=>{
  t.mock.method(console,'error',()=>{});
  const {platform,google,connect,row}=await setup(t);
  await connect();

  let release;google.gate=new Promise(resolve=>{release=resolve;});
  await platform.tick();
  const idle=platform.googleIdle();
  assert.equal(await Promise.race([idle.then(()=>'done'),sleep(80).then(()=>'pending')]),'pending','o tick terminou com o Google ainda pendente');
  release();await idle;google.gate=null;

  const failures=()=>platform.masterStore.all("SELECT entity FROM audit WHERE action='google_sync_failed'");
  google.fail=(method,u)=>method==='GET'&&u.pathname.endsWith('/events')?google.problem(500,'backendError'):null;
  const round=async()=>{platform.masterStore.run('UPDATE gcal_connections SET last_attempt_at=NULL,last_sync_at=NULL');await platform.tick();await platform.googleIdle();};
  await round();
  assert.equal(failures().length,1);
  assert.match(failures()[0].entity,/500 \(backendError\)/);
  assert.match(row().last_error,/500/);
  await round();
  assert.equal(failures().length,1,'o mesmo erro não gera outra linha');
  google.fail=(method,u)=>method==='GET'&&u.pathname.endsWith('/events')?google.problem(503,'backendError'):null;
  await round();
  assert.equal(failures().length,2,'um erro diferente gera uma nova linha');
});

// Connects `count` companies to the same fake Google (the first one is already connected by the caller).
async function connectOthers(platform,first,count){
  const planId=platform.masterStore.one('SELECT plan_id FROM workshops WHERE id=?',first.id).plan_id,ids=[first.id];
  for(let i=2;i<=count;i++){
    const extra=platform.provision({name:`Moto Extra ${i}`,slug:`moto-extra-${i}`,joined_on:today(),plan_id:planId,trial_ends_on:null});
    await platform.google.handleCallback('code',new URL(platform.google.authUrl(extra.id,'u1')).searchParams.get('state'));
    ids.push(extra.id);
  }
  return ids;
}
// Every round that reaches Google starts with one event list call, so this counts the rounds that have started.
const startedRounds=google=>google.calls.filter(c=>c.startsWith('GET ')&&c.endsWith('/events')).length;

test('the scheduler never runs more than GOOGLE_CONCURRENCY (3) Google rounds at once and never twice for the same company',async t=>{
  t.mock.method(console,'error',()=>{});
  const {platform,company,google,connect}=await setup(t);
  await connect();
  const ids=await connectOthers(platform,company,5);
  assert.equal(platform.google.connectedWorkshops().length,5);

  let release;google.gate=new Promise(resolve=>{release=resolve;});
  await platform.tick();await platform.tick();
  await sleep(80);
  assert.equal(startedRounds(google),3,'só 3 rodadas ao mesmo tempo; as outras 2 esperam na fila');
  await platform.tick();await sleep(30);
  assert.equal(startedRounds(google),3,'os ticks seguintes não repetem empresa que já roda ou já espera');

  release();
  await platform.googleIdle();await platform.googleIdle();await platform.googleIdle();
  assert.equal(startedRounds(google),5,'cada empresa fez exatamente uma rodada, nenhuma em duplicidade');
  assert.deepEqual(platform.masterStore.all('SELECT workshop_id FROM gcal_connections WHERE last_sync_at IS NOT NULL ORDER BY workshop_id').map(r=>r.workshop_id),[...ids].sort(),'as 5 empresas terminaram a rodada');
});

test('close() starts no new Google round and waits for the running ones before closing the databases',async t=>{
  t.mock.method(console,'error',()=>{});
  const google=fakeGoogle(),dir=tmp('motobot-gcalc-');
  const platform=createPlatform(dir,{noAutoStart:true,env:{GOOGLE_CLIENT_ID:'cid',GOOGLE_CLIENT_SECRET:'csecret',PUBLIC_URL:'https://motobot.test'},googleFetcher:google.fetcher});
  let closed=false;
  t.after(async()=>{if(!closed)await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const plan=platform.plans.create({name:'Completo',monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda']});
  for(let i=1;i<=4;i++){
    const company=platform.provision({name:`Moto Fecha ${i}`,slug:`moto-fecha-${i}`,joined_on:today(),plan_id:plan.id,trial_ends_on:null});
    await platform.google.handleCallback('code',new URL(platform.google.authUrl(company.id,'u1')).searchParams.get('state'));
  }

  let release;google.gate=new Promise(resolve=>{release=resolve;});
  await platform.tick();await sleep(80);
  assert.equal(startedRounds(google),3,'3 rodadas em andamento e 1 na fila');
  const closing=platform.close();
  assert.equal(await Promise.race([closing.then(()=>'closed'),sleep(80).then(()=>'waiting')]),'waiting','o fechamento espera as rodadas em andamento');
  release();await closing;closed=true;
  assert.equal(startedRounds(google),3,'a rodada da fila não começou depois do fechamento');
  assert.equal(console.error.mock.calls.length,0,'nenhuma rodada encontrou o banco já fechado');
});

test('an event that keeps failing is named in last_error and the re-read window never goes back more than 30 days',async t=>{
  t.mock.method(console,'error',()=>{});
  const {platform,company,google,store,slotsFor,book,connect,sync,row,appointment}=await setup(t);
  const {day,slots}=slotsFor(),appt=book(day,slots[0].time);
  await connect();await sync();
  const event=google.live()[0],stuck=new Date(Date.now()-40*86400000).toISOString();
  store.db.exec("CREATE TRIGGER poison BEFORE UPDATE ON appointments BEGIN SELECT RAISE(ABORT,'evento envenenado'); END");
  google.edit(event.id,{status:'cancelled'});
  platform.masterStore.run('UPDATE gcal_connections SET last_pull_at=? WHERE workshop_id=?',stuck,company.id);

  let result=await sync();
  const asked=Date.parse(google.listCalls.at(-1).updatedMin),limit=Date.now()-30*86400000;
  assert.ok(Math.abs(asked-limit)<60000,'a leitura não volta mais de 30 dias, mesmo com a marca d\'água de 40 dias');
  assert.equal(result.failed,1);
  assert.equal(row().last_pull_at,stuck,'com falha a marca d\'água não avança');
  assert.ok(row().last_error.includes(`${appt.code} · evento ${event.id.slice(0,12)}`),'o evento problemático fica registrado em last_error');
  assert.match(row().last_error,/evento envenenado/);
  assert.equal(appointment(appt.id).status,'confirmed');
  assert.equal(store.all("SELECT id FROM audit WHERE action='gcal_pull_window_limited'").length,0);

  store.db.exec('DROP TRIGGER poison');
  result=await sync();
  assert.equal(result.failed,0);assert.equal(result.pulled,1);
  assert.equal(appointment(appt.id).status,'cancelled');
  assert.equal(store.all("SELECT id FROM audit WHERE action='gcal_pull_window_limited'").length,1,'o corte da janela fica auditado uma vez');
  assert.ok(row().last_pull_at>stuck);assert.equal(row().last_error,null);

  result=await sync();
  assert.equal(result.pulled,0,'reler o mesmo evento não reaplica nada (idempotência por remote_updated)');
  assert.equal(store.all("SELECT id FROM audit WHERE action='appointment_cancelled_from_google'").length,1);
});

test('a service counts as started when the order linked to its flow is running, even if the flow status lags behind',async t=>{
  const {store,bot,customer,vehicle,appointments}=await setup(t);
  const [appt]=appointments(1),conversation=bot.conversation(customer.id,'whatsapp'),stamp=new Date().toISOString();
  store.db.exec('PRAGMA foreign_keys=OFF');
  store.run("INSERT INTO orders(id,code,quote_id,customer_id,vehicle_id,status,total,created_at,updated_at) VALUES('order-1','OS-T1','quote-1',?,?,'waiting',5000,?,?)",customer.id,vehicle.id,stamp,stamp);
  store.run("INSERT INTO service_flows(id,conversation_id,customer_id,vehicle_id,service_id,status,service_name,service_price,appointment_id,order_id,created_at,updated_at) VALUES('flow-1',?,?,?,'oil','awaiting_arrival','Troca de óleo',5000,?,'order-1',?,?)",conversation.id,customer.id,vehicle.id,appt.id,stamp,stamp);
  const started=status=>{store.run('UPDATE orders SET status=? WHERE id=?',status,'order-1');return bot.serviceFlow.started(appt.id);};
  assert.equal(started('waiting'),false,'ordem ainda aguardando: não iniciou');
  for(const status of ['in_progress','waiting_parts','testing','ready'])assert.equal(started(status),true,status);
  assert.equal(started('delivered'),false,'entregue: não é mais "iniciado"');
  store.run("UPDATE orders SET status='waiting' WHERE id='order-1'");
  store.run("UPDATE service_flows SET status='in_service' WHERE id='flow-1'");
  assert.equal(bot.serviceFlow.started(appt.id),true,'o status do fluxo continua valendo');
});

test('configure and disconnect are refused while a round is running, and a disconnect in progress keeps new rounds out',async t=>{
  t.mock.method(console,'error',()=>{});
  const {platform,company,google,connect,sync,row}=await setup(t);
  await connect();
  let release;google.gate=new Promise(resolve=>{release=resolve;});
  const running=sync();
  await sleep(30);
  const otherCalendar=()=>platform.google.configure(company.id,{calendar_id:'cal-2',calendar_name:'Agenda da oficina'},'u1');
  assert.throws(otherCalendar,/Sincronização em andamento, tente em instantes/);
  await assert.rejects(()=>platform.google.disconnect(company.id,'u1'),/Sincronização em andamento, tente em instantes/);
  assert.equal(row().calendar_id,'primary','nada mudou durante a rodada');
  release();await running;google.gate=null;
  otherCalendar();
  assert.equal(row().calendar_id,'cal-2','sem rodada em andamento a troca é aceita');

  let finishRevoke;const hold=new Promise(resolve=>{finishRevoke=resolve;});
  google.fail=(method,u)=>u.pathname==='/revoke'?hold.then(()=>google.json(200,{})):null;
  const leaving=platform.google.disconnect(company.id,'u1');
  await sleep(20);
  assert.deepEqual(await sync(),{skipped:true},'nenhuma rodada começa enquanto a conexão está sendo removida');
  finishRevoke();
  assert.equal((await leaving).connected,false);
  assert.equal(row(),undefined);
});
