import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {createStore,id,now} from '../server/db.js';
import {createCore} from '../server/core.js';
import {createRetailConversation,createRetailFollowups,ensureRetailCatalog} from '../server/retail.js';
import {createGrowth} from '../server/growth.js';
import {resolveProfile} from '../server/segments.js';

function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-retail-growth-'));const store=createStore(dir,{env:{}});store.saveSettings({name:'Drogaria Nacional',business:{segment:'drogaria'}});ensureRetailCatalog(store);return {dir,store,close(){this.store.db.close();fs.rmSync(dir,{recursive:true,force:true});}};}
function conversation(store,{channel='demo',isDemo=0,phone='5511999990000'}={}){const customer={id:id(),name:'Cliente Teste',phone,notes:'',is_demo:isDemo,created_at:now()};store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,?,?)',...Object.values(customer));const c={id:id(),customer_id:customer.id,channel,external_id:null,human:0,state_json:'{}',unread:0,updated_at:now()};store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,?,?,?,?)',...Object.values(c));return {...c,customer};}
const bySku=(f,sku)=>f.store.one('SELECT * FROM products WHERE sku=?',sku);
function setComplements(f,sku,skus){f.store.run('UPDATE products SET complements_json=? WHERE sku=?',JSON.stringify(skus.map(s=>bySku(f,s).id)),sku);}

test('agregação: oferta uma vez com 1 item, SIM adiciona e fecha um pedido só com 2 itens',t=>{const f=fixture();t.after(()=>f.close());setComplements(f,'DIP-500',['TERM-DIG']);
 const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 const offer=bot.respond(c,'quero uma dipirona pra retirar');
 assert.match(offer.text,/Quer que eu veja mais alguma coisa para acompanhar\?/);
 assert.match(offer.text,/Quem leva Dipirona 500 mg costuma levar também Termômetro digital — R\$ 24,90/);
 const added=bot.respond(c,'sim');
 assert.match(added.text,/Termômetro digital/);assert.match(added.text,/Total dos produtos: R\$ 34,80/);
 assert.doesNotMatch(added.text,/costuma levar também/,'não oferece de novo');
 assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado/);
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_orders').n,1);
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_order_items').n,2);});

test('agregação: NÃO recusa sem insistir e ignorar segue o fluxo',t=>{const f=fixture();t.after(()=>f.close());setComplements(f,'DIP-500',['TERM-DIG']);
 const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 bot.respond(c,'quero uma dipirona pra retirar');
 const declined=bot.respond(c,'não');
 assert.doesNotMatch(declined.text,/costuma levar também/);assert.match(declined.text,/Dipirona/);
 assert.match(bot.respond(c,'confirmar').text,/Pedido confirmado/);
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_order_items').n,1);
 const c2=conversation(f.store,{phone:'5511999990001'});
 bot.respond(c2,'quero uma dipirona');
 const ignored=bot.respond(c2,'retirada');
 assert.match(ignored.text,/retirada/i);assert.doesNotMatch(ignored.text,/costuma levar também/);
 assert.match(bot.respond(c2,'confirmar').text,/Pedido confirmado/);});

test('agregação: sem estoque do complementar ou carrinho com 2 itens não oferece nada',t=>{const f=fixture();t.after(()=>f.close());setComplements(f,'DIP-500',['TERM-DIG']);
 f.store.run("UPDATE products SET stock=0 WHERE sku='TERM-DIG'");
 const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 assert.doesNotMatch(bot.respond(c,'quero uma dipirona pra retirar').text,/costuma levar também/);
 f.store.run("UPDATE products SET stock=5 WHERE sku='TERM-DIG'");
 const c2=conversation(f.store,{phone:'5511999990002'});
 assert.doesNotMatch(bot.respond(c2,'quero dipirona e vitamina C').text,/costuma levar também/,'carrinho já com 2 itens');});

test('avaliação: pede nota após confirmar, registra 1-5, ignorar e nota inválida não travam',t=>{const f=fixture();t.after(()=>f.close());
 const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 bot.respond(c,'quero uma dipirona pra retirar');
 assert.match(bot.respond(c,'confirmar').text,/avalia este atendimento, de 1 a 5/);
 assert.match(bot.respond(c,'5').text,/Nota 5 registrada/);
 assert.equal(f.store.one('SELECT rating FROM retail_orders').rating,5);
 const c2=conversation(f.store,{phone:'5511999990003'});
 bot.respond(c2,'quero uma vitamina C pra retirar');bot.respond(c2,'confirmar');
 assert.match(bot.respond(c2,'quero um álcool').text,/Álcool/,'ignorar a nota segue o fluxo');
 const c3=conversation(f.store,{phone:'5511999990004'});
 bot.respond(c3,'quero uma dipirona pra retirar');bot.respond(c3,'confirmar');
 assert.match(bot.respond(c3,'9').text,/não registrei avaliação/);
 assert.match(bot.respond(c3,'quero uma vitamina C').text,/Vitamina C/,'sem loop após nota inválida');});

test('filial: produto desconhecido e sem estoque nunca são só "não tem"',t=>{const f=fixture();t.after(()=>f.close());
 const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 const unknown=bot.respond(c,'quero um shampoo anticaspa');
 assert.match(unknown.text,/filial/);assert.match(unknown.text,/ATENDENTE/);
 f.store.run("UPDATE products SET stock=0 WHERE sku='DIP-500'");
 const zero=bot.respond(c,'quero dipirona');
 assert.match(zero.text,/filial/);assert.match(zero.text,/ATENDENTE/);
 assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,0);});

