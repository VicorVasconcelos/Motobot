import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createBot} from '../server/bot.js';
import {isUserFacing} from '../server/errors.js';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createGrowth} from '../server/growth.js';
import {createMemory} from '../server/memory.js';
import {createPrivacy} from '../server/privacy.js';
import {parseTime,isConfirmation} from '../server/core.js';

function setup(t,{plan,withMemory=false,stockCheck=[]}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-bot-'));
  const store=createStore(directory),core=createCore(store),growth=createGrowth(store,core);
  // The stock check is configured per service (requires_stock_check): these tests exercise it on the services they list.
  for(const serviceId of stockCheck)store.run('UPDATE services SET requires_stock_check=1 WHERE id=?',serviceId);
  const privacy=withMemory?createPrivacy(store,{basePath:'/',publicUrl:'https://motobot.example.test'}):undefined,memory=withMemory?createMemory(store,privacy):undefined;
  const ai={plan:plan||(async()=>({action:'reply',text:'A revisão cadastrada custa R$ 450,00.'})),reply:async()=>null};
  const bot=createBot(store,core,ai,growth,()=>true,privacy,memory);
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {store,core,growth,bot,privacy,memory};
}

function customer(core,name='Cliente Teste',phone='5511999999999'){
  return core.createCustomer({name,phone});
}

test('welcome is personalized once and greetings return the numbered menu',async t=>{
  const {store,core,bot}=setup(t),cst=customer(core,'Marina Costa');
  store.run('INSERT INTO customer_profiles(customer_id,status,confirmed_at) VALUES(?,?,?)',cst.id,'confirmed',new Date().toISOString());
  const conversation=bot.conversation(cst.id,'whatsapp');

  const first=await bot.respond(conversation.id,'Olá, bom dia');
  assert.match(first.text,/Olá, Marina! Seja bem-vindo\(a\) à/);
  assert.match(first.text,/Sou a Lara/);
  assert.match(first.text,/1 · 🔧 Manutenção ou revisão[\s\S]*6 · 💬 Outras dúvidas/);
  bot.message(conversation.id,'out',first.text,{engine:first.engine});

  const repeat=await bot.respond(conversation.id,'Oi, Lara!');
  assert.match(repeat.text,/1 · 🔧 Manutenção ou revisão/);
  assert.doesNotMatch(repeat.text,/Sou a Lara|Seja bem-vindo/);
});

test('MENU preserves an in-progress booking and cancellation remains explicit',async t=>{
  const {store,core,bot}=setup(t),cst=customer(core),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp'),pending={stage:'day',purpose:'booking',serviceId:'oil',vehicleId:vehicle.id};
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(pending),conversation.id);

  for(const text of ['menu','Menu',' MENU!!! ','m\u200Benu']){
    const menu=await bot.respond(conversation.id,text);
    assert.match(menu.text,/1 · 🔧 Manutenção ou revisão/);
  }
  assert.equal(JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json).stage,'day');

  const selectingOtherFlow=await bot.respond(conversation.id,'lavagem');
  assert.match(selectingOtherFlow.text,/Envie RETOMAR para continuar/);
  assert.equal(JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json).stage,'day');

  const cancelled=await bot.respond(conversation.id,'CANCELAR');
  assert.match(cancelled.text,/encerrada/);
  assert.deepEqual(JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json),{});
});

test('menu choices cannot replace a pending step and RETOMAR restores its prompt',async t=>{
  const {store,core,bot}=setup(t),cst=customer(core),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp');
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'day',purpose:'booking',serviceId:'oil',vehicleId:vehicle.id}),conversation.id);

  await bot.respond(conversation.id,'MENU');
  const choice=await bot.respond(conversation.id,'1');
  assert.match(choice.text,/Envie RETOMAR para continuar/);
  const resumed=await bot.respond(conversation.id,'RETOMAR');
  assert.match(resumed.text,/Para qual data\?/);
  assert.equal(JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json).stage,'day');
});

test('booking confirmation requires the explicit CONFIRMAR word',async t=>{
  const {store,core,bot}=setup(t),cst=customer(core),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp');
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'confirm',purpose:'booking',serviceId:'oil',vehicleId:vehicle.id,day:'2099-01-01',time:'09:00'}),conversation.id);

  const numeric=await bot.respond(conversation.id,'1');
  assert.match(numeric.text,/Digite CONFIRMAR para reservar/);
  assert.equal(JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json).stage,'confirm');
  assert.equal(store.one("SELECT COUNT(*) AS count FROM appointments WHERE customer_id=? AND status='confirmed'",cst.id).count,0);
});

