import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {assistantInstructions} from '../server/assistant.js';
import {createBot} from '../server/bot.js';
import {createCore,localClock} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createGrowth} from '../server/growth.js';
import {createMemory} from '../server/memory.js';
import {createPrivacy} from '../server/privacy.js';
import {createWhatsApp} from '../server/whatsapp.js';

// Regression suite built from a real WhatsApp conversation exported from production (chat.md).
// WhatsApp and the AI provider are fakes; the bot, the core, the privacy flow and SQLite are real.

class FakeClient extends EventEmitter{
  sent=[];
  async initialize(){this.emit('ready');}
  async sendMessage(chatId,content,options){const message={chatId,content,options};this.sent.push(message);this.emit('sent',message);return {id:{_serialized:`outbound-${this.sent.length}`}};}
  async destroy(){}
}

const PHONE='5561982775972';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,timeout=3000){const end=Date.now()+timeout;while(Date.now()<end){if(check())return true;await sleep(5);}return false;}
// Anything a customer must never read: stack traces, JS error text, serialized objects.
const LEAK=/is not a function|TypeError|RangeError|ReferenceError|SyntaxError|SQLITE|\[object Object\]|undefined|ZodError|\bat \S+ \(/;
const INTERNAL=/Tive um probleminha para concluir isso agora 🙏 Já avisei a equipe\. Se preferir, envie ATENDENTE para falar com uma pessoa\./;
const br=day=>day.split('-').reverse().join('/');
// Outside the opening hours Lara adds one short "estamos fechados … abrimos às 08:00" notice to the first reply. It is not part of what
// these tests check, and its opening time would collide with the "no slot list" assertions, so the suite does not depend on the time of day.
const withoutClosedNotice=text=>text.replace(/\n\n(?:Agora estamos|Hoje estamos)[\s\S]*$/,'');
function futureDay(weekday,minDays=10){const d=new Date(localClock().day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+minDays);while(d.getUTCDay()!==weekday)d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);}
const futureMonday=()=>futureDay(1);
let sequence=0;

function incoming(id,{body='Olá',phone=PHONE}={}){
  return {
    id:{_serialized:id},from:`${phone}@c.us`,body,type:'chat',
    timestamp:Math.floor(Date.now()/1000),hasMedia:false,
    getContact:async()=>({id:{server:'c.us',user:phone},number:phone})
  };
}

function world(t,{plan,settings={}}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-chat-regression-'));
  const store=createStore(directory),core=createCore(store),growth=createGrowth(store,core);
  store.saveSettings({name:'Oficina - Kodex',phone:'',autoReply:true,replyScope:'all',...settings});
  const privacy=createPrivacy(store,{publicUrl:'https://motobot.example.test'}),memory=createMemory(store,privacy);
  const ai={plan:plan||(async()=>null),reply:async()=>null};
  const bot=createBot(store,core,ai,growth,()=>true,privacy,memory);
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {store,core,growth,privacy,memory,ai,bot};
}

// A real (non-demo) WhatsApp customer who already saw the menu, like in the exported chat.
function realCustomer(w,{vehicle=false}={}){
  const customer=w.core.createCustomer({name:PHONE,phone:PHONE}),c=w.bot.conversation(customer.id,'whatsapp',`${PHONE}@c.us`);
  w.bot.message(c.id,'out','1 · Manutenção\n\nDigite o número desejado ou escreva sua dúvida. 💬 Para voltar a este menu, envie MENU. 📋',{engine:'fluxo'});
  const moto=vehicle?w.core.createVehicle({customer_id:customer.id,model:'Honda CG 160',year:'2022'}):null;
  return {customer,c,moto};
}
const stateOf=(w,c)=>JSON.parse(w.store.one('SELECT state_json FROM conversations WHERE id=?',c.id).state_json);
const setState=(w,c,value)=>w.store.run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(value),c.id);
async function say(w,c,text){
  w.bot.message(c.id,'in',text);
  const response=await w.bot.respond(c.id,text);
  if(response?.text)w.bot.message(c.id,'out',response.text,{engine:response.engine});
  return response;
}

