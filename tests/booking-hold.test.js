import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {assistantInstructions} from '../server/assistant.js';
import {createApp} from '../server/app.js';
import {createAuth} from '../server/auth.js';
import {HOLD_AUDIT_CODES,MAX_PENDING_REQUESTS} from '../server/booking-hold.js';
import {createBot} from '../server/bot.js';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createGrowth} from '../server/growth.js';
import {createMemory} from '../server/memory.js';
import {createPlatform} from '../server/platform.js';
import {createPrivacy} from '../server/privacy.js';

// Booking with a provisional HOLD (approved design A2 = H2 + Q-min), end to end through bot.respond:
//   stock-check services ask motorcycle -> date -> time -> CONFIRMAR, and only then create the HOLD and the stock-check request (PD-XXXXXXXX);
//   the HOLD is virtual (it lives in service_flows, never in appointments, never in Google Calendar) and takes capacity from core.slots/core.book;
//   when the team releases the check Lara confirms by herself (AG- code) and tells the customer on her own; an expired hold frees the slot and warns the customer;
//   up to MAX_PENDING_REQUESTS (2) pending requests per customer, each with its own code.
// Real SQLite per test, isolated tenant, fake AI, controlled clock (Date is mocked) and no network. The helpers mirror tests/booking-flow-part-a.test.js.

const T0=Date.parse('2026-12-12T16:57:57.000Z'); // Saturday 12/12/2026, 13:57:57 in America/Sao_Paulo
const MINUTE=60000,HOUR=60*MINUTE;
const DAY='2026-12-14',MONDAY='14/12/2026',TUESDAY='15/12/2026';
const PD=/PD-[A-Z0-9]{8}/,AG=/AG-[A-Z0-9]{8}/;
const wa={status:()=>({status:'ready'})};
const advance=(t,ms)=>t.mock.timers.setTime(Date.now()+ms);
const clocked=new WeakSet();

function world(t,{plan=null,settings={}}={}){
  if(clocked.has(t))t.mock.timers.setTime(T0);else{t.mock.timers.enable({apis:['Date'],now:T0});clocked.add(t);}
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-hold-'));
  const store=createStore(directory),core=createCore(store),growth=createGrowth(store,core);
  store.saveSettings({name:'Oficina Teste',phone:'',autoReply:true,replyScope:'all',...settings});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'}),memory=createMemory(store,privacy);
  const w={store,core,growth,privacy,memory,directory};
  w.ai={plan:async(conversation,text)=>plan?plan(w,conversation,text):null,reply:async()=>null};
  w.bot=createBot(store,core,w.ai,growth,()=>true,privacy,memory);
  t.after(()=>{try{store.db.close();}catch{}fs.rmSync(directory,{recursive:true,force:true});});
  return w;
}
// The simulator customer (demo) with two motorcycles: 1 = Yamaha MT-03, 2 = Honda CG 160.
function demoCustomer(w,{name='Cliente Demo',phone='5511900000000',plate='DEMO123'}={}){
  const customer=w.core.createCustomer({name,phone,is_demo:true});
  const c=w.bot.conversation(customer.id,'demo');
  w.bot.message(c.id,'out','Olá! Envie MENU para ver as opções principais.',{engine:'fluxo'});
  const mt=w.core.createVehicle({customer_id:customer.id,model:'Yamaha MT-03',year:'2024',plate});
  const cg=w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  return {customer,c,mt,cg};
}
const conversationOf=(w,c)=>w.core.required('conversations',c.id);
const stateOf=(w,c)=>JSON.parse(conversationOf(w,c).state_json);
async function say(w,c,text){
  w.bot.message(c.id,'in',text);
  const response=await w.bot.respond(c.id,text);
  if(response?.text)w.bot.message(c.id,'out',response.text,{engine:response.engine});
  return response;
}
const tick=w=>w.bot.serviceFlow.tick(wa,w.bot);
const flowsOf=(w,status)=>w.store.all(status?'SELECT * FROM service_flows WHERE status=? ORDER BY rowid':'SELECT * FROM service_flows ORDER BY rowid',...(status?[status]:[]));
const flowByCode=(w,code)=>w.store.one('SELECT * FROM service_flows WHERE code=?',code);
const outs=(w,c)=>w.store.all("SELECT body FROM messages WHERE conversation_id=? AND direction='out' ORDER BY rowid",c.id).map(m=>m.body);
const ins=(w,c)=>w.store.all("SELECT body FROM messages WHERE conversation_id=? AND direction='in' ORDER BY rowid",c.id).length;
const slotTimes=(w,serviceId,day,options={})=>w.core.slots(serviceId,day,{demo:true,...options}).map(s=>s.time);
const hoursAt=minutes=>new Date(Date.now()+minutes*MINUTE).toLocaleTimeString('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});

// Menu path up to the question the wizard asks after the service: "agendar" → the number of the service in the list → motorcycle question.
async function chooseService(w,c,name){
  const list=await say(w,c,'agendar');
  const number=new RegExp(`(\\d+) · ${name}`).exec(list.text)?.[1];
  assert.ok(number,`o serviço ${name} está na lista`);
  const asked=await say(w,c,number);
  assert.match(asked.text,/Qual moto deseja atender\?/);
  return asked;
}
// service → motorcycle number → date → time; the summary the customer must CONFIRM.
async function toSummary(w,c,{service='Troca de óleo',vehicleNumber=2,day=MONDAY,time='10:00'}={}){
  await chooseService(w,c,service);
  const date=await say(w,c,String(vehicleNumber));
  assert.match(date.text,/Para qual data/,'depois da moto a Lara pergunta a data (a conferência só vem depois do CONFIRMAR)');
  const slots=await say(w,c,day);
  assert.match(slots.text,new RegExp(`Horários disponíveis em ${day}`));
  assert.match(slots.text,new RegExp(time),'o horário pedido está livre');
  const summary=await say(w,c,`as ${time}`);
  assert.match(summary.text,new RegExp(`${day} às ${time}`));
  return summary;
}
// …and CONFIRMAR: the hold and the request exist after this.
async function toHold(w,c,options={}){
  await toSummary(w,c,options);
  const held=await say(w,c,'confirmar.');
  const code=PD.exec(held.text)?.[0];
  assert.ok(code,'o pedido de conferência tem código próprio: '+held.text);
  return {held,code,flow:flowByCode(w,code)};
}
// Another customer fills one of the two places of the mechanics at that time, so the hold is the one that takes the LAST place.
function takeFirstPlace(w,{day=DAY,time='10:00',service='oil'}={}){
  const other=w.core.createCustomer({name:'Outro Cliente Demo',phone:'5511900000099',is_demo:true});
  const bike=w.core.createVehicle({customer_id:other.id,model:'Honda Biz 125',year:'2020'});
  return w.core.book({customer_id:other.id,vehicle_id:bike.id,service_id:service,day,time});
}
const release=(w,flow,notes='Peças conferidas e disponíveis.',result='available')=>w.bot.serviceFlow.review(flow.id,{result,notes},'attendant');

// ---------------------------------------------------------------- 1) the approved order: moto → data → horário → CONFIRMAR → hold → release → automatic confirmation

test('H1) oil: motorcycle → date → time → CONFIRMAR creates the hold and the request; the release confirms by itself and tells the customer without any new message from them',async t=>{
  const w=world(t),{c,cg,customer}=demoCustomer(w);
  takeFirstPlace(w);
  const summary=await toSummary(w,c);
  assert.match(summary.text,/Confira: Troca de óleo[\s\S]*Honda CG 160[\s\S]*14\/12\/2026 às 10:00/);
  assert.match(summary.text,/conferência de estoque[\s\S]*2 horas[\s\S]*confirmo[\s\S]*sozinha/i,'o resumo já avisa o que acontece depois do CONFIRMAR');
  assert.equal(flowsOf(w).length,0,'nada é criado antes do CONFIRMAR');
  assert.ok(slotTimes(w,'oil',DAY).includes('10:00'),'sem CONFIRMAR o horário continua livre');

  const held=await say(w,c,'confirmar.');
  const code=PD.exec(held.text)[0];
  assert.match(held.text,/A equipe vai conferir pessoalmente o estoque e a compatibilidade para Troca de óleo na sua moto/);
  assert.match(held.text,new RegExp(`Reservei 14/12 às 10:00 para você até ${hoursAt(120)}\\.`));
  assert.match(held.text,/Se a conferência não terminar até lá, aviso você, libero o horário e ofereço remarcar, cancelar ou chamar a equipe\./);
  const flow=flowByCode(w,code);
  assert.equal(flow.status,'stock_pending');
  assert.equal(flow.customer_id,customer.id);
  assert.equal(flow.vehicle_id,cg.id);
  assert.deepEqual([flow.hold_day,flow.hold_start,flow.hold_end,flow.hold_state],[DAY,600,660,'active']);
  assert.equal(flow.hold_until,new Date(T0+2*HOUR).toISOString(),'o prazo do hold é o padrão de 120 minutos');
  assert.equal(flow.requested_day,DAY);assert.equal(flow.requested_time,'10:00');
  assert.deepEqual(stateOf(w,c),{});

  // the hold takes the last place of the capacity, but it is NOT an appointment
  assert.equal(slotTimes(w,'oil',DAY).includes('10:00'),false,'o horário some das opções');
  assert.equal(w.store.one("SELECT COUNT(*) n FROM appointments WHERE customer_id=?",customer.id).n,0,'o hold nunca vira agendamento');
  const holds=w.core.holds();
  assert.equal(holds.length,1);
  assert.deepEqual({code:holds[0].code,day:holds[0].day,start:holds[0].start,end:holds[0].end,service:holds[0].service,customer_name:holds[0].customer_name,vehicle:holds[0].vehicle,until:holds[0].until,status:holds[0].status},
    {code,day:DAY,start:600,end:660,service:'Troca de óleo',customer_name:'Cliente Demo',vehicle:'Honda CG 160',until:flow.hold_until,status:'provisional'});

  // the team releases: Lara confirms by herself with the AG- code
  const inbound=ins(w,c),spoken=outs(w,c).length;
  const released=release(w,flow);
  assert.match(released.reply,/Agendamento AG-[A-Z0-9]{8} confirmado!/);
  const appointment=w.store.one("SELECT * FROM appointments WHERE customer_id=? AND status='confirmed'",customer.id);
  assert.ok(appointment,'o agendamento confirmado foi criado');
  assert.match(appointment.code,AG);
  assert.deepEqual([appointment.day,appointment.start,appointment.end,appointment.vehicle_id,appointment.service_id],[DAY,600,660,cg.id,'oil']);
  const after=w.store.one('SELECT * FROM service_flows WHERE id=?',flow.id);
  assert.equal(after.status,'awaiting_arrival');
  assert.equal(after.appointment_id,appointment.id);
  assert.equal(after.hold_state,'converted');
  assert.equal(w.core.holds().length,0,'o hold some da lista: virou agendamento');
  assert.equal(slotTimes(w,'oil',DAY).includes('10:00'),false,'a vaga continua ocupada, agora pelo agendamento');
  assert.equal(outs(w,c).length,spoken,'o aviso ainda está na fila');

  await tick(w);
  await tick(w);
  const news=outs(w,c).slice(spoken);
  assert.equal(news.length,1,'um único aviso, sem repetir');
  assert.match(news[0],new RegExp(`Agendamento ${appointment.code} confirmado!`));
  assert.match(news[0],/14\/12\/2026 às 10:00/);
  assert.match(news[0],new RegExp(`Para cancelar, envie CANCELAR ${appointment.code}`));
  assert.equal(ins(w,c),inbound,'sem nenhuma nova mensagem do cliente (não há segundo CONFIRMAR)');
  assert.deepEqual(stateOf(w,c),{});
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_hold_confirmed' AND entity=?",flow.id).length,1,'a confirmação automática fica na auditoria');

  // and the customer can cancel with that code
  const cancelled=await say(w,c,`CANCELAR ${appointment.code}`);
  assert.match(cancelled.text,/cancelado/i);
  assert.equal(w.store.one('SELECT status FROM appointments WHERE id=?',appointment.id).status,'cancelled');
});

test('H2) the hold is virtual: it takes capacity in slots and book, never enters appointments, and frees itself by time without any job',async t=>{
  const w=world(t),{c,cg}=demoCustomer(w);
  takeFirstPlace(w);
  const {code}=await toHold(w,c);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,1,'só o agendamento do outro cliente');
  const third=w.core.createCustomer({name:'Terceiro Demo',phone:'5511900000088',is_demo:true}),bike=w.core.createVehicle({customer_id:third.id,model:'Honda Fan 160',year:'2021'});
  const attempt=()=>w.core.book({customer_id:third.id,vehicle_id:bike.id,service_id:'oil',day:DAY,time:'10:00'});
  assert.throws(attempt,new RegExp(`Horário reservado provisoriamente para o pedido ${code} até ${hoursAt(120)}`),'o painel/rota respeita o hold');
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,1);
  assert.equal(slotTimes(w,'oil',DAY).includes('09:30'),false,'09:30 (1h) invade o horário do hold que já está com a capacidade cheia às 10:00');
  assert.ok(slotTimes(w,'oil',DAY).includes('11:00'),'depois do hold o horário volta a ser livre');
  // the same motorcycle cannot be in two services at once: its own hold blocks overlapping times
  assert.equal(slotTimes(w,'tires',DAY,{vehicleId:cg.id}).includes('10:30'),false,'a mesma moto não cabe em dois serviços ao mesmo tempo');
  assert.ok(slotTimes(w,'tires',DAY,{vehicleId:cg.id}).includes('11:00'));
  // a demo hold never takes the capacity of real customers
  assert.ok(w.core.slots('oil',DAY,{demo:false}).some(s=>s.time==='10:00'),'demonstração e operação real não se misturam');
  // another day is untouched
  assert.ok(slotTimes(w,'oil','2026-12-15').includes('10:00'));

  // no job: the clock alone frees it
  advance(t,2*HOUR+MINUTE);
  assert.ok(slotTimes(w,'oil',DAY).includes('10:00'),'passado o prazo a vaga volta sozinha');
  assert.equal(w.core.holds().length,0);
  assert.doesNotThrow(attempt,'e o painel já pode agendar');
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,2);
  assert.equal(flowByCode(w,code).status,'stock_pending','o pedido continua aguardando a equipe (só o horário foi liberado)');
});

