import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {assistantInstructions,customerContext} from '../server/assistant.js';
import {createApp} from '../server/app.js';
import {createAuth} from '../server/auth.js';
import {addDays,appointmentConflicts,closedSince,deriveDays,deriveGlobals,describe,hoursForDate,hoursPatch,hoursView,scheduleOf,statusAt,statusText,validateClosedDates,validateDays,validateSchedule} from '../server/business-hours.js';
import {createBot} from '../server/bot.js';
import {createCore,localClock} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createGrowth} from '../server/growth.js';
import {hoursQuestion} from '../server/hours-reply.js';
import {createMemory} from '../server/memory.js';
import {createPlatform} from '../server/platform.js';
import {createPrivacy} from '../server/privacy.js';

// Opening hours per weekday, closed dates and "open now" (server/business-hours.js), and how the server and Lara respect them.
// Clock-dependent cases pin the instant (t.mock.timers, Date only); everything runs against real SQLite with fake WhatsApp and AI.
// Reference week: Monday 2026-12-14 ... Friday 12-18, Saturday 12-19, Sunday 12-20; 2026-12-25 (Friday, Natal) is a closed date.
// America/Sao_Paulo is UTC-3 all year, so 10:00 local is 13:00Z.
const WEEK=[
  {day:0,open:false},
  ...[1,2,3,4,5].map(day=>({day,open:true,opening:480,closing:1080,lunchStart:720,lunchEnd:780})),
  {day:6,open:true,opening:480,closing:720}
];
const NATAL=[{date:'2026-12-25',reason:'Natal'}];
const at=iso=>new Date(iso);
const MON_06='2026-12-14T09:00:00Z',MON_10='2026-12-14T13:00:00Z',MON_1230='2026-12-14T15:30:00Z',MON_18='2026-12-14T21:00:00Z',MON_22='2026-12-15T01:00:00Z';
const TUE_07='2026-12-15T10:00:00Z',TUE_10='2026-12-15T13:00:00Z',TUE_1230='2026-12-15T15:30:00Z',TUE_19='2026-12-15T22:00:00Z';
const SAT_11='2026-12-19T14:00:00Z',SAT_13='2026-12-19T16:00:00Z',SUN_10='2026-12-20T13:00:00Z',XMAS_10='2026-12-25T13:00:00Z',MON21_10='2026-12-21T13:00:00Z';
const week=(change=()=>{})=>{const days=structuredClone(WEEK);change(days);return days;};
const refused=(fn,pattern)=>assert.throws(fn,error=>error.name==='UserFacingError'&&pattern.test(error.message),String(pattern));

// ---------- pure module ----------

test('describe() writes the week in plain Portuguese, grouping equal days',()=>{
  assert.equal(describe({businessHours:WEEK}),'Seg a sex, 08:00–18:00 (almoço 12:00–13:00); sáb 08:00–12:00; dom fechado');
  assert.equal(describe({businessHours:week(d=>{d[3]={day:3,open:false};})}),'Seg e ter, 08:00–18:00 (almoço 12:00–13:00); qua fechado; qui e sex, 08:00–18:00 (almoço 12:00–13:00); sáb 08:00–12:00; dom fechado');
  assert.equal(describe({businessHours:[0,1,2,3,4,5,6].map(day=>({day,open:true,opening:540,closing:1020}))}),'Todos os dias, 09:00–17:00');
});

test('settings without per-day hours derive the week from the global fields (backward compatible)',()=>{
  const legacy={opening:480,closing:1080,lunchStart:720,lunchEnd:780,workingDays:[1,2,3,4,5,6]};
  const schedule=scheduleOf(legacy);
  assert.equal(schedule.custom,false);
  assert.equal(describe(schedule),'Seg a sáb, 08:00–18:00 (almoço 12:00–13:00); dom fechado');
  assert.deepEqual(deriveDays({...legacy,lunchStart:720,lunchEnd:720}).map(d=>[d.lunchStart,d.lunchEnd]).at(1),[null,null],'no lunch break');
  assert.equal(describe({}),'Seg a sáb, 08:00–18:00; dom fechado','empty settings fall back to Monday to Saturday, 08:00–18:00');
  assert.equal(scheduleOf({businessHours:'lixo',opening:540,closing:600,workingDays:[2]}).custom,false,'corrupt stored hours never break reading');
  assert.equal(scheduleOf({businessHours:WEEK,opening:1,workingDays:[]}).custom,true,'valid per-day hours win over the global fields');
  assert.equal(hoursForDate({...legacy,workingDays:[1,2,3,4,5]},'2026-12-19').open,false,'Saturday is closed when it is not a working day');
});

