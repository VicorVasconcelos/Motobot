import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {customerContext} from '../server/assistant.js';
import {createBot} from '../server/bot.js';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createGrowth} from '../server/growth.js';
import {createMemory} from '../server/memory.js';
import {createPrivacy} from '../server/privacy.js';

// Part A of the booking-flow corrections (production test of 12/12/2026, simulator, demo customer):
//   A1) a number answering a combined question ("qual horário e qual moto?") is read inside that question, never as a main-menu option;
//   A3) MENU in the middle of a flow keeps the flow, RETOMAR returns to the exact step, and the status of a confirmed booking is its own command.
// End to end through bot.respond with a real SQLite database per test, a deterministic fake AI, a controlled clock (Date is mocked) and no network.
// The helpers mirror tests/booking-flow-regression.test.js (that file does not export them and importing a test file would run its tests).

const T0=Date.parse('2026-12-12T16:57:57.000Z'); // Saturday 12/12/2026, 13:57:57 in America/Sao_Paulo
const MINUTE=60000;
const CODE=/AG-[A-Z0-9]{8}/;
const MENU_LEAK=/Qual manutenção|Manutenção complexa|Qual moto deseja atender|Descreva o problema|Qual é a sua dúvida/i;
const STATUS_LEAK=/Agendado · aguardando chegada/;
const MONDAY='14/12/2026',WEDNESDAY='16/12/2026';
// What the production AI answered to "quelo agendar a lavagem": prose with the times and a question about the time AND the motorcycle, no numbered list.
const PROSE='Para segunda-feira (14/12) tenho estes horários para a lavagem: 09:00 · 09:30 · 10:00 · 14:00 · 17:00.\nMe diga o horário que prefere e qual moto você vai trazer.';
const PROSE_WITHOUT_DAY='Tenho vários horários livres para a lavagem. Me diga o horário que prefere e qual moto você vai trazer.';

const advance=(t,ms)=>t.mock.timers.setTime(Date.now()+ms);
const clocked=new WeakSet();

// The AI of the production test. `mode` chooses how it answers the wash request: a slot query (server text) or prose (its own words).
// Every call records the context the model would receive; anything it does not know returns null, so the rule-based flow serves it.
function washPlan(mode='slots'){
  return (w,conversation,text)=>{
    w.contexts.push(customerContext(w.store,w.core,conversation));
    const chosen=/^Escolhi a opção (\d+): (.+?)\. Pedido original: ([\s\S]*)$/.exec(text);
    if(chosen){
      const vehicle=w.store.all('SELECT * FROM vehicles WHERE customer_id=?',conversation.customer_id).find(v=>chosen[2].includes(v.model));
      return vehicle&&/lavagem/i.test(chosen[3])?{action:'service_request',serviceId:'wash',vehicleId:vehicle.id}:null;
    }
    if(/quelo agendar a lavagem/i.test(text))return mode==='reply'?{action:'reply',text:PROSE}:mode==='reply-no-day'?{action:'reply',text:PROSE_WITHOUT_DAY}:{action:'slots',serviceId:'wash',day:'2026-12-14'};
    if(/quarta/i.test(text)&&/lavagem/i.test(text))return {action:'slots',serviceId:'wash',day:'2026-12-16'};
    return null;
  };
}

function world(t,{plan=null}={}){
  if(clocked.has(t))t.mock.timers.setTime(T0);else{t.mock.timers.enable({apis:['Date'],now:T0});clocked.add(t);}
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-part-a-'));
  const store=createStore(directory),core=createCore(store),growth=createGrowth(store,core);
  store.saveSettings({name:'Oficina Teste',phone:'',autoReply:true,replyScope:'all'});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'}),memory=createMemory(store,privacy);
  const w={store,core,growth,privacy,memory,contexts:[]};
  w.ai={plan:async(conversation,text)=>plan?plan(w,conversation,text):null,reply:async()=>null};
  w.bot=createBot(store,core,w.ai,growth,()=>true,privacy,memory);
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return w;
}