// ---------------------------------------------------------------- 2) the hold expires / the check is refused

test('H3) expired hold: the slot is freed, Lara warns the customer once with REMARCAR / CANCELAR / ATENDENTE, the team gets an audit record, and REMARCAR keeps the same request',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  takeFirstPlace(w);
  const {code,flow}=await toHold(w,c);
  const spoken=outs(w,c).length;

  advance(t,2*HOUR-MINUTE);
  await tick(w);
  assert.equal(flowByCode(w,code).hold_state,'active','antes do prazo nada acontece');
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_hold_expired'").length,0);

  advance(t,2*MINUTE);
  await tick(w);
  await tick(w);
  const row=flowByCode(w,code);
  assert.equal(row.status,'stock_pending','segue aguardando a conferência: o atendente ainda pode liberar');
  assert.equal(row.hold_state,'expired');
  assert.ok(slotTimes(w,'oil',DAY).includes('10:00'),'o horário foi liberado');
  assert.equal(w.core.holds().length,0);
  const audit=w.store.all("SELECT * FROM audit WHERE action='service_hold_expired'");
  assert.equal(audit.length,1,'um registro para a equipe, sem repetir');
  assert.equal(audit[0].entity,flow.id);
  const notices=outs(w,c).slice(spoken).filter(body=>/REMARCAR/.test(body));
  assert.equal(notices.length,1,'o cliente é avisado uma única vez');
  assert.match(notices[0],/10:00/);
  assert.match(notices[0],/liber/i);
  assert.match(notices[0],new RegExp(`CANCELAR ${code}`));
  assert.match(notices[0],/ATENDENTE/);

  // REMARCAR: same request, new hold
  const asked=await say(w,c,'REMARCAR');
  assert.match(asked.text,/Para qual data/);
  assert.equal(stateOf(w,c).flowId,flow.id);
  await say(w,c,TUESDAY);
  const summary=await say(w,c,'as 11:00');
  assert.match(summary.text,/15\/12\/2026 às 11:00/);
  const again=await say(w,c,'confirmar');
  assert.match(again.text,new RegExp(`Reservei 15/12 às 11:00 para você até ${hoursAt(120)}`));
  assert.match(again.text,new RegExp(code),'o pedido é o mesmo, com o mesmo código');
  assert.equal(flowsOf(w).length,1,'REMARCAR não abre um segundo pedido');
  const renewed=flowByCode(w,code);
  assert.deepEqual([renewed.hold_day,renewed.hold_start,renewed.hold_state],['2026-12-15',660,'active']);
  assert.equal(renewed.hold_until,new Date(Date.now()+2*HOUR).toISOString());
  assert.equal(w.core.holds().length,1);

  // a second expiry warns again (the new hold is another cycle)
  advance(t,2*HOUR+MINUTE);
  await tick(w);
  assert.equal(outs(w,c).filter(body=>/REMARCAR/.test(body)&&/11:00/.test(body)).length,1,'o segundo vencimento também é avisado');
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_hold_expired'").length,2);
});