async function connect(t,w,bot=w.bot){
  const client=new FakeClient(),whatsapp=createWhatsApp(w.store,w.core,bot,{clientFactory:()=>client,privacy:w.privacy});
  t.after(()=>whatsapp.stop());
  await whatsapp.start();
  return {client,whatsapp};
}
async function chat(client,text,{id,settle=40}={}){
  const before=client.sent.length;
  client.emit('message',incoming(id||`wamid-${++sequence}`,{body:text}));
  await until(()=>client.sent.length>before);
  await sleep(settle);
  return client.sent.slice(before).map(message=>message.content);
}
const fakeBot=(respond,extra={})=>({
  conversation:(customerId,channel,externalId)=>({id:'conversation-1',customer_id:customerId,channel,external_id:externalId,human:0}),
  message:()=>null,respond,...extra
});
function consentedCustomer(w){
  const customer=w.core.createCustomer({name:'Cliente Teste',phone:PHONE});
  w.privacy.invitation(customer.id);w.privacy.acceptPending(customer.id);
  return customer;
}

// ---- 1. root cause of "response.text.replace is not a function" -------------------------------

test('1. a time picked after the slot list, for a customer without a motorcycle, continues with the registration offer',async t=>{
  const w=world(t),{c}=realCustomer(w),day=futureMonday();
  setState(w,c,{pendingSlots:{serviceId:'oil',day,expiresAt:Date.now()+30*60000}});

  const response=await say(w,c,'11:00');

  assert.equal(typeof response.text,'string');
  assert.doesNotMatch(response.text,LEAK);
  assert.match(response.text,/pré-cadastro/);
  const state=stateOf(w,c);
  assert.equal(state.stage,'registrationConsent');
  assert.deepEqual({serviceId:state.resumeState.serviceId,day:state.resumeState.day,time:state.resumeState.time},{serviceId:'oil',day,time:'11:00'});
});

test('1. the wash shortcut inside an information question also answers with text when there is no motorcycle',async t=>{
  const w=world(t),{c}=realCustomer(w);
  setState(w,c,{stage:'aiQuestion'});

  const response=await say(w,c,'quero agendar uma lavagem');

  assert.equal(typeof response.text,'string');
  assert.doesNotMatch(response.text,LEAK);
  assert.match(response.text,/pré-cadastro/);
});

test('1. a non-string reply text never breaks the bot: it becomes the friendly message and the team is warned',async t=>{
  const logged=t.mock.method(console,'error',()=>{});
  const w=world(t,{plan:async()=>({action:'reply',text:{unexpected:true}})}),{c,customer}=realCustomer(w);

  const response=await say(w,c,'qual o valor da revisão?');

  assert.equal(typeof response.text,'string');
  assert.match(response.text,INTERNAL);
  assert.doesNotMatch(response.text,LEAK);
  const audit=w.store.all("SELECT entity FROM audit WHERE action='assistant_internal_error'");
  assert.equal(audit.length,1);
  assert.doesNotMatch(audit[0].entity,/valor da revisão/);
  assert.match(audit[0].entity,new RegExp(c.id));
  assert.equal(w.store.all("SELECT id FROM learning_reviews WHERE kind='ai_failure'").length,1);
  assert.ok(logged.mock.calls.length>=1);
  assert.doesNotMatch(logged.mock.calls.map(call=>call.arguments.join(' ')).join(' '),/valor da revisão/);
  assert.ok(customer.id);
});

// ---- 2. internal errors never reach the customer -----------------------------------------------

test('2. UserFacingError marks business messages as safe and everything else as internal',async()=>{
  const {UserFacingError,isUserFacing,INTERNAL_ERROR_TEXT}=await import('../server/errors.js');
  assert.equal(isUserFacing(new UserFacingError('Este horário não está mais disponível. Escolha outro.')),true);
  assert.equal(new UserFacingError('x') instanceof Error,true);
  for(const unsafe of [new Error('Este horário não está mais disponível.'),new TypeError('x is not a function'),new RangeError('r'),null,undefined,'texto'])assert.equal(isUserFacing(unsafe),false);
  assert.match(INTERNAL_ERROR_TEXT,INTERNAL);
});