// The simulator customer: demo flag and, by default, two motorcycles (like the "Yamaha MT-03 · DEMO123" and "Honda CG 160" of the production test).
function demoCustomer(w,{second=true}={}){
  const customer=w.core.createCustomer({name:'Cliente Demo',phone:'5511900000000',is_demo:true});
  const c=w.bot.conversation(customer.id,'demo');
  w.bot.message(c.id,'out','Olá! Envie MENU para ver as opções principais.',{engine:'fluxo'});
  const mt=w.core.createVehicle({customer_id:customer.id,model:'Yamaha MT-03',year:'2024',plate:'DEMO123'});
  const cg=second?w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'}):null;
  return {customer,c,mt,cg};
}
const conversationOf=(w,c)=>w.core.required('conversations',c.id);
const stateOf=(w,c)=>JSON.parse(conversationOf(w,c).state_json);
const setState=(w,c,value)=>w.store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(value),c.id);
async function say(w,c,text){
  w.bot.message(c.id,'in',text);
  const response=await w.bot.respond(c.id,text);
  if(response?.text)w.bot.message(c.id,'out',response.text,{engine:response.engine});
  return response;
}
// A confirmed booking, as the bot leaves it (appointment + a service flow waiting for the arrival).
function confirmedBooking(w,{c,customer,mt},{day='2026-12-15',time='10:00'}={}){
  const appointment=w.core.book({customer_id:customer.id,vehicle_id:mt.id,service_id:'wash',day,time});
  w.bot.serviceFlow.booked(conversationOf(w,c),appointment);
  return appointment;
}
async function confirmAndExpectCode(w,c,day,time){
  const done=await say(w,c,'confirmar.');
  assert.match(done.text,new RegExp(`Agendamento (${CODE.source}) confirmado![^\\n]*\\n${day} às ${time}`));
  return CODE.exec(done.text)[0];
}

// ---------------------------------------------------------------- A1) a number inside a combined question (time + motorcycle)

