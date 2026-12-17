import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {createStore,id,now} from '../server/db.js';
import {createCore} from '../server/core.js';
import {RETAIL_SIMULATOR_CUSTOMERS,createRetailConversation,ensureRetailCatalog,parseProductCsv,saveProducts,seedRetailSimulator} from '../server/retail.js';
import {cleanupRetailWorkshopDemo,planRetailWorkshopDemoCleanup} from '../server/retail-cleanup.js';

function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-retail-'));const store=createStore(dir,{env:{}});store.saveSettings({name:'Drogaria Nacional',business:{segment:'drogaria'}});ensureRetailCatalog(store);return {dir,store,close(){this.store.db.close();fs.rmSync(dir,{recursive:true,force:true});}};}
function conversation(store){const customer={id:id(),name:'Cliente',phone:'5511999990000',notes:'',is_demo:0,created_at:now()};store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,?,?)',...Object.values(customer));const c={id:id(),customer_id:customer.id,channel:'demo',external_id:null,human:0,state_json:'{}',unread:0,updated_at:now()};store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,?,?,?,?)',...Object.values(c));return c;}

test('catálogo inicial editável e CSV brasileiro com linhas entre aspas',t=>{const f=fixture();t.after(()=>f.close());assert.equal(f.store.all('SELECT * FROM products').length,6);const rows=parseProductCsv('\uFEFFname,sku,price,stock,minimum,category\n"Creme, 200 ml",CR-200,"R$ 12,50",4,2,Higiene');saveProducts(f.store,rows);assert.equal(f.store.one('SELECT price FROM products WHERE sku=?','CR-200').price,1250);assert.throws(()=>parseProductCsv('name,sku,price,stock,minimum\nX,X,12,1,0\nY,X,13,1,0'),/duplicados/);});

test('Lara fecha pedido de dois produtos com erro de digitação, preço do catálogo e retirada',t=>{const f=fixture();t.after(()=>f.close());const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);const offer=bot.respond(c,'quero dipirina e protetor solar');assert.match(offer.text,/Dipirona/);assert.match(offer.text,/Protetor solar/);assert.match(offer.text,/R\$/);assert.doesNotMatch(offer.text,/oficina|moto|placa|bancada|óleo/i);assert.match(bot.respond(c,'retirada').text,/Pix/);const done=bot.respond(c,'confirmar');assert.match(done.text,/Pedido confirmado! Código DR-/);assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,1);assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_order_items').n,2);});

test('produto sem saldo oferece filial/atendente e não cria pedido',t=>{const f=fixture();t.after(()=>f.close());const product=f.store.one('SELECT * FROM products WHERE sku=?','DIP-500');f.store.run('UPDATE products SET stock=0 WHERE id=?',product.id);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store),answer=bot.respond(c,'quero dipirona');assert.match(answer.text,/não há.*disponível/i);assert.match(answer.text,/filial/);assert.match(answer.text,/ATENDENTE/);assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,0);assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,0,'oferece ATENDENTE, não transfere sozinha');});

test('entrega exige endereço e aplica somente a taxa configurada',t=>{const f=fixture();t.after(()=>f.close());f.store.saveSettings({retail:{v:1,delivery:{enabled:true,areas:[],fee:{amount:500,currency:'BRL',example:false,label:''},minimumOrder:{amount:0}},pickup:{enabled:true},payment:{methods:['pix_on_delivery'],online:false},prescription:{policy:'pharmacist_only'}}});const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);bot.respond(c,'dipirona');bot.respond(c,'entrega');assert.match(bot.respond(c,'Rua Um, 123, Centro').text,/taxa configurada de R\$\s5,00/);assert.match(bot.respond(c,'confirmo').text,/Pedido confirmado! Código DR-/);const order=f.store.one('SELECT * FROM retail_orders');assert.equal(order.fulfillment,'delivery');assert.equal(order.address,'Rua Um, 123, Centro');assert.equal(order.delivery_fee,500);});