test('2. WhatsApp: an unexpected TypeError inside respond is replaced by the friendly message and audited',async t=>{
  const logged=t.mock.method(console,'error',()=>{});
  const w=world(t);consentedCustomer(w);
  const {client}=await connect(t,w,fakeBot(async()=>{throw new TypeError('response.text.replace is not a function');}));

  const [reply,...extra]=await chat(client,'11:00 minha senha é 1234');

  assert.equal(extra.length,0);
  assert.match(reply,INTERNAL);
  assert.doesNotMatch(reply,LEAK);
  const audit=w.store.all("SELECT entity FROM audit WHERE action='assistant_internal_error'");
  assert.equal(audit.length,1);
  assert.doesNotMatch(audit[0].entity,/senha|1234/);
  assert.match(audit[0].entity,/conversation-1/);
  assert.ok(logged.mock.calls.length>=1);
  assert.doesNotMatch(logged.mock.calls.map(call=>call.arguments.join(' ')).join(' '),/senha|1234/);
});

test('2. WhatsApp: only errors flagged as customer-safe keep their own text',async t=>{
  const {UserFacingError}=await import('../server/errors.js');
  const w=world(t);consentedCustomer(w);
  let thrown=new UserFacingError('Este horário não está mais disponível. Escolha outro.');
  const {client}=await connect(t,w,fakeBot(async()=>{throw thrown;}));

  const [business]=await chat(client,'quero as 11');
  assert.match(business,/Este horário não está mais disponível\. Escolha outro\./);

  thrown=Object.assign(new Error('SQLITE_CONSTRAINT: UNIQUE failed: appointments.code'),{code:'ERR_SQLITE_ERROR'});
  const [sqlite]=await chat(client,'quero as 12');
  assert.match(sqlite,INTERNAL);
  assert.doesNotMatch(sqlite,/SQLITE|appointments/);

  thrown=new Error('Este horário não está mais disponível.');
  const [plain]=await chat(client,'quero as 13');
  assert.match(plain,INTERNAL);
});

test('2. confirming an AI proposal: unexpected errors are hidden, business errors are explained',async t=>{
  t.mock.method(console,'error',()=>{});
  const w=world(t),{c,customer}=realCustomer(w);
  w.store.run("INSERT INTO parts(id,name,sku,compatibility,stock,price,is_demo) VALUES('part-1','Pastilha XRE 300','PST-XRE',  'Honda XRE 300',5,14500,0)");
  const proposal={stage:'aiConfirm',proposal:{action:'reserve',partId:'part-1',quantity:1},expiresAt:Date.now()+10*60000};

  setState(w,c,proposal);
  const original=w.core.reserve;
  w.core.reserve=()=>{throw new TypeError('cannot read properties of undefined (reading \'customer_id\')');};
  const hidden=await say(w,c,'CONFIRMAR');
  w.core.reserve=original;
  assert.match(hidden.text,INTERNAL);
  assert.doesNotMatch(hidden.text,LEAK);
  assert.equal(w.store.all("SELECT id FROM audit WHERE action='assistant_internal_error'").length,1);
  assert.equal(w.store.all('SELECT id FROM reservations').length,0);
  assert.deepEqual(stateOf(w,c),{});

  setState(w,c,{...proposal,proposal:{...proposal.proposal,quantity:50}});
  const business=await say(w,c,'CONFIRMAR');
  assert.match(business.text,/Quantidade indisponível para reserva neste cadastro\./);
  assert.ok(customer.id);
});

// ---- 3. consent requested once, greeting only after the acceptance ------------------------------

test('3. the same WhatsApp message delivered twice produces ONE consent request',async t=>{
  const w=world(t);
  const calls=[];
  const {client}=await connect(t,w,fakeBot(async(id,text)=>{calls.push(text);return {text:'x 🏍️'};}));
  const message=incoming('wamid-duplicated',{body:'Bom Dia'});

  client.emit('message',message);
  client.emit('message',message);
  await sleep(250);

  const invitations=client.sent.filter(m=>/1 - ACEITAR/.test(m.content));
  assert.equal(invitations.length,1);
  assert.equal(client.sent.length,1);
  assert.equal(calls.length,0);
});

test('3. two events of the same customer in a burst (different ids) still produce ONE consent request',async t=>{
  const w=world(t);
  const {client}=await connect(t,w,fakeBot(async()=>({text:'x 🏍️'})));

  client.emit('message',incoming('wamid-burst-1',{body:'Bom Dia'}));
  client.emit('message',incoming('wamid-burst-2',{body:'Bom Dia'}));
  await sleep(250);

  assert.equal(client.sent.filter(m=>/1 - ACEITAR/.test(m.content)).length,1);
});