test('a human request works during a pending step and greeting exposes the menu during stock review',async t=>{
  const {core,bot,store}=setup(t),cst=customer(core),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp');
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'day',purpose:'booking',serviceId:'oil',vehicleId:vehicle.id}),conversation.id);

  const handoff=await bot.respond(conversation.id,'Quero falar com um atendente');
  assert.match(handoff.text,/Vou encaminhar você para a equipe/);
  assert.equal(store.one('SELECT human FROM conversations WHERE id=?',conversation.id).human,1);

  store.run('UPDATE conversations SET human=0,state_json=? WHERE id=?','{}',conversation.id);
  const pending=bot.serviceFlow.gate(core.required('conversations',conversation.id),{serviceId:'oil',vehicleId:vehicle.id});
  assert.match(pending.text,/equipe vai conferir/);
  assert.doesNotMatch(pending.text,/Sou a Lara/);
  const greeting=await bot.respond(conversation.id,'Oi, Lara');
  assert.match(greeting.text,/1 · 🔧 Manutenção ou revisão/);
  assert.match(greeting.text,/pendente de conferência/);
  const flow=bot.serviceFlow.current(core.required('conversations',conversation.id));
  assert.equal(flow.status,'stock_pending');

  const review=bot.serviceFlow.review(flow.id,{result:'unavailable',notes:'Não há peça compatível disponível.'},'attendant');
  assert.match(review.reply,/Infelizmente não temos o produto desejado/);
  assert.match(store.one('SELECT body FROM flow_notifications WHERE flow_id=?',flow.id).body,/Envie MENU para voltar ao menu principal/);
});

test('a date-stage question uses read-only data and keeps the booking step',async t=>{
  const {store,core,bot}=setup(t),cst=customer(core),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp');
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'day',purpose:'booking',serviceId:'oil',vehicleId:vehicle.id}),conversation.id);

  const answer=await bot.respond(conversation.id,'Qual é o preço do óleo?');
  assert.match(answer.text,/R\$ 450,00/);
  assert.match(answer.text,/Para continuar o agendamento/);
  assert.equal(JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json).stage,'day');
});

test('the wash menu choice asks for date and time first and enters the human-review flow only after the customer confirms',async t=>{
  const {core,bot,store}=setup(t,{stockCheck:['wash']}),cst=customer(core),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp');

  await bot.respond(conversation.id,'5');
  assert.equal(JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json).serviceId,'wash');
  const asked=await bot.respond(conversation.id,'1');
  assert.match(asked.text,/Para qual data/);
  assert.equal(store.one('SELECT COUNT(*) AS count FROM service_flows').count,0,'a conferência só é pedida depois do CONFIRMAR do horário');
  await bot.respond(conversation.id,'01/01/2099');
  await bot.respond(conversation.id,'as 10:00');
  const next=await bot.respond(conversation.id,'CONFIRMAR');
  assert.match(next.text,/equipe vai conferir/);
  assert.doesNotMatch(next.text,/Horários disponíveis/);
  assert.equal(bot.serviceFlow.current(core.required('conversations',conversation.id)).status,'stock_pending');
});

test('a direct wash request exits informational mode and asks which motorcycle to use',async t=>{
  const {core,bot,store}=setup(t),cst=customer(core),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp');
  store.run('INSERT INTO customer_profiles(customer_id,status,confirmed_at) VALUES(?,?,?)',cst.id,'confirmed',new Date().toISOString());
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'aiQuestion'}),conversation.id);

  const answer=await bot.respond(conversation.id,'quero lavar outra moto');
  assert.match(answer.text,/Qual moto deseja atender\?/);
  assert.match(answer.text,/NOVA · Cadastrar outra moto/);
  assert.equal(JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json).serviceId,'wash');
});

