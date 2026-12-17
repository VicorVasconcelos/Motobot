import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {createStore,id,now} from '../server/db.js';
import {createCore} from '../server/core.js';
import {createRetailConversation,ensureRetailCatalog} from '../server/retail.js';
import {createBot} from '../server/bot.js';

// IA da drogaria sempre mockada: nenhuma chamada real a provedor. A chave abaixo é fictícia e só
// serve para o caminho "IA ativada com chave e modelo" ser exercitado.
function fixture(aiSettings={}){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-retail-ai-'));const store=createStore(dir,{env:{}});
 store.saveSettings({name:'Drogaria Nacional',address:'Rua Exemplo, 100',business:{segment:'drogaria'},
  aiEnabled:true,aiProvider:'anthropic',aiModel:'claude-haiku-5-5',aiKey:'chave-ficticia-de-teste',...aiSettings,
  retail:{v:1,delivery:{enabled:false,areas:[],fee:{amount:500,currency:'BRL',example:false,label:'Taxa'},minimumOrder:{amount:0}},pickup:{enabled:true},payment:{methods:['pix_on_delivery','cash','card_on_delivery'],online:false},prescription:{policy:'pharmacist_only'}}});
 ensureRetailCatalog(store);return {dir,store,close(){this.store.db.close();fs.rmSync(dir,{recursive:true,force:true});}};}
function conversation(store){const customer={id:id(),name:'Cliente',phone:'5511'+Math.floor(100000000+Math.random()*899999999),notes:'',is_demo:0,created_at:now()};store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,?,?)',...Object.values(customer));const c={id:id(),customer_id:customer.id,channel:'demo',external_id:null,human:0,state_json:'{}',unread:0,updated_at:now()};store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,?,?,?,?)',...Object.values(c));return c;}
function mockAi(handler){const calls=[];return {calls,complete:async(messages,opts)=>{calls.push({messages,opts});return handler(messages,opts,calls.length);}};}
const retail=(f,ai,options)=>createRetailConversation(f.store,createCore(f.store),ai,options);
const FALLBACK=/Não encontrei esse produto no catálogo aqui da loja/;

test('IA responde pergunta natural onde caía o fallback, com contexto só da loja e engine marcada',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi(()=>'Aos domingos ficamos fechados. De segunda a sábado atendemos em horário comercial. Quer algum produto?');
 const bot=retail(f,ai),c=conversation(f.store);
 const answer=await bot.respond(c,'tem alguma novidade hoje?');
 assert.match(answer.text,/domingos ficamos fechados/);assert.doesNotMatch(answer.text,FALLBACK);
 assert.equal(answer.engine,'ia · claude-haiku-5-5','engine marca o consumo da IA');
 assert.equal(ai.calls.length,1);
 const {messages,opts}=ai.calls[0];
 assert.equal(opts.timeout,15000);assert.equal(opts.maxTokens,400);
 const system=messages[0].content;
 assert.match(system,/Dipirona 500 mg — R\$ 9,90 — estoque: 20 unidade\(s\)/,'catálogo ativo com nome/preço/estoque');
 assert.match(system,/Horários de funcionamento:/);assert.match(system,/Entrega: DESLIGADA/);
 assert.match(system,/Formas de pagamento aceitas: Pix, dinheiro, cartão/);
 assert.match(system,/Endereço: Rua Exemplo, 100/);assert.match(system,/Telefone: não informado/);
 assert.match(system,/Sem orientação médica/);assert.match(system,/Nunca invente produto, preço, estoque, promoção/);
 assert.equal(messages.at(-1).content,'tem alguma novidade hoje?');
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,0,'IA não cria pedido');});