for(const mode of ['slots','reply']){
  const via=mode==='slots'?'slot query':'AI prose';

  test(`A1a [${via}]) "quelo agendar a lavagem" → motorcycles listed NUMBERED with the times → "1" → asks the time keeping the motorcycle → code`,async t=>{
    const w=world(t,{plan:washPlan(mode)}),{c,mt}=demoCustomer(w);
    const first=await say(w,c,'quelo agendar a lavagem');
    assert.match(first.text,/Qual horário prefere e para qual moto\?|qual moto você vai trazer/);
    assert.match(first.text,/1 · Yamaha MT-03 · DEMO123\n2 · Honda CG 160 \(2022\)/,'o servidor lista as motos numeradas na mesma mensagem');
    assert.match(first.text,/17:00/);
    const calls=w.contexts.length;

    const picked=await say(w,c,'1');
    assert.doesNotMatch(picked.text,MENU_LEAK,'o 1 é a moto da pergunta, não a opção 1 do menu principal');
    assert.match(picked.text,/Yamaha MT-03[\s\S]*Qual horário prefere/,'a moto fica guardada e a Lara pergunta só o horário');
    assert.match(picked.text,/17:00/,'os horários são repetidos');
    assert.equal(w.contexts.length,calls,'a escolha numérica é resolvida pelo servidor, sem chamar a IA');
    assert.equal(stateOf(w,c).pendingSlots.vehicleId,mt.id);
    assert.equal(stateOf(w,c).pendingSlots.day,'2026-12-14');

    const confirm=await say(w,c,'17:00');
    assert.match(confirm.text,/Confira: Lavagem[\s\S]*Yamaha MT-03[\s\S]*14\/12\/2026 às 17:00/);
    const code=await confirmAndExpectCode(w,c,MONDAY,'17:00');
    assert.equal(w.store.one('SELECT vehicle_id FROM appointments WHERE code=?',code).vehicle_id,mt.id);
    assert.equal(w.store.one('SELECT COUNT(*) n FROM quotes').n,0,'nenhum orçamento não pedido');
  });

  for(const [answer,which] of [['17:00, 1','mt'],['1, 17:00','mt'],['17:00 1','mt'],['às 17h, moto 2','cg'],['opção 2, 17:00','cg'],['17:00,2','cg']]){
    test(`A1b [${via}]) "${answer}" answers time and motorcycle together, in any order, and ends with a code`,async t=>{
      const w=world(t,{plan:washPlan(mode)}),{c,mt,cg}=demoCustomer(w),bike=which==='mt'?mt:cg;
      await say(w,c,'quelo agendar a lavagem');
      const confirm=await say(w,c,answer);
      assert.doesNotMatch(confirm.text,MENU_LEAK);
      assert.match(confirm.text,new RegExp(`Confira: Lavagem[\\s\\S]*${bike.model}[\\s\\S]*14/12/2026 às 17:00`));
      assert.equal(stateOf(w,c).stage,'confirm');
      assert.equal(stateOf(w,c).vehicleId,bike.id);
      const code=await confirmAndExpectCode(w,c,MONDAY,'17:00');
      assert.equal(w.store.one('SELECT vehicle_id FROM appointments WHERE code=?',code).vehicle_id,bike.id);
    });
  }

  test(`A1c [${via}]) only the time → asks the motorcycle NUMBERED keeping the time → number → summary → code`,async t=>{
    const w=world(t,{plan:washPlan(mode)}),{c,cg}=demoCustomer(w);
    await say(w,c,'quelo agendar a lavagem');
    const asked=await say(w,c,'17:00');
    assert.match(asked.text,/Qual moto deseja atender\?[^\n]*\n1 · Yamaha MT-03 · DEMO123\n2 · Honda CG 160/);
    assert.equal(stateOf(w,c).time,'17:00');
    const picked=await say(w,c,'2');
    assert.doesNotMatch(picked.text,MENU_LEAK);
    assert.match(picked.text,/Confira: Lavagem[\s\S]*Honda CG 160[\s\S]*14\/12\/2026 às 17:00/);
    const code=await confirmAndExpectCode(w,c,MONDAY,'17:00');
    assert.equal(w.store.one('SELECT vehicle_id FROM appointments WHERE code=?',code).vehicle_id,cg.id);
  });

  test(`A1d [${via}]) a customer with ONE motorcycle is not asked which one: Lara uses it and says so; a lone number repeats the pending question`,async t=>{
    const w=world(t,{plan:washPlan(mode)}),{c,mt}=demoCustomer(w,{second:false});
    const first=await say(w,c,'quelo agendar a lavagem');
    assert.match(first.text,/Vou usar a sua Yamaha MT-03 · DEMO123/);
    assert.doesNotMatch(first.text.replace(/qual moto você vai trazer/i,''),/qual moto|para qual moto|\n1 · /i,'não pergunta qual moto nem lista uma moto só');
    const lone=await say(w,c,'1');
    assert.doesNotMatch(lone.text,MENU_LEAK,'o número solto não vira menu principal');
    assert.match(lone.text,/Qual horário prefere/,'repete a pergunta pendente');
    assert.equal(stateOf(w,c).pendingSlots.vehicleId,mt.id,'o pedido continua aberto');
    const confirm=await say(w,c,'17:00');
    assert.match(confirm.text,/Confira: Lavagem[\s\S]*Yamaha MT-03[\s\S]*14\/12\/2026 às 17:00/);
    await confirmAndExpectCode(w,c,MONDAY,'17:00');
  });

  test(`A1e [${via}]) a number outside the list repeats the question with the options and keeps the request`,async t=>{
    const w=world(t,{plan:washPlan(mode)}),{c,mt,cg}=demoCustomer(w);
    await say(w,c,'quelo agendar a lavagem');
    const lost=await say(w,c,'7');
    assert.match(lost.text,/Não encontrei a opção 7[\s\S]*1 · Yamaha MT-03 · DEMO123\n2 · Honda CG 160/);
    assert.doesNotMatch(lost.text,MENU_LEAK);
    assert.equal(stateOf(w,c).pendingSlots.day,'2026-12-14');
    const picked=await say(w,c,'2');
    assert.match(picked.text,/Honda CG 160[\s\S]*Qual horário prefere/);
    assert.equal(stateOf(w,c).pendingSlots.vehicleId,cg.id);
    assert.notEqual(stateOf(w,c).pendingSlots.vehicleId,mt.id);
  });

  test(`A1f [${via}]) a message the rules cannot read goes to the AI with the whole pending request: service, date, what was chosen and what is missing`,async t=>{
    const w=world(t,{plan:washPlan(mode)}),{c,mt}=demoCustomer(w);
    await say(w,c,'quelo agendar a lavagem');
    await say(w,c,'prefiro de tarde, na segunda moto');
    const first=w.contexts.at(-1).pendingBooking;
    assert.equal(first.serviceId,'wash');
    assert.equal(first.day,'2026-12-14');
    assert.deepEqual(first.missing,['vehicle','time']);
    assert.deepEqual(first.options.map(o=>o.number),[1,2]);
    assert.match(first.options[0].label,/Yamaha MT-03/);
    await say(w,c,'1');
    await say(w,c,'prefiro de tarde, mas não sei qual');
    const second=w.contexts.at(-1).pendingBooking;
    assert.equal(second.chosen.vehicleId,mt.id);
    assert.deepEqual(second.missing,['time']);
  });

  test(`A1g [${via}]) the pending request expires: after 31 minutes a number is the main menu again`,async t=>{
    const w=world(t,{plan:washPlan(mode)}),{c}=demoCustomer(w);
    await say(w,c,'quelo agendar a lavagem');
    advance(t,31*MINUTE);
    const menu=await say(w,c,'1');
    assert.match(menu.text,/Qual manutenção ou revisão deseja\?/);
  });
}