test('a confirmed customer can register another motorcycle using a natural-language request',async t=>{
  const {core,bot,store}=setup(t),cst=customer(core,'Marina Costa');
  core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  store.run('INSERT INTO customer_profiles(customer_id,status,confirmed_at) VALUES(?,?,?)',cst.id,'confirmed',new Date().toISOString());
  const conversation=bot.conversation(cst.id,'whatsapp');
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'aiQuestion'}),conversation.id);

  const consent=await bot.respond(conversation.id,'quero cadastrar outra moto');
  assert.match(consent.text,/registrar uma moto adicional/);
  const modelPrompt=await bot.respond(conversation.id,'SIM');
  assert.match(modelPrompt.text,/marca e o modelo da sua moto/);
  await bot.respond(conversation.id,'Yamaha Factor 150 2024');
  await bot.respond(conversation.id,'PULAR');
  const saved=await bot.respond(conversation.id,'CONFIRMAR');

  assert.match(saved.text,/Moto adicional registrada para Marina: Yamaha Factor 150 · 2024/);
  assert.equal(store.one('SELECT COUNT(*) AS count FROM vehicles WHERE customer_id=?',cst.id).count,2);
});

test('free-question menu rejects side-effect plans and does not create service requests',async t=>{
  const {store,core,bot}=setup(t,{plan:async()=>({action:'service_request',serviceId:'oil',vehicleId:'unneeded'})});
  const cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');

  await bot.respond(conversation.id,'6');
  const answer=await bot.respond(conversation.id,'Quero agendar uma revisão');
  assert.match(answer.text,/não iniciar ou alterar um atendimento/);
  assert.equal(store.one('SELECT COUNT(*) AS count FROM service_flows').count,0);
});

function reviewedConfirmation(env,cst,conversation,{serviceId='oil',time='09:00',day='2099-01-01'}={}){
  const vehicle=env.store.one('SELECT * FROM vehicles WHERE customer_id=?',cst.id),current=env.core.required('conversations',conversation.id);
  env.bot.serviceFlow.gate(current,{serviceId,vehicleId:vehicle.id});
  const flow=env.bot.serviceFlow.current(current);
  env.bot.serviceFlow.review(flow.id,{result:'available',notes:'Peças conferidas e disponíveis.'},'attendant');
  env.store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'confirm',purpose:'booking',serviceId,vehicleId:vehicle.id,day,time}),conversation.id);
  return vehicle;
}
const stateOf=(store,conversation)=>JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json);

test('promotional messages are asked once after the first booking and sent only after explicit opt-in',async t=>{
  const env=setup(t),{store,core,growth,bot}=env;
  async function registerAndChoose(name,phone,choice,time){
    const cst=customer(core,name,phone),conversation=bot.conversation(cst.id,'whatsapp');
    async function turn(text){
      const answer=await bot.respond(conversation.id,text);
      if(answer)bot.message(conversation.id,'out',answer.text,{engine:answer.engine});
      return answer;
    }
    assert.equal(growth.preferences(cst.id).marketing,0);
    await turn('Olá');
    await turn('SIM');
    await turn(name);
    await turn('Honda CG 160');
    await turn('2022');
    await turn('PULAR');
    const saved=await turn('CONFIRMAR');
    assert.doesNotMatch(saved.text,/promoções/);
    assert.deepEqual(stateOf(store,conversation),{});

    reviewedConfirmation(env,cst,conversation,{time});
    const booked=await turn('CONFIRMAR');
    assert.match(booked.text,/Agendamento AG-/);
    assert.match(booked.text,/promoções/);
    assert.equal(stateOf(store,conversation).stage,'marketingConsent');
    await turn(choice);
    return growth.preferences(cst.id).marketing;
  }

  assert.equal(await registerAndChoose('Ana Lima','5511977777777','SIM','09:00'),1);
  assert.equal(await registerAndChoose('Bia Lima','5511966666666','NÃO','10:00'),0);
  assert.equal(await registerAndChoose('Caio Lima','5511955555555','1','11:00'),0);
});

test('the promotions question never traps the customer in the conversation',async t=>{
  const {store,core,growth,bot}=setup(t),cst=customer(core);
  core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp');
  bot.message(conversation.id,'out','Olá','fluxo');
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'marketingConsent',expiresAt:Date.now()+60000}),conversation.id);

  const answer=await bot.respond(conversation.id,'agendar');
  assert.match(answer.text,/Qual serviço deseja agendar\?/);
  assert.equal(growth.preferences(cst.id).marketing,0);
  assert.equal(stateOf(store,conversation).stage,'service');
});