test('H3b) the expiry is noticed on the next interaction even without a tick, and the tick does not repeat it',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const {code}=await toHold(w,c);
  advance(t,2*HOUR+5*MINUTE);
  const late=await say(w,c,'já liberou?');
  assert.match(late.text,/REMARCAR/);
  assert.match(late.text,new RegExp(`CANCELAR ${code}`));
  assert.match(late.text,/ATENDENTE/);
  assert.equal(flowByCode(w,code).hold_state,'expired');
  await tick(w);
  assert.equal(outs(w,c).filter(body=>/Peço desculpas/.test(body)).length,1,'avisado uma única vez');
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_hold_expired'").length,1);
  const next=await say(w,c,'já liberou?');
  assert.doesNotMatch(next.text,/Peço desculpas/);
  assert.match(next.text,/sem horário reservado|horário.*liberado/i,'a resposta curta diz que o horário já foi liberado');
});

test('H3c) after the notice: ATENDENTE calls the team, CANCELAR PD-… ends the request, AGUARDAR keeps it without a slot',async t=>{
  for(const answer of ['ATENDENTE','CANCELAR','AGUARDAR']){
    const w=world(t),{c}=demoCustomer(w);
    const {code,flow}=await toHold(w,c);
    advance(t,2*HOUR+MINUTE);
    await tick(w);
    advance(t,MINUTE);
    const reply=await say(w,c,answer==='CANCELAR'?`CANCELAR ${code}`:answer);
    if(answer==='ATENDENTE'){assert.equal(conversationOf(w,c).human,1);assert.match(reply.text,/encaminhar você para a equipe/);}
    if(answer==='CANCELAR'){assert.equal(flowByCode(w,code).status,'closed');assert.match(reply.text,/cancelad|encerrad/i);}
    if(answer==='AGUARDAR'){
      assert.match(reply.text,/Combinado! Sigo aguardando/);
      assert.equal(flowByCode(w,code).status,'stock_pending');
      assert.ok(Date.parse(flowByCode(w,code).wait_reply_at)>Date.parse(flow.created_at));
    }
    assert.equal(w.core.holds().length,0,answer);
  }
});

test('H4) check refused (stock unavailable): the slot is freed at once, Lara tells the customer with the same three options and the team gets the record',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  takeFirstPlace(w);
  const {code,flow}=await toHold(w,c);
  assert.equal(slotTimes(w,'oil',DAY).includes('10:00'),false);
  const review=release(w,flow,'Não há óleo compatível no estoque.','unavailable');
  assert.match(review.reply,/Infelizmente não temos o produto desejado/);
  assert.match(review.reply,/10:00/);
  assert.match(review.reply,/REMARCAR/);
  assert.match(review.reply,new RegExp(`CANCELAR ${code}`));
  assert.match(review.reply,/ATENDENTE/);
  const row=flowByCode(w,code);
  assert.equal(row.status,'stock_unavailable');
  assert.equal(row.hold_state,'released');
  assert.ok(slotTimes(w,'oil',DAY).includes('10:00'),'a vaga foi liberada na hora');
  assert.equal(w.core.holds().length,0);
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_hold_released' AND entity=?",flow.id).length,1);
  assert.equal(conversationOf(w,c).human,0,'a Lara continua respondendo para o cliente escolher uma das opções');
  const spoken=outs(w,c).length;
  await tick(w);
  assert.match(outs(w,c)[spoken],/Infelizmente não temos o produto desejado/,'o aviso chega ao cliente pelo tick');

  const again=await say(w,c,'REMARCAR');
  assert.match(again.text,/Para qual data/);
  assert.equal(flowByCode(w,code).status,'closed','o pedido recusado é encerrado; um novo pedido nasce no próximo CONFIRMAR');
  await say(w,c,TUESDAY);
  await say(w,c,'as 09:00');
  const next=await say(w,c,'confirmar');
  const newCode=PD.exec(next.text)[0];
  assert.notEqual(newCode,code);
  assert.equal(flowByCode(w,newCode).status,'stock_pending');
});

test('H4b) CANCELAR PD-… after a refused check closes it; the menu keeps explaining the situation',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const {code,flow}=await toHold(w,c);
  release(w,flow,'Sem peça compatível.','unavailable');
  const menu=await say(w,c,'MENU');
  assert.match(menu.text,/não temos o produto desejado/);
  const out=await say(w,c,`cancelar ${code.toLowerCase()}`);
  assert.match(out.text,/cancelad|encerrad/i);
  assert.equal(flowByCode(w,code).status,'closed');
});

// ---------------------------------------------------------------- 3) Q-min: two pending requests per customer, each with its own code

test('H4c) the team closing a pending request frees its hold and leaves a record',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  takeFirstPlace(w);
  const {code,flow}=await toHold(w,c);
  assert.equal(slotTimes(w,'oil',DAY).includes('10:00'),false);
  w.bot.serviceFlow.change(flow.id,{action:'close'},'attendant');
  const row=flowByCode(w,code);
  assert.deepEqual([row.status,row.hold_state],['closed','released']);
  assert.ok(slotTimes(w,'oil',DAY).includes('10:00'));
  assert.equal(w.core.holds().length,0);
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_hold_released' AND entity=?",flow.id).length,1);
});

test('H5) an oil request waiting and a wash confirmed in the same conversation: the wash books straight and nothing blocks anything',async t=>{
  const w=world(t),{c,customer}=demoCustomer(w);
  const {code}=await toHold(w,c,{vehicleNumber:2,time:'10:00'});
  // the wash needs no check: the whole wizard still runs while the oil request waits
  await chooseService(w,c,'Lavagem');
  await say(w,c,'1');
  await say(w,c,MONDAY);
  await say(w,c,'as 14:00');
  const done=await say(w,c,'confirmar.');
  assert.match(done.text,/Agendamento AG-[A-Z0-9]{8} confirmado!/);
  assert.equal(w.store.all("SELECT * FROM appointments WHERE customer_id=? AND status='confirmed'",customer.id).length,1);
  assert.equal(flowByCode(w,code).status,'stock_pending','o pedido de óleo continua aguardando');
  assert.equal(flowByCode(w,code).hold_state,'active');
  const status=await say(w,c,'STATUS');
  assert.match(status.text,/Troca de óleo: Aguardando conferência da equipe/);
  assert.match(status.text,new RegExp(code));
  assert.match(status.text,/Lavagem: Agendado · aguardando chegada/);
});

test('H6) two pending requests at once (oil + tires), each with its own PD code; the third is blocked with the codes and the options',async t=>{
  const w=world(t),{c,mt}=demoCustomer(w);
  const oil=await toHold(w,c,{service:'Troca de óleo',vehicleNumber:2,time:'10:00'});
  const tires=await toHold(w,c,{service:'Troca de pneus',vehicleNumber:2,time:'11:00'});
  assert.notEqual(oil.code,tires.code);
  assert.equal(flowsOf(w,'stock_pending').length,2);
  assert.equal(MAX_PENDING_REQUESTS,2);
  assert.deepEqual(w.core.holds().map(h=>h.code).sort(),[oil.code,tires.code].sort());

  // a third request: explained at once, with both codes, nothing created, nothing silently closed
  await chooseService(w,c,'Revisão');
  const blocked=await say(w,c,'1');
  assert.match(blocked.text,new RegExp(oil.code));
  assert.match(blocked.text,new RegExp(tires.code));
  assert.match(blocked.text,/AGUARDAR[\s\S]*CANCELAR PD-[A-Z0-9]{8}[\s\S]*ATENDENTE/);
  assert.equal(flowsOf(w).length,2);
  assert.equal(flowsOf(w,'stock_pending').length,2,'os dois pedidos seguem pendentes');
  assert.deepEqual(stateOf(w,c),{},'o passo não fica preso');

  // a wash (no check) is still fine with two pending
  await say(w,c,'5');
  const wash=await say(w,c,'1');
  assert.match(wash.text,/Para qual data/);
  assert.equal(stateOf(w,c).vehicleId,mt.id);
  await say(w,c,'cancela, deixa pra lá');

  // the answer AGUARDAR mentions both
  const wait=await say(w,c,'AGUARDAR');
  assert.match(wait.text,/Combinado/);
  assert.match(wait.text,new RegExp(oil.code));
  assert.match(wait.text,new RegExp(tires.code));
});