test('3. no welcome or service question is sent before the acceptance, and the welcome comes after it',async t=>{
  const w=world(t,{plan:async()=>({action:'reply',text:'Posso ajudar com sua moto. 🏍️'})});
  const {client}=await connect(t,w);

  const before=await chat(client,'Bom Dia');
  assert.equal(before.length,1);
  assert.match(before[0],/1 - ACEITAR/);
  assert.doesNotMatch(before.join('\n'),/Seja bem|Como posso ajudar|Lara, assistente/i);

  const [ack]=await chat(client,'1');
  assert.match(ack,/Autorização registrada/);

  const [first]=await chat(client,'Quero um refrigerante');
  assert.match(first,/^Olá! Seja bem-vindo\(a\) à Oficina - Kodex! 🏍️\nSou a Lara/);
  const [second]=await chat(client,'e a revisão?');
  assert.doesNotMatch(second,/Seja bem-vindo/);
});

// ---- 4. the requested time is treated -----------------------------------------------------------

test('4. requestedTime reads the time from natural text and ignores dates',async()=>{
  const {requestedTime}=await import('../server/core.js');
  assert.equal(requestedTime('14/12 ás 13:30'),'13:30');
  assert.equal(requestedTime('Quero para o dia 14/12/2026 às 9h'),'09:00');
  assert.equal(requestedTime('pode ser 16h30?'),'16:30');
  assert.equal(requestedTime('às 9'),'09:00');
  assert.equal(requestedTime('Quero para o dia 13/12'),null);
  assert.equal(requestedTime('tem vaga hoje?'),null);
  assert.equal(requestedTime('25:00'),null);
  assert.equal(requestedTime(undefined),null);
});

test('4. clean database: the afternoon is offered and a free requested time is acknowledged, then confirmed with "sim"',async t=>{
  const day=futureMonday();
  const w=world(t,{plan:async()=>({action:'slots',serviceId:'oil',day})}),{c}=realCustomer(w,{vehicle:true});
  assert.deepEqual(w.core.slots('oil',day).map(slot=>slot.time).filter(time=>time>='13:00'),['13:00','13:30','14:00','14:30','15:00','15:30','16:00','16:30','17:00']);

  const response=await say(w,c,`${br(day).slice(0,5)} ás 13:30`);

  assert.match(response.text,/às 13:30 tenho vaga/i);
  assert.match(response.text,new RegExp(br(day)));
  assert.match(response.text,/confirma|reserva/i);
  assert.equal(stateOf(w,c).pendingSlots.suggestedTime,'13:30');

  const next=await say(w,c,'sim');
  assert.match(next.text,/Confira: Troca de óleo/);
  assert.match(next.text,/13:30/);
  assert.equal(stateOf(w,c).stage,'confirm');
});

test('4. a requested time without vacancy says so and offers the nearest ones',async t=>{
  const day=futureMonday();
  const w=world(t,{plan:async()=>({action:'slots',serviceId:'oil',day})}),{c}=realCustomer(w,{vehicle:true});
  for(const [index,name] of ['Ana','Bia'].entries()){
    const other=w.core.createCustomer({name,phone:`551198888000${index}`}),moto=w.core.createVehicle({customer_id:other.id,model:'Honda Biz 125'});
    w.core.book({customer_id:other.id,vehicle_id:moto.id,service_id:'oil',day,time:'13:00'});
  }

  const response=await say(w,c,`${br(day).slice(0,5)} ás 13:30`);

  assert.match(response.text,/às 13:30 não tenho vaga/i);
  assert.match(response.text,/14:00/);
  assert.match(response.text,/mais próximos/i);
  assert.equal(stateOf(w,c).pendingSlots.suggestedTime,undefined);
});

// ---- 5. never invent a phone number -------------------------------------------------------------