test('CONFIRMAR is accepted with punctuation and courtesy words',async t=>{
  const env=setup(t),{store,core,bot}=env;
  assert.equal(isConfirmation('confirmar.'),true);
  assert.equal(isConfirmation('Pode confirmar!'),true);
  assert.equal(isConfirmation('sim'),false);
  const cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  reviewedConfirmation(env,cst,conversation);
  bot.message(conversation.id,'out','Confira',{engine:'fluxo'});

  const answer=await bot.respond(conversation.id,'confirmar.');
  assert.match(answer.text,/Agendamento AG-[A-Z0-9]{8} confirmado/);
  assert.equal(store.one("SELECT COUNT(*) AS count FROM appointments WHERE customer_id=? AND status='confirmed'",cst.id).count,1);
});

test('times are accepted in natural formats and unavailable times suggest the nearest free ones',async t=>{
  assert.equal(parseTime('16h30'),'16:30');
  assert.equal(parseTime('às 9'),'09:00');
  assert.equal(parseTime('9'),null);
  assert.equal(parseTime('amanhã'),null);

  const env=setup(t),{store,core,bot}=env;
  const cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp'),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  bot.message(conversation.id,'out','Horários','fluxo');
  const timeState={stage:'time',purpose:'booking',serviceId:'oil',vehicleId:vehicle.id,day:'2099-01-01'};
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(timeState),conversation.id);

  const suggestion=await bot.respond(conversation.id,'09:10');
  assert.match(suggestion.text,/30 em 30 minutos/);
  assert.match(suggestion.text,/08:30, 09:00, 09:30/);
  assert.equal(stateOf(store,conversation).stage,'time');

  const accepted=await bot.respond(conversation.id,'9h');
  assert.match(accepted.text,/Data: 01\/01\/2099 às 09:00/);
  assert.equal(stateOf(store,conversation).stage,'confirm');
});

test('a bare time after the AI listed slots continues the booking with the same service and date',async t=>{
  const {store,core,bot}=setup(t,{plan:async()=>({action:'slots',serviceId:'wash',day:'2099-01-01'})});
  const cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp'),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022',plate:'PBR1010'});
  bot.message(conversation.id,'out','Olá','fluxo');

  const listing=await bot.respond(conversation.id,'Que horários tem para lavagem?');
  assert.match(listing.text,/Horários disponíveis para Lavagem/);
  assert.equal(stateOf(store,conversation).pendingSlots.serviceId,'wash');

  const picked=await bot.respond(conversation.id,'16:30');
  assert.match(picked.text,/Lavagem/);
  assert.match(picked.text,/PBR1010/);
  assert.match(picked.text,/01\/01\/2099 às 16:30/);
  const state=stateOf(store,conversation);
  assert.equal(state.stage,'confirm');
  assert.equal(state.vehicleId,vehicle.id);
});

test('a time chosen after a slot query asks which motorcycle when there are several',async t=>{
  const {store,core,bot}=setup(t,{stockCheck:['wash'],plan:async()=>({action:'slots',serviceId:'wash',day:'2099-01-01'})});
  const cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  const first=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022',plate:'AAA1B23'});
  core.createVehicle({customer_id:cst.id,model:'Yamaha Factor 150',year:'2020',plate:'CCC4D56'});
  bot.message(conversation.id,'out','Olá','fluxo');

  await bot.respond(conversation.id,'Horários de lavagem?');
  const asked=await bot.respond(conversation.id,'às 10h');
  assert.match(asked.text,/Qual moto deseja atender\?/);
  assert.equal(stateOf(store,conversation).time,'10:00');

  const summary=await bot.respond(conversation.id,'1');
  assert.match(summary.text,/Confira: Lavagem[\s\S]*10:00/);
  assert.equal(store.one('SELECT COUNT(*) AS count FROM service_flows').count,0,'a conferência só é pedida depois do CONFIRMAR do horário');
  const confirm=await bot.respond(conversation.id,'CONFIRMAR');
  assert.match(confirm.text,/equipe vai conferir/);
  const flow=store.one('SELECT * FROM service_flows WHERE vehicle_id=?',first.id);
  assert.equal(flow.status,'stock_pending');
  assert.equal(flow.requested_day,'2099-01-01');
  assert.equal(flow.requested_time,'10:00');
});

