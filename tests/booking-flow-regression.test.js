import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {customerContext} from '../server/assistant.js';
import {createApp} from '../server/app.js';
import {createAuth} from '../server/auth.js';
import {createBot} from '../server/bot.js';
import {createCore,isCancelIntent} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createGrowth} from '../server/growth.js';
import {createMemory} from '../server/memory.js';
import {createPlatform} from '../server/platform.js';
import {createPrivacy} from '../server/privacy.js';
import * as serviceFlowModule from '../server/service-flow.js';

// Regression suite for the booking conversation, built from the production test of 12/12/2026 (simulator, demo customer).
// End to end through bot.respond with a real SQLite database per test, a deterministic fake AI, a controlled clock (Date is mocked)
// and no network. The AI provider is the only fake: the bot, the core, the service flow and the database are real.
// The helpers mirror tests/chat-regression.test.js and tests/bot.test.js (those files do not export them).

const T0=Date.parse('2026-12-12T16:57:57.000Z'); // Saturday 12/12/2026, 13:57:57 in America/Sao_Paulo
const MINUTE=60000;
const WINDOW_MS=serviceFlowModule.STOCK_WAIT_REPLY_WINDOW_MS??10*MINUTE;
const WAIT_FULL=/está aguardando a conferência de estoque pelo atendente humano há \d+ min/;
const CODE=/AG-[A-Z0-9]{8}/;
const MONDAY='14/12/2026';
const wa={status:()=>({status:'ready'})};

const advance=(t,ms)=>t.mock.timers.setTime(Date.now()+ms);

// The AI of the production test: asked to schedule, it answers with its own numbered list of motorcycles (a `reply` action).
// After the customer picks a number it plans service_request. Anything else returns null, so the rule-based flow serves it.
function scriptedPlan(w,conversation,text){
  const vehicles=w.store.all('SELECT * FROM vehicles WHERE customer_id=? ORDER BY rowid',conversation.customer_id);
  const serviceOf=value=>/lavagem|lavar/i.test(value)?'wash':/[óo]leo/i.test(value)?'oil':null;
  const chosen=/^Escolhi a opção (\d+): (.+?)\. Pedido original: ([\s\S]*)$/.exec(text);
  if(chosen){
    w.contexts.push(customerContext(w.store,w.core,conversation).pendingQuestion||null);
    const vehicle=vehicles.find(v=>chosen[2].includes(v.model)),serviceId=serviceOf(chosen[3]);
    return vehicle&&serviceId?{action:'service_request',serviceId,vehicleId:vehicle.id}:null;
  }
  if(/quanto custa/i.test(text))return {action:'reply',text:'A lavagem cadastrada custa R$ 45,00.'};
  const cancel=/cancelar meu agendamento/i.test(text)&&w.store.one("SELECT code FROM appointments WHERE customer_id=? AND status='confirmed' ORDER BY day,start",conversation.customer_id);
  if(cancel)return {action:'cancel',code:cancel.code};
  const serviceId=serviceOf(text);
  if(serviceId&&/agendar/i.test(text)&&vehicles.length){
    const list=vehicles.map((v,i)=>`${i+1} · ${v.model} (${v.year})`).join('\n');
    return {action:'reply',text:`Claro! Para ${serviceId==='oil'?'a troca de óleo na segunda-feira (14/12)':'a lavagem'}, qual moto você quer usar?\n${list}\n\nResponda com o número da moto.`};
  }
  return null;
}

const clocked=new WeakSet();
function world(t,{plan=null,settings={},services={}}={}){
  if(clocked.has(t))t.mock.timers.setTime(T0);else{t.mock.timers.enable({apis:['Date'],now:T0});clocked.add(t);}
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-flow-'));
  const store=createStore(directory),core=createCore(store),growth=createGrowth(store,core);
  store.saveSettings({name:'Oficina Teste',phone:'',autoReply:true,replyScope:'all',...settings});
  for(const [id,flag] of Object.entries(services))store.run('UPDATE services SET requires_stock_check=? WHERE id=?',Number(flag),id);
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'}),memory=createMemory(store,privacy);
  const w={store,core,growth,privacy,memory,contexts:[]};
  w.ai={plan:async(conversation,text)=>plan?plan(w,conversation,text):null,reply:async()=>null};
  w.bot=createBot(store,core,w.ai,growth,()=>true,privacy,memory);
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return w;
}

// The simulator customer: demo flag, two motorcycles (like the "Yamaha MT-03 · DEMO123" and "Honda CG 160" of the production test).
function demoCustomer(w,{vehicles=true,channel='demo'}={}){
  const customer=w.core.createCustomer({name:'Cliente Demo',phone:'5511900000000',is_demo:true});
  const c=w.bot.conversation(customer.id,channel);
  w.bot.message(c.id,'out','Olá! Envie MENU para ver as opções principais.',{engine:'fluxo'});
  const mt=vehicles?w.core.createVehicle({customer_id:customer.id,model:'Yamaha MT-03',year:'2024',plate:'DEMO123'}):null;
  const cg=vehicles?w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'}):null;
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
const flowsOf=(w,status)=>w.store.all(status?'SELECT * FROM service_flows WHERE status=? ORDER BY rowid':'SELECT * FROM service_flows ORDER BY rowid',...(status?[status]:[]));
// A pending stock review, created the way the bot does it (the gate), and recorded in the chat like the customer would see it.
function pendingReview(w,{c,cg},serviceId='oil'){
  const blocked=w.bot.serviceFlow.gate(conversationOf(w,c),{serviceId,vehicleId:cg.id});
  assert.match(blocked.text,/equipe vai conferir/);
  w.bot.message(c.id,'out',blocked.text,{engine:blocked.engine});
  return w.bot.serviceFlow.current(conversationOf(w,c));
}
// A complete booking through the rule-based steps, starting at the vehicle question.
async function bookFrom(w,c,{vehicleNumber,time,day=MONDAY}){
  const date=await say(w,c,String(vehicleNumber));
  assert.match(date.text,/Para qual data/,'após a moto, a Lara pergunta a data (sem repetir a moto)');
  const slots=await say(w,c,day);
  assert.match(slots.text,new RegExp(`Horários disponíveis em ${day}`));
  const confirm=await say(w,c,`as ${time}`);
  assert.match(confirm.text,new RegExp(`${day} às ${time}`));
  const done=await say(w,c,'confirmar.');
  assert.match(done.text,new RegExp(`Agendamento (${CODE.source}) confirmado![^\\n]*\\n${day} às ${time}`));
  return CODE.exec(done.text)[0];
}

// ---------------------------------------------------------------- 1) complete booking in natural language (AI path, anchored choice)

test('1) natural-language booking: request → motorcycle chosen by NUMBER → times → "as 16:30" → "confirmar." → confirmation with code',async t=>{
  const w=world(t,{plan:scriptedPlan}),{c,cg}=demoCustomer(w);
  const first=await say(w,c,'quero agendar troca de óleo para segunda-feira');
  assert.match(first.text,/qual moto você quer usar\?[\s\S]*1 · Yamaha MT-03 \(2024\)[\s\S]*2 · Honda CG 160 \(2022\)[\s\S]*Responda com o número da moto/);

  const picked=await say(w,c,'2');
  assert.doesNotMatch(picked.text,/Qual moto deseja atender\?|Descreva o problema|Qual manutenção|orçamento/i,'o 2 é a moto, não a opção 2 do menu');
  assert.match(picked.text,/Troca de óleo[\s\S]*Para qual data/,'ordem aprovada: depois da moto a Lara pergunta a data (a conferência só é pedida depois do CONFIRMAR)');
  assert.equal(stateOf(w,c).serviceId,'oil');
  assert.equal(stateOf(w,c).vehicleId,cg.id,'a moto 2 da lista da Lara');
  assert.equal(flowsOf(w).length,0,'nenhum pedido de conferência antes do CONFIRMAR do horário');
  assert.equal(w.store.one('SELECT COUNT(*) n FROM quotes').n,0,'nenhum orçamento não pedido');
  assert.ok(w.contexts.some(question=>question?.options?.length===2),'a IA recebe a pergunta pendente no contexto');

  const slots=await say(w,c,MONDAY);
  assert.match(slots.text,new RegExp(`Horários disponíveis em ${MONDAY}[\\s\\S]*16:30`));
  const time=await say(w,c,'as 16:30');
  assert.match(time.text,/Confira: Troca de óleo[\s\S]*Honda CG 160[\s\S]*14\/12\/2026 às 16:30/);
  const held=await say(w,c,'confirmar.');
  assert.match(held.text,/equipe vai conferir[\s\S]*Troca de óleo/);
  const flow=w.bot.serviceFlow.current(conversationOf(w,c));
  assert.equal(flow.service_id,'oil');
  assert.equal(flow.vehicle_id,cg.id,'a moto 2 da lista da Lara');
  assert.equal(w.store.one("SELECT COUNT(*) n FROM appointments WHERE status='confirmed'").n,0,'o horário está só reservado (hold), não agendado');

  // The attendant releases the review (the release flow of src/ServiceFlow.jsx → /api/service-flow/:id/review); Lara confirms by herself.
  const released=w.bot.serviceFlow.review(flow.id,{result:'available',notes:'Peças conferidas e disponíveis.'},'attendant');
  assert.match(released.reply,/Agendamento AG-[A-Z0-9]{8} confirmado![^\n]*\n14\/12\/2026 às 16:30/);
  assert.equal(w.store.one("SELECT COUNT(*) n FROM appointments WHERE status='confirmed'").n,1);
});

// ---------------------------------------------------------------- 2) second booking in the same conversation

test('2) a second booking in the same conversation, after the first confirmation, also ends with its own code',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const list=await say(w,c,'quero agendar a lavagem');
  assert.match(list.text,/Qual moto deseja atender\?[\s\S]*1 · Yamaha MT-03 · DEMO123[\s\S]*2 · Honda CG 160/);
  const first=await bookFrom(w,c,{vehicleNumber:1,time:'09:00'});

  const again=await say(w,c,'quero agendar outra lavagem');
  assert.match(again.text,/Qual moto deseja atender\?/);
  const second=await bookFrom(w,c,{vehicleNumber:2,time:'10:00'});
  assert.notEqual(second,first);
  assert.equal(w.store.one("SELECT COUNT(*) n FROM appointments WHERE status='confirmed'").n,2);
});