test('dry-run e limpeza removem demo, serviços e recursos padrão sem tocar gerente nem cadastro real; não reaparecem após reiniciar',t=>{const f=fixture();t.after(()=>f.close());const core=createCore(f.store),demos=['550000000001','550000000002','550000000003'].map((phone,i)=>core.createCustomer({name:'Cliente demo '+i,phone,is_demo:true}));for(const c of demos)core.createVehicle({customer_id:c.id,model:'Honda CG 160',plate:'DEMO'+c.id.slice(0,4)});const real=core.createCustomer({name:'Cliente real',phone:'5511888887777'});f.store.run('INSERT INTO users(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)',id(),'Gerente','gerente@drogaria.test','hash','manager',now());const orderId=id();f.store.run("INSERT INTO retail_orders(id,code,customer_id,status,fulfillment,address,subtotal,delivery_fee,payment_method,created_at,updated_at) VALUES(?,?,?,'received','pickup','',100,0,'pix_on_delivery',?,?)",orderId,'DR-REAL1',real.id,now(),now());const options={slug:'drogaria-nacional',segment:'drogaria'},preview=planRetailWorkshopDemoCleanup(f.store,options);assert.equal(preview.customers,3);assert.equal(preview.services,7);assert.equal(preview.resources,3);assert.equal(preview.customersToRemove.length,3);assert.equal(f.store.all('SELECT id FROM users').length,1);cleanupRetailWorkshopDemo(f.store,options);assert.equal(f.store.all('SELECT id FROM users').length,1);assert.ok(f.store.one('SELECT id FROM customers WHERE id=?',real.id));assert.ok(f.store.one('SELECT id FROM retail_orders WHERE id=?',orderId));assert.equal(f.store.all('SELECT id FROM customers WHERE is_demo=1').length,0);assert.equal(f.store.all('SELECT id FROM services').length,0);assert.equal(f.store.all('SELECT id FROM resources').length,0);f.store.db.close();f.store=createStore(f.dir,{env:{}});assert.equal(f.store.all('SELECT id FROM services').length,0);assert.equal(f.store.all('SELECT id FROM resources').length,0);});

test('limpeza mantém serviço padrão alterado e seu recurso em vez de apagar cadastro não idêntico ao demo',t=>{const f=fixture();t.after(()=>f.close());f.store.run('UPDATE services SET price=9999 WHERE id=?','oil');const options={slug:'drogaria-nacional',segment:'drogaria'},preview=planRetailWorkshopDemoCleanup(f.store,options);assert.equal(preview.services,6);assert.equal(preview.resources,2);cleanupRetailWorkshopDemo(f.store,options);assert.equal(f.store.one('SELECT price FROM services WHERE id=?','oil').price,9999);assert.equal(f.store.one('SELECT id FROM resources WHERE id=?','mechanics').id,'mechanics');});

test('simulador: três cenários demo nomeados, idempotentes, sem apagar o Cliente simulador antigo',t=>{const f=fixture();t.after(()=>f.close());const legacy={id:id(),name:'Cliente simulador',phone:'550000000099'};f.store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,1,?)',legacy.id,legacy.name,legacy.phone,'',now());const first=seedRetailSimulator(f.store);assert.equal(first.name,'Mariana Costa · demo');assert.equal(first.phone,'550000000091');assert.equal(first.is_demo,1);const ids=RETAIL_SIMULATOR_CUSTOMERS.map(c=>f.store.one('SELECT id FROM customers WHERE phone=?',c.phone).id);assert.equal(seedRetailSimulator(f.store).id,first.id,'segunda chamada devolve o mesmo primeiro cenário');assert.deepEqual(RETAIL_SIMULATOR_CUSTOMERS.map(c=>f.store.one('SELECT id FROM customers WHERE phone=?',c.phone).id),ids,'idempotente: nenhum cenário duplicado');const demos=f.store.all('SELECT name,phone,is_demo FROM customers WHERE is_demo=1 ORDER BY phone');assert.deepEqual(demos.map(c=>c.name),['Mariana Costa · demo','Rafael Souza · demo','Juliana Almeida · demo','Cliente simulador']);assert.deepEqual(demos.map(c=>c.phone),['550000000091','550000000092','550000000093','550000000099']);assert.ok(demos.every(c=>c.is_demo===1));assert.equal(f.store.one('SELECT id FROM customers WHERE phone=?','550000000099').id,legacy.id,'o cliente antigo não é apagado nem recriado');});

test('saudação não duplica: oi/menu responde só a pergunta, sem repetir "Olá! Sou a Lara"',t=>{const f=fixture();t.after(()=>f.close());const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);for(const greeting of ['oi','menu','bom dia']){const answer=bot.respond(c,greeting);assert.equal(answer.text,'Quais produtos você procura?',greeting);assert.doesNotMatch(answer.text,/Olá|Sou a Lara/);}});