test('a motorcycle can have several scheduled services at different times but never overlapping ones',t=>{
  const {store,core,bot}=setup(t,{stockCheck:['wash']}),cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  const vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022',plate:'PBR1010'});
  const current=core.required('conversations',conversation.id);

  bot.serviceFlow.gate(current,{serviceId:'oil',vehicleId:vehicle.id});
  const oilFlow=bot.serviceFlow.current(current);
  bot.serviceFlow.review(oilFlow.id,{result:'available',notes:'Peças disponíveis para a troca.'},'attendant');
  const oil=core.book({customer_id:cst.id,vehicle_id:vehicle.id,service_id:'oil',day:'2099-01-01',time:'09:00'});
  bot.serviceFlow.booked(current,oil);

  const washRequest=bot.serviceFlow.gate(current,{serviceId:'wash',vehicleId:vehicle.id});
  assert.match(washRequest.text,/equipe vai conferir/);
  assert.deepEqual(store.all('SELECT status FROM service_flows ORDER BY rowid').map(row=>row.status),['awaiting_arrival','stock_pending']);

  const times=core.slots('wash','2099-01-01',{vehicleId:vehicle.id}).map(slot=>slot.time);
  assert.equal(times.includes('09:00'),false);
  assert.equal(times.includes('09:30'),false);
  assert.equal(times.includes('10:00'),true);
  assert.throws(()=>core.book({customer_id:cst.id,vehicle_id:vehicle.id,service_id:'wash',day:'2099-01-01',time:'09:00'}),/já tem outro serviço agendado nesse horário/);
  assert.doesNotThrow(()=>core.book({customer_id:cst.id,vehicle_id:vehicle.id,service_id:'wash',day:'2099-01-01',time:'10:00'}));

  const status=bot.serviceFlow.before(current,'status');
  assert.match(status.text,/Troca de óleo: Agendado · aguardando chegada · 01\/01\/2099 às 09:00/);
  assert.match(status.text,/Lavagem: Aguardando conferência da equipe/);
});