// ---------------------------------------------------------------- 3) "quelo agendar a lavagem" (production typo)

test('3a) "quelo agendar a lavagem" (AI lists the motorcycles) → number → confirmation, never maintenance or quote',async t=>{
  const w=world(t,{plan:scriptedPlan}),{c,mt}=demoCustomer(w);
  const list=await say(w,c,'quelo agendar a lavagem');
  assert.match(list.text,/qual moto você quer usar\?[\s\S]*1 · Yamaha MT-03[\s\S]*Responda com o número da moto/);
  const picked=await say(w,c,'1');
  assert.doesNotMatch(picked.text,/Qual manutenção|revisão deseja|Descreva o problema|Qual moto deseja atender/);
  assert.match(picked.text,/Para qual data/);
  assert.equal(stateOf(w,c).vehicleId,mt.id);
  const slots=await say(w,c,MONDAY);
  assert.match(slots.text,/Horários disponíveis/);
  await say(w,c,'as 09:00');
  const done=await say(w,c,'confirmar');
  assert.match(done.text,CODE);
});

test('3b) "quelo agendar a lavagem" (rule-based path) → number → confirmation, never maintenance or quote',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const list=await say(w,c,'quelo agendar a lavagem');
  assert.match(list.text,/Qual moto deseja atender\?/);
  const code=await bookFrom(w,c,{vehicleNumber:1,time:'09:00'});
  assert.match(code,CODE);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM quotes').n,0);
});

// ---------------------------------------------------------------- 4) wash without stock check (default configuration)

test('4) a wash needs no stock check by default: the menu choice goes straight to date, time and confirmation',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  assert.equal(w.store.one("SELECT requires_stock_check n FROM services WHERE id='wash'")?.n,0,'padrão: lavagem sem conferência');
  assert.equal(w.store.one("SELECT requires_stock_check n FROM services WHERE id='oil'")?.n,1,'troca de óleo tem peça');
  assert.equal(w.store.one("SELECT requires_stock_check n FROM services WHERE id='tires'")?.n,1,'pneus têm peça');
  await say(w,c,'5');
  const direct=await say(w,c,'1');
  assert.doesNotMatch(direct.text,/equipe vai conferir|conferência/);
  assert.match(direct.text,/Para qual data/);
  assert.equal(flowsOf(w,'stock_pending').length,0);
  await say(w,c,MONDAY);
  await say(w,c,'as 14:00');
  const done=await say(w,c,'CONFIRMAR');
  assert.match(done.text,/Agendamento AG-[A-Z0-9]{8} confirmado!/);
  assert.deepEqual(flowsOf(w).map(f=>f.status),['awaiting_arrival'],'o atendimento fica acompanhável (aguardando chegada)');
});

test('4b) the same wash with the stock check turned ON for it still waits for the attendant (the flag is what decides)',async t=>{
  const w=world(t,{services:{wash:true}}),{c}=demoCustomer(w);
  await say(w,c,'5');
  const asked=await say(w,c,'1');
  assert.match(asked.text,/Para qual data/);
  assert.equal(flowsOf(w).length,0,'o pedido de conferência só nasce depois do CONFIRMAR do horário');
  await say(w,c,MONDAY);
  await say(w,c,'as 14:00');
  const blocked=await say(w,c,'CONFIRMAR');
  assert.match(blocked.text,/equipe vai conferir[\s\S]*Lavagem/);
  assert.equal(flowsOf(w,'stock_pending').length,1);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,0,'nada é agendado antes da liberação');
});

// ---------------------------------------------------------------- 5) stock check ON: the pending state does not trap the customer

test('5a) while the review is pending the customer leaves with "cancela, deixa pra lá" and the natural variants',async t=>{
  const w=world(t,{plan:scriptedPlan}),ctx=demoCustomer(w),{c}=ctx;
  for(const phrase of ['cancela, deixa pra lá','Cancela','cancelar','Deixa pra lá!','desisto','Esquece','não quero mais','NÃO QUERO MAIS.','CANCELAR']){
    pendingReview(w,ctx);
    const answer=await say(w,c,phrase);
    assert.doesNotMatch(answer.text,WAIT_FULL,phrase);
    assert.match(answer.text,/encerrad|cancelad/i,phrase);
    assert.equal(flowsOf(w,'stock_pending').length,0,phrase);
    assert.deepEqual(stateOf(w,c),{},phrase);
    assert.equal(w.bot.serviceFlow.current(conversationOf(w,c)),undefined,phrase);
  }
});