test('CSV em português com ponto e vírgula, acentos e preço brasileiro; erro cita a coluna em português',()=>{
  const rows=parseProductCsv('nome;código;preço;estoque;mínimo;categoria\nCreme hidratante;CR-200;R$ 12,50;4;2;Higiene\nVitamina C;VIT-C;18,90;10;3;Vitaminas');
  assert.deepEqual(rows,[{name:'Creme hidratante',sku:'CR-200',category:'Higiene',price:1250,stock:4,minimum:2},{name:'Vitamina C',sku:'VIT-C',category:'Vitaminas',price:1890,stock:10,minimum:3}]);
  assert.equal(parseProductCsv('nome;codigo;preco;estoque;minimo\nSabonete;SAB-1;3,50;20;5')[0].price,350,'sem acento e sem categoria também vale');
  assert.equal(parseProductCsv('nome,codigo,preco,estoque,minimo,categoria\n"Sabonete, líquido",SAB-2,"R$ 9,90",7,1,Higiene')[0].price,990,'português com vírgula continua aceito');
  assert.throws(()=>parseProductCsv('nome;código;estoque;mínimo\nX;X-1;1;0'),/Coluna obrigatória ausente: preço/);
  assert.throws(()=>parseProductCsv('name;sku;stock;minimum\nX;X-1;1;0'),/Coluna obrigatória ausente: preço/,'erro em português mesmo com cabeçalho em inglês');
});

// ---- Fatia fluxo da Lara drogaria (itens 11-19): ponta a ponta pelo mecanismo existente (createRetailConversation) ----
function retailSettings(f,{delivery=false,fee=500,pixKey}={}){f.store.saveSettings({retail:{v:1,delivery:{enabled:delivery,areas:delivery?[{name:'Centro',fee}]:[],fee:{amount:fee,currency:'BRL',example:false,label:'Taxa'},minimumOrder:{amount:0}},pickup:{enabled:true},payment:{methods:['pix_on_delivery','cash','card_on_delivery'],online:false,...(pixKey?{pixKey}:{})},prescription:{policy:'pharmacist_only'}}});}
const stockOf=(f,sku)=>f.store.one('SELECT stock FROM products WHERE sku=?',sku).stock;
const setStock=(f,sku,stock)=>f.store.run('UPDATE products SET stock=? WHERE sku=?',stock,sku);

test('11: vários produtos e quantidades na mesma mensagem somam certo (2 álcoois + 1 vitamina = R$ 42,70)',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 const offer=bot.respond(c,'quero 2 álcoois 70% e 1 vitamina C');
 assert.match(offer.text,/2 × Álcool 70% 1 L — R\$ 23,80/);assert.match(offer.text,/1 × Vitamina C 1 g — R\$ 18,90/);assert.match(offer.text,/Total dos produtos: R\$ 42,70/);
 assert.doesNotMatch(offer.text,/R\$\u00a0/,'preço sempre com espaço comum');
 bot.respond(c,'retirada');assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado! Código DR-/);
 const order=f.store.one('SELECT * FROM retail_orders');assert.equal(order.subtotal,4270);
 assert.deepEqual(f.store.all('SELECT name,quantity FROM retail_order_items ORDER BY name').map(i=>[i.name,i.quantity]),[['Vitamina C 1 g',1],['Álcool 70% 1 L',2]]);
 assert.equal(stockOf(f,'ALC-70-1L'),12);assert.equal(stockOf(f,'VIT-C-1G'),17);});

test('11: quantidade acima do estoque avisa o limite real, oferece o disponível ou atendente e nunca confirma o impossível',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);setStock(f,'DIP-500',18);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 const offer=bot.respond(c,'quero 500 dipironas');
 assert.match(offer.text,/Temos só 18 unidades de Dipirona 500 mg/);assert.match(offer.text,/você pediu 500/);assert.match(offer.text,/ATENDENTE/);
 assert.match(bot.respond(c,'confirmar').text,/Temos só 18/,'CONFIRMAR não fura o estoque');
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,0);
 const adjusted=bot.respond(c,'sim');assert.match(adjusted.text,/18 × Dipirona 500 mg — R\$ 178,20/);
 bot.respond(c,'retirada');assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado/);
 assert.equal(f.store.one('SELECT quantity FROM retail_order_items').quantity,18);assert.equal(stockOf(f,'DIP-500'),0);});

test('11: acima do estoque aceita outra quantidade informada pelo cliente',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);setStock(f,'DIP-500',18);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 bot.respond(c,'quero 500 dipironas');const adjusted=bot.respond(c,'10');
 assert.match(adjusted.text,/10 × Dipirona 500 mg — R\$ 99,00/);assert.doesNotMatch(adjusted.text,/Temos só/);});