test('H6b) the same motorcycle may have two pending requests only for different services; the same service and motorcycle is a duplicate',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const oil=await toHold(w,c,{vehicleNumber:2,time:'10:00'});
  // different service, same motorcycle: fine (overlapping times are not even offered)
  await chooseService(w,c,'Troca de pneus');
  await say(w,c,'2');
  const options=await say(w,c,MONDAY);
  assert.doesNotMatch(options.text,/10:00|10:30/,'a moto já está reservada às 10:00–11:00');
  assert.match(options.text,/11:00/);
  await say(w,c,'cancela, deixa pra lá');

  // same service, same motorcycle: duplicate
  await chooseService(w,c,'Troca de óleo');
  const duplicate=await say(w,c,'2');
  assert.match(duplicate.text,/Você já pediu Troca de óleo/);
  assert.match(duplicate.text,new RegExp(oil.code));
  assert.equal(flowsOf(w).length,1);

  // same service, OTHER motorcycle: allowed
  await chooseService(w,c,'Troca de óleo');
  const other=await say(w,c,'1');
  assert.match(other.text,/Para qual data/);
});

test('H7) CANCELAR with two pending asks which; by code or by number it cancels only that one and frees only its hold; with one pending it behaves as before',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const oil=await toHold(w,c,{service:'Troca de óleo',time:'10:00'});
  const tires=await toHold(w,c,{service:'Troca de pneus',time:'11:00'});

  const ask=await say(w,c,'CANCELAR');
  assert.match(ask.text,new RegExp(oil.code));
  assert.match(ask.text,new RegExp(tires.code));
  assert.match(ask.text,/qual/i);
  assert.equal(stateOf(w,c).stage,'cancelPick');
  assert.equal(flowsOf(w,'stock_pending').length,2,'nada foi cancelado ainda');
  assert.equal(w.core.holds().length,2);

  const byCode=await say(w,c,tires.code);
  assert.match(byCode.text,new RegExp(tires.code));
  assert.match(byCode.text,/cancelad|encerrad/i);
  assert.equal(flowByCode(w,tires.code).status,'closed');
  assert.equal(flowByCode(w,oil.code).status,'stock_pending');
  assert.deepEqual(w.core.holds().map(h=>h.code),[oil.code],'só o hold do pedido cancelado foi liberado');
  assert.ok(slotTimes(w,'tires',DAY,{vehicleId:flowByCode(w,tires.code).vehicle_id}).includes('11:00'));
  assert.deepEqual(stateOf(w,c),{});

  // one pending: the bare word cancels it, as it always did
  const last=await say(w,c,'cancelar');
  assert.match(last.text,/encerrad/i);
  assert.equal(flowByCode(w,oil.code).status,'closed');
  assert.equal(w.core.holds().length,0);
});

test('H7b) "CANCELAR PD-…", the number answer and natural cancellation with two pending',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const oil=await toHold(w,c,{service:'Troca de óleo',time:'10:00'});
  const tires=await toHold(w,c,{service:'Troca de pneus',time:'11:00'});
  const direct=await say(w,c,`CANCELAR ${oil.code}`);
  assert.match(direct.text,new RegExp(oil.code));
  assert.equal(flowByCode(w,oil.code).status,'closed');
  assert.equal(flowByCode(w,tires.code).status,'stock_pending');
  assert.ok(slotTimes(w,'oil',DAY,{vehicleId:flowByCode(w,oil.code).vehicle_id}).includes('10:00'));
  const unknown=await say(w,c,'CANCELAR PD-ZZZZZZZZ');
  assert.match(unknown.text,/Não encontrei/);
  assert.equal(flowByCode(w,tires.code).status,'stock_pending');

  const again=await toHold(w,c,{service:'Troca de óleo',time:'10:00'});
  for(const phrase of ['desisto','cancela, deixa pra lá','Cancela']){
    const ask=await say(w,c,phrase);
    assert.match(ask.text,new RegExp(again.code),phrase);
    assert.equal(stateOf(w,c).stage,'cancelPick',phrase);
    assert.equal(flowsOf(w,'stock_pending').length,2,phrase);
  }
  const picked=await say(w,c,'1');
  assert.match(picked.text,/cancelad|encerrad/i);
  assert.equal(flowsOf(w,'stock_pending').length,1,'o número escolhe o pedido da lista (1 = o mais antigo)');
  assert.equal(flowByCode(w,tires.code).status,'closed');
});

test('H7c) an answer that is not a pick leaves the question behind: the next message is read normally',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  await toHold(w,c,{service:'Troca de óleo',time:'10:00'});
  await toHold(w,c,{service:'Troca de pneus',time:'11:00'});
  await say(w,c,'CANCELAR');
  const menu=await say(w,c,'MENU');
  assert.match(menu.text,/1 · 🔧 Manutenção ou revisão/);
  const resumed=await say(w,c,'RETOMAR');
  assert.match(resumed.text,/qual/i);
  assert.match(resumed.text,PD);
  const other=await say(w,c,'5');
  assert.doesNotMatch(other.text,/cancelad/i);
  assert.equal(flowsOf(w,'stock_pending').length,2,'a pergunta foi abandonada sem cancelar nada');
});

// ---------------------------------------------------------------- 4) the release finds the slot invalid

test('H8) release with the day closed: no confirmation, the reason is told and new dates are offered; the customer then picks one and gets the code',async t=>{
  const w=world(t),{c,customer}=demoCustomer(w);
  const {flow}=await toHold(w,c);
  w.store.saveSettings({closedDates:[{date:DAY,reason:'Feriado'}]});
  const released=release(w,flow);
  assert.doesNotMatch(released.reply,/Agendamento AG-/);
  assert.match(released.reply,/fechad/i,'diz o motivo');
  assert.match(released.reply,/Para qual data|outra data/i,'oferece novas datas');
  assert.equal(w.store.one("SELECT COUNT(*) n FROM appointments WHERE customer_id=?",customer.id).n,0,'nunca confirma fora do expediente');
  const row=w.store.one('SELECT * FROM service_flows WHERE id=?',flow.id);
  assert.equal(row.status,'awaiting_booking');
  assert.equal(row.hold_state,'released');
  assert.equal(stateOf(w,c).stage,'day');
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_hold_slot_lost' AND entity=?",flow.id).length,1);
  await tick(w);
  assert.match(outs(w,c).at(-1),/fechad/i,'o aviso chega pelo tick');

  // the customer chooses another day and finishes the booking in the ordinary way (the check is already released)
  const slots=await say(w,c,TUESDAY);
  assert.match(slots.text,/Horários disponíveis em 15\/12\/2026/);
  await say(w,c,'as 10:00');
  const done=await say(w,c,'confirmar.');
  assert.match(done.text,/Agendamento AG-[A-Z0-9]{8} confirmado!/);
  assert.equal(w.store.one('SELECT status FROM service_flows WHERE id=?',flow.id).status,'awaiting_arrival');
});

test('H8b) release after the opening hours changed: the reason is told and the free times of that day are offered',async t=>{
  const w=world(t),{c,customer}=demoCustomer(w);
  const {flow}=await toHold(w,c);
  w.store.saveSettings({opening:480,closing:630});
  const released=release(w,flow);
  assert.doesNotMatch(released.reply,/Agendamento AG-/);
  assert.match(released.reply,/expediente|fechar|fecha/i);
  assert.match(released.reply,/08:00 · 08:30/,'oferece horários que ainda cabem nesse dia');
  assert.doesNotMatch(released.reply,/· 10:00|10:00 ·/);
  assert.equal(stateOf(w,c).stage,'time');
  assert.equal(stateOf(w,c).day,DAY);
  assert.equal(w.store.one("SELECT COUNT(*) n FROM appointments WHERE customer_id=?",customer.id).n,0);
  const picked=await say(w,c,'as 09:00');
  assert.match(picked.text,/14\/12\/2026 às 09:00/);
  const done=await say(w,c,'confirmar.');
  assert.match(done.text,/Agendamento AG-[A-Z0-9]{8} confirmado!/);
});