test('5a-2) natural cancellation leaves any step, not only the stock review (service, vehicle, date, time and confirmation)',async t=>{
  const w=world(t),{c,mt}=demoCustomer(w);
  for(const state of [{stage:'service'},{stage:'vehicle',purpose:'booking',serviceId:'wash',vehicles:[mt.id]},{stage:'day',purpose:'booking',serviceId:'wash',vehicleId:mt.id},{stage:'time',purpose:'booking',serviceId:'wash',vehicleId:mt.id,day:'2026-12-14'},{stage:'confirm',purpose:'booking',serviceId:'wash',vehicleId:mt.id,day:'2026-12-14',time:'09:00'}]){
    setState(w,c,state);
    const answer=await say(w,c,'Cancela, deixa pra lá');
    assert.match(answer.text,/encerrad/i,state.stage);
    assert.deepEqual(stateOf(w,c),{},state.stage);
  }
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,0);
});

test('5b) a THIRD booking request during the wait (two requests already pending) explains the pending ones with their codes and offers clear options, without looping the wait message',async t=>{
  const thirdRequest=(world,conversation,text)=>/revis[ãa]o/i.test(text)?{action:'service_request',serviceId:'review',vehicleId:world.store.one('SELECT id FROM vehicles WHERE customer_id=? ORDER BY rowid DESC',conversation.customer_id).id}:scriptedPlan(world,conversation,text);
  const w=world(t,{plan:thirdRequest}),ctx=demoCustomer(w),{c}=ctx;
  pendingReview(w,ctx);
  pendingReview(w,ctx,'tires');
  advance(t,MINUTE);
  const offer=await say(w,c,'quero agendar também uma revisão para segunda-feira');
  assert.doesNotMatch(offer.text,WAIT_FULL,'não é só a mensagem de espera');
  assert.match(offer.text,/já tem[\s\S]*aguardando[\s\S]*Troca de óleo[\s\S]*Troca de pneus/i);
  assert.match(offer.text,/PD-[A-Z0-9]{8}[\s\S]*PD-[A-Z0-9]{8}/,'cada pedido aparece com o seu código');
  assert.match(offer.text,/AGUARDAR/);
  assert.match(offer.text,/CANCELAR/);
  assert.match(offer.text,/ATENDENTE/);
  assert.equal(flowsOf(w,'stock_pending').length,2,'os pedidos pendentes não são fechados em silêncio');
  assert.equal(flowsOf(w).length,2,'e nenhum terceiro pedido foi aberto');

  const again=await say(w,c,'quero agendar também uma revisão para segunda-feira');
  assert.doesNotMatch(again.text,WAIT_FULL);
  assert.match(again.text,/AGUARDAR[\s\S]*CANCELAR[\s\S]*ATENDENTE/);

  const wait=await say(w,c,'AGUARDAR');
  assert.match(wait.text,/Combinado|sigo aguardando/i);
  assert.equal(flowsOf(w,'stock_pending').length,2);
  const which=await say(w,c,'cancelar');
  assert.match(which.text,/qual/i,'com dois pedidos pendentes o CANCELAR sozinho pergunta qual');
  assert.equal(flowsOf(w,'stock_pending').length,2,'nada é encerrado antes de o cliente escolher');
  const cancel=await say(w,c,'1');
  assert.match(cancel.text,/encerrad|cancelad/i);
  assert.equal(flowsOf(w,'stock_pending').length,1);
  assert.equal(flowsOf(w).length,2,'a revisão nunca virou pedido paralelo');
});

test('5b-1) a second booking request during the wait (one request pending) is NOT blocked: a different service proceeds and the pending request is never closed or replaced',async t=>{
  const w=world(t,{plan:scriptedPlan}),ctx=demoCustomer(w),{c}=ctx;
  pendingReview(w,ctx);
  advance(t,MINUTE);
  const proceed=await say(w,c,'quero agendar também uma lavagem para segunda-feira');
  assert.doesNotMatch(proceed.text,WAIT_FULL,'não é só a mensagem de espera');
  assert.doesNotMatch(proceed.text,/escolha como prosseguir|AGUARDAR/,'a lavagem não depende da conferência do óleo');
  assert.equal(flowsOf(w,'stock_pending').length,1,'o pedido pendente não é fechado em silêncio');
  assert.equal(flowsOf(w).length,1,'e a lavagem não vira pedido de conferência');
});

test('5b-2) a new booking started through the menu (numbers and keywords) while one request waits proceeds normally and never replaces the pending request; with two pending a third check-service request gets the options',async t=>{
  const w=world(t),ctx=demoCustomer(w),{c}=ctx;
  pendingReview(w,ctx);
  for(const [text,next] of [['5',/Qual moto deseja atender\?/],['lavagem',/Qual moto deseja atender\?/],['agendar',/Qual serviço deseja agendar\?/]]){
    setState(w,c,{});
    const answer=await say(w,c,text);
    assert.match(answer.text,next,text);
    assert.doesNotMatch(answer.text,/AGUARDAR/,text);
    assert.equal(flowsOf(w,'stock_pending').length,1,`${text}: o pedido pendente continua`);
    assert.equal(flowsOf(w).length,1,`${text}: nenhum pedido foi substituído ou fechado`);
  }
  setState(w,c,{});
  pendingReview(w,ctx,'tires');
  const list=await say(w,c,'agendar');
  const review=new RegExp('(\\d+) · Revisão').exec(list.text)[1];
  await say(w,c,review);
  const blocked=await say(w,c,'2');
  assert.match(blocked.text,/AGUARDAR[\s\S]*CANCELAR[\s\S]*ATENDENTE/,'o terceiro pedido recebe as opções');
  assert.equal(flowsOf(w,'stock_pending').length,2);
  assert.equal(flowsOf(w).length,2);
});

test('5c) timeout: at the alert threshold the TEAM gets a record and the customer is told nothing; the customer is warned once, with a way out, only when the waiting deadline passes',async t=>{
  const w=world(t),ctx=demoCustomer(w),{c}=ctx;
  assert.equal(w.store.settings().stockCheckTimeoutMinutes,30,'padrão de 30 minutos');
  assert.equal(w.store.settings().stockHoldMinutes,120,'prazo de espera padrão de 120 minutos');
  const flow=pendingReview(w,ctx);
  const timeouts=()=>w.store.all("SELECT body FROM messages WHERE conversation_id=? AND direction='out'",c.id).filter(m=>/prazo/i.test(m.body));

  advance(t,29*MINUTE);
  await w.bot.serviceFlow.tick(wa,w.bot);
  assert.equal(timeouts().length,0,'antes do prazo nada é dito');
  advance(t,2*MINUTE);
  await w.bot.serviceFlow.tick(wa,w.bot);
  await w.bot.serviceFlow.tick(wa,w.bot);
  assert.equal(timeouts().length,0,'aos 30 min o cliente não recebe aviso de prazo: o alerta é da equipe');
  const audit=w.store.all("SELECT * FROM audit WHERE action='service_stock_timeout'");
  assert.equal(audit.length,1,'evento de auditoria para a equipe');
  assert.equal(audit[0].entity,flow.id);
  assert.ok(w.store.one('SELECT timed_out_at FROM service_flows WHERE id=?',flow.id).timed_out_at,'o pedido fica marcado como vencido para a equipe');
  assert.equal(w.store.one('SELECT timeout_informed_at FROM service_flows WHERE id=?',flow.id).timeout_informed_at,null,'e o cliente não foi avisado');

  advance(t,90*MINUTE);
  await w.bot.serviceFlow.tick(wa,w.bot);
  await w.bot.serviceFlow.tick(wa,w.bot);
  const notices=timeouts();
  assert.equal(notices.length,1,'avisado uma única vez (sem spam), quando o prazo de espera vence');
  assert.match(notices[0].body,/CANCELAR/);
  assert.match(notices[0].body,/ATENDENTE/);
  assert.match(notices[0].body,/Troca de óleo/);
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_stock_timeout'").length,1,'o alerta à equipe não se repete');
  assert.equal(w.store.one('SELECT status FROM service_flows WHERE id=?',flow.id).status,'stock_pending','segue aberto: o atendente ainda pode liberar');
});