test('A1h) the combined question written by the AI WITHOUT a date still anchors the motorcycle list: the number is the motorcycle and the AI continues',async t=>{
  const w=world(t,{plan:washPlan('reply-no-day')}),{c,mt}=demoCustomer(w);
  const first=await say(w,c,'quelo agendar a lavagem');
  assert.match(first.text,/1 · Yamaha MT-03 · DEMO123\n2 · Honda CG 160 \(2022\)/);
  const picked=await say(w,c,'1');
  assert.doesNotMatch(picked.text,MENU_LEAK);
  assert.match(picked.text,/Para qual data/);
  assert.equal(stateOf(w,c).vehicleId,mt.id);
});

test('A1i) a number during the time step repeats the pending question instead of leaving the flow',async t=>{
  const w=world(t),{c,mt}=demoCustomer(w);
  setState(w,c,{purpose:'booking',serviceId:'wash',vehicleId:mt.id,day:'2026-12-14',stage:'time'});
  const response=await say(w,c,'1');
  assert.doesNotMatch(response.text,MENU_LEAK);
  assert.equal(stateOf(w,c).stage,'time');
  assert.match(response.text,/horário|HH:MM/i);
});

test('A1j) the rule-based wash request (no AI) keeps its numbered motorcycle question and the number still answers it',async t=>{
  const w=world(t),{c,mt}=demoCustomer(w);
  const list=await say(w,c,'quelo agendar a lavagem');
  assert.match(list.text,/Qual moto deseja atender\?[^\n]*\n1 · Yamaha MT-03/);
  const picked=await say(w,c,'1');
  assert.match(picked.text,/Para qual data/);
  assert.equal(stateOf(w,c).vehicleId,mt.id);
});