test('H8c) release when the place was taken anyway (capacity reduced): no confirmation, other times are offered',async t=>{
  const w=world(t),{c,customer}=demoCustomer(w);
  takeFirstPlace(w);
  const {flow}=await toHold(w,c);
  w.store.run("UPDATE resources SET capacity=1 WHERE id='mechanics'");
  const released=release(w,flow);
  assert.doesNotMatch(released.reply,/Agendamento AG-/);
  assert.match(released.reply,/não está mais disponível|ocupad/i);
  assert.equal(w.store.one("SELECT COUNT(*) n FROM appointments WHERE customer_id=?",customer.id).n,0);
  assert.equal(stateOf(w,c).stage,'time');
});

test('H8d) release after the hold expired (the slot was already given back): Lara asks the customer to CONFIRM instead of confirming by herself',async t=>{
  const w=world(t),{c,customer}=demoCustomer(w);
  const {flow}=await toHold(w,c);
  advance(t,2*HOUR+MINUTE);
  await tick(w);
  const released=release(w,flow);
  assert.doesNotMatch(released.reply,/Agendamento AG-/);
  assert.match(released.reply,/CONFIRMAR/);
  assert.match(released.reply,/14\/12\/2026 às 10:00/);
  assert.equal(w.store.one("SELECT COUNT(*) n FROM appointments WHERE customer_id=?",customer.id).n,0);
  const done=await say(w,c,'confirmar');
  assert.match(done.text,/Agendamento AG-[A-Z0-9]{8} confirmado!/);
});

test('H8e) release while the customer is in the middle of another step does not wipe that step',async t=>{
  const w=world(t),{c,mt}=demoCustomer(w);
  const {flow}=await toHold(w,c);
  await chooseService(w,c,'Lavagem');
  await say(w,c,'1');
  const before=stateOf(w,c);
  assert.equal(before.stage,'day');
  release(w,flow);
  assert.deepEqual(stateOf(w,c),before,'o passo em andamento (lavagem) continua intacto');
  assert.equal(before.vehicleId,mt.id);
  await tick(w);
  assert.match(outs(w,c).at(-1),/Agendamento AG-[A-Z0-9]{8} confirmado!/);
});

test('H8f) after the release offered the times of the day, a date typed in the time step switches the day',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const {flow}=await toHold(w,c);
  w.store.saveSettings({opening:480,closing:630});
  release(w,flow);
  assert.equal(stateOf(w,c).stage,'time');
  const other=await say(w,c,TUESDAY);
  assert.match(other.text,/Horários disponíveis em 15\/12\/2026/);
  assert.equal(stateOf(w,c).day,'2026-12-15');
  assert.equal(stateOf(w,c).stage,'time');
  const picked=await say(w,c,'as 09:00');
  assert.match(picked.text,/15\/12\/2026 às 09:00/);
});

test('H1b) abandoning at the summary creates nothing: no request, no hold, nothing to free',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  await toSummary(w,c);
  const out=await say(w,c,'cancelar');
  assert.match(out.text,/encerrad/i);
  assert.equal(flowsOf(w).length,0);
  assert.equal(w.core.holds().length,0);
  assert.deepEqual(stateOf(w,c),{});
});

test('H1c) a hold never outlives the time it holds: booking for later today ends at the start of that time',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const {code}=await toHold(w,c,{day:'12/12/2026',time:'14:30'});
  assert.equal(flowByCode(w,code).hold_until,new Date('2026-12-12T14:30:00-03:00').toISOString(),'o hold termina às 14:30 (e não 2 h depois, às 15:57)');
});

test('H3d) two requests whose holds expired: REMARCAR asks which; REMARCAR PD-… starts that one',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const oil=await toHold(w,c,{service:'Troca de óleo',time:'10:00'});
  const tires=await toHold(w,c,{service:'Troca de pneus',time:'11:00'});
  advance(t,2*HOUR+MINUTE);
  await tick(w);
  const ask=await say(w,c,'REMARCAR');
  assert.match(ask.text,new RegExp(`REMARCAR ${oil.code}`));
  assert.match(ask.text,new RegExp(`REMARCAR ${tires.code}`));
  assert.deepEqual(stateOf(w,c),{});
  const start=await say(w,c,`remarcar ${tires.code}`);
  assert.match(start.text,/Para qual data/);
  assert.equal(stateOf(w,c).flowId,flowByCode(w,tires.code).id);
  assert.equal(stateOf(w,c).serviceId,'tires');
});

test('H3e) real customer: the expiry notice and the automatic confirmation leave through the WhatsApp layer (automated), once each',async t=>{
  const w=world(t),sent=[];
  const real={status:()=>({status:'ready'}),send:async(conversation,body,options)=>{sent.push({to:conversation.id,body,options});return {};}};
  const customer=w.core.createCustomer({name:'Cliente Real',phone:'5511955550000'}),bike=w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  const conversation=w.bot.conversation(customer.id,'whatsapp','5511955550000@c.us');
  w.bot.message(conversation.id,'out','Olá!',{engine:'fluxo'});
  const first=PD.exec(w.bot.serviceFlow.gate(conversation,{serviceId:'oil',vehicleId:bike.id,day:DAY,time:'10:00'}).text)[0];
  advance(t,2*HOUR+MINUTE);
  await w.bot.serviceFlow.tick(real,w.bot);
  await w.bot.serviceFlow.tick(real,w.bot);
  const notices=sent.filter(item=>/REMARCAR/.test(item.body));
  assert.equal(notices.length,1,'uma única mensagem de vencimento');
  assert.equal(notices[0].to,conversation.id);
  assert.equal(notices[0].options.automated,true,'envio automático');
  assert.match(notices[0].body,new RegExp(first));
  assert.equal(w.store.one("SELECT status FROM flow_notifications WHERE body LIKE '%REMARCAR%'").status,'sent');

  const second=PD.exec(w.bot.serviceFlow.gate(conversation,{serviceId:'tires',vehicleId:bike.id,day:DAY,time:'11:00'}).text)[0];
  w.bot.serviceFlow.review(flowByCode(w,second).id,{result:'available',notes:'Peças conferidas e disponíveis.'},'attendant');
  await w.bot.serviceFlow.tick(real,w.bot);
  await w.bot.serviceFlow.tick(real,w.bot);
  const confirmations=sent.filter(item=>/Agendamento AG-[A-Z0-9]{8} confirmado!/.test(item.body));
  assert.equal(confirmations.length,1,'uma única mensagem de confirmação automática');
  assert.equal(confirmations[0].options.automated,true);
  assert.match(confirmations[0].body,/11:00/);
});

// ---------------------------------------------------------------- 5) races and the team alert

test('H9) two customers confirm the same last place: the second one is told at once and asked for another date, nothing is created for them',async t=>{
  const w=world(t),first=demoCustomer(w),second=demoCustomer(w,{name:'Segundo Cliente',phone:'5511900000055',plate:'DEMO456'});
  takeFirstPlace(w);
  await toSummary(w,first.c);
  await toSummary(w,second.c);
  const mine=await say(w,first.c,'confirmar.');
  assert.match(mine.text,/Reservei 14\/12 às 10:00/);
  const late=await say(w,second.c,'confirmar.');
  assert.doesNotMatch(late.text,PD);
  assert.match(late.text,/acabou de ser reservado|não está mais disponível/i);
  assert.match(late.text,/data|horário/i);
  assert.equal(flowsOf(w).length,1);
  assert.equal(stateOf(w,second.c).stage,'day');
});

test('H10) after the alert threshold (30 min) the TEAM is alerted (audit + overdue mark) and the customer is NOT told anything about a deadline',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const {code,flow}=await toHold(w,c);
  const spoken=outs(w,c).length;
  advance(t,29*MINUTE);
  await tick(w);
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_stock_timeout'").length,0,'antes de 30 min nada');
  advance(t,2*MINUTE);
  await tick(w);
  await tick(w);
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_stock_timeout' AND entity=?",flow.id).length,1,'alerta único à equipe');
  const row=flowByCode(w,code);
  assert.ok(row.timed_out_at,'o painel marca o pedido como vencido (selo Prazo vencido)');
  assert.equal(row.timeout_informed_at,null,'o cliente não foi avisado do prazo');
  assert.equal(row.hold_state,'active','o hold segue valendo (2 h)');
  assert.equal(row.status,'stock_pending');
  for(const body of outs(w,c).slice(spoken))assert.doesNotMatch(body,/prazo|desculp|CANCELAR|ATENDENTE|REMARCAR/i,'nenhuma mensagem de prazo ao cliente: '+body);
  // asking is answered short, with the reserved time
  const asked=await say(w,c,'já liberou?');
  assert.match(asked.text,/ainda conferindo|ainda sem novidades/i);
  assert.match(asked.text,new RegExp(`reservado até ${hoursAt(89)}`));
  assert.doesNotMatch(asked.text,/prazo/i);
});