test('5c-2) timeout without a scheduler tick: the team record comes with the next interaction; the customer notice (once, with a way out) comes with the interaction after the waiting deadline',async t=>{
  const w=world(t,{settings:{stockCheckTimeoutMinutes:5,stockHoldMinutes:30}}),ctx=demoCustomer(w),{c}=ctx;
  pendingReview(w,ctx);
  advance(t,4*MINUTE);
  const before=await say(w,c,'já liberou?');
  assert.doesNotMatch(before.text,/prazo/i);
  advance(t,2*MINUTE);
  const alerted=await say(w,c,'já liberou?');
  assert.doesNotMatch(alerted.text,/prazo/i,'o alerta de 5 min é só da equipe');
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_stock_timeout'").length,1);
  advance(t,25*MINUTE);
  const late=await say(w,c,'já liberou?');
  assert.match(late.text,/prazo/i);
  assert.match(late.text,/CANCELAR/);
  assert.match(late.text,/ATENDENTE/);
  const next=await say(w,c,'já liberou?');
  assert.doesNotMatch(next.text,/prazo/i,'o aviso de prazo não se repete');
  assert.equal(w.store.all("SELECT * FROM audit WHERE action='service_stock_timeout'").length,1);
  // the customer chooses to leave
  const leave=await say(w,c,'cancelar');
  assert.match(leave.text,/encerrad/i);
});

test('5c-3) an attendant who releases after the timeout still works; after the customer cancelled nothing breaks',async t=>{
  const w=world(t),ctx=demoCustomer(w),{c}=ctx;
  const flow=pendingReview(w,ctx);
  advance(t,40*MINUTE);
  await w.bot.serviceFlow.tick(wa,w.bot);
  const released=w.bot.serviceFlow.review(flow.id,{result:'available',notes:'Peças disponíveis.'},'attendant');
  assert.match(released.reply,/Para qual data/);
  assert.equal(stateOf(w,c).stage,'day');

  const second=pendingReview(w,{c,cg:ctx.mt});
  await say(w,c,'cancela, deixa pra lá');
  assert.throws(()=>w.bot.serviceFlow.review(second.id,{result:'available',notes:'Peças disponíveis.'},'attendant'),/encerrad|concluíd/i);
  assert.equal(w.store.one("SELECT COUNT(*) n FROM flow_notifications WHERE flow_id=? AND body LIKE '%Para qual data%'",second.id).n,0,'nada é enviado ao cliente que desistiu');
});

test('5d) the wait message is not repeated within the window; the following messages are answered for what they say',async t=>{
  const w=world(t,{plan:scriptedPlan}),ctx=demoCustomer(w),{c}=ctx;
  pendingReview(w,ctx);
  advance(t,MINUTE);
  const replies=[];
  for(const text of ['já liberou?','as 16:30','confirmar.',MONDAY])replies.push((await say(w,c,text)).text);
  for(const reply of replies)assert.doesNotMatch(reply,WAIT_FULL,'dentro da janela a mensagem de espera não volta');
  assert.equal(new Set(replies).size,replies.length,'nenhuma resposta idêntica a outra');
  assert.match(replies[1],/16:30/,'a resposta cita o horário que o cliente mandou');
  assert.match(replies[2],/confirmar/i);

  advance(t,WINDOW_MS+MINUTE);
  const refreshed=await say(w,c,'já liberou?');
  assert.match(refreshed.text,WAIT_FULL,'passada a janela, a mensagem completa volta uma vez');
  const right=await say(w,c,'alguma novidade?');
  assert.doesNotMatch(right.text,WAIT_FULL);
  const all=w.store.all("SELECT body FROM messages WHERE conversation_id=? AND direction='out'",c.id).map(m=>m.body);
  assert.equal(all.filter(body=>WAIT_FULL.test(body)).length,1,'a mensagem completa saiu uma vez no período');
});

test('5e) the pending review does not swallow MENU, a human request, hours or a price question',async t=>{
  const w=world(t,{plan:scriptedPlan}),ctx=demoCustomer(w),{c}=ctx;
  pendingReview(w,ctx);
  advance(t,MINUTE);
  const hours=await say(w,c,'qual o horário de funcionamento?');
  assert.match(hours.text,/\d{2}:\d{2}|\d{1,2}h/);
  assert.doesNotMatch(hours.text,WAIT_FULL);
  const price=await say(w,c,'quanto custa a lavagem?');
  assert.match(price.text,/R\$ 45,00/);
  const menu=await say(w,c,'MENU');
  assert.match(menu.text,/1 · 🔧 Manutenção ou revisão/);
  assert.match(menu.text,/pendente de conferência/);
  const human=await say(w,c,'quero falar com um atendente');
  assert.match(human.text,/Vou encaminhar você para a equipe/);
  assert.equal(w.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,1);
});

// ---------------------------------------------------------------- 6) motorcycle registration without commas

test('6a) a motorcycle typed as "Honda CG 160 2022" (no commas) is understood and confirmed before it is saved',async t=>{
  const w=world(t),{c,customer}=demoCustomer(w,{vehicles:false});
  const ask=await say(w,c,'quero agendar a lavagem');
  assert.match(ask.text,/Qual é o modelo da sua moto/);
  const understood=await say(w,c,'Honda CG 160 2022');
  assert.match(understood.text,/Entendi: Honda CG 160, 2022\. Está certo\?/);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM vehicles WHERE customer_id=?',customer.id).n,0,'só salva depois do "sim"');
  const saved=await say(w,c,'sim');
  const vehicle=w.store.one('SELECT * FROM vehicles WHERE customer_id=?',customer.id);
  assert.equal(vehicle.model,'Honda CG 160');
  assert.equal(vehicle.year,'2022');
  assert.match(saved.text,/Para qual data/);
});

test('6b) other natural formats: with commas, without brand, inside a sentence, wrong year ignored, and "sim" is not a motorcycle',async t=>{
  const cases=[['Honda, CG 160, 2022','Honda CG 160','2022'],['CG 160 2022','CG 160','2022'],['minha moto é uma Honda CG 160 2022','Honda CG 160','2022'],['Yamaha Factor 150','Yamaha Factor 150',''],['2021 Honda Biz 125','Honda Biz 125','2021'],['Honda CG 160 ano 2022','Honda CG 160','2022']];
  for(const [typed,model,year] of cases){
    const w=world(t),{c,customer}=demoCustomer(w,{vehicles:false});
    await say(w,c,'quero agendar a lavagem');
    const understood=await say(w,c,typed);
    assert.match(understood.text,new RegExp(`Entendi: ${model}${year?`, ${year}`:''}\\. Está certo\\?`),typed);
    await say(w,c,'sim');
    const vehicle=w.store.one('SELECT * FROM vehicles WHERE customer_id=?',customer.id);
    assert.deepEqual([vehicle?.model,vehicle?.year],[model,year],typed);
  }
  const w=world(t),{c,customer}=demoCustomer(w,{vehicles:false});
  await say(w,c,'quero agendar a lavagem');
  const refused=await say(w,c,'sim');
  assert.match(refused.text,/marca|modelo/i);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM vehicles WHERE customer_id=?',customer.id).n,0,'"sim" não vira uma moto chamada sim');
  const old=await say(w,c,'Honda CG 160 1899');
  assert.match(old.text,/Entendi: Honda CG 160\. Está certo\?/,'ano fora de 1950..ano atual+1 não é aceito');
});

