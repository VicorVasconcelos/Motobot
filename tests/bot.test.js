import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createBot} from '../server/bot.js';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createGrowth} from '../server/growth.js';

function setup(t,{plan}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-bot-'));
  const store=createStore(directory),core=createCore(store),growth=createGrowth(store,core);
  const ai={plan:plan||(async()=>({action:'reply',text:'A revisão cadastrada custa R$ 450,00.'})),reply:async()=>null};
  const bot=createBot(store,core,ai,growth);
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {store,core,growth,bot};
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
  assert.match(first.text,/1 · Manutenção ou revisão[\s\S]*6 · Outras dúvidas/);
  bot.message(conversation.id,'out',first.text,{engine:first.engine});

  const repeat=await bot.respond(conversation.id,'Oi, Lara!');
  assert.match(repeat.text,/1 · Manutenção ou revisão/);
  assert.doesNotMatch(repeat.text,/Sou a Lara|Seja bem-vindo/);
});

test('MENU preserves an in-progress booking and cancellation remains explicit',async t=>{
  const {store,core,bot}=setup(t),cst=customer(core),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp'),pending={stage:'day',purpose:'booking',serviceId:'oil',vehicleId:vehicle.id};
  store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(pending),conversation.id);

  for(const text of ['menu','Menu',' MENU!!! ','m\u200Benu']){
    const menu=await bot.respond(conversation.id,text);
    assert.match(menu.text,/1 · Manutenção ou revisão/);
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
  assert.match(greeting.text,/1 · Manutenção ou revisão/);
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

test('the wash menu choice enters the human-review flow before offering times',async t=>{
  const {core,bot,store}=setup(t),cst=customer(core),vehicle=core.createVehicle({customer_id:cst.id,model:'Honda CG 160',year:'2022'});
  const conversation=bot.conversation(cst.id,'whatsapp');

  await bot.respond(conversation.id,'5');
  assert.equal(JSON.parse(store.one('SELECT state_json FROM conversations WHERE id=?',conversation.id).state_json).serviceId,'wash');
  const next=await bot.respond(conversation.id,'1');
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

test('promotional messages are sent only after explicit opt-in',async t=>{
  const {core,growth,bot}=setup(t);
  async function registerAndChoose(name,phone,choice){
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
    await turn('CONFIRMAR');
    assert.equal(JSON.parse(core.required('conversations',conversation.id).state_json).stage,'marketingConsent');
    await turn(choice);
    return growth.preferences(cst.id).marketing;
  }

  assert.equal(await registerAndChoose('Ana Lima','5511977777777','SIM'),1);
  assert.equal(await registerAndChoose('Bia Lima','5511966666666','NÃO'),0);
  assert.equal(await registerAndChoose('Caio Lima','5511955555555','1'),0);
});