test('H10b) the alert threshold and the hold deadline are independent settings: stockHoldMinutes moves the hold, stockCheckTimeoutMinutes moves the alert',async t=>{
  const w=world(t,{settings:{stockHoldMinutes:45,stockCheckTimeoutMinutes:10}}),{c}=demoCustomer(w);
  const {code,flow}=await toHold(w,c);
  assert.equal(flowByCode(w,code).hold_until,new Date(T0+45*MINUTE).toISOString());
  advance(t,11*MINUTE);
  await tick(w);
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_stock_timeout' AND entity=?",flow.id).length,1,'alerta aos 10 min');
  assert.equal(flowByCode(w,code).hold_state,'active');
  advance(t,35*MINUTE);
  await tick(w);
  assert.equal(flowByCode(w,code).hold_state,'expired','o hold vence aos 45 min');
});

test('H11) short answers while waiting: status, AGUARDAR, time, date and confirmation mention the reserved time and the code',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const {code}=await toHold(w,c);
  advance(t,MINUTE);
  const status=await say(w,c,'alguma novidade?');
  assert.match(status.text,/Ainda sem novidades|ainda conferindo/i);
  assert.match(status.text,new RegExp(`reservado até ${hoursAt(119)}`));
  assert.match(status.text,new RegExp(code));
  const wait=await say(w,c,'AGUARDAR');
  assert.match(wait.text,/Combinado! Sigo aguardando/);
  assert.match(wait.text,new RegExp(`reservado até ${hoursAt(119)}`));
  const time=await say(w,c,'as 16:30');
  assert.match(time.text,/já está reservado|já tem|horário reservado/i);
  assert.match(time.text,/10:00/);
  const confirm=await say(w,c,'confirmar.');
  assert.match(confirm.text,/Ainda não há nada para confirmar|aguarda a liberação/);
  const status2=await say(w,c,'STATUS');
  assert.match(status2.text,/Troca de óleo: Aguardando conferência da equipe/);
  assert.match(status2.text,/provisori[^.]*14\/12 às 10:00/i);
  const menu=await say(w,c,'MENU');
  assert.match(menu.text,/pendente de conferência/);
  const resumed=await say(w,c,'RETOMAR');
  assert.match(resumed.text,/Troca de óleo: Aguardando conferência da equipe/);
});

// ---------------------------------------------------------------- 6) the AI path follows the same order

function oilPlan(mode){
  return (w,conversation,text)=>{
    const vehicle=w.store.one('SELECT id FROM vehicles WHERE customer_id=? ORDER BY rowid DESC',conversation.customer_id);
    if(/^quero a troca de óleo/.test(text))return mode==='request'?{action:'service_request',serviceId:'oil',vehicleId:vehicle.id}:{action:'book',serviceId:'oil',vehicleId:vehicle.id,day:DAY,time:'10:00'};
    return null;
  };
}

test('H12) AI service_request for a stock-check service asks the date first: no request, no hold; the booking proposal then creates both after CONFIRMAR',async t=>{
  const w=world(t,{plan:oilPlan('request')}),{c,cg}=demoCustomer(w);
  const started=await say(w,c,'quero a troca de óleo');
  assert.match(started.text,/Para qual data/);
  assert.equal(flowsOf(w).length,0,'a conferência não é pedida antes da data e do horário');
  assert.deepEqual([stateOf(w,c).stage,stateOf(w,c).serviceId,stateOf(w,c).vehicleId],['day','oil',cg.id]);
  await say(w,c,MONDAY);
  const summary=await say(w,c,'as 10:00');
  assert.match(summary.text,/Confira: Troca de óleo/);
  const held=await say(w,c,'confirmar.');
  assert.match(held.text,PD);
  assert.match(held.text,/Reservei 14\/12 às 10:00/);
  assert.equal(flowsOf(w,'stock_pending').length,1);
});

test('H12b) AI book proposal for a stock-check service: the summary announces the hold, CONFIRMAR creates the request with the hold, a busy slot is refused before the proposal',async t=>{
  const w=world(t,{plan:oilPlan('book')}),{c}=demoCustomer(w);
  takeFirstPlace(w);
  const proposal=await say(w,c,'quero a troca de óleo');
  assert.equal(stateOf(w,c).stage,'aiConfirm');
  assert.match(proposal.text,/Agendar: Troca de óleo/);
  assert.match(proposal.text,/conferência de estoque[\s\S]*2 horas/i);
  assert.equal(flowsOf(w).length,0,'nada é criado antes do CONFIRMAR');
  const held=await say(w,c,'CONFIRMAR');
  assert.match(held.text,PD);
  assert.match(held.text,/Reservei 14\/12 às 10:00 para você até/);
  const flow=flowByCode(w,PD.exec(held.text)[0]);
  assert.deepEqual([flow.status,flow.hold_day,flow.hold_start,flow.hold_state],['stock_pending',DAY,600,'active']);

  // the slot is now full: a new proposal is refused up front
  const other=demoCustomer(w,{name:'Outro',phone:'5511900000044',plate:'DEMO789'});
  const refused=await say(w,other.c,'quero a troca de óleo');
  assert.match(refused.text,/não está disponível/i);
  assert.equal(flowsOf(w).length,1);
});

test('H13) the assistant prompt follows the new order: the server asks date and time first and holds the slot only after CONFIRMAR',()=>{
  assert.doesNotMatch(assistantInstructions,/use service_request antes de perguntar data ou horário/);
  assert.match(assistantInstructions,/reserva provisória/i);
  assert.match(assistantInstructions,/CONFIRMAR[\s\S]*conferência humana/i);
  assert.match(assistantInstructions,/confirma(?:rá|r)? (?:o agendamento )?(?:automaticamente|sozinha)/i);
  assert.match(assistantInstructions,/no máximo 2 pedidos/i);
});

// ---------------------------------------------------------------- 7) regression: what must stay as it was

test('H14) regression: a wash books straight (no hold, no request), "as 17:00" and "confirmar." keep working, natural cancellation ends the step',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  await chooseService(w,c,'Lavagem');
  await say(w,c,'1');
  await say(w,c,MONDAY);
  const summary=await say(w,c,'as 17:00');
  assert.doesNotMatch(summary.text,/conferência de estoque/);
  const done=await say(w,c,'confirmar.');
  assert.match(done.text,/Agendamento AG-[A-Z0-9]{8} confirmado![^\n]*\n14\/12\/2026 às 17:00/);
  assert.equal(w.core.holds().length,0);
  assert.deepEqual(flowsOf(w).map(f=>[f.status,f.code]),[['awaiting_arrival',null]],'sem código PD: só pedidos de conferência têm');
  await chooseService(w,c,'Lavagem');
  const out=await say(w,c,'cancela, deixa pra lá');
  assert.match(out.text,/encerrad/i);
  assert.deepEqual(stateOf(w,c),{});
});

test('H14b) regression: a bare CANCELAR with one pending request and a step in progress ends only the step; the pending request keeps its hold',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const {code}=await toHold(w,c);
  await chooseService(w,c,'Lavagem');
  await say(w,c,'1');
  const out=await say(w,c,'CANCELAR');
  assert.match(out.text,/encerr/i);
  assert.match(out.text,new RegExp(code),'diz que o pedido pendente continua');
  assert.deepEqual(stateOf(w,c),{});
  assert.equal(flowByCode(w,code).status,'stock_pending');
  assert.equal(w.core.holds().length,1);
});

test('H14c) the audit codes of the hold are listed for the future screen, share one prefix and never reuse another code',()=>{
  assert.ok(HOLD_AUDIT_CODES.length>=5);
  assert.equal(new Set(HOLD_AUDIT_CODES).size,HOLD_AUDIT_CODES.length);
  for(const code of HOLD_AUDIT_CODES)assert.match(code,/^service_hold_[a-z_]+$/,code);
  for(const code of ['service_hold_created','service_hold_expired','service_hold_confirmed','service_hold_released','service_hold_slot_lost'])assert.ok(HOLD_AUDIT_CODES.includes(code),code);
});

test('H14d) creating the request is audited and the code is unique per request (the base refuses a repeated one)',async t=>{
  const w=world(t),{c,customer,cg}=demoCustomer(w);
  const {code,flow}=await toHold(w,c);
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_hold_created' AND entity=?",flow.id).length,1);
  assert.match(code,/^PD-[A-Z0-9]{8}$/);
  const stamp=new Date().toISOString();
  assert.throws(()=>w.store.run("INSERT INTO service_flows(id,conversation_id,customer_id,vehicle_id,service_id,status,service_name,service_price,code,created_at,updated_at) VALUES('dup',?,?,?,'tires','stock_pending','Troca de pneus',9000,?,?,?)",c.id,customer.id,cg.id,code,stamp,stamp));
});