test('6c) the pre-registration of a real customer echoes what it understood from "Honda CG 160 2022"',async t=>{
  const w=world(t),customer=w.core.createCustomer({name:'5561982775972',phone:'5561982775972'}),c=w.bot.conversation(customer.id,'whatsapp','5561982775972@c.us');
  w.bot.message(c.id,'out','Olá! Envie MENU.',{engine:'fluxo'});
  await say(w,c,'quero agendar a lavagem');
  await say(w,c,'sim');
  await say(w,c,'João Silva');
  const model=await say(w,c,'Honda CG 160 2022');
  assert.match(model.text,/Entendi: Honda CG 160, 2022/);
  assert.match(model.text,/placa/i,'avança para a placa em vez de repetir o pedido da moto');
  const summary=await say(w,c,'pular');
  assert.match(summary.text,/Moto: Honda CG 160[\s\S]*Ano: 2022/);
});

// ---------------------------------------------------------------- extras

test('E1) a number outside the AI list repeats the question with the options and keeps the choice',async t=>{
  const w=world(t,{plan:scriptedPlan}),{c}=demoCustomer(w);
  await say(w,c,'quero agendar troca de óleo para segunda-feira');
  const outside=await say(w,c,'7');
  assert.match(outside.text,/1 · Yamaha MT-03 \(2024\)[\s\S]*2 · Honda CG 160 \(2022\)/);
  assert.doesNotMatch(outside.text,/Descreva o problema|Qual manutenção|Qual moto deseja atender/);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM quotes').n,0);
  const zero=await say(w,c,'0');
  assert.match(zero.text,/1 · Yamaha MT-03/);
  const ok=await say(w,c,'1');
  assert.match(ok.text,/Para qual data/,'ordem aprovada: escolhida a moto, a Lara pergunta a data');
  assert.equal(stateOf(w,c).vehicleId,w.store.one("SELECT id FROM vehicles WHERE model='Yamaha MT-03'").id);
});

test('E2) a number outside the rule-based vehicle list repeats the vehicle question and keeps the booking',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  await say(w,c,'quero agendar a lavagem');
  const outside=await say(w,c,'9');
  assert.match(outside.text,/Qual moto deseja atender\?[\s\S]*1 · Yamaha MT-03[\s\S]*2 · Honda CG 160/);
  assert.equal(stateOf(w,c).stage,'vehicle');
  assert.equal(stateOf(w,c).serviceId,'wash');
  const outsideService=(setState(w,c,{stage:'service'}),await say(w,c,'99'));
  assert.match(outsideService.text,/Qual serviço deseja agendar\?[\s\S]*1 · /);
  assert.equal(stateOf(w,c).stage,'service');
});

test('E3) the motorcycle can also be chosen by name in the rule-based list',async t=>{
  const w=world(t),{c,mt}=demoCustomer(w);
  await say(w,c,'quero agendar a lavagem');
  const byName=await say(w,c,'Yamaha MT-03');
  assert.match(byName.text,/Para qual data/);
  assert.equal(stateOf(w,c).vehicleId,mt.id);
});

test('E4) a customer who already has motorcycles is offered them first when the AI asks for a registration',async t=>{
  const w=world(t,{plan:()=>({action:'registration'})}),{c}=demoCustomer(w);
  const offer=await say(w,c,'quero agendar a lavagem da minha moto');
  assert.match(offer.text,/1 · Yamaha MT-03[\s\S]*2 · Honda CG 160[\s\S]*3 · Cadastrar outra moto/);
  assert.doesNotMatch(offer.text,/informe marca, modelo e ano/i);
  const registered=await say(w,c,'3');
  assert.match(registered.text,/marca|modelo/i,'só ao escolher "cadastrar outra moto" o cadastro começa');
  const understood=await say(w,c,'Honda Biz 125 2020');
  assert.match(understood.text,/Entendi: Honda Biz 125, 2020\. Está certo\?/);
  const resumed=await say(w,c,'sim');
  assert.match(resumed.text,/Para qual data/,'o pedido original (lavagem) continua depois do cadastro');
  assert.equal(w.store.one('SELECT COUNT(*) n FROM vehicles').n,3);
});

test('E4b) an explicit request to register another motorcycle starts the registration right away (demo customer) and ends with the motorcycle saved',async t=>{
  const w=world(t,{plan:()=>({action:'registration'})}),{c}=demoCustomer(w);
  const start=await say(w,c,'quero cadastrar outra moto');
  assert.match(start.text,/informe marca, modelo e ano/i);
  const understood=await say(w,c,'Honda Biz 125 2020');
  assert.match(understood.text,/Entendi: Honda Biz 125, 2020\. Está certo\?/);
  const saved=await say(w,c,'sim');
  assert.match(saved.text,/Moto Honda Biz 125 · 2020 cadastrada/);
  assert.deepEqual(stateOf(w,c),{});
});

test('E10) when the AI cannot continue after the choice, the rule-based steps use what the number already settled',async t=>{
  const plan=(world,conversation,text)=>{
    if(/^Escolhi a opção/.test(text))return null;
    if(/escolher o serviço/.test(text))return {action:'reply',text:'Qual serviço?\n1 · Troca de óleo\n2 · Lavagem\nResponda com o número.'};
    return scriptedPlan(world,conversation,text);
  };
  const w=world(t,{plan}),{c,cg,mt}=demoCustomer(w);
  await say(w,c,'quero agendar troca de óleo para segunda-feira');
  const oil=await say(w,c,'2');
  assert.match(oil.text,/Para qual data/,'ordem aprovada: escolhida a moto, a Lara pergunta a data');
  assert.equal(stateOf(w,c).vehicleId,cg.id);
  assert.equal(stateOf(w,c).serviceId,'oil');
  assert.equal(flowsOf(w).length,0,'a conferência só é pedida depois do CONFIRMAR do horário');
  await say(w,c,'desisto');

  await say(w,c,'quelo agendar a lavagem');
  const wash=await say(w,c,'1');
  assert.match(wash.text,/Para qual data/);
  assert.equal(stateOf(w,c).vehicleId,mt.id);
  await say(w,c,'desisto');

  await say(w,c,'quero escolher o serviço');
  const service=await say(w,c,'2');
  assert.match(service.text,/Qual moto deseja atender\?/);
  assert.equal(stateOf(w,c).serviceId,'wash');
});

test('E5) main-menu numbers still work when there is no pending question (2 → quote, 1 → maintenance)',async t=>{
  const w=world(t),{c}=demoCustomer(w);
  const quote=await say(w,c,'2');
  assert.match(quote.text,/Qual moto deseja atender\?/);
  const description=await say(w,c,'1');
  assert.match(description.text,/Descreva o problema/);
  setState(w,c,{});
  const maintenance=await say(w,c,'1');
  assert.match(maintenance.text,/Qual manutenção ou revisão deseja\?/);
});