test('sintoma: resposta fixa no contexto da drogaria, sem indicar e sem chamar a IA; produto nomeado monta pedido',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi(()=>'não deveria ser chamada para sintoma');
 const bot=retail(f,ai),c=conversation(f.store);
 const answer=await bot.respond(c,'tô com uma dor de cabeça forte, o que vocês têm aí pra isso?');
 assert.match(answer.text,/não posso indicar medicamento nem dose/);assert.match(answer.text,/farmacêutico, que pode indicar o melhor medicamento/);
 assert.match(answer.text,/encaminhar seu atendimento para o farmacêutico, que pode indicar o melhor medicamento/);
 assert.match(answer.text,/ATENDENTE/);
 assert.doesNotMatch(answer.text,/Dipirona|Não encontrei esse produto/,'não indica produto nem cai no não-encontrei');
 assert.equal(answer.engine,'drogaria');assert.equal(ai.calls.length,0,'sintoma não consome a API');
 assert.match((await bot.respond(c,'quero uma dipirona')).text,/1 × Dipirona 500 mg — R\$ 9,90/);
 await bot.respond(c,'retirada');
 assert.match((await bot.respond(c,'confirmar')).text,/Pedido confirmado! Código DR-/);
 assert.equal(ai.calls.length,0,'pedido/confirmação também não chamam a IA');
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,1);});

test('IA desativada, sem chave, sem modelo ou ausente: fallback determinístico atual, sem chamar o provedor',async t=>{
 for(const settings of [{aiEnabled:false},{aiKey:''},{aiModel:''}]){
  const f=fixture(settings);t.after(()=>f.close());
  const ai=mockAi(()=>'resposta que não deveria ser usada');
  const answer=await retail(f,ai).respond(conversation(f.store),'tem alguma novidade hoje?');
  assert.match(answer.text,FALLBACK,JSON.stringify(settings));assert.equal(answer.engine,'drogaria');
  assert.equal(ai.calls.length,0,JSON.stringify(settings));
 }
 const f=fixture();t.after(()=>f.close());
 const answer=await createRetailConversation(f.store,createCore(f.store)).respond(conversation(f.store),'tem alguma novidade hoje?');
 assert.match(answer.text,FALLBACK,'sem objeto ai também é o fallback atual');});

test('erro e timeout da IA caem no fallback fixo, sem erro técnico ao cliente e sem travar',async t=>{
 const f1=fixture();t.after(()=>f1.close());
 const failing=mockAi(()=>{throw Object.assign(new Error('provider exploded'),{status:500});});
 const answer1=await retail(f1,failing).respond(conversation(f1.store),'tem alguma novidade hoje?');
 assert.match(answer1.text,FALLBACK);assert.doesNotMatch(answer1.text,/provider|500|erro/i);
 assert.equal(f1.store.one("SELECT COUNT(*) n FROM audit WHERE action='retail_ai_failed'").n,1,'falha auditada sem expor ao cliente');
 const f2=fixture();t.after(()=>f2.close());
 const hanging=mockAi(()=>new Promise(()=>{}));
 const started=Date.now();
 const answer2=await retail(f2,hanging,{aiTimeoutMs:30}).respond(conversation(f2.store),'tem alguma novidade hoje?');
 assert.match(answer2.text,FALLBACK);
 assert.ok(Date.now()-started<2000,'timeout curto não trava a conversa');});

test('IA inventando produto, preço, dose, entrega desligada ou promoção é contida pelo fallback',async t=>{const f=fixture();t.after(()=>f.close());
 const answers=[
  'Temos paracetamol por R$ 5,00. Quer que eu monte o pedido?',
  'Temos ibuprofeno em estoque, pode pedir.',
  'Tome 2 comprimidos de dipirona a cada 8 horas que cura a dor.',
  'Entregamos em casa rapidinho, é só pedir.',
  'Hoje tem desconto de 50% em tudo, aproveite!'
 ];
 const ai=mockAi((messages,opts,n)=>answers[Math.floor((n-1)/2)]);
 const bot=retail(f,ai);
 const questions=['quero paracetamol','tem ibuprofeno?','vocês têm algo pra me ajudar hoje?','vocês fazem delivery?','tem alguma novidade hoje?'];
 for(const [i,question] of questions.entries()){
  const answer=await bot.respond(conversation(f.store),question);
  assert.match(answer.text,FALLBACK,question);
  assert.equal(answer.engine,'drogaria',question);
  assert.doesNotMatch(answer.text,/paracetamol|ibuprofeno|comprimidos|Entregamos|desconto de 50/i,question);
  assert.equal(ai.calls.length,(i+1)*2,'consulta + uma retentativa corretiva, ambas rejeitadas: '+question);
 }
 assert.equal(f.store.one("SELECT COUNT(*) n FROM audit WHERE action='retail_ai_rejected'").n,answers.length);
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,0);});