test('5. workshopPhone only accepts something that looks like a real phone',async()=>{
  const {workshopPhone}=await import('../server/contact.js');
  assert.equal(workshopPhone({phone:'101010'}),'');
  assert.equal(workshopPhone({phone:''}),'');
  assert.equal(workshopPhone({}),'');
  assert.equal(workshopPhone({phone:'12345'}),'');
  assert.equal(workshopPhone({phone:'(61) 99999-8888'}),'(61) 99999-8888');
  assert.equal(workshopPhone({phone:' 3333-4444 '}),'3333-4444');
});

test('5. the consent request does not print an implausible phone and offers ATENDENTE instead',async t=>{
  const w=world(t,{settings:{phone:'101010'}});
  const {client}=await connect(t,w,fakeBot(async()=>null));

  const [invitation]=await chat(client,'Bom Dia');

  assert.match(invitation,/Oficina - Kodex/);
  assert.doesNotMatch(invitation,/101010|ligue para/i);
  assert.match(invitation,/ATENDENTE/);
});

test('5. a valid registered phone is still shown in the consent request',async t=>{
  const w=world(t,{settings:{phone:'(61) 3333-4444'}});
  const {client}=await connect(t,w,fakeBot(async()=>null));

  const [invitation]=await chat(client,'Bom Dia');

  assert.match(invitation,/ligue para \(61\) 3333-4444/);
});

test('5. revoking consent and the refusal page never show an implausible phone',async t=>{
  const w=world(t,{settings:{phone:'101010'}}),{c}=realCustomer(w);
  w.privacy.invitation(c.customer_id);w.privacy.acceptPending(c.customer_id);

  const response=await say(w,c,'revogar autorização');
  assert.doesNotMatch(response.text,/101010|ligue para/i);

  const page=w.privacy.resultPage('declined',w.store.settings());
  assert.doesNotMatch(page,/101010|tel:/);
});

// ---- 6. no motorcycle: ask for it before booking, keeping service and date ----------------------

test('6. slots for a customer without a motorcycle ask for the registration first and keep service, date and time',async t=>{
  const day=futureMonday();
  const w=world(t,{plan:async()=>({action:'slots',serviceId:'oil',day})}),{c}=realCustomer(w);

  const response=await say(w,c,`${br(day).slice(0,5)} ás 13:30`);

  assert.match(response.text,/qual é a sua moto/i);
  assert.match(response.text,/Responda SIM para autorizar/);
  assert.doesNotMatch(withoutClosedNotice(response.text),/08:00|08:30/);
  const state=stateOf(w,c);
  assert.equal(state.stage,'registrationConsent');
  assert.deepEqual({serviceId:state.resumeState.serviceId,day:state.resumeState.day,time:state.resumeState.time},{serviceId:'oil',day,time:'13:30'});
});

test('6. a day without vacancy is explained before anything about the registration',async t=>{
  const sunday=futureDay(0),w=world(t,{plan:async()=>({action:'slots',serviceId:'oil',day:sunday})}),{c}=realCustomer(w);

  const response=await say(w,c,'quero para esse domingo');

  assert.match(response.text,/Não há vaga nessa data/);
  assert.doesNotMatch(response.text,/pré-cadastro/);
});

test('6. a customer who refused the registration is not looped into it and is offered CADASTRO or ATENDENTE',async t=>{
  const day=futureMonday();
  const w=world(t,{plan:async()=>({action:'slots',serviceId:'oil',day})}),{c,customer}=realCustomer(w);
  w.store.run("INSERT INTO customer_profiles(customer_id,status) VALUES(?,'declined')",customer.id);

  const response=await say(w,c,`${br(day).slice(0,5)} ás 13:30`);

  assert.match(response.text,/CADASTRO/);
  assert.match(response.text,/ATENDENTE/);
  assert.doesNotMatch(withoutClosedNotice(response.text),/Posso fazer um pré-cadastro|08:00/);
  assert.equal(stateOf(w,c).stage,undefined);
});

// ---- 7. the registered workshop name ------------------------------------------------------------

test('7. replies always use the workshop name exactly as registered',async t=>{
  const w=world(t,{plan:async()=>({action:'reply',text:'Oi! 😊 Aqui na Oficina Kodex cuidamos de motos, mas a oficina kodex não vende refrigerante. 🏍️'})}),{c}=realCustomer(w);

  const response=await say(w,c,'Quero um refrigerante');

  assert.match(response.text,/Aqui na Oficina - Kodex cuidamos de motos, mas a Oficina - Kodex não vende/);
  assert.doesNotMatch(response.text,/Oficina Kodex/i);
});