test('A1k) a sentence that only contains a number is not swallowed by the pending question: it goes to the AI with the pending request',async t=>{
  const w=world(t,{plan:washPlan('slots')}),{c}=demoCustomer(w);
  await say(w,c,'quelo agendar a lavagem');
  const calls=w.contexts.length,before=stateOf(w,c).pendingSlots;
  await say(w,c,'quero 2 lavagens para quarta');
  assert.equal(w.contexts.length,calls+1,'a frase foi para a IA');
  assert.equal(w.contexts.at(-1).pendingBooking.day,'2026-12-14');
  assert.deepEqual(stateOf(w,c).pendingSlots,before);
});

// ---------------------------------------------------------------- A3) MENU in the middle of a flow keeps it; RETOMAR resumes the exact step

test('A3a) transcript: Wednesday wash in progress (times offered) → MENU offers RETOMAR/CANCELAR → RETOMAR repeats the times, not the status of the confirmed booking → ends with a code; STATUS is separate',async t=>{
  const w=world(t,{plan:washPlan('slots')}),{c,customer,mt}=demoCustomer(w);
  confirmedBooking(w,{c,customer,mt},{day:'2026-12-14',time:'17:00'});
  const request=await say(w,c,'quero agendar a lavagem para quarta');
  assert.match(request.text,/Horários disponíveis para Lavagem em 16\/12\/2026/);
  const before=stateOf(w,c).pendingSlots;
  assert.equal(before.day,'2026-12-16');

  const menu=await say(w,c,'MENU');
  assert.match(menu.text,/1 · 🔧 Manutenção ou revisão/);
  assert.match(menu.text,/Envie RETOMAR para continuar ou CANCELAR para encerrar/,'o menu oferece RETOMAR ou CANCELAR');
  assert.deepEqual(stateOf(w,c).pendingSlots,before,'o fluxo em andamento foi preservado');

  const resumed=await say(w,c,'RETOMAR');
  assert.doesNotMatch(resumed.text,STATUS_LEAK,'RETOMAR não responde com o status do agendamento já confirmado');
  assert.match(resumed.text,/Horários disponíveis em 16\/12\/2026 para Lavagem/);
  assert.match(resumed.text,/1 · Yamaha MT-03 · DEMO123\n2 · Honda CG 160/);
  assert.equal(stateOf(w,c).menuOpen,undefined);

  const picked=await say(w,c,'17:00, 1');
  assert.match(picked.text,/Confira: Lavagem[\s\S]*Yamaha MT-03[\s\S]*16\/12\/2026 às 17:00/);
  await confirmAndExpectCode(w,c,WEDNESDAY,'17:00');

  const status=await say(w,c,'STATUS');
  assert.match(status.text,/Lavagem: Agendado · aguardando chegada · 14\/12\/2026 às 17:00/);
  assert.match(status.text,/Lavagem: Agendado · aguardando chegada · 16\/12\/2026 às 17:00/);
});

test('A3b) STATUS is its own command: it answers during an open flow without disturbing it',async t=>{
  const w=world(t,{plan:washPlan('slots')}),{c,customer,mt}=demoCustomer(w);
  confirmedBooking(w,{c,customer,mt},{day:'2026-12-14',time:'17:00'});
  await say(w,c,'quero agendar a lavagem para quarta');
  const before=stateOf(w,c);
  const status=await say(w,c,'STATUS');
  assert.match(status.text,/Lavagem: Agendado · aguardando chegada · 14\/12\/2026 às 17:00/);
  assert.deepEqual(stateOf(w,c),before);
});