test('preço citado pela IA é normalizado para "R$ 9,90" com espaço',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi(()=>'No catálogo temos Dipirona 500 mg por R$9.90.');
 const answer=await retail(f,ai).respond(conversation(f.store),'tem alguma novidade hoje?');
 assert.match(answer.text,/R\$ 9,90/);assert.doesNotMatch(answer.text,/R\$9|9\.90/);
 assert.equal(answer.engine,'ia · claude-haiku-5-5');});

test('pedido, status, cancelamento, desconto e atendente continuam determinísticos, sem chamar a IA',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi(()=>'não deveria ser chamada');
 const bot=retail(f,ai),c=conversation(f.store);
 assert.match((await bot.respond(c,'quero uma dipirona pra retirar')).text,/1 × Dipirona 500 mg — R\$ 9,90/);
 const done=await bot.respond(c,'confirmar');
 assert.match(done.text,/Pedido confirmado! Código DR-/);
 const code=/DR-[A-Z0-9]+/.exec(done.text)[0];
 const status=await bot.respond(c,'qual o status do meu pedido?');
 assert.match(status.text,new RegExp(code));assert.match(status.text,/Recebido/);
 assert.match((await bot.respond(c,'cancela meu pedido')).text,/ainda NÃO foi cancelado/);
 const c2=conversation(f.store);
 await bot.respond(c2,'quero uma vitamina C');
 assert.match((await bot.respond(c2,'tem desconto?')).text,/não temos desconto ou promoção vigente/);
 assert.match((await bot.respond(c2,'cancela, desisti')).text,/Pedido cancelado/);
 const c3=conversation(f.store);
 assert.match((await bot.respond(c3,'quero um atendente')).text,/chamar uma pessoa da equipe/);
 assert.equal(ai.calls.length,0,'nenhum caminho determinístico consultou a IA');
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,1);});

test('pergunta natural no meio do pedido: IA responde e o resumo determinístico mantém o carrinho',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi(()=>'Aos domingos ficamos fechados; de segunda a sábado atendemos em horário comercial.');
 const bot=retail(f,ai),c=conversation(f.store);
 await bot.respond(c,'quero uma dipirona');
 const answer=await bot.respond(c,'tem alguma novidade hoje?');
 assert.match(answer.text,/domingos ficamos fechados/);
 assert.match(answer.text,/Seu pedido continua assim:/);assert.match(answer.text,/1 × Dipirona 500 mg/);
 assert.equal(answer.engine,'ia · claude-haiku-5-5');
 await bot.respond(c,'retirada');
 assert.match((await bot.respond(c,'confirmar')).text,/Pedido confirmado! Código DR-/);
 assert.equal(ai.calls.length,1);});

test('"não, obrigado" após oferta é recusa educada, nunca produto não encontrado',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi(()=>'não deveria ser chamada');
 const bot=retail(f,ai),c=conversation(f.store);
 assert.match((await bot.respond(c,'quanto custa a dipirona?')).text,/Quer que eu monte um pedido/);
 const declined=await bot.respond(c,'não, obrigado');
 assert.match(declined.text,/Tudo bem! Se quiser algum produto, é só me dizer\./);
 assert.doesNotMatch(declined.text,FALLBACK);
 assert.match((await bot.respond(c,'sim')).text,/Não há pedido aguardando confirmação/,'oferta foi limpa');
 const c2=conversation(f.store);
 assert.match((await bot.respond(c2,'quanto custa a vitamina C?')).text,/Vitamina C 1 g — R\$ 18,90/);
 assert.match((await bot.respond(c2,'não, valeu')).text,/Tudo bem!/);
 const c3=conversation(f.store);
 assert.match((await bot.respond(c3,'não obrigado')).text,/Tudo bem! Se precisar de algum produto/,'recusa sem oferta também é educada');
 assert.equal(ai.calls.length,0);});