test('validation is strict, in Portuguese, and refuses what cannot be a schedule',()=>{
  assert.equal(validateDays(WEEK).length,7);
  assert.deepEqual(validateDays(WEEK)[6],{day:6,open:true,opening:480,closing:720,lunchStart:null,lunchEnd:null});
  assert.deepEqual(validateDays(week(d=>{d[1]={day:1,open:true,opening:480,closing:1080,lunchStart:720,lunchEnd:720};}))[1].lunchStart,null,'equal lunch values mean no lunch (older convention)');
  assert.equal(validateDays({0:{open:false},1:WEEK[1],2:WEEK[2],3:WEEK[3],4:WEEK[4],5:WEEK[5],6:WEEK[6]})[0].open,false,'an object keyed by weekday is accepted');
  const cases=[
    [[],/7 dias/],[WEEK.slice(0,6),/7 dias/],[null,/7 dias/],
    [week(d=>{d[2]=d[1];}),/Segunda-feira aparece mais de uma vez/],
    [week(d=>{d[6]={day:7,open:false};}),/Dia da semana inválido/],
    [week(d=>{d[1]={...d[1],open:'sim'};}),/Segunda-feira: informe se a oficina abre/],
    [week(d=>{d[1]={...d[1],opening:'8'};}),/Segunda-feira: horário de abertura inválido/],
    [week(d=>{d[1]={...d[1],opening:1440};}),/abertura inválido/],
    [week(d=>{d[1]={...d[1],opening:-1};}),/abertura inválido/],
    [week(d=>{d[1]={...d[1],closing:1441};}),/fechamento inválido/],
    [week(d=>{d[1]={...d[1],opening:1080,closing:480};}),/Segunda-feira: a abertura deve ser antes do fechamento/],
    [week(d=>{d[1]={...d[1],opening:600,closing:600,lunchStart:null,lunchEnd:null};}),/abertura deve ser antes/],
    [week(d=>{d[1]={...d[1],opening:600,closing:620,lunchStart:null,lunchEnd:null};}),/pelo menos 30 minutos/],
    [week(d=>{d[2]={...d[2],lunchStart:800,lunchEnd:700};}),/Terça-feira: o fim do almoço deve ser depois do início/],
    [week(d=>{d[2]={...d[2],lunchStart:400,lunchEnd:500};}),/almoço deve ficar dentro do expediente/],
    [week(d=>{d[2]={...d[2],lunchStart:1000,lunchEnd:1080};}),/almoço deve ficar dentro do expediente/],
    [week(d=>{d[2]={...d[2],lunchStart:720,lunchEnd:null};}),/horário de almoço inválido/],
    [week(d=>{d[2]={...d[2],foo:1};}),/Campo não permitido/],
    [WEEK.map(d=>({day:d.day,open:false})),/pelo menos um dia de funcionamento/]
  ];
  for(const [input,pattern] of cases)refused(()=>validateDays(input),pattern);

  assert.deepEqual(validateClosedDates([{date:'2026-12-31'},{date:'2026-12-25',reason:'  Natal \n '}]),[{date:'2026-12-25',reason:'Natal'},{date:'2026-12-31',reason:''}],'sorted, reason cleaned');
  assert.deepEqual(validateClosedDates(undefined),[]);
  const many=count=>Array.from({length:count},(_,i)=>({date:addDays('2026-12-01',i)}));
  assert.equal(validateClosedDates(many(60)).length,60);
  const closedCases=[
    [many(61),/no máximo 60/],['2026-12-25',/inválida/],[['2026-12-25'],/Data fechada inválida\./],[[{date:'2026-02-30'}],/Data fechada inválida: 2026-02-30/],
    [[{date:'25/12/2026'}],/Use o formato AAAA-MM-DD/],[[{date:'1999-12-25'}],/Data fechada inválida/],[[{date:'2026-12-25'},{date:'2026-12-25'}],/25\/12\/2026 aparece mais de uma vez/],
    [[{date:'2026-12-25',reason:'x'.repeat(61)}],/até 60 caracteres/],[[{date:'2026-12-25',reason:5}],/deve ser um texto/],[[{date:'2026-12-25',nota:'x'}],/Campo não permitido/]
  ];
  for(const [input,pattern] of closedCases)refused(()=>validateClosedDates(input),pattern);
  assert.deepEqual(validateSchedule({businessHours:WEEK,closedDates:NATAL}).closedDates,[{date:'2026-12-25',reason:'Natal'}]);
});

test('hoursForDate: each weekday has its own hours and a closed date wins over the weekday',()=>{
  const settings={businessHours:WEEK,closedDates:NATAL};
  assert.deepEqual(hoursForDate(settings,'2026-12-14'),{date:'2026-12-14',weekday:1,open:true,reason:'aberto',opening:480,closing:1080,lunchStart:720,lunchEnd:780});
  assert.deepEqual([hoursForDate(settings,'2026-12-19').opening,hoursForDate(settings,'2026-12-19').closing,hoursForDate(settings,'2026-12-19').lunchStart],[480,720,null]);
  assert.equal(hoursForDate(settings,'2026-12-20').reason,'dia_fechado');
  const holiday=hoursForDate(settings,'2026-12-25');
  assert.deepEqual([holiday.open,holiday.reason,holiday.closedReason],[false,'data_fechada','Natal']);
  refused(()=>hoursForDate(settings,'2026-02-30'),/data válida/);
});

test('statusAt: open, lunch, before/after hours, closed weekday, closed date, midnight and time zone',()=>{
  const settings={businessHours:WEEK,closedDates:NATAL};
  const open=statusAt(settings,at(MON_10));
  assert.deepEqual([open.open,open.reason,open.closesAt,open.nextOpen],[true,'aberto','18:00',null]);
  const lunch=statusAt(settings,at(MON_1230));
  assert.deepEqual([lunch.open,lunch.reason,lunch.nextOpen.date,lunch.nextOpen.time],[false,'almoco','2026-12-14','13:00']);
  const early=statusAt(settings,at(MON_06));
  assert.deepEqual([early.open,early.reason,early.nextOpen.date,early.nextOpen.time],[false,'fora_do_expediente','2026-12-14','08:00']);
  const late=statusAt(settings,at(MON_22));
  assert.deepEqual([late.open,late.reason,late.nextOpen.date,late.nextOpen.time],[false,'fora_do_expediente','2026-12-15','08:00']);
  assert.equal(statusAt(settings,at(MON_18)).open,false,'at the closing minute it is already closed');
  assert.equal(statusAt(settings,at('2026-12-14T20:59:00Z')).open,true,'one minute before closing it is still open');
  assert.equal(statusAt(settings,at('2026-12-14T11:00:00Z')).open,true,'opens exactly at 08:00');
  const saturday=statusAt(settings,at(SAT_13));
  assert.deepEqual([saturday.reason,saturday.nextOpen.date,saturday.nextOpen.time],['fora_do_expediente','2026-12-21','08:00'],'Sunday is skipped');
  assert.equal(statusAt(settings,at(SAT_11)).closesAt,'12:00');
  const sunday=statusAt(settings,at(SUN_10));
  assert.deepEqual([sunday.open,sunday.reason,sunday.nextOpen.date],[false,'dia_fechado','2026-12-21']);
  const holiday=statusAt(settings,at(XMAS_10));
  assert.deepEqual([holiday.open,holiday.reason,holiday.nextOpen.date,holiday.nextOpen.time],[false,'data_fechada','2026-12-26','08:00']);
  // Midnight rollover and time zone: 02:59Z is still Monday 23:59 in Brasília, 03:00Z is already Tuesday 00:00.
  assert.deepEqual([statusAt(settings,at('2026-12-15T02:59:00Z')).date,statusAt(settings,at('2026-12-15T02:59:00Z')).minute],['2026-12-14',1439]);
  assert.deepEqual([statusAt(settings,at('2026-12-15T03:00:00Z')).date,statusAt(settings,at('2026-12-15T03:00:00Z')).minute],['2026-12-15',0]);
  assert.equal(statusAt(settings,at('2026-12-14T10:30:00Z')).open,false,'07:30 in Brasília is before opening although it is 10:30 UTC');
  assert.equal(statusAt(settings,{day:'2026-12-14',minute:600}).open,true,'an already local {day,minute} is accepted');
  assert.equal(statusAt({businessHours:week(d=>{d[1]={day:1,open:true,opening:480,closing:1440};})},at('2026-12-15T02:59:00Z')).open,true,'closing at 24:00 stays open until midnight');
  assert.equal(statusText(open),'Aberto agora · fecha às 18:00');
  assert.equal(statusText(lunch),'Fechado para o almoço · volta às 13:00');
  assert.equal(statusText(late),'Fechado agora · abre amanhã às 08:00');
  assert.equal(statusText(holiday),'Fechado hoje (feriado/folga) · abre amanhã às 08:00');
  assert.equal(statusText(saturday),'Fechado agora · abre na segunda-feira (21/12) às 08:00');
});