test('7. the AI instructions require the exact registered workshop name',()=>{
  assert.match(assistantInstructions,/workshop\.name/);
  assert.match(assistantInstructions,/exatamente/i);
});

// ---- the whole exported conversation, replayed through the WhatsApp layer -----------------------

test('replay of the exported chat: no step leaks an error and the booking context survives until the registration is done',async t=>{
  const day=futureMonday();
  const plan=async(c,text)=>{
    if(/refrigerante/i.test(text))return {action:'reply',text:'Oi! 😊 Aqui na Oficina Kodex cuidamos de motos, então não trabalhamos com refrigerante. 🏍️'};
    if(/manuten/i.test(text))return {action:'reply',text:'Oi! 😊 Para a manutenção, quais serviços você procura? 🔧'};
    if(/troca de óleo/i.test(text))return {action:'reply',text:'Certo, Troca de óleo! 🔧 Para agendar, preciso saber qual moto você quer usar. Você gostaria de fazer seu cadastro agora? 🏍️'};
    if(/dia 13\/12/.test(text))return {action:'reply',text:'O dia 13/12 é domingo, e a oficina não funciona neste dia. 📅'};
    if(/13:30/.test(text))return {action:'slots',serviceId:'oil',day};
    return null;
  };
  const w=world(t,{plan,settings:{phone:'101010'}}),{client}=await connect(t,w);
  const transcript=[];
  const step=async text=>{const replies=await chat(client,text);transcript.push(...replies);for(const reply of replies)assert.doesNotMatch(reply,LEAK,`reply to "${text}" leaked an internal error`);return replies;};

  const [invitation,...afterInvitation]=await step('Bom Dia');
  assert.match(invitation,/1 - ACEITAR/);
  assert.equal(afterInvitation.length,0);
  assert.doesNotMatch(invitation,/101010/);
  assert.match((await step('1'))[0],/Autorização registrada/);

  const [refrigerante]=await step('Quero um refrigerante');
  assert.match(refrigerante,/Seja bem-vindo\(a\) à Oficina - Kodex/);
  assert.doesNotMatch(refrigerante,/Oficina Kodex/);
  assert.match((await step('MENU'))[0],/1 · 🔧 Manutenção ou revisão/);
  await step('1 -  Manutenção');
  assert.match((await step('troca de óleo'))[0],/cadastro agora/);
  await step('Quero para o dia 13/12');

  const [slots]=await step('14/12 ás 13:30');
  assert.match(slots,/qual é a sua moto/i);
  assert.doesNotMatch(slots,/08:00 · 08:30/);

  const [picked]=await step('11:00');
  assert.match(picked,/Anotei 11:00/);
  assert.match(picked,/Responda SIM/);

  assert.match((await step('sim'))[0],/Como você gostaria de ser chamado/);
  assert.match((await step('Carlos Silva'))[0],/Qual é a marca e o modelo/);
  assert.match((await step('Honda CG 160'))[0],/Qual é o ano/);
  assert.match((await step('pular'))[0],/Qual é a placa/);
  assert.match((await step('pular'))[0],/Confira seu pré-cadastro/);
  const [done]=await step('confirmar');
  assert.match(done,/Pré-cadastro de Carlos salvo!/);
  assert.match(done,/Confira: Troca de óleo[\s\S]*11:00/,'ordem aprovada: com o horário já informado, a Lara mostra o resumo para o CONFIRMAR');
  assert.equal(w.store.all("SELECT id FROM service_flows").length,0,'a conferência só é pedida depois do CONFIRMAR do resumo');
  const [held]=await step('confirmar');
  assert.match(held,/A equipe vai conferir pessoalmente o estoque/);

  const flow=w.store.one("SELECT service_id,requested_day,requested_time FROM service_flows ORDER BY rowid DESC LIMIT 1");
  assert.deepEqual({...flow},{service_id:'oil',requested_day:day,requested_time:'11:00'});
  assert.equal(w.store.all("SELECT id FROM audit WHERE action='assistant_internal_error'").length,0);
  assert.doesNotMatch(transcript.join('\n'),LEAK);
});