test('12: adicionar, remover e corrigir item no meio do pedido atualiza o resumo',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 bot.respond(c,'quero uma dipirona');bot.respond(c,'retirada');
 const added=bot.respond(c,'faltou o álcool, são 2 também');
 assert.match(added.text,/2 × Álcool 70% 1 L/);assert.match(added.text,/Total dos produtos: R\$ 33,70/);assert.doesNotMatch(added.text,/entrega/i);
 const removed=bot.respond(c,'tira o álcool');
 assert.match(removed.text,/Removi Álcool 70% 1 L/);assert.match(removed.text,/Total dos produtos: R\$ 9,90/);
 const corrected=bot.respond(c,'na verdade são 3 dipironas');
 assert.match(corrected.text,/3 × Dipirona 500 mg — R\$ 29,70/);
 assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado/);
 assert.deepEqual(f.store.all('SELECT name,quantity FROM retail_order_items').map(i=>[i.name,i.quantity]),[['Dipirona 500 mg',3]]);});

test('13: cancelar/desistir em qualquer etapa pré-confirmação encerra limpo, sem código, e dá para recomeçar',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 bot.respond(c,'quero uma dipirona');bot.respond(c,'retirada');
 const cancelled=bot.respond(c,'cancela, desisti');
 assert.match(cancelled.text,/Pedido cancelado/);assert.match(cancelled.text,/Nenhum código foi gerado/);
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,0);
 assert.equal(f.store.one('SELECT state_json FROM conversations WHERE id=?',c.id).state_json,'{}');
 assert.match(bot.respond(c,'quero uma vitamina C').text,/Vitamina C/,'recomeça depois do cancelamento');});

test('13: cancelar pedido já confirmado orienta com o código, chama a equipe e não finge que cancelou',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 bot.respond(c,'quero uma dipirona pra retirar');const done=bot.respond(c,'confirmar');
 const code=/DR-[A-Z0-9]+/.exec(done.text)[0];
 const answer=bot.respond(c,'cancela meu pedido');
 assert.match(answer.text,new RegExp(code));assert.match(answer.text,/ainda NÃO foi cancelado/);assert.match(answer.text,/equipe/);
 assert.equal(f.store.one('SELECT status FROM retail_orders').status,'received','status não muda sem a equipe');
 assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,1);});

test('14: status responde código e situação do último pedido e aceita o código informado',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 assert.match(bot.respond(c,'qual o status do meu pedido?').text,/Ainda não encontrei nenhum pedido/);
 bot.respond(c,'quero uma dipirona pra retirar');const code=/DR-[A-Z0-9]+/.exec(bot.respond(c,'confirmar').text)[0];
 const status=bot.respond(c,'qual o status do meu pedido?');
 assert.match(status.text,new RegExp(code));assert.match(status.text,/Recebido/);assert.doesNotMatch(status.text,/Não encontrei esse produto/);
 f.store.run("UPDATE retail_orders SET status='separating'");
 assert.match(bot.respond(c,`status ${code}`).text,/Em separação/);
 assert.match(bot.respond(c,'status DR-XXXXXX').text,/Não encontrei o pedido DR-XXXXXX no seu cadastro/);});

test('15: entrega desligada é dita já na primeira resposta, sem jargão, e a retirada segue o fluxo',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f,{delivery:false});const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 const first=bot.respond(c,'quero uma fralda M entregue em casa');
 assert.match(first.text,/Fralda descartável tamanho M — R\$ 42,90/);
 assert.match(first.text,/no momento trabalhamos só com retirada na loja/i);
 assert.doesNotMatch(first.text,/configurada/i);
 const insisted=bot.respond(c,'mas eu quero entrega');
 assert.match(insisted.text,/só com retirada na loja/);assert.doesNotMatch(insisted.text,/configurada/i);
 assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado/);
 assert.equal(f.store.one('SELECT fulfillment FROM retail_orders').fulfillment,'pickup');});

test('15: entrega ligada pedida na primeira mensagem vai direto ao endereço e confirma com a taxa',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f,{delivery:true,fee:500});const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 const first=bot.respond(c,'quero uma dipirona entregue em casa');
 assert.match(first.text,/endereço para entrega/);assert.doesNotMatch(first.text,/só com retirada/);
 const summary=bot.respond(c,'Rua Um, 123, Centro');
 assert.match(summary.text,/taxa configurada de R\$ 5,00/);assert.match(summary.text,/R\$ 14,90/);
 assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado/);
 const order=f.store.one('SELECT * FROM retail_orders');assert.equal(order.fulfillment,'delivery');assert.equal(order.delivery_fee,500);});