test('closedSince marks where the current closed period began',()=>{
  const settings={businessHours:WEEK,closedDates:NATAL};
  assert.deepEqual(closedSince(settings,at(MON_22)),{day:'2026-12-14',minute:1080});
  assert.deepEqual(closedSince(settings,at(MON_1230)),{day:'2026-12-14',minute:720},'the lunch break');
  assert.deepEqual(closedSince(settings,at(TUE_07)),{day:'2026-12-14',minute:1080});
  assert.deepEqual(closedSince(settings,at(SUN_10)),{day:'2026-12-19',minute:720});
});

test('hoursPatch keeps the global fields coherent and only resets the week when they really change',()=>{
  const current={opening:480,closing:1080,lunchStart:720,lunchEnd:780,workingDays:[1,2,3,4,5,6],businessHours:null,closedDates:[]};
  const saved=hoursPatch(current,{businessHours:WEEK});
  assert.deepEqual({...saved,businessHours:undefined},{opening:480,closing:1080,lunchStart:720,lunchEnd:780,workingDays:[1,2,3,4,5,6],businessHours:undefined});
  assert.equal(saved.businessHours.length,7);
  assert.deepEqual(deriveGlobals(week(d=>{for(const day of [1,2,3,4,5])d[day]={day,open:true,opening:540,closing:1020};})),{opening:480,closing:1020,lunchStart:720,lunchEnd:720,workingDays:[1,2,3,4,5,6]},'no lunch anywhere: a neutral empty lunch');
  const custom={...current,...saved};
  assert.deepEqual(hoursPatch(custom,{name:'Outra',opening:480,closing:1080,lunchStart:720,lunchEnd:780,workingDays:[6,5,4,3,2,1]}),{},'older screens resend the same global values: the week is kept');
  assert.deepEqual(hoursPatch(custom,{closing:1020}),{businessHours:null},'a real change of a global field makes the week uniform again');
  assert.deepEqual(hoursPatch(custom,{workingDays:[1,2]}),{businessHours:null});
  assert.deepEqual(hoursPatch(custom,{businessHours:WEEK,closing:900}).closing,1080,'the per-day hours win over a conflicting global field');
  refused(()=>hoursPatch(custom,{businessHours:[]}),/7 dias/);
  refused(()=>hoursPatch(custom,{closedDates:[{date:'x'}]}),/Data fechada inválida/);
  const old=hoursPatch(custom,{closedDates:[{date:'2020-01-01'},{date:'2026-12-25',reason:'Natal'}]},at(MON_10));
  assert.deepEqual(old.closedDates,[{date:'2026-12-25',reason:'Natal'}],'dates long past are dropped');
});

test('appointmentConflicts lists confirmed appointments that no longer fit',()=>{
  const settings={businessHours:WEEK,closedDates:NATAL};
  const rows=[{code:'A',day:'2026-12-25',start:540,end:600},{code:'B',day:'2026-12-20',start:540,end:600},{code:'C',day:'2026-12-19',start:660,end:780},{code:'D',day:'2026-12-14',start:690,end:750},{code:'E',day:'2026-12-14',start:540,end:600}];
  const {total,items}=appointmentConflicts(settings,rows);
  assert.equal(total,4);
  assert.deepEqual(items.map(x=>[x.code,x.reason]),[['A','data_fechada'],['B','dia_fechado'],['C','fora_do_expediente'],['D','almoco']]);
});

test('hoursView is what the screens read, with the server-computed open status',()=>{
  const view=hoursView({businessHours:WEEK,closedDates:NATAL},at(MON_22));
  assert.equal(view.businessHours.length,7);
  assert.deepEqual(view.closedDates,NATAL);
  assert.equal(view.hoursText,'Seg a sex, 08:00–18:00 (almoço 12:00–13:00); sáb 08:00–12:00; dom fechado');
  assert.deepEqual(view.openStatus,{open:false,reason:'fora_do_expediente',text:'Fechado agora · abre amanhã às 08:00',closesAt:null,date:'2026-12-14',time:'22:00',today:{open:true,opening:480,closing:1080,lunchStart:720,lunchEnd:780},nextOpen:{date:'2026-12-15',time:'08:00',label:'amanhã às 08:00'}});
  assert.equal(hoursView({businessHours:WEEK},at(MON_10)).openStatus.open,true);
});

test('hoursQuestion recognises questions about opening hours and never a booking or a request for a person',()=>{
  const yes=[['que horas vocês abrem?','general'],['Que horas fecha?','general'],['horário de funcionamento','general'],['qual o horário de vocês?','general'],['até que horas vocês atendem?','general'],['tá aberto?','now'],['Vocês estão abertos agora?','now'],['hoje vocês atendem?','now'],['a oficina já fechou hoje?','now'],['amanhã vocês abrem?','tomorrow'],['vocês abrem no feriado?','holiday'],['abre domingo?','weekday'],['funciona aos sábados?','weekday']];
  for(const [text,kind] of yes)assert.equal(hoursQuestion(text)?.kind,kind,text);
  for(const text of ['oi','menu','4','quero agendar para sábado','quero marcar um horário','qual horário disponível?','quero falar com um atendente hoje','atendente','minha moto não funciona hoje','abrir orçamento','quero orçamento amanhã','Quanto custa a revisão?'])assert.equal(hoursQuestion(text),null,text);
  assert.equal(hoursQuestion('abre domingo?').weekday,0);
  assert.equal(hoursQuestion('funciona sábado').weekday,6);
});

