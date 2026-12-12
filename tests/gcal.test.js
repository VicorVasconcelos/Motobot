import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createPlatform} from '../server/platform.js';
import {fromEvent,localStamp,minutesToTime} from '../server/gcal.js';

const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const TZ='America/Sao_Paulo';
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:TZ});

// In-memory Google: OAuth token endpoint, user info, calendar list and a calendar with events.
function fakeGoogle(){
  const events=new Map(),calls=[];let clock=Date.now()+60000;
  const stamp=()=>new Date(clock+=1000).toISOString();
  const json=(status,body)=>({ok:status>=200&&status<300,status,json:async()=>body});
  const fetcher=async(url,options={})=>{
    const u=new URL(url),method=options.method||'GET';calls.push(`${method} ${u.origin}${u.pathname}`);
    if(u.pathname==='/token'){const form=new URLSearchParams(options.body);return json(200,form.get('grant_type')==='authorization_code'?{access_token:'at-1',refresh_token:'rt-segredo-1',expires_in:3600}:{access_token:'at-2',expires_in:3600});}
    if(u.pathname==='/revoke')return json(200,{});
    if(u.pathname==='/v1/userinfo')return json(200,{email:'oficina@gmail.com'});
    if(u.pathname.endsWith('/calendarList'))return json(200,{items:[{id:'primary',summary:'oficina@gmail.com',primary:true},{id:'cal-2',summary:'Agenda da oficina'}]});
    const m=u.pathname.match(/\/calendars\/([^/]+)\/events(?:\/(.+))?$/);
    if(!m)return json(404,{});
    const id=m[2];
    if(method==='GET'&&!id){const min=u.searchParams.get('updatedMin');return json(200,{items:[...events.values()].filter(e=>e.updated>=min&&(e.status!=='cancelled'||u.searchParams.get('showDeleted')==='true'))});}
    const body=options.body?JSON.parse(options.body):{};
    if(method==='POST'){if(events.has(body.id))return json(409,{});const e={...body,status:'confirmed',updated:stamp()};events.set(e.id,e);return json(200,e);}
    if(method==='PATCH'){const e=events.get(id);if(!e)return json(404,{});Object.assign(e,body,{status:'confirmed',updated:stamp()});return json(200,e);}
    if(method==='DELETE'){const e=events.get(id);if(!e||e.status==='cancelled')return json(404,{});e.status='cancelled';e.updated=stamp();return json(204,{});}
    return json(405,{});
  };
  const edit=(id,change)=>{const e=events.get(id);Object.assign(e,change,{updated:stamp()});};
  const live=()=>[...events.values()].filter(e=>e.status!=='cancelled');
  return {fetcher,events,calls,edit,live};
}