test('16: desconto, fora de contexto e produto inexistente têm respostas diferentes e o pedido é mantido',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 bot.respond(c,'quero uma dipirona');
 const discount=bot.respond(c,'tem desconto?');
 assert.match(discount.text,/não temos desconto ou promoção vigente/);assert.match(discount.text,/Dipirona 500 mg/,'pedido mantido');
 assert.doesNotMatch(discount.text,/Não encontrei esse produto/);
 const snack=bot.respond(c,'quero um lanche');
 assert.match(snack.text,/Aqui é uma drogaria/);assert.match(snack.text,/Dipirona 500 mg/,'pedido mantido');
 const unknown=bot.respond(c,'quero paracetamol');
 assert.match(unknown.text,/Não encontrei esse produto no catálogo aqui da loja/);assert.match(unknown.text,/Dipirona 500 mg/,'pedido mantido');
 bot.respond(c,'retirada');assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado/);
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,1);});

test('16: produto inexistente com alternativa próxima oferece a alternativa sem inventar',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 const answer=bot.respond(c,'quero vitamina D');
 assert.match(answer.text,/Não encontrei esse produto no catálogo aqui da loja/);
 assert.match(answer.text,/Vitamina C 1 g — R\$ 18,90/);
 assert.match(bot.respond(c,'sim').text,/1 × Vitamina C 1 g/);});

test('17: pergunta de preço responde o preço e pergunta se quer pedir, sem presumir pedido',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 const answer=bot.respond(c,'quanto custa a dipirona?');
 assert.match(answer.text,/Dipirona 500 mg — R\$ 9,90/);
 assert.doesNotMatch(answer.text,/Total|CONFIRMAR|Confirma esses itens/);
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,0);
 assert.match(bot.respond(c,'sim').text,/1 × Dipirona 500 mg/,'só vira pedido com o sim');});

test('18: Pix informado é retomado no resumo e a chave configurada é apresentada',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f,{pixKey:'drogaria@exemplo.com'});const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 const offer=bot.respond(c,'quero uma dipirona, vou pagar no pix');
 assert.match(offer.text,/Pagamento: Pix \(chave: drogaria@exemplo\.com\)/);
 const summary=bot.respond(c,'retirada');
 assert.match(summary.text,/Pagamento: Pix \(chave: drogaria@exemplo\.com\)/);
 const done=bot.respond(c,'confirmar');
 assert.match(done.text,/Pagamento: Pix \(chave: drogaria@exemplo\.com\)/);
 assert.equal(f.store.one('SELECT payment_method FROM retail_orders').payment_method,'pix_on_delivery');});

test('18: Pix sem chave configurada vira Pix na retirada, sem inventar chave',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 assert.match(bot.respond(c,'vou pagar no pix').text,/Anotado: pagamento via Pix/);
 const offer=bot.respond(c,'quero uma dipirona pra retirar');
 assert.match(offer.text,/Pagamento: Pix na retirada/);assert.doesNotMatch(offer.text,/chave/);
 const done=bot.respond(c,'confirmar');
 assert.match(done.text,/Pagamento: Pix na retirada/);assert.doesNotMatch(done.text,/chave/);});

test('19: pedido confirmado baixa o estoque na confirmação (18 -> 17) e confirmar de novo não duplica',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);setStock(f,'DIP-500',18);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 bot.respond(c,'quero uma dipirona pra retirar');
 assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado! Código DR-/);
 assert.equal(stockOf(f,'DIP-500'),17,'products.stock (o que o painel lê) já reflete a reserva');
 assert.equal(f.store.one('SELECT status FROM retail_orders').status,'received');
 assert.match(bot.respond(c,'confirmar').text,/Não há pedido aguardando confirmação/);
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,1);assert.equal(stockOf(f,'DIP-500'),17);});

test('mantido: typo entendido, atendente transfere e saudação não duplica',t=>{const f=fixture();t.after(()=>f.close());retailSettings(f);const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 assert.equal(bot.respond(c,'oi').text,'Quais produtos você procura?');
 const offer=bot.respond(c,'quelo uma dipirona pra retira');
 assert.match(offer.text,/1 × Dipirona 500 mg — R\$ 9,90/);assert.match(offer.text,/Retirada na loja/);
 assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado/);
 assert.match(bot.respond(c,'quero um atendente').text,/chamar uma pessoa da equipe/);
 assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,1);});