test('hoursQuestion does not hijack "fechou" (deal closed) or a booking intent that carries a time, and keeps pure questions',()=>{
  for(const text of ['fechou','Fechou','Fechou, pode ser','fechou então','pode ser amanhã às 10? vocês atendem','quero trocar óleo amanhã, atendem?','sábado vocês abrem? preciso de revisão','amanhã às 14:30 vocês atendem?','pode ser 10h? vocês abrem','vocês atendem amanhã? quero agendar','preciso saber se abre sábado','vocês abrem sábado? quero revisão','troca de oleo, abre amanha?'])assert.equal(hoursQuestion(text),null,text);
  const pure=[['que horas abre?','general'],['tá aberto?','now'],['funciona sábado?','weekday'],['abre domingo?','weekday'],['fechou hoje?','now'],['vocês fecharam agora? fechou agora?','now'],['tá fechado?','now'],['está fechado hoje?','now'],['vocês estão fechados?','now']];
  for(const [text,kind] of pure)assert.equal(hoursQuestion(text)?.kind,kind,text);
});

test('the hours view never returns closed dates that are more than 60 days in the past',()=>{
  const at=new Date('2026-06-15T15:00:00Z'),settings={closedDates:[{date:'2026-01-01',reason:'Antiga'},{date:'2026-04-15',reason:'Expirada ontem'},{date:'2026-04-16',reason:'Limite'},{date:'2026-12-25',reason:'Natal'}]};
  assert.deepEqual(hoursView(settings,at).closedDates.map(item=>item.date),['2026-04-16','2026-12-25']);
  assert.deepEqual(hoursView({closedDates:[{date:'2020-01-01',reason:'x'}]},at).closedDates,[]);
  const view=hoursView(settings,at);
  assert.doesNotThrow(()=>validateClosedDates(view.closedDates.map(({date,reason})=>({date,reason}))),'what the view returns can be sent back');
  assert.deepEqual(hoursPatch({},{closedDates:view.closedDates},at).closedDates,view.closedDates,'and the server keeps it');
});

// ---------- core: slots and booking ----------