test('a motorcycle with a service in progress cannot start another one until it is delivered',t=>{
  const {store,core,bot}=setup(t),cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  const vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022',plate:'PBR1010'});
  const today=new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
  const now=new Date().toISOString();
  function flow(status,serviceId,appointmentId=null){
    const id=`flow-${serviceId}-${status}`,service=core.required('services',serviceId);
    store.run('INSERT INTO service_flows(id,conversation_id,customer_id,vehicle_id,service_id,status,service_name,service_price,appointment_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,conversation.id,cst.id,vehicle.id,serviceId,status,service.name,service.price,appointmentId,now,now);
    return id;
  }
  store.run('INSERT INTO appointments(id,code,customer_id,vehicle_id,service_id,resource_id,day,start,end,status,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)','appointment-wash','AG-WASH0001',cst.id,vehicle.id,'wash','wash',today,1000,1030,'confirmed',0,now);
  flow('in_service','oil');
  const waiting=flow('awaiting_arrival','wash','appointment-wash');
  assert.throws(()=>bot.serviceFlow.change(waiting,{action:'start',etaMinutes:30},'attendant'),/já tem outro serviço em andamento/);
});

test('each customer can register up to three motorcycles and a plate identifies a single motorcycle',t=>{
  const {core}=setup(t),first=customer(core,'Ana','5511911111111'),second=customer(core,'Bia','5511922222222');
  core.createVehicle({customer_id:first.id,model:'Honda CG 160',plate:'PBR-1010'});
  core.createVehicle({customer_id:first.id,model:'Honda Biz 125'});
  core.createVehicle({customer_id:first.id,model:'Yamaha Factor 150'});

  assert.throws(()=>core.createVehicle({customer_id:first.id,model:'Honda XRE 300'}),/até 3 motos/);
  assert.throws(()=>core.createVehicle({customer_id:second.id,model:'Honda CG 160',plate:'pbr1010'}),/placa já está cadastrada/);
  assert.equal(core.createVehicle({customer_id:second.id,model:'Honda CG 160',plate:'PBR 1011'}).plate,'PBR1011');
});

test('the vehicle list stops offering NOVA at the limit of three motorcycles',async t=>{
  const {core,bot}=setup(t,{stockCheck:['wash']}),cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  for(const model of ['Honda CG 160','Honda Biz 125','Yamaha Factor 150'])core.createVehicle({customer_id:cst.id,model});
  bot.message(conversation.id,'out','Olá','fluxo');

  const list=await bot.respond(conversation.id,'lavagem');
  const next=await bot.respond(conversation.id,'1');
  assert.match(next.text,/Para qual data/,'escolhida a moto, a Lara segue para a data (a conferência só vem depois do CONFIRMAR)');
  assert.equal(list.text.includes('NOVA'),false);
  assert.match(list.text,/Qual moto deseja atender\?/);
});

test('a brand and engine size alone make the assistant ask for the motorcycle model',async t=>{
  const {store,core,bot}=setup(t),cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  async function turn(text){const answer=await bot.respond(conversation.id,text);if(answer)bot.message(conversation.id,'out',answer.text,{engine:answer.engine});return answer;}
  await turn('Olá');await turn('SIM');await turn('Marina Costa');

  const asked=await turn('Yamaha 150 CC');
  assert.match(asked.text,/não consigo identificar a moto/);
  assert.match(asked.text,/Qual é o modelo\?/);

  await turn('PULAR');await turn('2018');await turn('PBR 1010');
  const saved=await turn('CONFIRMAR');
  assert.match(saved.text,/Pré-cadastro de Marina salvo/);
  const vehicle=store.one('SELECT * FROM vehicles WHERE customer_id=?',cst.id);
  assert.equal(vehicle.plate,'PBR1010');
  assert.match(vehicle.notes,/confirmar com o cliente/);
});

test('registering a plate that already belongs to another customer asks for a different plate',async t=>{
  const {core,bot}=setup(t),owner=customer(core,'Dono','5511933333333'),cst=customer(core,'Marina','5511944444444');
  core.createVehicle({customer_id:owner.id,model:'Honda CG 160',plate:'PBR1010'});
  const conversation=bot.conversation(cst.id,'whatsapp');
  async function turn(text){const answer=await bot.respond(conversation.id,text);if(answer)bot.message(conversation.id,'out',answer.text,{engine:answer.engine});return answer;}
  for(const text of ['Olá','SIM','Marina Costa','Honda CG 160','2022'])await turn(text);
  await turn('PBR1010');

  const rejected=await turn('CONFIRMAR');
  assert.match(rejected.text,/placa já está cadastrada/);
  assert.match(rejected.text,/Qual é a placa\?/);
  const accepted=await turn('PULAR');
  assert.match(accepted.text,/Confira seu pré-cadastro/);
});

test('failures fall back to rule-based handling, are reviewed by people, and an apology follows a complaint',async t=>{
  const env=setup(t,{plan:async()=>{throw Object.assign(new Error('A API respondeu 429.'),{name:'ProviderError',status:429});},withMemory:true}),{store,core,bot,privacy,memory}=env;
  const cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const link=privacy.invitation(cst.id);privacy.accept(new URL(link).pathname.split('/').at(-1));
  async function turn(text){const answer=await bot.respond(conversation.id,text);if(answer)bot.message(conversation.id,'out',answer.text,{engine:answer.engine});return answer;}
  await turn('Oi');

  const wash=await turn('Agora quero agendar a lavagem');
  assert.match(wash.text,/Qual moto deseja atender\?/);

  store.run('UPDATE conversations SET state_json=? WHERE id=?','{}',conversation.id);
  const unknown=await turn('blablabla zzz');
  assert.equal(unknown.engine,'fluxo · IA indisponível');
  assert.match(unknown.text,/instabilidade/);

  const apology=await turn('quebrou');
  assert.equal(apology.engine,'fluxo · retratação');
  assert.match(apology.text,/Desculpe/);

  const reviews=memory.listForStaff().reviews;
  assert.equal(reviews.some(review=>review.kind==='ai_failure'&&/429/.test(review.detail)),true);
  assert.equal(reviews.some(review=>review.kind==='negative_feedback'),true);
});

test('the MENU reminder is not repeated in every reply',async t=>{
  const {core,bot}=setup(t),cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  bot.message(conversation.id,'out','Mensagem anterior sem lembrete','fluxo');

  const first=await bot.respond(conversation.id,'agenda');
  assert.match(first.text,/Envie MENU para ver as opções principais/);
  bot.message(conversation.id,'out',first.text,{engine:first.engine});
  const second=await bot.respond(conversation.id,'agenda');
  assert.doesNotMatch(second.text,/Envie MENU/);
});

test('every reply and the MENU carry an emoji, including plain AI answers',async t=>{
  const {core,bot}=setup(t,{plan:async()=>({action:'reply',text:'A revisão cadastrada custa R$ 450,00.'})}),cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  const emoji=/\p{Extended_Pictographic}/u;

  const menu=await bot.respond(conversation.id,'menu');
  assert.equal(emoji.test(menu.text),true);
  assert.match(menu.text,/5 · 🧼 Lavagem/);
  bot.message(conversation.id,'out',menu.text,{engine:menu.engine});

  const answer=await bot.respond(conversation.id,'Quanto custa a revisão?');
  assert.match(answer.text,/R\$ 450,00/);
  assert.equal(emoji.test(answer.text),true);
});

test('customers waiting for the stock review are reminded once after ten minutes',async t=>{
  const {store,core,bot}=setup(t),demo=core.createCustomer({name:'Cliente Demo',phone:'5511900000000',is_demo:true});
  const vehicle=core.createVehicle({customer_id:demo.id,model:'Honda CG 160'}),conversation=bot.conversation(demo.id,'demo');
  bot.serviceFlow.gate(core.required('conversations',conversation.id),{serviceId:'oil',vehicleId:vehicle.id});
  store.run('UPDATE service_flows SET created_at=?',new Date(Date.now()-11*60000).toISOString());

  const wa={status:()=>({status:'ready'})};
  await bot.serviceFlow.tick(wa,bot);
  await bot.serviceFlow.tick(wa,bot);
  const reminders=store.all("SELECT body FROM messages WHERE conversation_id=? AND direction='out'",conversation.id).filter(message=>/Ainda estamos conferindo/.test(message.body));
  assert.equal(reminders.length,1);
});

test('choosing service number 7 during a booking is not mistaken for the STATUS shortcut',async t=>{
  const {store,core,bot}=setup(t,{stockCheck:['wash']}),cst=customer(core),conversation=bot.conversation(cst.id,'whatsapp');
  const vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'}),current=core.required('conversations',conversation.id);
  bot.serviceFlow.gate(current,{serviceId:'wash',vehicleId:vehicle.id});
  bot.serviceFlow.review(bot.serviceFlow.current(current).id,{result:'available',notes:'Tudo certo para lavar.'},'attendant');
  bot.serviceFlow.booked(current,core.book({customer_id:cst.id,vehicle_id:vehicle.id,service_id:'wash',day:'2099-01-01',time:'09:00'}));
  bot.message(conversation.id,'out','Qual serviço?',{engine:'fluxo'});
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'service'}),conversation.id);

  const answer=await bot.respond(conversation.id,'7');
  assert.match(answer.text,/Qual moto deseja atender\?/);
  assert.equal(stateOf(store,conversation).serviceId,'oil');
});