// Every step a customer can be in when MENU arrives. `done` steps are finished with CONFIRMAR to prove the request still ends in a code.
const AT_17={serviceId:'wash',day:'2026-12-14',time:'17:00'};
const STEPS=[
  ['day',({mt})=>({stage:'day',purpose:'booking',serviceId:'wash',vehicleId:mt.id}),/Para qual data\?/],
  ['time',({mt})=>({stage:'time',purpose:'booking',serviceId:'wash',vehicleId:mt.id,day:'2026-12-14'}),/Horários disponíveis em 14\/12\/2026 para Lavagem/],
  ['vehicle',({mt,cg})=>({stage:'vehicle',purpose:'booking',serviceId:'wash',vehicles:[mt.id,cg.id]}),/Qual moto deseja atender\?[^\n]*\n1 · Yamaha MT-03 · DEMO123\n2 · Honda CG 160/],
  ['service',()=>({stage:'service',purpose:'booking'}),/Qual serviço deseja agendar\?[^\n]*\n1 · /],
  ['pendingSlots',({mt,cg})=>({pendingSlots:{serviceId:'wash',day:'2026-12-14',vehicles:[mt.id,cg.id],expiresAt:T0+25*MINUTE}}),/Horários disponíveis em 14\/12\/2026 para Lavagem[\s\S]*1 · Yamaha MT-03 · DEMO123\n2 · Honda CG 160/],
  ['pendingChoice',({mt,cg})=>({pendingChoice:{id:'q-1',expiresAt:T0+9*MINUTE,kind:'vehicle',origin:'quero agendar a lavagem',text:'Qual moto você quer usar?\n1 · Yamaha MT-03 · DEMO123\n2 · Honda CG 160 (2022)\n\nResponda com o número da moto.',options:[{number:1,label:'Yamaha MT-03 · DEMO123',vehicleId:mt.id},{number:2,label:'Honda CG 160 (2022)',vehicleId:cg.id}]}}),/Qual moto você quer usar\?[^\n]*\n1 · Yamaha MT-03 · DEMO123\n2 · Honda CG 160/],
  ['aiConfirm',({mt})=>({stage:'aiConfirm',proposal:{action:'book',vehicleId:mt.id,...AT_17},expiresAt:T0+9*MINUTE}),/Agendar: Lavagem[^\n]*\nMoto: Yamaha MT-03\n14\/12\/2026 às 17:00[\s\S]*CONFIRMAR/,true],
  ['confirm',({mt})=>({stage:'confirm',purpose:'booking',vehicleId:mt.id,...AT_17}),/Confira: Lavagem[^\n]*\nMoto: Yamaha MT-03 · DEMO123\nData: 14\/12\/2026 às 17:00/,true],
  ['newVehicle',()=>({stage:'newVehicle',purpose:'booking',serviceId:'wash'}),/Informe a marca, o modelo e o ano da moto/]
];
for(const [name,build,expected,done] of STEPS){
  test(`A3c) step ${name}: MENU keeps it and offers RETOMAR/CANCELAR; RETOMAR repeats exactly that step (never the status of a confirmed booking)${done?' and the booking ends with a code':''}`,async t=>{
    const w=world(t),customerData=demoCustomer(w),{c,mt,cg}=customerData;
    confirmedBooking(w,customerData,{day:'2026-12-15',time:'10:00'});
    const initial=build({mt,cg});
    setState(w,c,initial);

    const menu=await say(w,c,'MENU');
    assert.match(menu.text,/1 · 🔧 Manutenção ou revisão/);
    assert.match(menu.text,/Envie RETOMAR para continuar ou CANCELAR para encerrar/);
    const kept=stateOf(w,c);delete kept.menuOpen;
    assert.deepEqual(kept,initial,'o fluxo em andamento não foi apagado pelo MENU');

    const resumed=await say(w,c,'RETOMAR');
    assert.match(resumed.text,expected);
    assert.doesNotMatch(resumed.text,STATUS_LEAK);
    assert.doesNotMatch(resumed.text,/nada para retomar/i);
    assert.deepEqual(stateOf(w,c),initial,'a etapa exata continua aberta');
    if(done)await confirmAndExpectCode(w,c,MONDAY,'17:00');
  });
}