function coreWorld(t,settings={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-hours-core-')),store=createStore(dir),core=createCore(store);
  store.saveSettings({name:'Oficina - Kodex',...hoursPatch(store.settings(),{businessHours:WEEK,closedDates:NATAL}),...settings});
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const customer=core.createCustomer({name:'Cliente Teste',phone:'5561982775972'}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  return {store,core,customer,vehicle,book:(day,time,service='oil',id)=>core.book({customer_id:customer.id,vehicle_id:vehicle.id,service_id:service,day,time},id)};
}
const pinned=(t,iso=MON_10)=>t.mock.timers.enable({apis:['Date'],now:Date.parse(iso)});

test('slots follow the hours of each weekday, the lunch break and the closed dates',t=>{
  pinned(t);
  const {core}=coreWorld(t),times=day=>core.slots('oil',day).map(s=>s.time);
  const monday=times('2026-12-21');
  assert.equal(monday[0],'08:00');
  assert.ok(monday.includes('11:00')&&monday.includes('13:00')&&monday.includes('17:00'));
  assert.ok(!monday.includes('11:30')&&!monday.includes('12:00')&&!monday.includes('12:30'),'nothing overlaps the lunch break');
  assert.ok(!monday.includes('17:30'),'the service must end by closing time (18:00)');
  const saturday=times('2026-12-19');
  assert.deepEqual([saturday[0],saturday.at(-1)],['08:00','11:00'],'Saturday has its own shorter hours and no lunch');
  assert.deepEqual(times('2026-12-20'),[],'Sunday is closed');
  assert.deepEqual(times('2026-12-25'),[],'a closed date has no slots even on a working weekday');
  assert.ok(times('2026-12-26').length>0,'the next day opens normally');
  assert.deepEqual(core.slots('review','2026-12-19').map(s=>s.time).at(-1),'10:00','a 2-hour service must also end by 12:00');
  assert.equal(core.dayClosedMessage('2026-12-25'),'Nesse dia a oficina está fechada (feriado/folga: Natal).');
  assert.equal(core.dayClosedMessage('2026-12-20'),'Nesse dia a oficina está fechada (não abrimos aos domingos).');
  assert.equal(core.dayClosedMessage('2026-12-21'),'');
});

test('slots of an account without per-day hours still follow the global fields',t=>{
  pinned(t);
  const {core}=coreWorld(t,{businessHours:null,closedDates:[],opening:540,closing:960,lunchStart:720,lunchEnd:780,workingDays:[1,2,3]});
  assert.equal(core.slots('oil','2026-12-21')[0].time,'09:00');
  assert.deepEqual(core.slots('oil','2026-12-24'),[],'Thursday: not a working day');
  assert.equal(core.slots('oil','2026-12-22').at(-1).time,'15:00');
});

test('the server refuses to book or move outside the hours, whatever asks for it',t=>{
  pinned(t);
  const {core,book,store}=coreWorld(t);
  refused(()=>book('2026-12-25','09:00'),/Nesse dia a oficina está fechada \(feriado\/folga: Natal\)\. Escolha outro\./);
  refused(()=>book('2026-12-20','09:00'),/não abrimos aos domingos/);
  refused(()=>book('2026-12-19','14:00'),/fora do expediente \(08:00–12:00 nesse dia\)/);
  refused(()=>book('2026-12-19','07:30'),/fora do expediente/);
  refused(()=>book('2026-12-21','11:30'),/intervalo de almoço \(12:00–13:00\)/);
  refused(()=>book('2026-12-21','17:30'),/não cabe antes de a oficina fechar, às 18:00/);
  refused(()=>book('2026-12-19','11:30','review'),/não cabe antes de a oficina fechar, às 12:00/);
  assert.equal(store.one('SELECT COUNT(*) n FROM appointments').n,0,'nothing was written');
  const ok=book('2026-12-21','09:00');
  assert.equal(ok.start,540);
  refused(()=>book('2026-12-25','09:00','oil',ok.id),/fechada/);
  refused(()=>book('2026-12-20','09:00','oil',ok.id),/não abrimos/);
  assert.deepEqual({...store.one('SELECT day,start FROM appointments WHERE id=?',ok.id)},{day:'2026-12-21',start:540},'the original booking is untouched by the refused move');
  assert.equal(book('2026-12-21','13:00','oil',ok.id).start,780,'moving to another valid time works');
  assert.equal(core.nextOpenDay('2026-12-24'),'2026-12-26','the demo schedule skips closed dates');
});

test('changing the hours later does not touch existing appointments but new ones follow the new hours',t=>{
  pinned(t);
  const {store,core,book}=coreWorld(t);
  const kept=book('2026-12-21','09:00');
  store.saveSettings(hoursPatch(store.settings(),{businessHours:week(d=>{d[1]={day:1,open:true,opening:600,closing:1080,lunchStart:720,lunchEnd:780};})}));
  assert.equal(store.one('SELECT start FROM appointments WHERE id=?',kept.id).start,540);
  assert.equal(core.slots('oil','2026-12-21')[0].time,'10:00');
  assert.equal(core.slots('oil','2026-12-22')[0].time,'08:00','the other days keep their hours');
  refused(()=>book('2026-12-28','09:00'),/fora do expediente \(10:00–18:00 nesse dia\)/);
});

// ---------- Lara (bot + assistant) ----------

const PHONE='5561982775972';
function laraWorld(t,{plan,settings={}}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-hours-bot-')),store=createStore(dir),core=createCore(store),growth=createGrowth(store,core);
  store.saveSettings({name:'Oficina - Kodex',phone:'',autoReply:true,replyScope:'all',...hoursPatch(store.settings(),{businessHours:WEEK,closedDates:NATAL}),...settings});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'}),memory=createMemory(store,privacy),calls={plan:0};
  const ai={plan:async(...args)=>{calls.plan++;if(plan)return plan(...args);throw new Error('A IA está fora do ar.');},reply:async()=>null};
  const bot=createBot(store,core,ai,growth,()=>true,privacy,memory);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {store,core,bot,memory,calls};
}
// A real customer who already saw the menu (so the first-reply greeting does not wrap the answers).
function customerOf(w,phone=PHONE,{vehicle=false}={}){
  const customer=w.core.createCustomer({name:phone,phone}),c=w.bot.conversation(customer.id,'whatsapp',`${phone}@c.us`);
  w.bot.message(c.id,'out','1 · Manutenção\n\nDigite o número desejado ou escreva sua dúvida. 💬 Para voltar a este menu, envie MENU. 📋',{engine:'fluxo'});
  return {customer,c,moto:vehicle?w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'}):null};
}
async function say(w,c,text){
  w.bot.message(c.id,'in',text);
  const response=await w.bot.respond(c.id,text);
  if(response?.text)w.bot.message(c.id,'out',response.text,{engine:response.engine});
  return response;
}
const NOTICE=/Agora estamos fechados 🌙 Abrimos/;

test('Lara answers opening-hours questions by rule, with server data, even when the AI is down',async t=>{
  pinned(t,MON_10);
  const w=laraWorld(t),{c}=customerOf(w);
  const ask=async text=>{const response=await say(w,c,text);assert.equal(response.engine,'horário de funcionamento',text);assert.match(response.text,/\p{Extended_Pictographic}/u,'every reply carries an emoji');return response.text;};
  const general=await ask('que horas vocês abrem?');
  assert.match(general,/Nosso horário de funcionamento \(Oficina - Kodex\): Seg a sex, 08:00–18:00 \(almoço 12:00–13:00\); sáb 08:00–12:00; dom fechado\./);
  assert.match(general,/Datas fechadas: 25\/12 \(Natal\)\./);
  assert.match(general,/Agora estamos abertos ✅/);
  assert.match(await ask('tá aberto?'),/Sim, estamos abertos agora! ✅ Hoje atendemos das 08:00 às 18:00 \(almoço 12:00–13:00\)\./);
  assert.match(await ask('funciona sábado?'),/^Aos sábados atendemos das 08:00 às 12:00\./);
  assert.match(await ask('abre domingo?'),/^Aos domingos a oficina fica fechada\./);
  assert.match(await ask('amanhã vocês abrem?'),/^Amanhã \(terça-feira, 15\/12\) atendemos das 08:00 às 18:00/);
  assert.match(await ask('vocês abrem no feriado?'),/Datas em que a oficina fica fechada: 25\/12 \(Natal\)\./);
  assert.equal(w.calls.plan,0,'the AI was never asked');
  assert.doesNotMatch(general,NOTICE,'open: no closed notice');
  assert.match(await ask('Abre na sexta?'),/^Às sextas-feiras atendemos das 08:00 às 18:00/);
  w.store.saveSettings({closedDates:[]});
  assert.match(await ask('vocês abrem no feriado?'),/No momento não há feriado ou folga cadastrado/);
});

test('a closed date on the next occurrence of a weekday is pointed out',async t=>{
  pinned(t,MON21_10);
  const w=laraWorld(t),{c}=customerOf(w);
  const response=await say(w,c,'abre sexta?');
  assert.match(response.text,/^Às sextas-feiras atendemos das 08:00 às 18:00/);
  assert.match(response.text,/Atenção: 25\/12 está marcado como fechado \(feriado\/folga: Natal\)\./);
});

test('when closed, the answers carry the next opening computed by the server',async t=>{
  const cases=[
    [MON_22,/^Agora estamos fechados 🌙 Abrimos amanhã às 08:00\./],
    [MON_06,/^Agora estamos fechados 🌙 Abrimos hoje às 08:00\./],
    [SAT_13,/^Agora estamos fechados 🌙 Abrimos na segunda-feira \(21\/12\) às 08:00\./],
    [SUN_10,/^Agora estamos fechados 🌙 Abrimos amanhã às 08:00\./],
    [XMAS_10,/^Hoje estamos fechados \(feriado\/folga: Natal\) 🌙 Abrimos amanhã às 08:00\./],
    [TUE_1230,/^Agora estamos no intervalo de almoço 🍽️ Voltamos às 13:00\./]
  ];
  for(const [instant,pattern] of cases){
    await t.test(instant,async inner=>{
      inner.mock.timers.enable({apis:['Date'],now:Date.parse(instant)});
      const w=laraWorld(inner),{c}=customerOf(w);
      const response=await say(w,c,'tá aberto agora?');
      assert.equal(response.engine,'horário de funcionamento');
      assert.match(response.text,pattern);
      assert.equal(response.text.split('estamos').length-1,1,'the opening notice is not repeated on top of the answer');
    });
  }
});

test('outside the hours Lara keeps helping and warns once per closed period of a conversation',async t=>{
  pinned(t,MON_22);
  const w=laraWorld(t),{c}=customerOf(w),other=customerOf(w,'5561999990000').c;
  const first=await say(w,c,'menu');
  assert.match(first.text,/1 · 🔧|Manutenção/);
  assert.match(first.text,NOTICE);
  assert.match(first.text,/Abrimos amanhã às 08:00\. Eu continuo por aqui para ajudar! 😊/);
  assert.doesNotMatch((await say(w,c,'menu')).text,/Agora estamos/,'not repeated in the next message');
  t.mock.timers.setTime(Date.parse(TUE_07));
  assert.doesNotMatch((await say(w,c,'menu')).text,/Agora estamos/,'same closed period (it only opened at 08:00)');
  assert.match((await say(w,other,'menu')).text,/Abrimos hoje às 08:00/,'another conversation is warned on its own');
  t.mock.timers.setTime(Date.parse(TUE_10));
  assert.doesNotMatch((await say(w,c,'menu')).text,/Agora estamos/,'open: no warning');
  t.mock.timers.setTime(Date.parse(TUE_1230));
  assert.match((await say(w,c,'menu')).text,/Agora estamos no intervalo de almoço 🍽️ Voltamos às 13:00/,'a new closed period (lunch) is warned again');
  assert.doesNotMatch((await say(w,c,'menu')).text,/Agora estamos/);
  t.mock.timers.setTime(Date.parse(TUE_19));
  assert.match((await say(w,c,'menu')).text,NOTICE,'the next evening a new warning');
});

test('a request for a person outside the hours says the team answers at the next opening',async t=>{
  pinned(t,MON_22);
  const w=laraWorld(t),{c}=customerOf(w);
  const closed=await say(w,c,'atendente');
  assert.match(closed.text,/^Vou encaminhar você para a equipe\. O atendimento automático está pausado nesta conversa\./);
  assert.match(closed.text,/Agora estamos fechados 🌙 A equipe responde no próximo expediente: amanhã às 08:00\./);
  assert.equal(closed.text.split('Agora estamos fechados').length-1,1,'one notice only');
  assert.equal(w.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,1);

  t.mock.timers.setTime(Date.parse(TUE_1230));
  const lunch=customerOf(w,'5561988880000').c,atLunch=await say(w,lunch,'quero falar com um atendente');
  assert.match(atLunch.text,/A equipe responde assim que voltar, às 13:00\./);

  t.mock.timers.setTime(Date.parse(TUE_10));
  const day=customerOf(w,'5561977770000').c,whileOpen=await say(w,day,'atendente');
  assert.match(whileOpen.text,/^Vou encaminhar você para a equipe\. O atendimento automático está pausado nesta conversa\./);
  assert.doesNotMatch(whileOpen.text,/próximo expediente|estamos fechados/);
});

test('a plan from the AI to book outside the hours is refused by the server with a clear reason',async t=>{
  pinned(t,MON_10);
  let proposal;
  const w=laraWorld(t,{plan:async()=>proposal}),{c,moto}=customerOf(w,PHONE,{vehicle:true});
  const tryBook=async(day,time,service='oil')=>{proposal={action:'book',serviceId:service,vehicleId:moto.id,day,time};const response=await say(w,c,`quero ${service} dia ${day} às ${time}`);return {response,state:JSON.parse(w.store.one('SELECT state_json FROM conversations WHERE id=?',c.id).state_json)};};
  for(const [day,time,pattern] of [['2026-12-25','09:00',/fechada \(feriado\/folga: Natal\)\. Peça para consultar outro dia\./],['2026-12-20','09:00',/não abrimos aos domingos/],['2026-12-19','14:00',/fora do expediente \(08:00–12:00 nesse dia\)\. Peça para consultar outros horários\./],['2026-12-21','12:00',/intervalo de almoço/],['2026-12-21','17:30',/não cabe antes de a oficina fechar/]]){
    const {response,state}=await tryBook(day,time);
    assert.equal(response.engine,'operação',`${day} ${time}`);
    assert.match(response.text,pattern,`${day} ${time}`);
    assert.notEqual(state.stage,'aiConfirm','no proposal waits for CONFIRMAR');
  }
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,0);
  proposal={action:'slots',serviceId:'oil',day:'2026-12-25'};
  const slots=await say(w,c,'tem vaga no natal?');
  assert.match(slots.text,/Não há vaga nessa data para esse serviço\. Nesse dia a oficina está fechada \(feriado\/folga: Natal\)\. Qual outra data prefere\?/);
  proposal={action:'slots',serviceId:'oil',day:'2026-12-20'};
  assert.match((await say(w,c,'tem vaga domingo para a troca de óleo?')).text,/Não há vaga nessa data.*não abrimos aos domingos/s);
  const ok=await tryBook('2026-12-21','09:00');
  assert.doesNotMatch(ok.response.text,/fechada|expediente|intervalo de almoço/,'a time inside the hours is not refused for hours reasons');
});

test('the rule-based flow explains a closed day, and a stale proposal for a closed day is refused at CONFIRMAR',async t=>{
  pinned(t,MON_10);
  const w=laraWorld(t),customer=w.core.createCustomer({name:'Cliente Demo',phone:'5561955550000',is_demo:true}),c=w.bot.conversation(customer.id,'demo'),moto=w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  w.bot.message(c.id,'out','1 · Manutenção\n\nDigite o número desejado ou escreva sua dúvida. 💬 Para voltar a este menu, envie MENU. 📋',{engine:'fluxo'});
  w.store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({purpose:'booking',serviceId:'oil',vehicleId:moto.id,stage:'day'}),c.id);
  const closed=await say(w,c,'25/12/2026');
  assert.match(closed.text,/Não há horários disponíveis para esse serviço nessa data\. Nesse dia a oficina está fechada \(feriado\/folga: Natal\)\. Informe outra data, por favor\./);
  w.store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'aiConfirm',proposal:{action:'book',serviceId:'oil',vehicleId:moto.id,day:'2026-12-25',time:'09:00'},expiresAt:Date.now()+600000}),c.id);
  const stale=await say(w,c,'CONFIRMAR');
  assert.match(stale.text,/fechada \(feriado\/folga: Natal\)\. Peça para consultar outro dia\. Faça o pedido novamente se desejar\./,'a proposal made before the hours changed is checked again at CONFIRMAR');
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,0);
});