// ---------------------------------------------------------------- 8) migration

test('H15) migration: the new columns are additive, open requests get a PD code (idempotent), closed and confirmed ones are left alone, and the bot keeps working on the migrated base',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-hold-migration-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const old=createStore(directory);
  // the schema of a database created before this change: no code and no hold columns
  old.db.exec('DROP INDEX IF EXISTS flow_code_idx');
  for(const column of ['code','hold_day','hold_start','hold_end','hold_resource_id','hold_until','hold_state','hold_notified_at'])old.db.exec(`ALTER TABLE service_flows DROP COLUMN ${column}`);
  const core=createCore(old),customer=core.createCustomer({name:'Cliente Antigo',phone:'5511977770000'}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  old.run("INSERT INTO conversations(id,customer_id,channel,updated_at) VALUES('conv-1',?,'whatsapp',?)",customer.id,new Date().toISOString());
  const stamp=new Date(Date.now()-10*MINUTE).toISOString();
  const insert=(id,status)=>old.run('INSERT INTO service_flows(id,conversation_id,customer_id,vehicle_id,service_id,status,service_name,service_price,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',id,'conv-1',customer.id,vehicle.id,'oil',status,'Serviço',8000,stamp,stamp);
  for(const [id,status] of [['f-pending','stock_pending'],['f-booking','awaiting_booking'],['f-unavailable','stock_unavailable'],['f-closed','closed'],['f-arrival','awaiting_arrival'],['f-delivered','delivered']])insert(id,status);
  old.db.close();

  const migrated=createStore(directory);
  const columns=migrated.all('PRAGMA table_info(service_flows)').map(column=>column.name);
  for(const column of ['code','hold_day','hold_start','hold_end','hold_resource_id','hold_until','hold_state','hold_notified_at','timed_out_at','wait_reply_at'])assert.ok(columns.includes(column),column);
  const codes=Object.fromEntries(migrated.all('SELECT id,code FROM service_flows').map(row=>[row.id,row.code]));
  for(const id of ['f-pending','f-booking','f-unavailable'])assert.match(codes[id],/^PD-[A-Z0-9]{8}$/,id);
  for(const id of ['f-closed','f-arrival','f-delivered'])assert.equal(codes[id],null,id);
  assert.equal(new Set([codes['f-pending'],codes['f-booking'],codes['f-unavailable']]).size,3,'códigos distintos');
  assert.equal(migrated.one('SELECT COUNT(*) n FROM service_flows').n,6,'nenhuma linha perdida');
  const legacy=migrated.one("SELECT * FROM service_flows WHERE id='f-pending'");
  assert.equal(legacy.hold_day,null,'um pedido antigo não ganha horário reservado');
  assert.equal(legacy.hold_state,'active','mas ganha o prazo de espera (para o aviso de vencimento)');
  assert.equal(legacy.hold_until,new Date(Date.parse(stamp)+120*MINUTE).toISOString());
  migrated.db.close();

  const again=createStore(directory);
  const second=Object.fromEntries(again.all('SELECT id,code FROM service_flows').map(row=>[row.id,row.code]));
  assert.deepEqual(second,codes,'idempotente: reabrir não muda nenhum código');
  const core2=createCore(again),bot=createBot(again,core2,{plan:async()=>null,reply:async()=>null},createGrowth(again,core2),()=>true,undefined,undefined);
  const status=bot.serviceFlow.before(again.one('SELECT * FROM conversations WHERE id=?','conv-1'),'status');
  assert.match(status.text,/Aguardando conferência da equipe/);
  assert.match(status.text,new RegExp(codes['f-pending']));
  again.db.close();
});

// ---------------------------------------------------------------- 9) settings (master panel only)

const PASSWORD='senha-bem-longa-123';
class FakeClient extends EventEmitter{async initialize(){}async destroy(){}async logout(){}}

async function bootCompany(t,{features}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-hold-api-')),store=createStore(directory),auth=createAuth(store);
  for(const [email,role] of [['gerente@oficina.test','manager'],['atendente@oficina.test','attendant'],['mecanico@oficina.test','mechanic'],['estoque@oficina.test','stock']])auth.createUser({name:role,email,password:PASSWORD,role});
  const runtime=createApp(store,{clientFactory:()=>new FakeClient(),...(features?{features}:{})}),server=createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await runtime.wa.stop();await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  async function as(email){
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password:PASSWORD})});
    assert.equal(login.status,200,email);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    return (url,method='GET',body)=>fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  }
  return {as,store,runtime,core:runtime.core};
}

test('H16) stockHoldMinutes: default 120, never editable by the manager (400, Painel mestre) nor the attendant (403)',async t=>{
  const {as,store}=await bootCompany(t);
  assert.equal(store.settings().stockHoldMinutes,120);
  const refused=await (await as('gerente@oficina.test'))('/api/settings','PATCH',{stockHoldMinutes:60});
  assert.equal(refused.status,400);
  assert.equal((await refused.json()).error,'Esta configuração é feita no Painel mestre.');
  assert.equal((await (await as('atendente@oficina.test'))('/api/settings','PATCH',{stockHoldMinutes:60})).status,403);
  assert.equal(store.settings().stockHoldMinutes,120,'nada mudou');
});

test('H16b) master panel: stockHoldMinutes is read and edited per company, whole minutes from 30 to 1440, with an audit record',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-hold-master-')),platform=createPlatform(directory,{noAutoStart:true,env:{}}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(directory,{recursive:true,force:true});});
  const headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const api=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
  const today=new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
  const plan=platform.plans.create({name:'Plano H',monthly:100,setup_fee:0,trial_days:0,modules:['inbox'],limits:{users:null,bots:null}});
  const company=platform.provision({name:'Oficina Reserva',slug:'oficina-reserva',joined_on:today,plan_id:plan.id,trial_ends_on:null});
  const url=`/workshops/${company.id}/settings`;
  const view=await (await api(url)).json();
  assert.equal(view.stockHoldMinutes,120,'padrão 120');
  assert.equal(view.stockCheckTimeoutMinutes,30,'o limiar de alerta continua 30');
  const saved=await api(url,'PATCH',{stockHoldMinutes:90});
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).stockHoldMinutes,90);
  assert.equal((await (await api(url)).json()).stockHoldMinutes,90);
  for(const edge of [30,1440])assert.equal((await api(url,'PATCH',{stockHoldMinutes:edge})).status,200,String(edge));
  for(const invalid of [29,1441,0,-1,30.5,'120',null,'abc'])assert.equal((await api(url,'PATCH',{stockHoldMinutes:invalid})).status,400,JSON.stringify(invalid));
  assert.equal((await (await api(url)).json()).stockHoldMinutes,1440,'valores inválidos não alteram');
  assert.equal((await api(url,'PATCH',{stockCheckTimeoutMinutes:5})).status,200,'o limiar de alerta continua de 5 a 1440');
  const audit=await (await api(`/workshops/${company.id}/audit`)).json();
  assert.ok(audit.audit.some(row=>row.action==='settings_saved'&&/stockHoldMinutes/.test(row.entity||'')),'a alteração fica na auditoria');
});

// ---------------------------------------------------------------- 10) the panel: refused bookings, holds in /api/state by profile, nothing leaks

function futureSlot(core,serviceId='oil'){
  for(let ahead=1;ahead<40;ahead++){
    const day=new Date(Date.now()+ahead*86400000).toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'}),slots=core.slots(serviceId,day,{demo:true});
    if(slots.length>4)return {day,time:slots[2].time};
  }
  throw Error('sem horários');
}