test('saudação: primeira resposta sem duplicar, cliente retornante ouve a apresentação uma vez',async t=>{const f=fixture();t.after(()=>f.close());
 const bot=retail(f,mockAi(()=>'não deveria ser chamada')),c=conversation(f.store);
 assert.equal((await bot.respond(c,'oi')).text,'Quais produtos você procura?','primeira vez: quem prefixa a apresentação é o bot.js');
 f.store.run('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',id(),c.id,null,'out','Olá! Sou a Lara, atendente virtual da Drogaria Nacional. Quais produtos você procura?',null,'drogaria','sent',now());
 const returning=await bot.respond(c,'oi');
 assert.equal(returning.text,'Olá! Sou a Lara, atendente virtual da Drogaria Nacional. Quais produtos você procura?');
 assert.equal(returning.text.match(/Sou a Lara/g).length,1,'sem duplicar');
 assert.match((await bot.respond(c,'bom dia, tudo bem?')).text,/atendente virtual da Drogaria Nacional/);});

test('bot.js: drogaria usa a mesma IA no compose, prefixa a apresentação uma vez e marca a engine',async t=>{const f=fixture();t.after(()=>f.close());
 const ai={...mockAi(()=>'Aos domingos ficamos fechados; de segunda a sábado atendemos em horário comercial.'),
  plan:async()=>null,reply:async()=>null,extractRegistration:async()=>({})};
 const bot=createBot(f.store,createCore(f.store),ai);
 const customer={id:id(),name:'Cliente',phone:'5511999991111',notes:'',is_demo:1,created_at:now()};
 f.store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,?,?)',...Object.values(customer));
 const c=bot.conversation(customer.id,'demo');
 bot.message(c.id,'in','tem alguma novidade hoje?');
 const answer=await bot.respond(c.id,'tem alguma novidade hoje?');
 assert.match(answer.text,/^Olá! Sou a Lara, atendente virtual da Drogaria Nacional\. Aos domingos ficamos fechados/);
 assert.equal(answer.text.match(/Sou a Lara/g).length,1);
 assert.equal(answer.engine,'ia · claude-haiku-5-5');
 bot.message(c.id,'out',answer.text,{engine:answer.engine});
 // Conversa nova do mesmo cliente retornante: apresentação vem do retail e o bot.js não repete.
 const c2={id:id(),customer_id:customer.id,channel:'whatsapp',external_id:null,human:0,state_json:'{}',unread:0,updated_at:now()};
 f.store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,?,?,?,?)',...Object.values(c2));
 const greeting=await bot.respond(c2.id,'oi');
 assert.equal(greeting.text,'Olá! Sou a Lara, atendente virtual da Drogaria Nacional. Quais produtos você procura?');
 assert.equal(greeting.text.match(/Sou a Lara/g).length,1);});