test('the model context carries the week, the closed dates and the state NOW computed by the server',t=>{
  pinned(t,MON_22);
  const w=laraWorld(t),{c}=customerOf(w),context=customerContext(w.store,w.core,c,w.memory);
  assert.equal(context.workshop.name,'Oficina - Kodex');
  assert.deepEqual(Object.keys(context.workshop).sort(),['address','name','phone'],'no stale global hour fields next to the per-day hours');
  assert.equal(context.hours.summary,'Seg a sex, 08:00–18:00 (almoço 12:00–13:00); sáb 08:00–12:00; dom fechado');
  assert.deepEqual(context.hours.weekly[6],{weekday:'sábado',open:true,opens:'08:00',closes:'12:00',lunch:null});
  assert.deepEqual(context.hours.weekly[0],{weekday:'domingo',open:false,opens:null,closes:null,lunch:null});
  assert.deepEqual(context.hours.closedDates,NATAL);
  assert.deepEqual(context.hours.now,{date:'2026-12-14',time:'22:00',open:false,reason:'fora_do_expediente',text:'Fechado agora · abre amanhã às 08:00',closesAt:null,nextOpen:{date:'2026-12-15',time:'08:00',label:'amanhã às 08:00'}});
  assert.match(assistantInstructions,/HORÁRIO DE FUNCIONAMENTO: .*SOMENTE o bloco hours.*nunca calcule/s);
  assert.match(assistantInstructions,/Nunca proponha book ou reschedule em dia fechado/);
  t.mock.timers.setTime(Date.parse(MON_10));
  assert.equal(customerContext(w.store,w.core,c,w.memory).hours.now.open,true);
});