test('pós-venda: agenda só WhatsApp real, demo não agenda, SAIR cancela e tick respeita opt-out/humano',async t=>{const f=fixture();t.after(()=>f.close());
 const bot=createRetailConversation(f.store,createCore(f.store));
 const demo=conversation(f.store,{isDemo:1,phone:'550000000091'});
 bot.respond(demo,'quero uma dipirona pra retirar');bot.respond(demo,'confirmar');
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_followups').n,0,'demo nunca agenda');
 const real=conversation(f.store,{channel:'whatsapp',phone:'5511999990010'});
 bot.respond(real,'quero uma dipirona pra retirar');bot.respond(real,'confirmar');
 const follow=f.store.one('SELECT * FROM retail_followups');
 assert.ok(follow,'pedido real agenda pós-venda');
 assert.match(follow.body,/como foi o tratamento, resolveu\?/);
 assert.ok(new Date(follow.due_at)-Date.now()>6*86400000&&new Date(follow.due_at)-Date.now()<8*86400000,'7 dias por padrão');
 // SAIR cancela o pendente
 assert.match(bot.respond(real,'SAIR').text,/saiu da lista/);
 assert.equal(f.store.one('SELECT status FROM retail_followups WHERE id=?',follow.id).status,'cancelled');
 // tick: vencido + opt-out não envia; sem opt-out envia uma vez
 const real2=conversation(f.store,{channel:'whatsapp',phone:'5511999990011'});
 bot.respond(real2,'quero uma vitamina C pra retirar');bot.respond(real2,'confirmar');
 f.store.run("UPDATE retail_followups SET due_at='2020-01-01T12:00:00.000Z' WHERE status='pending'");
 const sent=[];
 const wa={status:()=>({status:'ready'}),eligible:()=>true,send:async(c,body)=>{sent.push(body);return {};}};
 const fakeBot={conversation:(customerId)=>f.store.one('SELECT * FROM conversations WHERE customer_id=?',customerId)};
 // meio-dia de uma segunda-feira (horário comercial)
 const monday=Date.parse('2026-12-21T16:00:00Z');
 assert.equal(await createRetailFollowups(f.store,createCore(f.store)).tick(wa,fakeBot,{at:monday}),1);
 assert.equal(sent.length,1);
 assert.equal(await createRetailFollowups(f.store,createCore(f.store)).tick(wa,fakeBot,{at:monday}),0,'uma vez por pedido');});

test('campanhas drogaria: módulo ligado, público só quem comprou/conversou com aceite, {loja} renderiza',t=>{const f=fixture();t.after(()=>f.close());
 assert.equal(resolveProfile({segment:'drogaria'}).navigation.campaigns,true);
 assert.equal(resolveProfile({segment:'drogaria'}).navigation.insights,false,'oportunidades continua fora');
 assert.equal(resolveProfile({segment:'oficina'}).navigation.campaigns,true,'oficina intacta');
 const core=createCore(f.store),growth=createGrowth(f.store,core);
 const buyer=conversation(f.store,{channel:'whatsapp',phone:'5511999990020'});
 const bot=createRetailConversation(f.store,core);
 bot.respond(buyer,'quero uma dipirona pra retirar');bot.respond(buyer,'confirmar');
 const cold=conversation(f.store,{phone:'5511999990021'}); // nunca comprou nem conversou no WhatsApp
 for(const c of [buyer,cold])growth.preference(c.customer_id,{marketing:true},'staff:test');
 const campaign=growth.saveCampaign({title:'Recompra',body:'Olá {nome}! Novidade na {loja}.',segment:'buyers'});
 const preview=growth.preview(campaign.id);
 assert.deepEqual(preview.recipients.map(r=>r.id),[buyer.customer_id],'só quem comprou');
 assert.match(preview.recipients[0].body,/Novidade na Drogaria Nacional/);
 assert.match(preview.recipients[0].body,/SAIR/);
 const all=growth.saveCampaign({title:'Geral',body:'Olá {nome}!',segment:'consenting'});
 assert.deepEqual(growth.preview(all.id).recipients.map(r=>r.id),[buyer.customer_id],'lista fria fora mesmo com aceite');});

test('anomalia: sugestão pendente anterior + agregação + CONFIRMAR nunca adiciona item',t=>{const f=fixture();t.after(()=>f.close());setComplements(f,'DIP-500',['TERM-DIG']);
 const bot=createRetailConversation(f.store,createCore(f.store)),c=conversation(f.store);
 bot.respond(c,'quanto custa a dipirona?'); // deixa pendingOffer de dipirona
 const offer=bot.respond(c,'quero uma dipirona pra retirar');
 assert.match(offer.text,/costuma levar também Termômetro/);
 const added=bot.respond(c,'sim');
 assert.match(added.text,/Total dos produtos: R\$ 34,80/);
 const confirmed=bot.respond(c,'confirmar');
 assert.match(confirmed.text,/Pedido confirmado/,'primeiro CONFIRMAR confirma');
 assert.match(confirmed.text,/Total R\$ 34,80/);
 assert.equal(f.store.one('SELECT COUNT(*) n FROM retail_order_items').n,2);
 assert.equal(f.store.one("SELECT quantity FROM retail_order_items WHERE name LIKE 'Dipirona%'").quantity,1);});