test('service-flow business-rule errors are user facing and the confirm step does not loop on the date',async t=>{
  const {store,core,bot}=setup(t),cst=customer(core),other=customer(core,'Outro Cliente','5511988887777'),conversation=bot.conversation(cst.id,'whatsapp');
  const mine=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'}),foreign=core.createVehicle({customer_id:other.id,model:'Yamaha Fazer',year:'2021'});
  const current=core.required('conversations',conversation.id),userFacing=pattern=>error=>isUserFacing(error)&&pattern.test(error.message);
  assert.throws(()=>bot.serviceFlow.gate(current,{serviceId:'oil',vehicleId:foreign.id}),userFacing(/Moto não pertence ao cliente/));
  assert.throws(()=>bot.serviceFlow.booked(current,{id:'sem-conferencia',service_id:'oil',vehicle_id:mine.id}),userFacing(/Falta a conferência humana do estoque/));
  store.run('UPDATE services SET active=0 WHERE id=?','oil');
  assert.throws(()=>bot.serviceFlow.gate(current,{serviceId:'oil',vehicleId:mine.id}),userFacing(/Serviço indisponível/));

  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify({stage:'confirm',purpose:'booking',serviceId:'oil',vehicleId:mine.id,day:'2099-01-01',time:'09:00'}),conversation.id);
  const answer=await bot.respond(conversation.id,'CONFIRMAR');
  assert.match(answer.text,/Serviço indisponível/);
  assert.doesNotMatch(answer.text,/Informe a data novamente|probleminha/);
  assert.deepEqual(stateOf(store,conversation),{},'o passo é encerrado em vez de pedir a data de novo');
  assert.equal(store.one("SELECT COUNT(*) AS count FROM appointments WHERE customer_id=?",cst.id).count,0);
});