// ---------- API: workshop screen ----------

const PASSWORD='senha-bem-longa-123',KODEX='kodex@kodex.test',MANAGER='gerente@oficina.test',ATTENDANT='atendente@oficina.test',MECHANIC='mecanico@oficina.test';
class FakeClient extends EventEmitter{async initialize(){}async destroy(){}async logout(){}}
const futureDay=(weekday,minDays=3)=>{const d=new Date(localClock().day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+minDays);while(d.getUTCDay()!==weekday)d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);};

async function bootApp(t){
  const before=process.env.KODEX_ADMIN_EMAILS;
  process.env.KODEX_ADMIN_EMAILS=KODEX;
  t.after(()=>{if(before===undefined)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=before;});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-hours-api-')),store=createStore(dir),auth=createAuth(store);
  auth.createUser({name:'Equipe KodeX',email:KODEX,password:PASSWORD,role:'admin'},{allowKodex:true});
  for(const [email,role] of [[MANAGER,'manager'],[ATTENDANT,'attendant'],[MECHANIC,'mechanic']])auth.createUser({name:role,email,password:PASSWORD,role});
  const runtime=createApp(store,{clientFactory:()=>new FakeClient()}),server=createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await runtime.wa.stop();await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const as=async email=>{
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password:PASSWORD})});
    assert.equal(login.status,200,email);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    return (url,method='GET',body)=>fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  };
  return {as,store,core:runtime.core};
}

test('the manager sets the weekly hours and closed dates; the attendant only reads; the globals stay coherent',async t=>{
  const {as,store}=await bootApp(t),manager=await as(MANAGER),attendant=await as(ATTENDANT),kodex=await as(KODEX);
  const saved=await manager('/api/settings','PATCH',{businessHours:WEEK,closedDates:NATAL});
  assert.equal(saved.status,200);
  const body=await saved.json();
  assert.deepEqual(body.businessHours,validateDays(WEEK));
  assert.deepEqual(body.closedDates,NATAL);
  assert.equal(body.hoursText,'Seg a sex, 08:00–18:00 (almoço 12:00–13:00); sáb 08:00–12:00; dom fechado');
  assert.deepEqual(Object.keys(body.openStatus).sort(),['closesAt','date','nextOpen','open','reason','text','time','today']);
  assert.equal(typeof body.openStatus.open,'boolean');
  assert.deepEqual(body.affectedAppointments,{total:0,items:[]});
  const stored=store.settings();
  assert.deepEqual([stored.opening,stored.closing,stored.lunchStart,stored.lunchEnd,stored.workingDays],[480,1080,720,780,[1,2,3,4,5,6]],'global fields derived from the week');
  const audit=store.all("SELECT actor,entity FROM audit WHERE action='settings_saved' ORDER BY created_at");
  assert.ok(audit.some(a=>a.entity==='Horário de funcionamento: Seg a sex, 08:00–18:00 (almoço 12:00–13:00); sáb 08:00–12:00; dom fechado'),'readable audit of the hours');
  assert.ok(audit.some(a=>a.entity==='Datas fechadas: 25/12/2026 (Natal)'),'readable audit of the closed dates');

  // Everyone reads it through /api/state, the attendant included, and never AI fields.
  for(const call of [attendant,manager,kodex]){
    const state=await (await call('/api/state')).json(),settings=state.settings;
    assert.deepEqual(settings.businessHours,validateDays(WEEK));
    assert.deepEqual(settings.closedDates,NATAL);
    assert.equal(settings.hoursText,body.hoursText);
    assert.equal(typeof settings.openStatus.text,'string');
    for(const field of ['aiKey','aiModel','aiProvider','personality','hasApiKey'])assert.ok(!(field in settings),field);
  }
  assert.equal((await kodex('/api/settings','PATCH',{closedDates:[]})).status,200,'KodeX edits too');
  assert.deepEqual(store.settings().closedDates,[]);
  // The attendant and the shop floor are refused and nothing changes.
  const snapshot=store.settings();
  for(const call of [attendant,await as(MECHANIC)])for(const payload of [{businessHours:week(d=>{d[1]={day:1,open:false};})},{closedDates:NATAL}]){
    assert.equal((await call('/api/settings','PATCH',payload)).status,403);
  }
  assert.deepEqual(store.settings(),snapshot);
});

test('invalid hours or dates are refused with 400 and a clear message, and nothing is saved',async t=>{
  const {as,store}=await bootApp(t),manager=await as(MANAGER);
  await manager('/api/settings','PATCH',{businessHours:WEEK,closedDates:NATAL});
  const snapshot=store.settings(),many=Array.from({length:61},(_,i)=>({date:addDays('2026-12-01',i)}));
  const cases=[
    [{businessHours:[]},/Informe o horário dos 7 dias da semana\./],
    [{businessHours:week(d=>{d[1]={...d[1],opening:1080,closing:480};})},/Segunda-feira: a abertura deve ser antes do fechamento\./],
    [{businessHours:week(d=>{d[2]={...d[2],lunchStart:400,lunchEnd:500};})},/Terça-feira: o almoço deve ficar dentro do expediente\./],
    [{businessHours:WEEK.map(d=>({day:d.day,open:false}))},/Mantenha pelo menos um dia de funcionamento aberto\./],
    [{businessHours:week(d=>{d[3]={...d[3],closing:'18:00'};})},/Quarta-feira: horário de fechamento inválido\./],
    [{businessHours:week(d=>{d[3]={...d[3],extra:true};})},/Campo não permitido/],
    [{businessHours:'sempre'},/7 dias/],
    [{closedDates:many},/Cadastre no máximo 60 datas fechadas\./],
    [{closedDates:[{date:'2026-02-30'}]},/Data fechada inválida: 2026-02-30\./],
    [{closedDates:[{date:'2026-12-25'},{date:'2026-12-25'}]},/A data 25\/12\/2026 aparece mais de uma vez\./],
    [{closedDates:[{date:'2026-12-25',reason:'x'.repeat(61)}]},/até 60 caracteres/],
    [{closedDates:'natal'},/A lista de datas fechadas é inválida\./],
    [{businessHours:WEEK,naoExiste:1},/Painel mestre/]
  ];
  for(const [payload,pattern] of cases){
    const response=await manager('/api/settings','PATCH',payload);
    assert.equal(response.status,400,JSON.stringify(payload).slice(0,80));
    assert.match((await response.json()).error,pattern);
  }
  assert.deepEqual(store.settings(),snapshot,'nothing changed');
});