async function setup(t,extra={}){
  const google=fakeGoogle(),dir=tmp('motobot-gcal-');
  const env={GOOGLE_CLIENT_ID:'cid',GOOGLE_CLIENT_SECRET:'csecret',PUBLIC_URL:'https://motobot.test',...extra};
  const platform=createPlatform(dir,{noAutoStart:true,env,googleFetcher:google.fetcher});
  t.after(async()=>{await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const plan=platform.plans.create({name:'Completo',monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda']});
  const company=platform.provision({name:'Moto Sigma',slug:'moto-sigma',joined_on:today(),plan_id:plan.id,trial_ends_on:null});
  const {core,store}=platform.getRuntime(company.id);
  const customer=core.createCustomer({name:'Cliente Real',phone:'5511999990000'}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  const slotsFor=(serviceId='oil',from=1)=>{for(let i=from;i<40;i++){const d=new Date(Date.now()+i*86400000).toLocaleDateString('en-CA',{timeZone:TZ}),s=core.slots(serviceId,d);if(s.length>3)return {day:d,slots:s};}throw Error('sem horários');};
  const book=(day,time,notes='',existing)=>core.book({customer_id:customer.id,vehicle_id:vehicle.id,service_id:'oil',day,time,notes},existing);
  const connect=async()=>{const url=new URL(platform.google.authUrl(company.id,'u1'));await platform.google.handleCallback('code',url.searchParams.get('state'),'u1');};
  return {google,platform,company,core,store,customer,vehicle,slotsFor,book,connect};
}

test('connecting stores the refresh token encrypted and exposes no secret to the company',async t=>{
  const {platform,company,connect,store}=await setup(t);
  assert.equal(platform.google.publicStatus(company.id).connected,false);
  const url=new URL(platform.google.authUrl(company.id,'u1'));
  assert.equal(url.searchParams.get('client_id'),'cid');
  assert.equal(url.searchParams.get('redirect_uri'),'https://motobot.test/master/api/google/callback');
  assert.equal(url.searchParams.get('access_type'),'offline');
  await assert.rejects(()=>platform.google.handleCallback('code','estado-falso','u1'),/inválida|expirada/);
  await platform.google.handleCallback('code',url.searchParams.get('state'),'u1');
  await assert.rejects(()=>platform.google.handleCallback('code',url.searchParams.get('state'),'u1'),/inválida|expirada/,'o estado só vale uma vez');

  const raw=JSON.stringify(platform.masterStore.all('SELECT * FROM gcal_connections'));
  assert.ok(!raw.includes('rt-segredo-1'),'o token fica criptografado');
  assert.equal(platform.google.publicStatus(company.id).account,'oficina@gmail.com');
  assert.ok(!JSON.stringify(platform.google.publicStatus(company.id)).includes('rt-segredo'));
  assert.ok(!JSON.stringify(platform.google.status(company.id)).includes('rt-segredo'));
  assert.equal(store.settings().name,'Moto Sigma');
  await connect();
});

test('without credentials in the environment nothing is connected and the status says so',async t=>{
  const {platform,company}=await setup(t,{GOOGLE_CLIENT_ID:'',GOOGLE_CLIENT_SECRET:''});
  assert.equal(platform.google.status(company.id).configured,false);
  assert.throws(()=>platform.google.authUrl(company.id,'u1'),/não configuradas/);
  assert.equal(platform.google.publicStatus(company.id).connected,false);
});

test('appointments sync both ways without duplicating events',async t=>{
  const {platform,company,google,core,store,slotsFor,book,connect}=await setup(t);
  const {day,slots}=slotsFor(),sync=()=>platform.google.sync(company.id,{force:true});
  const appt=book(day,slots[0].time,'Cliente prefere cedo');
  await connect();

  assert.equal((await sync()).pushed,1);
  assert.equal(google.live().length,1);
  const event=google.live()[0];
  assert.equal(event.extendedProperties.private.motobotAppointmentId,appt.id);
  assert.equal(event.start.dateTime,`${day}T${slots[0].time}:00`);
  assert.equal((await sync()).pushed,0,'sincronizar de novo não cria nada');
  assert.equal(google.live().length,1);

  // local change goes to Google
  const moved=book(day,slots[2].time,'Cliente prefere cedo',appt.id);
  assert.equal(moved.id,appt.id);
  assert.equal((await sync()).pushed,1);
  assert.equal(google.live().length,1);
  assert.equal(google.live()[0].start.dateTime,`${day}T${slots[2].time}:00`);

  // change made in Google comes back, and is not echoed to Google again
  google.edit(event.id,{start:{dateTime:`${day}T${slots[1].time}:00-03:00`,timeZone:TZ},end:{dateTime:`${day}T${minutesToTime(slots[1].start+60)}:00-03:00`,timeZone:TZ}});
  let result=await sync();
  assert.equal(result.pulled,1);
  assert.equal(store.one('SELECT start FROM appointments WHERE id=?',appt.id).start,slots[1].start);
  assert.equal((await sync()).pushed,0);

  // Google moves it to a slot that does not exist: MotoBot keeps its version and corrects Google
  google.edit(event.id,{start:{dateTime:`${day}T03:00:00-03:00`,timeZone:TZ},end:{dateTime:`${day}T04:00:00-03:00`,timeZone:TZ}});
  result=await sync();
  assert.equal(result.conflicts,1);
  assert.equal(store.one('SELECT start FROM appointments WHERE id=?',appt.id).start,slots[1].start);
  assert.equal(google.live()[0].start.dateTime,`${day}T${slots[1].time}:00`);

  // cancelled in Google => cancelled in MotoBot
  google.edit(event.id,{status:'cancelled'});
  await sync();
  assert.equal(store.one('SELECT status FROM appointments WHERE id=?',appt.id).status,'cancelled');
  assert.equal(google.live().length,0);

  // cancelled in MotoBot => removed from Google
  const second=book(day,slots[3].time);
  await sync();
  assert.equal(google.live().length,1);
  store.run("UPDATE appointments SET status='cancelled' WHERE id=?",second.id);
  await sync();
  assert.equal(google.live().length,0);
  assert.ok(core);
});

test('events MotoBot did not create are ignored, lost links never duplicate, directions are respected',async t=>{
  const {platform,company,google,store,slotsFor,book,connect}=await setup(t);
  const {day,slots}=slotsFor(),sync=()=>platform.google.sync(company.id,{force:true});
  book(day,slots[0].time);
  await connect();
  await sync();

  google.events.set('evento-externo',{id:'evento-externo',summary:'Dentista',status:'confirmed',start:{dateTime:`${day}T10:00:00-03:00`},end:{dateTime:`${day}T11:00:00-03:00`},updated:new Date(Date.now()+900000).toISOString()});
  const before=store.one('SELECT COUNT(*) n FROM appointments').n;
  await sync();
  assert.equal(store.one('SELECT COUNT(*) n FROM appointments').n,before,'eventos de fora nunca viram agendamento');

  store.run('DELETE FROM calendar_links');
  await sync();
  assert.equal(google.live().filter(e=>e.extendedProperties).length,1,'o id determinístico evita duplicar quando o vínculo se perde');

  platform.google.configure(company.id,{direction:'to_google'},'u1');
  const link=store.one('SELECT * FROM calendar_links');
  const appt=store.one('SELECT * FROM appointments');
  google.edit(link.event_id,{start:{dateTime:`${day}T16:00:00-03:00`},end:{dateTime:`${day}T17:00:00-03:00`}});
  await sync();
  assert.equal(store.one('SELECT start FROM appointments WHERE id=?',appt.id).start,appt.start,'somente para o Google: mudanças vindas de lá não entram');
});

test('disconnecting revokes access, removes links and the company sees it disconnected',async t=>{
  const {platform,company,google,store,slotsFor,book,connect}=await setup(t);
  const {day,slots}=slotsFor();book(day,slots[0].time);
  await connect();await platform.google.sync(company.id,{force:true});
  assert.equal(store.one('SELECT COUNT(*) n FROM calendar_links').n,1);
  assert.deepEqual((await platform.google.calendars(company.id)).map(c=>c.id),['primary','cal-2']);
  await platform.google.disconnect(company.id,'u1');
  assert.ok(google.calls.some(c=>c.endsWith('/revoke')));
  assert.equal(platform.google.publicStatus(company.id).connected,false);
  assert.equal(store.one('SELECT COUNT(*) n FROM calendar_links').n,0);
  assert.equal((await platform.google.sync(company.id,{force:true})).skipped,true);
});

test('event times are read in the company time zone and all-day events are ignored',()=>{
  assert.deepEqual(fromEvent({start:{dateTime:'2026-12-10T15:30:00Z'},end:{dateTime:'2026-12-10T16:30:00Z'}}),{day:'2026-12-10',start:750,end:810});
  assert.equal(fromEvent({start:{date:'2026-12-10'},end:{date:'2026-12-11'}}),null);
});

test('an appointment that ends at midnight is sent as 00:00 of the next day, never as the invalid T24:00',()=>{
  assert.equal(localStamp('2026-12-10',1080),'2026-12-10T18:00:00');
  assert.equal(localStamp('2026-12-10',1439),'2026-12-10T23:59:00');
  assert.equal(localStamp('2026-12-10',1440),'2026-12-11T00:00:00');
  assert.equal(localStamp('2026-12-31',1440),'2027-01-01T00:00:00');
  assert.equal(localStamp('2028-02-28',1440),'2028-02-29T00:00:00');
  assert.equal(localStamp('2026-12-10',0),'2026-12-10T00:00:00');
});