test('E6) cancelling a marked appointment keeps working; the ambiguity with a pending step asks which one',async t=>{
  const w=world(t,{plan:scriptedPlan}),{c,customer,mt}=demoCustomer(w);
  const appointment=w.core.book({customer_id:customer.id,vehicle_id:mt.id,service_id:'wash',day:'2026-12-14',time:'09:00'});
  w.bot.serviceFlow.booked(conversationOf(w,c),appointment);

  const proposal=await say(w,c,'cancelar meu agendamento de amanhã');
  assert.match(proposal.text,new RegExp(`Cancelar agendamento ${appointment.code}`));
  assert.match(proposal.text,/CONFIRMAR/);
  assert.equal(w.store.one('SELECT status FROM appointments WHERE id=?',appointment.id).status,'confirmed','só cancela depois do CONFIRMAR');
  const done=await say(w,c,'confirmar');
  assert.match(done.text,/cancelado/);
  assert.equal(w.store.one('SELECT status FROM appointments WHERE id=?',appointment.id).status,'cancelled');

  const another=w.core.book({customer_id:customer.id,vehicle_id:mt.id,service_id:'wash',day:'2026-12-15',time:'09:00'});
  w.bot.serviceFlow.booked(conversationOf(w,c),another);
  const guidance=await say(w,c,'cancela');
  assert.match(guidance.text,new RegExp(`CANCELAR ${another.code}`),'sem pendência, indica como cancelar o agendamento marcado');
  assert.equal(w.store.one('SELECT status FROM appointments WHERE id=?',another.id).status,'confirmed');

  setState(w,c,{stage:'day',purpose:'booking',serviceId:'wash',vehicleId:mt.id});
  const ask=await say(w,c,'cancela');
  assert.match(ask.text,new RegExp(`CANCELAR ${another.code}`),'pendência E agendamento: pergunta qual');
  assert.match(ask.text,/CANCELAR[\s\S]*em andamento|agora/i);
  assert.equal(stateOf(w,c).stage,'day','nada foi cancelado ainda');
  const pending=await say(w,c,'cancela, deixa pra lá');
  assert.match(pending.text,/encerrad/i);
  assert.deepEqual(stateOf(w,c),{});
  assert.equal(w.store.one('SELECT status FROM appointments WHERE id=?',another.id).status,'confirmed','o agendamento marcado não foi tocado');
});

test('E7) the AI path also lets the exact word CANCELAR (and natural phrases) leave a proposal waiting for CONFIRMAR',async t=>{
  const w=world(t,{plan:(world,conversation,text)=>/^quero reservar/.test(text)?{action:'book',serviceId:'wash',vehicleId:world.store.one('SELECT id FROM vehicles WHERE customer_id=?',conversation.customer_id).id,day:'2026-12-14',time:'09:00'}:null}),{c}=demoCustomer(w);
  const proposal=await say(w,c,'quero reservar a lavagem segunda às 9');
  assert.match(proposal.text,/CONFIRMAR/);
  assert.equal(stateOf(w,c).stage,'aiConfirm');
  const out=await say(w,c,'esquece');
  assert.match(out.text,/descartada|encerrad/i);
  assert.deepEqual(stateOf(w,c),{});
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,0);
});

test('E8) MENU does not erase the pending question: a menu number then asks to RETOMAR, and RETOMAR brings the list back',async t=>{
  const w=world(t,{plan:scriptedPlan}),{c,cg}=demoCustomer(w);
  await say(w,c,'quero agendar troca de óleo para segunda-feira');
  const menu=await say(w,c,'MENU');
  assert.match(menu.text,/1 · 🔧 Manutenção ou revisão/);
  const digit=await say(w,c,'2');
  assert.match(digit.text,/continua pendente[\s\S]*RETOMAR/);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM quotes').n,0);
  const again=await say(w,c,'RETOMAR');
  assert.match(again.text,/1 · Yamaha MT-03 \(2024\)[\s\S]*2 · Honda CG 160 \(2022\)/);
  const picked=await say(w,c,'2');
  assert.match(picked.text,/Para qual data/,'ordem aprovada: escolhida a moto, a Lara pergunta a data');
  assert.equal(stateOf(w,c).vehicleId,cg.id);
});

test('E9) a free-text answer leaves the numbered question behind: a later number is the main menu again, and an old question expires',async t=>{
  const w=world(t,{plan:scriptedPlan}),{c}=demoCustomer(w);
  await say(w,c,'quero agendar troca de óleo para segunda-feira');
  const price=await say(w,c,'quanto custa a lavagem?');
  assert.match(price.text,/R\$ 45,00/);
  assert.equal(stateOf(w,c).pendingChoice,undefined);
  const menuTwo=await say(w,c,'2');
  assert.match(menuTwo.text,/Qual moto deseja atender\?/,'sem pergunta pendente, o 2 volta a ser o menu (orçamento)');

  setState(w,c,{});
  await say(w,c,'quero agendar troca de óleo para segunda-feira');
  advance(t,11*MINUTE);
  const expired=await say(w,c,'2');
  assert.match(expired.text,/Qual moto deseja atender\?/,'passados 10 minutos a pergunta caducou');
});

// ---------------------------------------------------------------- independent review fixes (M1-M4, L2, L6)

test('M1) a numbered list the AI writes in the read-only question stage is anchored: the digit answers the list, never the main menu',async t=>{
  const plan=(world,conversation,text)=>{
    const chosen=/^Escolhi a opção (\d+): (.+?)\. Pedido original: ([\s\S]*)$/.exec(text);
    if(chosen)return {action:'reply',text:`Boa escolha: ${chosen[2]} serve na sua moto.`};
    if(/pneu serve/i.test(text))return {action:'reply',text:'Posso indicar estes pneus:\n1 · Pneu Pirelli Diablo\n2 · Pneu Michelin Pilot\n\nResponda com o número.'};
    return null;
  };
  const w=world(t,{plan}),{c}=demoCustomer(w);
  const ask=await say(w,c,'6');
  assert.match(ask.text,/Qual é a sua dúvida/);
  assert.equal(stateOf(w,c).stage,'aiQuestion');
  const list=await say(w,c,'qual pneu serve na minha moto?');
  assert.match(list.text,/1 · Pneu Pirelli Diablo[\s\S]*2 · Pneu Michelin Pilot/);
  assert.equal(stateOf(w,c).stage,'aiQuestion','continua na consulta informativa');
  assert.deepEqual(stateOf(w,c).pendingChoice.options.map(o=>o.label),['Pneu Pirelli Diablo','Pneu Michelin Pilot']);
  const answer=await say(w,c,'2');
  assert.match(answer.text,/Boa escolha: Pneu Michelin Pilot serve/,'o 2 é o item 2 da lista, não o item 2 do menu');
  assert.doesNotMatch(answer.text,/Qual moto deseja atender\?/);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM quotes').n,0);
  assert.equal(stateOf(w,c).pendingChoice,undefined,'a pergunta foi respondida');
  const menu=await say(w,c,'2');
  assert.match(menu.text,/Qual moto deseja atender\?/,'sem pergunta pendente, o número volta a ser o menu');
});