test('fralda geriátrica: esclarece o produto cadastrado antes de montar pedido, sem afirmar equivalência',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi(()=>'não deveria ser chamada');
 const bot=retail(f,ai),c=conversation(f.store);
 const answer=await bot.respond(c,'quero uma fralda geriátrica');
 assert.match(answer.text,/Preciso esclarecer antes de montar o pedido/);
 assert.match(answer.text,/o produto cadastrado aqui é Fralda descartável tamanho M — R\$ 42,90/);
 assert.match(answer.text,/não consigo confirmar que ele atenda à especificação "geriátrica"/);
 assert.match(answer.text,/Não vou presumir que é o mesmo produto/);
 assert.doesNotMatch(answer.text,/Total dos produtos|Pedido confirmado/,'nenhum pedido montado ainda');
 assert.match((await bot.respond(c,'não, obrigado')).text,/Tudo bem!/,'recusa encerra a oferta');
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,0);
 const c2=conversation(f.store);
 await bot.respond(c2,'quero uma fralda geriátrica');
 assert.match((await bot.respond(c2,'sim')).text,/1 × Fralda descartável tamanho M — R\$ 42,90/,'SIM adiciona o produto cadastrado como ele é');
 await bot.respond(c2,'retirada');
 assert.match((await bot.respond(c2,'confirmar')).text,/Pedido confirmado! Código DR-/);
 assert.equal(ai.calls.length,0,'esclarecimento é determinístico');});

test('especificação não confirmada pelo nome cadastrado sempre gera ressalva; especificação confirmada monta direto',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi(()=>'não deveria ser chamada');
 const bot=retail(f,ai);
 for(const [question,label] of [['quero vitamina C em gotas','gotas'],['quero dipirona 750 mg','750 mg'],['quero fralda tamanho G','tamanho G'],['quero fralda infantil','infantil']]){
  const answer=await bot.respond(conversation(f.store),question);
  assert.match(answer.text,/Preciso esclarecer antes de montar o pedido/,question);
  assert.match(answer.text,new RegExp('especificação "'+label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'"'),question);
 }
 for(const question of ['quero protetor solar FPS 50','quero uma fralda M','quero dipirona 500 mg','quero vitamina C 1 g']){
  const answer=await bot.respond(conversation(f.store),question);
  assert.doesNotMatch(answer.text,/Preciso esclarecer/,question);
  assert.match(answer.text,/Total dos produtos:/,question);
 }
 assert.equal(ai.calls.length,0);});

test('resposta rejeitada ganha uma retentativa corretiva e a boa entra com engine da IA',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi((messages,opts,n)=>n===1?'Temos paracetamol por R$ 5,00.':'No catálogo temos Dipirona 500 mg — R$ 9,90. Quer que eu monte um pedido?');
 const answer=await retail(f,ai).respond(conversation(f.store),'tem alguma novidade hoje?');
 assert.equal(ai.calls.length,2,'uma consulta e uma retentativa');
 assert.match(ai.calls[1].messages.at(-1).content,/rejeitada pela validação/);
 assert.match(answer.text,/Dipirona 500 mg — R\$ 9,90/);assert.doesNotMatch(answer.text,/paracetamol/);
 assert.equal(answer.engine,'ia · claude-haiku-5-5');
 assert.equal(f.store.one("SELECT COUNT(*) n FROM audit WHERE action='retail_ai_retry_ok'").n,1);});

test('sem IA, sintoma recebe acolhimento determinístico, nunca o não-encontrei frio',async t=>{const f=fixture({aiEnabled:false});t.after(()=>f.close());
 const answer=await retail(f,mockAi(()=>'não deveria ser chamada')).respond(conversation(f.store),'tô com uma dor de cabeça forte, o que vocês têm aí pra isso?');
 assert.match(answer.text,/Sinto muito que você esteja assim/);
 assert.match(answer.text,/não posso indicar medicamento nem dose/);
 assert.doesNotMatch(answer.text,FALLBACK);assert.equal(answer.engine,'drogaria');});

test('horário é respondido por regra, sem IA e sem frase de dia da semana viajada',async t=>{const f=fixture();t.after(()=>f.close());
 const ai=mockAi(()=>'não deveria ser chamada para horário');
 const answer=await retail(f,ai).respond(conversation(f.store),'vocês abrem no domingo?');
 assert.match(answer.text,/domingos a loja fica fechada/);
 assert.doesNotMatch(answer.text,/oficina|sábado não é o caso/i);
 assert.equal(answer.engine,'drogaria');assert.equal(ai.calls.length,0);});