test('A3d) registration: MENU keeps the registration step, RETOMAR repeats it and the registration continues',async t=>{
  const w=world(t),customer=w.core.createCustomer({name:'5511900000001',phone:'5511900000001',is_demo:false});
  const c=w.bot.conversation(customer.id,'whatsapp','5511900000001@c.us');
  w.bot.message(c.id,'out','Olá! Envie MENU para ver as opções principais.',{engine:'fluxo'});
  const offer=await say(w,c,'quero agendar a lavagem');
  assert.match(offer.text,/pré-cadastro/);
  const initial=stateOf(w,c);
  assert.equal(initial.stage,'registrationConsent');

  const menu=await say(w,c,'MENU');
  assert.match(menu.text,/Envie RETOMAR para continuar ou CANCELAR para encerrar/);
  const resumed=await say(w,c,'RETOMAR');
  assert.match(resumed.text,/Responda SIM para autorizar o pré-cadastro/);
  assert.equal(stateOf(w,c).stage,'registrationConsent');
  const next=await say(w,c,'SIM');
  assert.match(next.text,/Como você gostaria de ser chamado/);
});

test('A3e) with a pending request a main-menu number asks to RETOMAR instead of starting another flow; CANCELAR ends it',async t=>{
  const w=world(t,{plan:washPlan('slots')}),{c}=demoCustomer(w);
  await say(w,c,'quelo agendar a lavagem');
  const before=stateOf(w,c).pendingSlots;
  await say(w,c,'MENU');
  const digit=await say(w,c,'5');
  assert.match(digit.text,/continua pendente[\s\S]*RETOMAR[\s\S]*CANCELAR/);
  assert.doesNotMatch(digit.text,/Qual moto deseja atender/);
  assert.deepEqual(stateOf(w,c).pendingSlots,before);
  const cancelled=await say(w,c,'CANCELAR');
  assert.match(cancelled.text,/encerrada/);
  assert.deepEqual(stateOf(w,c),{});
});

test('A3f) without an open flow RETOMAR says there is nothing to resume and shows the menu; the status of a confirmed booking is only for STATUS',async t=>{
  const w=world(t),customerData=demoCustomer(w),{c}=customerData;
  confirmedBooking(w,customerData,{day:'2026-12-14',time:'17:00'});
  const resumed=await say(w,c,'RETOMAR');
  assert.match(resumed.text,/não há nada para retomar/i);
  assert.match(resumed.text,/1 · 🔧 Manutenção ou revisão/);
  assert.doesNotMatch(resumed.text,STATUS_LEAK);
  const status=await say(w,c,'STATUS');
  assert.match(status.text,/Lavagem: Agendado · aguardando chegada · 14\/12\/2026 às 17:00/);
});

test('A3g) a pending stock review is an open flow: RETOMAR repeats ITS status, not the one of a confirmed booking',async t=>{
  const w=world(t),customerData=demoCustomer(w),{c,cg}=customerData;
  confirmedBooking(w,customerData,{day:'2026-12-14',time:'17:00'});
  const blocked=w.bot.serviceFlow.gate(conversationOf(w,c),{serviceId:'oil',vehicleId:cg.id});
  assert.match(blocked.text,/equipe vai conferir/);
  w.bot.message(c.id,'out',blocked.text,{engine:blocked.engine});
  const menu=await say(w,c,'MENU');
  assert.match(menu.text,/continua pendente de conferência[\s\S]*CANCELAR/);
  const resumed=await say(w,c,'RETOMAR');
  assert.match(resumed.text,/Troca de óleo: Aguardando conferência da equipe/);
  assert.doesNotMatch(resumed.text,STATUS_LEAK);
  assert.doesNotMatch(resumed.text,/nada para retomar/i);
});