test('M1b) the choice made in the read-only stage stays read-only: the AI cannot start or change a service from it',async t=>{
  const plan=(world,conversation,text)=>{
    if(/^Escolhi a opção/.test(text)){
      const vehicle=world.store.one('SELECT id FROM vehicles WHERE customer_id=? ORDER BY rowid',conversation.customer_id);
      return {action:'service_request',serviceId:'wash',vehicleId:vehicle.id};
    }
    if(/pneu serve/i.test(text))return {action:'reply',text:'Posso indicar estes pneus:\n1 · Pneu Pirelli Diablo\n2 · Pneu Michelin Pilot\n\nResponda com o número.'};
    return null;
  };
  const w=world(t,{plan}),{c}=demoCustomer(w);
  await say(w,c,'6');
  await say(w,c,'qual pneu serve na minha moto?');
  const answer=await say(w,c,'1');
  assert.match(answer.text,/não iniciar ou alterar um atendimento/);
  assert.equal(flowsOf(w).length,0);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,0);
  assert.equal(stateOf(w,c).serviceId,undefined,'nenhum agendamento foi iniciado');
  assert.equal(stateOf(w,c).stage,'aiQuestion');
});

test('M2) two motorcycles of the same model: the option chosen by number applies the motorcycle of THAT option (plate), not the first of the model',async t=>{
  const plan=(world,conversation,text)=>{
    const chosen=/^Escolhi a opção (\d+): /.exec(text);
    if(chosen){ // the plan does not rebuild the motorcycle from the label: it only uses what the anchored question settled
      const option=customerContext(world.store,world.core,conversation).pendingQuestion?.options.find(o=>o.number===Number(chosen[1]));
      return option?.vehicleId?{action:'service_request',serviceId:'wash',vehicleId:option.vehicleId}:null;
    }
    if(/agendar a lavagem/i.test(text))return {action:'reply',text:'Qual moto você quer usar?\n1 · Honda CG 160 · ABC1D23\n2 · Honda CG 160 · XYZ9K88\n\nResponda com o número.'};
    return null;
  };
  const w=world(t,{plan}),{c,customer}=demoCustomer(w,{vehicles:false});
  const first=w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022',plate:'ABC1D23'});
  const second=w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022',plate:'XYZ9K88'});
  await say(w,c,'quero agendar a lavagem');
  assert.deepEqual(stateOf(w,c).pendingChoice.options.map(o=>o.vehicleId),[first.id,second.id]);
  const answer=await say(w,c,'2');
  assert.match(answer.text,/Para qual data/);
  assert.equal(stateOf(w,c).vehicleId,second.id,'a moto XYZ9K88, não a primeira do mesmo modelo');
});

test('M2b) two motorcycles of the same model listed without plate or id are ambiguous: no option is tied to a motorcycle by guesswork',async t=>{
  const plan=(world,conversation,text)=>/agendar a lavagem/i.test(text)?{action:'reply',text:'Qual moto você quer usar?\n1 · Honda CG 160\n2 · Honda CG 160\n\nResponda com o número.'}:null;
  const w=world(t,{plan}),{c,customer}=demoCustomer(w,{vehicles:false});
  w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022',plate:'ABC1D23'});
  w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022',plate:'XYZ9K88'});
  await say(w,c,'quero agendar a lavagem');
  assert.deepEqual(stateOf(w,c).pendingChoice.options.map(o=>o.vehicleId),[undefined,undefined]);
});

test('M3) a pending review of a service whose name has regex characters does not break the conversation',async t=>{
  const w=world(t),ctx=demoCustomer(w),{c}=ctx;
  for(const [id,name,request] of [['custom-pneu','Troca (pneu','quero agendar troca'],['custom-geral','Revisão *geral*','quero agendar revisão geral'],['custom-mais','Alinhamento + balanceamento [dianteiro]?','quero agendar alinhamento']]){
    w.store.run("INSERT INTO services(id,name,duration,price,resource_id,active,requires_stock_check) VALUES(?,?,45,5000,'mechanics',1,1)",id,name);
    pendingReview(w,ctx,id);
    const status=await say(w,c,'alguma novidade?');
    assert.match(status.text,/Ainda sem novidades/,name);
    const same=await say(w,c,request);
    assert.match(same.text,/Ainda sem novidades|aguardando a conferência/,`${name}: o mesmo serviço não abre um segundo pedido`);
    assert.doesNotMatch(same.text,/escolha como prosseguir/,name);
    const out=await say(w,c,'desisto');
    assert.match(out.text,/encerrad/i,name);
    assert.equal(flowsOf(w,'stock_pending').length,0,name);
  }
});

test('M4) "Aguardar!", "aguardar 🙏" and "pode aguardar." are the wait answer; punctuation and emoji do not change sim / hoje / amanhã either',async t=>{
  const w=world(t),ctx=demoCustomer(w),{c}=ctx;
  pendingReview(w,ctx);
  for(const phrase of ['Aguardar!','aguardar 🙏','pode aguardar.','Vou aguardar...','AGUARDO!!','Aguardo sim 🙏']){
    const answer=await say(w,c,phrase);
    assert.match(answer.text,/Combinado! Sigo aguardando/,phrase);
    assert.equal(flowsOf(w,'stock_pending').length,1,phrase);
  }
  for(const phrase of ['Sim!','sim 🙏','Ok.','Pode ser!','Fechado 🙏'])assert.match((await say(w,c,phrase)).text,/Ainda não há nada para confirmar/,phrase);
  for(const phrase of ['Hoje!','hoje 🙏','Amanhã.','amanhã!!','segunda-feira!','14/12.'])assert.match((await say(w,c,phrase)).text,/Ainda não consigo reservar essa data/,phrase);
  assert.equal(flowsOf(w,'stock_pending').length,1);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM appointments').n,0);
  assert.equal(w.store.one('SELECT COUNT(*) n FROM quotes').n,0);
});

test('L6) "Não, quero mais" is not a cancellation; the natural cancellation does not fire on sentences that only contain its words',async t=>{
  for(const phrase of ['Não, quero mais','não, quero mais!','Nao. preciso mais','não quero mais esperar','desisto de esperar','não esqueça de trazer a moto','não vou querer o óleo, quero pneus','sim, cancela','quero mais um pneu'])assert.equal(isCancelIntent(phrase),false,phrase);
  for(const phrase of ['não quero mais','NÃO QUERO MAIS.','Cancela, deixa pra lá','desisto','esquece'])assert.equal(isCancelIntent(phrase),true,phrase);
  const w=world(t),ctx=demoCustomer(w),{c}=ctx;
  pendingReview(w,ctx);
  for(const phrase of ['Não, quero mais','não quero mais esperar','desisto de esperar','não esqueça de trazer a moto','não vou querer o óleo, quero pneus','sim, cancela']){
    const answer=await say(w,c,phrase);
    assert.doesNotMatch(answer?.text||'',/Atendimento encerrado|Solicitação encerrada/,phrase);
    assert.equal(flowsOf(w,'stock_pending').length,1,`${phrase}: o pedido continua aguardando a equipe`);
  }
});

test('L2) migration: the ALTER and the UPDATE of requires_stock_check are one transaction, so a failure between them leaves nothing half done and the next start finishes it',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-migration-tx-'));
  t.after(()=>{try{fs.rmSync(directory,{recursive:true,force:true});}catch{}});
  const old=createStore(directory);
  old.db.exec('ALTER TABLE services DROP COLUMN requires_stock_check');
  old.db.exec("CREATE TRIGGER block_services_update BEFORE UPDATE ON services BEGIN SELECT RAISE(ABORT,'falha simulada'); END");
  old.db.close();
  assert.throws(()=>createStore(directory),/falha simulada/);
  const probe=new DatabaseSync(path.join(directory,'motobot.sqlite'));
  assert.equal(probe.prepare('PRAGMA table_info(services)').all().some(column=>column.name==='requires_stock_check'),false,'o ALTER foi desfeito junto com o UPDATE que falhou');
  probe.exec('DROP TRIGGER block_services_update');
  probe.close();
  const migrated=createStore(directory);
  const flags=Object.fromEntries(migrated.all('SELECT id,requires_stock_check n FROM services').map(row=>[row.id,row.n]));
  assert.deepEqual(flags,{oil:1,review:1,maintenance:1,complex:1,wash:0,estimate:0,tires:1});
  migrated.run("UPDATE services SET requires_stock_check=0 WHERE id='oil'");
  migrated.db.close();
  const again=createStore(directory);
  assert.equal(again.one("SELECT requires_stock_check n FROM services WHERE id='oil'").n,0,'idempotente: reabrir não refaz a migração');
  again.db.close();
});