test('older screens that resend the global fields keep the week; a real change of those fields makes the week uniform again',async t=>{
  const {as,store}=await bootApp(t),manager=await as(MANAGER);
  await manager('/api/settings','PATCH',{businessHours:WEEK});
  const same={name:'Oficina Nova',phone:'11999990000',address:'Rua 1',opening:480,closing:1080,lunchStart:720,lunchEnd:780,workingDays:[1,2,3,4,5,6]};
  assert.equal((await manager('/api/settings','PATCH',same)).status,200);
  assert.deepEqual(store.settings().businessHours,validateDays(WEEK),'the company screen resending the same values does not erase Saturday 08:00–12:00');
  const changed=await manager('/api/settings','PATCH',{...same,closing:1020});
  assert.equal(changed.status,200);
  const body=await changed.json();
  assert.equal(store.settings().businessHours,null);
  assert.equal(body.hoursText,'Seg a sáb, 08:00–17:00 (almoço 12:00–13:00); dom fechado');
  assert.equal((await manager('/api/settings','PATCH',{closing:400})).status,400,'the older validation still applies');
});

test('the API refuses to offer or book closed days, and warns about appointments that no longer fit',async t=>{
  const {as,store,core}=await bootApp(t),manager=await as(MANAGER),monday=futureDay(1,5);
  const customer=core.createCustomer({name:'Cliente Teste',phone:'5561982775972'}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  const booked=core.book({customer_id:customer.id,vehicle_id:vehicle.id,service_id:'oil',day:monday,time:'09:00'});
  const slots=async day=>(await (await manager(`/api/slots?service_id=oil&day=${day}`)).json()).slots;
  assert.ok((await slots(monday)).length>0);
  const closing=await manager('/api/settings','PATCH',{closedDates:[{date:monday,reason:'Folga da equipe'}]});
  assert.equal(closing.status,200);
  assert.deepEqual((await closing.json()).affectedAppointments,{total:1,items:[{code:booked.code,day:monday,start:540,reason:'data_fechada'}]});
  assert.deepEqual(await slots(monday),[],'no vacancy on a closed date');
  const refusedBooking=await manager('/api/appointments','POST',{customer_id:customer.id,vehicle_id:vehicle.id,service_id:'oil',day:monday,time:'10:00'});
  assert.equal(refusedBooking.status,400);
  assert.match((await refusedBooking.json()).error,/Nesse dia a oficina está fechada \(feriado\/folga: Folga da equipe\)\. Escolha outro\./);
  assert.equal(store.one("SELECT COUNT(*) n FROM appointments WHERE status='confirmed'").n,1);
  await manager('/api/settings','PATCH',{closedDates:[]});
  const later=await manager('/api/settings','PATCH',{businessHours:week(d=>{d[1]={day:1,open:true,opening:600,closing:1080,lunchStart:720,lunchEnd:780};})});
  assert.deepEqual((await later.json()).affectedAppointments.items.map(x=>[x.code,x.reason]),[[booked.code,'fora_do_expediente']]);
  assert.equal(store.one('SELECT start FROM appointments WHERE id=?',booked.id).start,540,'existing appointments are never changed automatically');
});

// ---------- API: master panel ----------

test('the master panel edits the same fields with the same validation',async t=>{
  const before=process.env.KODEX_ADMIN_EMAILS;delete process.env.KODEX_ADMIN_EMAILS;
  t.after(()=>{if(before!==undefined)process.env.KODEX_ADMIN_EMAILS=before;});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-hours-master-')),platform=createPlatform(dir,{noAutoStart:true,env:{}}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0],api=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
  const plan=platform.plans.create({name:'Plano Horas',monthly:100,setup_fee:0,trial_days:0,modules:['inbox'],limits:{users:null,bots:null}});
  const company=platform.provision({name:'Oficina Horas',slug:'oficina-horas',joined_on:localClock().day,plan_id:plan.id,trial_ends_on:null}),runtime=platform.getRuntime(company.id),url=`/workshops/${company.id}/settings`;

  const view=await (await api(url)).json();
  assert.equal(view.businessHours.length,7);
  assert.equal(view.hoursText,'Seg a sáb, 08:00–18:00 (almoço 12:00–13:00); dom fechado');
  assert.equal(typeof view.openStatus.open,'boolean');
  const saved=await api(url,'PATCH',{businessHours:WEEK,closedDates:NATAL});
  assert.equal(saved.status,200);
  const body=await saved.json();
  assert.deepEqual(body.closedDates,NATAL);
  assert.equal(body.hoursText,'Seg a sex, 08:00–18:00 (almoço 12:00–13:00); sáb 08:00–12:00; dom fechado');
  assert.deepEqual([body.opening,body.closing,body.workingDays],[480,1080,[1,2,3,4,5,6]]);
  assert.deepEqual(runtime.store.settings().businessHours,validateDays(WEEK));
  assert.match(runtime.store.all("SELECT entity FROM audit WHERE action='settings_saved' ORDER BY created_at").at(-1).entity,/businessHours,closedDates/);
  const snapshot=runtime.store.settings();
  for(const payload of [{businessHours:[]},{businessHours:week(d=>{d[1]={...d[1],opening:1080,closing:480};})},{closedDates:[{date:'2026-02-30'}]},{closedDates:'x'}]){
    const response=await api(url,'PATCH',payload);
    assert.equal(response.status,400,JSON.stringify(payload).slice(0,60));
  }
  assert.deepEqual(runtime.store.settings(),snapshot,'refusals change nothing');
  assert.equal((await api(url,'PATCH',{opening:540,name:'Oficina Horas'})).status,200);
  assert.equal(runtime.store.settings().businessHours,null,'a real change of the older fields makes the week uniform');
  assert.equal((await api(url,'PATCH',{opening:1100})).status,400,'the older validation still applies');
});