test('H17) panel: a booking on a held slot is refused (400); /api/state lists the holds for every profile that sees the agenda; no hold in appointments or in the export',async t=>{
  const {as,store,runtime,core}=await bootCompany(t);
  const customer=core.createCustomer({name:'Cliente Painel',phone:'5511966660000',is_demo:true}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  const conversation=runtime.bot.conversation(customer.id,'demo');
  const {day,time}=futureSlot(core);
  // fill one of the two places, so the hold takes the last one
  const other=core.createCustomer({name:'Outro Painel',phone:'5511966660001',is_demo:true}),bike=core.createVehicle({customer_id:other.id,model:'Honda Biz 125',year:'2020'});
  core.book({customer_id:other.id,vehicle_id:bike.id,service_id:'oil',day,time});
  const reply=runtime.bot.serviceFlow.gate(conversation,{serviceId:'oil',vehicleId:vehicle.id,day,time});
  const code=PD.exec(reply.text)[0];
  assert.match(reply.text,new RegExp(`Reservei ${day.split('-').reverse().slice(0,2).join('/')} às ${time}`));

  const manager=await as('gerente@oficina.test');
  const third=core.createCustomer({name:'Terceiro Painel',phone:'5511966660002',is_demo:true}),thirdBike=core.createVehicle({customer_id:third.id,model:'Honda Fan 160',year:'2021'});
  const refused=await manager('/api/appointments','POST',{customer_id:third.id,vehicle_id:thirdBike.id,service_id:'oil',day,time});
  assert.equal(refused.status,400);
  assert.match((await refused.json()).error,new RegExp(`Horário reservado provisoriamente para o pedido ${code} até \\d{2}:\\d{2}`));
  assert.equal(store.one("SELECT COUNT(*) n FROM appointments WHERE customer_id=?",third.id).n,0);
  const slots=await (await manager(`/api/slots?service_id=oil&day=${day}&customer_id=${third.id}`)).json();
  assert.equal(slots.slots.some(s=>s.time===time),false,'a rota de horários também desconta o hold');

  for(const email of ['gerente@oficina.test','atendente@oficina.test','mecanico@oficina.test','estoque@oficina.test']){
    const state=await (await (await as(email))('/api/state')).json();
    assert.ok(Array.isArray(state.holds),`${email} recebe a lista de holds (quem vê a agenda vê os holds)`);
    assert.equal(state.holds.length,1,email);
    const hold=state.holds[0];
    assert.equal(hold.code,code);
    assert.equal(hold.day,day);
    assert.equal(hold.time,time);
    assert.equal(hold.service,'Troca de óleo');
    assert.equal(hold.customer_name,'Cliente Painel');
    assert.equal(hold.vehicle,'Honda CG 160');
    assert.equal(hold.status,'provisional');
    assert.ok(Date.parse(hold.until)>Date.now());
    assert.ok(hold.end>hold.start);
    assert.ok(!('phone' in hold)&&!('notes' in hold),'só o que a agenda já mostra');
    assert.equal(state.appointments.some(a=>a.code===code||a.customer==='Cliente Painel'),false,`${email}: o hold não é agendamento`);
  }
  const exported=await (await manager('/api/export')).json();
  assert.equal(exported.appointments.length,1,'a exportação só tem o agendamento real');
  assert.equal(exported.appointments.some(a=>a.customer_id===customer.id),false);
});

test('H17b) without the agenda module the state carries no holds',async t=>{
  const {as,runtime,core}=await bootCompany(t,{features:()=>['inbox','whatsapp','workshop','stock']});
  const customer=core.createCustomer({name:'Cliente Painel',phone:'5511966660010',is_demo:true}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  const conversation=runtime.bot.conversation(customer.id,'demo'),{day,time}=futureSlot(core);
  runtime.bot.serviceFlow.gate(conversation,{serviceId:'oil',vehicleId:vehicle.id,day,time});
  assert.equal(core.holds().length,1);
  const state=await (await (await as('gerente@oficina.test'))('/api/state')).json();
  assert.deepEqual(state.holds,[]);
});

test('H17c) the service flow list carries the code and the hold fields for the screen; the release route confirms by itself',async t=>{
  const {as,runtime,core,store}=await bootCompany(t);
  const customer=core.createCustomer({name:'Cliente Fluxo',phone:'5511966660020',is_demo:true}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  const conversation=runtime.bot.conversation(customer.id,'demo'),{day,time}=futureSlot(core);
  const reply=runtime.bot.serviceFlow.gate(conversation,{serviceId:'oil',vehicleId:vehicle.id,day,time});
  const code=PD.exec(reply.text)[0],attendant=await as('atendente@oficina.test');
  const flow=(await (await attendant('/api/state')).json()).serviceFlows.find(f=>f.code===code);
  assert.ok(flow);
  assert.deepEqual([flow.status,flow.hold_state,flow.hold_day,flow.hold_active],['stock_pending','active',day,true]);
  assert.ok(flow.hold_until&&flow.hold_start>=0&&flow.hold_end>flow.hold_start);
  const review=await attendant(`/api/service-flow/${flow.id}/review`,'POST',{result:'available',notes:'Peças conferidas e disponíveis.'});
  assert.equal(review.status,200);
  const state=await (await attendant('/api/state')).json();
  const after=state.serviceFlows.find(f=>f.id===flow.id);
  assert.deepEqual([after.status,after.hold_state,after.hold_active],['awaiting_arrival','converted',false]);
  assert.equal(after.appointment_code?.startsWith('AG-'),true);
  assert.deepEqual(state.holds,[]);
  assert.equal(store.one("SELECT COUNT(*) n FROM appointments WHERE status='confirmed' AND customer_id=?",customer.id).n,1);
});

// ---------------------------------------------------------------- 11) Google Calendar only ever sees confirmed appointments

const TZ='America/Sao_Paulo';
function fakeGoogle(){
  const events=new Map(),calls=[];let clock=Date.now()+60000;
  const stamp=()=>new Date(clock+=1000).toISOString();
  const json=(status,body)=>({ok:status>=200&&status<300,status,json:async()=>body});
  const fetcher=async(url,options={})=>{
    const u=new URL(url),method=options.method||'GET';calls.push(`${method} ${u.origin}${u.pathname}`);
    if(u.pathname==='/token'){const form=new URLSearchParams(options.body);return json(200,form.get('grant_type')==='authorization_code'?{access_token:'at-1',refresh_token:'rt-segredo-1',expires_in:3600}:{access_token:'at-2',expires_in:3600});}
    if(u.pathname==='/revoke')return json(200,{});
    if(u.pathname==='/v1/userinfo')return json(200,{email:'oficina@gmail.com'});
    if(u.pathname.endsWith('/calendarList'))return json(200,{items:[{id:'primary',summary:'oficina@gmail.com',primary:true}]});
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
  return {fetcher,events,calls,live:()=>[...events.values()].filter(e=>e.status!=='cancelled')};
}

test('H18) Google Calendar never receives a hold: only the appointment that Lara confirms on the release',async t=>{
  const google=fakeGoogle(),dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-hold-gcal-'));
  const platform=createPlatform(dir,{noAutoStart:true,env:{GOOGLE_CLIENT_ID:'cid',GOOGLE_CLIENT_SECRET:'csecret',PUBLIC_URL:'https://motobot.test'},googleFetcher:google.fetcher});
  t.after(async()=>{await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const plan=platform.plans.create({name:'Completo',monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda']});
  const company=platform.provision({name:'Moto Sigma',slug:'moto-sigma',joined_on:new Date().toLocaleDateString('en-CA',{timeZone:TZ}),plan_id:plan.id,trial_ends_on:null});
  const runtime=platform.getRuntime(company.id),{core,store}=runtime;
  const customer=core.createCustomer({name:'Cliente Real',phone:'5511999990000'}),vehicle=core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'});
  const url=new URL(platform.google.authUrl(company.id,'u1'));
  await platform.google.handleCallback('code',url.searchParams.get('state'),'u1');
  let day,time;
  for(let ahead=1;ahead<40&&!day;ahead++){const d=new Date(Date.now()+ahead*86400000).toLocaleDateString('en-CA',{timeZone:TZ}),slots=core.slots('oil',d);if(slots.length>4){day=d;time=slots[2].time;}}
  const conversation=runtime.bot.conversation(customer.id,'whatsapp','5511999990000@c.us');
  const reply=runtime.bot.serviceFlow.gate(conversation,{serviceId:'oil',vehicleId:vehicle.id,day,time});
  const code=PD.exec(reply.text)[0];
  assert.equal(core.holds().length,1);
  await platform.google.sync(company.id,{force:true});
  assert.equal(google.live().length,0,'o hold não vira evento do Google');
  assert.equal(google.calls.filter(call=>call.startsWith('POST')&&call.includes('/events')).length,0,'nenhum evento foi criado');
  assert.equal(store.one('SELECT COUNT(*) n FROM appointments').n,0);

  const flow=store.one('SELECT * FROM service_flows WHERE code=?',code);
  runtime.bot.serviceFlow.review(flow.id,{result:'available',notes:'Peças conferidas e disponíveis.'},'attendant');
  await platform.google.sync(company.id,{force:true});
  assert.equal(google.live().length,1,'o agendamento confirmado, sim, vai para o Google');
});