// ---------------------------------------------------------------- services flag, migration and settings (API level, real time)

const PASSWORD='senha-bem-longa-123';
class FakeClient extends EventEmitter{async initialize(){}async destroy(){}async logout(){}}

async function bootCompany(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-api-')),store=createStore(directory),auth=createAuth(store);
  for(const [email,role] of [['gerente@oficina.test','manager'],['atendente@oficina.test','attendant'],['mecanico@oficina.test','mechanic']])auth.createUser({name:role,email,password:PASSWORD,role});
  const runtime=createApp(store,{clientFactory:()=>new FakeClient()}),server=createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await runtime.wa.stop();await new Promise(resolve=>server.close(resolve));store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  async function as(email){
    const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password:PASSWORD})});
    assert.equal(login.status,200,email);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    return (url,method='GET',body)=>fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  }
  return {as,store,core:runtime.core};
}

test('7a) /api/services: requires_stock_check is validated, defaults to OFF for new services and is kept when an edit omits it',async t=>{
  const {as,store}=await bootCompany(t);
  for(const email of ['gerente@oficina.test','atendente@oficina.test']){
    const call=await as(email),tag=randomUUID().slice(0,8);
    const created=await call('/api/services','POST',{name:'Serviço '+tag,duration:30,price:3000,resource_id:'mechanics'});
    assert.equal(created.status,200,email);
    const id=(await created.json()).id;
    assert.equal(store.one('SELECT requires_stock_check n FROM services WHERE id=?',id).n,0,'novo serviço: desligado');
    assert.equal((await call('/api/services','POST',{id,name:'Serviço '+tag,duration:30,price:3000,resource_id:'mechanics',requires_stock_check:true})).status,200);
    assert.equal(store.one('SELECT requires_stock_check n FROM services WHERE id=?',id).n,1);
    assert.equal((await call('/api/services','POST',{id,name:'Serviço '+tag+' revisto',duration:30,price:3000,resource_id:'mechanics'})).status,200);
    assert.equal(store.one('SELECT requires_stock_check n FROM services WHERE id=?',id).n,1,'editar sem o campo não desliga a conferência');
    assert.equal((await call('/api/services','POST',{id,name:'Serviço '+tag,duration:30,price:3000,resource_id:'mechanics',requires_stock_check:false})).status,200);
    assert.equal(store.one('SELECT requires_stock_check n FROM services WHERE id=?',id).n,0);
    for(const invalid of ['sim',1,null,{}])assert.equal((await call('/api/services','POST',{id,name:'Serviço '+tag,duration:30,price:3000,resource_id:'mechanics',requires_stock_check:invalid})).status,400,JSON.stringify(invalid));
    const state=await (await call('/api/state')).json();
    assert.equal(state.services.find(s=>s.id===id).requires_stock_check,0,'a tela recebe o campo');
    assert.equal(state.services.find(s=>s.id==='oil').requires_stock_check,1);
    assert.equal(state.services.find(s=>s.id==='wash').requires_stock_check,0);
  }
  assert.equal((await (await as('mecanico@oficina.test'))('/api/services','POST',{name:'Intruso',duration:30,price:1,resource_id:'mechanics',requires_stock_check:true})).status,403);
});

test('7b) migration: an existing company keeps the stock check on every service except wash and assessment, and adds the column once',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-migration-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const old=createStore(directory);
  old.db.exec('ALTER TABLE services DROP COLUMN requires_stock_check'); // the schema of a database created before this change
  old.run("INSERT INTO services(id,name,duration,price,resource_id,active) VALUES('custom','Serviço da oficina',45,5000,'mechanics',1)");
  old.db.close();
  const migrated=createStore(directory);
  const flags=Object.fromEntries(migrated.all('SELECT id,requires_stock_check n FROM services').map(row=>[row.id,row.n]));
  assert.deepEqual(flags,{oil:1,review:1,maintenance:1,complex:1,wash:0,estimate:0,tires:1,custom:1});
  migrated.run("UPDATE services SET requires_stock_check=0 WHERE id='oil'");
  migrated.db.close();
  const again=createStore(directory);
  assert.equal(again.one("SELECT requires_stock_check n FROM services WHERE id='oil'").n,0,'reabrir não refaz a migração');
  again.db.close();
});

test('7c) stockCheckTimeoutMinutes is not editable by the manager (400, Painel mestre only) nor by the attendant (403)',async t=>{
  const {as,store}=await bootCompany(t);
  const refused=await (await as('gerente@oficina.test'))('/api/settings','PATCH',{stockCheckTimeoutMinutes:10});
  assert.equal(refused.status,400);
  assert.equal((await refused.json()).error,'Esta configuração é feita no Painel mestre.');
  assert.equal((await (await as('atendente@oficina.test'))('/api/settings','PATCH',{stockCheckTimeoutMinutes:10})).status,403);
  assert.equal(store.settings().stockCheckTimeoutMinutes,30,'nada mudou');
});

test('7d) master panel: stockCheckTimeoutMinutes is read and edited per company, 5 to 1440 minutes, with an audit record',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-booking-master-')),platform=createPlatform(directory,{noAutoStart:true,env:{}}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(directory,{recursive:true,force:true});});
  const headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const api=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
  const today=new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
  const plan=platform.plans.create({name:'Plano T',monthly:100,setup_fee:0,trial_days:0,modules:['inbox'],limits:{users:null,bots:null}});
  const company=platform.provision({name:'Oficina Prazo',slug:'oficina-prazo',joined_on:today,plan_id:plan.id,trial_ends_on:null});
  const url=`/workshops/${company.id}/settings`;
  assert.equal((await (await api(url)).json()).stockCheckTimeoutMinutes,30,'padrão 30');
  const saved=await api(url,'PATCH',{stockCheckTimeoutMinutes:45});
  assert.equal(saved.status,200);
  assert.equal((await saved.json()).stockCheckTimeoutMinutes,45);
  assert.equal((await (await api(url)).json()).stockCheckTimeoutMinutes,45);
  for(const edge of [5,1440])assert.equal((await api(url,'PATCH',{stockCheckTimeoutMinutes:edge})).status,200,String(edge));
  for(const invalid of [4,1441,0,-1,30.5,'30',null,'abc'])assert.equal((await api(url,'PATCH',{stockCheckTimeoutMinutes:invalid})).status,400,JSON.stringify(invalid));
  assert.equal((await (await api(url)).json()).stockCheckTimeoutMinutes,1440,'valores inválidos não alteram');
  const audit=await (await api(`/workshops/${company.id}/audit`)).json();
  assert.ok(audit.audit.some(row=>row.action==='settings_saved'&&/stockCheckTimeoutMinutes/.test(row.entity||'')),'a alteração fica na auditoria');
});