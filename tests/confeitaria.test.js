import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {createStore,id,now} from '../server/db.js';
import {EventEmitter} from 'node:events';
import {createServer} from 'node:http';
import {createApp} from '../server/app.js';
import {createAuth} from '../server/auth.js';
import {createCore,localClock} from '../server/core.js';
import {addDays,brDate} from '../server/business-hours.js';
import {
  DENISE_CONFIG,quoteConfeitaria,seedDeniseTenant,ensureConfeitaria,
  confeitariaConfig,publicCatalog,createConfeitariaOrder,dayAvailability,
  createConfeitariaConversation,confeitariaFinance,confeitariaOrders,ordersOnDay,confeitariaDisplayName
} from '../server/confeitaria.js';
import {scopedConfeitaria,confeitariaFinanceOf,confeitariaPeriod,ordersInPeriod,groupOrdersByDay} from '../src/confeitariaView.js';

function fixture(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-confeitaria-'));
  const store=createStore(dir,{env:{}});
  store.saveSettings({name:'Denise Fonseca',business:{segment:'confeitaria'}});
  seedDeniseTenant(store);
  return {dir,store,close(){this.store.db.close();fs.rmSync(dir,{recursive:true,force:true});}};
}
function customer(store){
  const c={id:id(),name:'Cliente',phone:'55619'+String(10000000+Math.floor(Math.random()*89999999))};
  store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,0,?)',c.id,c.name,c.phone,'',now());
  return c;
}
function conversation(store){
  const c=customer(store),conv={id:id(),customer_id:c.id,channel:'demo',state_json:'{}'};
  store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,NULL,0,?,0,?)',
    conv.id,c.id,'demo','{}',now());
  return conv;
}
function namedConversation(store,name,isDemo=0){
  const c={id:id(),name,phone:'55619'+String(10000000+Math.floor(Math.random()*89999999))};
  store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,?,?)',c.id,c.name,c.phone,'',isDemo,now());
  const conv={id:id(),customer_id:c.id,channel:isDemo?'demo':'whatsapp',state_json:'{}'};
  store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,NULL,0,?,0,?)',
    conv.id,c.id,conv.channel,'{}',now());
  return conv;
}
const futureDay=(n=10)=>addDays(localClock().day,n);

test('seed da Denise grava cadastro real, marca e horários uma única vez',t=>{
  const f=fixture();t.after(()=>f.close());
  const config=confeitariaConfig(f.store);
  assert.equal(config.kits.length,4);
  assert.equal(config.kits[1].completePrice,34500,'kit completo 20 mantém preço fechado com desconto');
  assert.equal(config.regras.capacidadeDia,15);
  assert.equal(config.regras.saldoAntesEntrega,true);
  assert.equal(f.store.settings().brand.name,'Denise Fonseca');
  assert.match(f.store.settings().brand.logo.src,/denise-fonseca/);
  assert.equal(f.store.settings().businessHours[0].closing,720,'domingo até 12h');
  const edited=structuredClone(config);edited.kits[0].price=16000;
  f.store.saveSettings({confeitaria:edited});
  seedDeniseTenant(f.store);
  assert.equal(confeitariaConfig(f.store).kits[0].price,16000,'seed não sobrescreve edição da gerente');
});

test('cálculo: decoração fechada, massa, recheio especial por kg, embalagem e sinal',()=>{
  const quote=quoteConfeitaria(DENISE_CONFIG,{
    kitId:'kit-20',comDecoracao:true,massaId:'chocolate',
    recheio:'Ninho com Nutella',adicionais:['topo'],fulfillment:'entrega'
  });
  assert.equal(quote.total,34500+1000+4000+1000,'topo incluso no kit completo não cobra de novo');
  assert.equal(quote.deposit,20250);
  assert.equal(quote.balance,20250);
  const simples=quoteConfeitaria(DENISE_CONFIG,{kitId:'kit-30',comDecoracao:true,massaId:'branca',recheio:'Ninho'});
  assert.equal(simples.total,45000,'kit 30 com decoração segue kit + R$ 100');
});

test('antecedência de 3 dias e capacidade de 15 encomendas por dia',t=>{
  const f=fixture();t.after(()=>f.close());
  const config=confeitariaConfig(f.store),c=customer(f.store);
  assert.equal(dayAvailability(f.store,config,futureDay(2)).ok,false);
  assert.throws(()=>createConfeitariaOrder(f.store,{
    customerId:c.id,selection:{kitId:'kit-10',massaId:'branca',recheio:'Ninho'},day:futureDay(2)
  }),/antecedência/);
  const day=futureDay(10);
  for(let i=0;i<15;i++){
    createConfeitariaOrder(f.store,{customerId:c.id,selection:{kitId:'kit-10',massaId:'branca',recheio:'Ninho'},day});
  }
  assert.equal(dayAvailability(f.store,config,day).reason,'lotado');
  assert.throws(()=>createConfeitariaOrder(f.store,{
    customerId:c.id,selection:{kitId:'kit-10',massaId:'branca',recheio:'Ninho'},day
  }),/lotou/);
  const finance=confeitariaFinance(f.store);
  assert.equal(finance.encomendas,15);
  assert.equal(finance.aReceber,15*15000);
});

test('página pública reflete preço editado e kit desativado some',t=>{
  const f=fixture();t.after(()=>f.close());
  const config=confeitariaConfig(f.store);
  config.kits[0].price=17000;config.kits[1].active=false;
  f.store.saveSettings({confeitaria:config});
  const catalog=publicCatalog(f.store);
  assert.equal(catalog.kits[0].price,17000);
  assert.equal(catalog.kits.some(k=>k.id==='kit-20'),false);
  assert.equal(catalog.regras.saldoAntesEntrega,true);
  assert.match(catalog.hoursText,/Seg a sex/);
});

test('Lara fecha encomenda vinda da página, com sinal, Pix e saldo antes da retirada',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store)),c=conversation(f.store);
  let answer=bot.respond(c,'Olá! Quero encomendar o Combo 20 pessoas com decoração (R$ 345). Pode me passar os detalhes?');
  assert.match(answer.text,/tema/i,'tema vem antes de massa/recheio/data');
  answer=bot.respond(c,'tema Carros, Matteo, 1 ano');
  assert.match(answer.text,/massa/i);
  answer=bot.respond(c,'chocolate');
  assert.match(answer.text,/recheio/i);
  answer=bot.respond(c,'ninho com nutella');
  assert.match(answer.text,/adicional/i);
  answer=bot.respond(c,'nenhum');
  assert.match(answer.text,/data/i);
  const day=futureDay(12);
  answer=bot.respond(c,brDate(day));
  assert.match(answer.text,/horas/i);
  answer=bot.respond(c,'10:00');
  assert.match(answer.text,/retirar|Uber/i);
  answer=bot.respond(c,'retirada');
  assert.match(answer.text,/seu nome/i,'coleta o nome antes do resumo');
  answer=bot.respond(c,'Victor');
  assert.match(answer.text,/Cliente: Victor/);
  assert.match(answer.text,/Kit Completo 20 pessoas/,'resumo ecoa o tamanho escolhido');
  assert.match(answer.text,/CONFIRMAR para reservar, CANCELAR para encerrar ou me diga o que mudar/);
  assert.match(answer.text,/Total: R\$ 395,00/);
  assert.match(answer.text,/antes da retirada ou da entrega/);
  answer=bot.respond(c,'confirmar');
  assert.match(answer.text,/Encomenda registrada! Código DF-/,'fechamento alterna sem repetir o nome do resumo');
  assert.doesNotMatch(answer.text,/Victor/,'nome não repete na fala seguinte ao resumo');
  assert.match(answer.text,/Retirada na Quadra 103 do Total Ville, Santa Maria\/DF/,'confirmação reafirma a retirada');
  assert.equal((answer.text.match(/antes da retirada ou da entrega/g)||[]).length,1,'saldo sem frase duplicada');
  assert.match(answer.text,/Pix 61993453397/,'Pix só depois da confirmação');
  const order=f.store.one('SELECT * FROM confeitaria_orders');
  assert.equal(order.status,'aguardando_sinal');
  assert.equal(order.total,39500);
  assert.equal(order.deposit,19750);
  assert.equal(order.day,day);
});

test('Lara recusa data sem antecedência e agenda lotada, oferece outra data',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store)),c=conversation(f.store);
  bot.respond(c,'quero kit para 10 pessoas sem decoração');
  bot.respond(c,'tema Carros');bot.respond(c,'branca');bot.respond(c,'ninho');bot.respond(c,'nenhum');
  const answer=bot.respond(c,brDate(futureDay(1)));
  assert.match(answer.text,/antecedência/);
  const day=futureDay(11),cli=customer(f.store);
  for(let i=0;i<15;i++)createConfeitariaOrder(f.store,{customerId:cli.id,selection:{kitId:'kit-10',massaId:'branca',recheio:'Ninho'},day});
  const lotado=bot.respond(c,brDate(day));
  assert.match(lotado.text,/lotou/);
});

test('desconto recebe não claro, sem Pix e sem escalar; Denise só se o cliente aceitar',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store)),c=conversation(f.store);
  const answer=bot.respond(c,'você faz um desconto pra mim? vou pagar no pix a vista');
  assert.match(answer.text,/não consigo desconto/);
  assert.match(answer.text,/preços dos kits são fechados/);
  assert.doesNotMatch(answer.text,new RegExp(DENISE_CONFIG.regras.pixKey),'chave Pix não sai antes da confirmação');
  assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,0,'sem escalação automática');
  const accepted=bot.respond(c,'sim');
  assert.match(accepted.text,/chamei a Denise/);
  const conv=f.store.one('SELECT human,handoff_reason FROM conversations WHERE id=?',c.id);
  assert.equal(conv.human,1);
  assert.ok(conv.handoff_reason);
});

test('ensure não semeia dados da Denise em confeitaria genérica',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-confeitaria-generica-'));
  const store=createStore(dir,{env:{}});
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  store.saveSettings({name:'Outra Confeitaria',business:{segment:'confeitaria'}});
  assert.equal(ensureConfeitaria(store),null);
  assert.equal(store.settings().confeitaria,undefined);
});

test('painel confeitaria: temas da marca sem vazamento de oficina/drogaria',()=>{
  const css=fs.readFileSync(new URL('../src/confeitaria.css',import.meta.url),'utf8');
  const shell=fs.readFileSync(new URL('../src/AppShell.jsx',import.meta.url),'utf8');
  const auth=fs.readFileSync(new URL('../src/Auth.jsx',import.meta.url),'utf8');
  const growth=fs.readFileSync(new URL('../src/Growth.jsx',import.meta.url),'utf8');
  const components=fs.readFileSync(new URL('../src/components.jsx',import.meta.url),'utf8');
  // Tokens rosa suave/creme/marrom nos dois temas, escopo fechado no segmento.
  assert.match(css,/\.operations-app\[data-segment="confeitaria"\][^{]*\{[^}]*--bg-base:#241817/,'fundo escuro marrom');
  assert.match(css,/:root\[data-theme="light"\] \.operations-app\[data-segment="confeitaria"\][^{]*\{[^}]*--bg-base:#fff6ee/,'fundo claro creme');
  assert.match(css,/--lime:#f2a7c3/,'verde-limão remapeado para rosa no escuro');
  assert.match(css,/--lime:#b03060/,'verde-limão remapeado para rosa no claro');
  assert.match(css,/\.operations-app\[data-segment="confeitaria"\] \.sidebar\{[^}]*var\(--conf-brown-deep\)/,'sidebar escura marrom');
  assert.match(css,/:root\[data-theme="light"\] \.operations-app\[data-segment="confeitaria"\] \.sidebar\{[^}]*#fdf0f5/,'sidebar clara creme/rosa');
  assert.match(css,/\.operations-app\[data-segment="confeitaria"\] \.avatar[^{]*\{[^}]*var\(--conf-rose\)/,'avatar sem azul-marinho');
  assert.match(css,/\.operations-app\[data-segment="confeitaria"\] \.nav-count,[^{]*\.notify-count\{background:var\(--conf-rose\)/,'badges rosa');
  assert.match(css,/input\[type=checkbox\][^{]*\{accent-color:var\(--conf-rose\)\}/,'checkbox rosa');
  assert.match(css,/\.button:not\(\.secondary\):not\(\.outline\):disabled\{[^}]*#6b463e/,'desabilitado legível no escuro');
  assert.match(css,/\.scope\{display:block;flex:none\}/,'seletor Loja/Demonstração visível no celular sem sobrepor o logo');
  assert.match(shell,/profile\?\.segment!=='drogaria'&&<div className=\{'scope-note/,'faixa de base visível na confeitaria');
  // Textos do segmento, sem oficina/drogaria.
  assert.match(auth,/data-segment=\{tenant\.profile\?\.segment/,'login sabe o segmento');
  assert.match(auth,/Encomendas\.<br\/>Kits\./,'login fala de confeitaria');
  assert.match(auth,/clientes da sua confeitaria/,'login sem drogaria para a Denise');
  assert.match(growth,/Ex\.: Kit festa do mês/,'placeholder de campanha da confeitaria');
  assert.match(growth,/Campanhas da confeitaria/,'título de campanhas da confeitaria');
  assert.doesNotMatch(components,/sua oficina receber/,'estado vazio sem oficina');
});

test('página pública completa: FAQ, opções, rodapé e foto discreta',t=>{
  const f=fixture();t.after(()=>f.close());
  const catalog=publicCatalog(f.store);
  assert.equal(catalog.regras.capacidadeDia,15,'FAQ usa a capacidade do cadastro');
  assert.equal(catalog.regras.cancelamentoVoluntario,false,'FAQ usa a política do cadastro');
  const jsx=fs.readFileSync(new URL('../src/Confeitaria.jsx',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../src/confeitaria.css',import.meta.url),'utf8');
  // Seções restauradas da página aprovada, lendo o cadastro único.
  assert.match(jsx,/id="faq"[^>]*>[\s\S]*Perguntas frequentes[\s\S]*Antes de encomendar/,'FAQ presente');
  for(const question of ['antecedência preciso encomendar','sinal e o restante','formas de pagamento','Vocês entregam','recheios estão inclusos','remarcar ou cancelar','horário de atendimento']){
    assert.ok(jsx.includes(question),`pergunta do FAQ: ${question}`);
  }
  assert.match(jsx,/id="sabores"[\s\S]*Massas, recheios e adicionais/,'massas/recheios/adicionais fora do montador');
  assert.match(jsx,/sob consulta/,'adicional sem preço é sob consulta');
  assert.match(jsx,/id="como-encomendar"[\s\S]*conf-steps/,'como encomendar completo');
  assert.match(jsx,/conf-footer-grid/,'rodapé completo');
  assert.match(jsx,/instagram\.com\/\$\{instagramHandle\}/,'Instagram clicável no rodapé');
  assert.match(jsx,/Atendimento e retirada/,'horários e retirada no rodapé');
  assert.match(jsx,/Tecnologia KodeX/,'KodeX discreta no rodapé');
  assert.match(jsx,/Kits em destaque/,'carrossel com título visível');
  assert.match(jsx,/id="catalogo"[\s\S]*Kits, decoração e preços fechados/,'catálogo com título validado');
  for(const label of ['Tipo de kit','Para quantas pessoas','Massa','Adicionais','Entrega ou retirada']){
    assert.ok(jsx.includes(`<legend>${label}</legend>`),`rótulo visível do montador: ${label}`);
  }
  // Foto discreta: tamanho contido vence a largura total das seções.
  assert.match(css,/\.conf-public>figure\.conf-denise\{\s*width:min\(220px,68vw\);max-width:220px/,'foto contida no desktop');
  assert.match(css,/\.conf-public>figure\.conf-denise\{width:min\(190px,64vw\);max-width:190px\}/,'foto contida no celular');
  assert.match(jsx,/<figcaption>Denise<\/figcaption>/,'legenda só Denise');
  assert.match(jsx,/IntersectionObserver/,'transição própria ao entrar na tela');
  // Cabeçalho não cobre títulos e fotos não são recortadas.
  assert.match(css,/\.conf-public>section,\.conf-public>footer\{scroll-margin-top:104px\}/,'âncoras abaixo do cabeçalho fixo');
  assert.match(css,/\.conf-slide img,\.conf-builder-photo img,\.conf-card img\{object-fit:contain/,'fotos inteiras, sem corte');
  assert.match(css,/\.conf-public \.conf-section-title\{[^}]*clamp\(1\.65rem/,'títulos de seção com destaque');
});

test('simulador fora da loja: financeiro, capacidade e seletor por base',t=>{
  const f=fixture();t.after(()=>f.close());
  const config=confeitariaConfig(f.store),real=customer(f.store);
  const demo={id:id(),name:'Cliente simulador',phone:'550000000099'};
  f.store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,1,?)',demo.id,demo.name,demo.phone,'',now());
  const day=futureDay(10);
  createConfeitariaOrder(f.store,{customerId:demo.id,selection:{kitId:'kit-20',massaId:'branca',recheio:'Ninho'},day});
  // Loja real não vê a encomenda do simulador em nenhum indicador.
  assert.equal(confeitariaFinance(f.store).encomendas,0,'financeiro padrão é só a loja');
  assert.equal(confeitariaFinance(f.store).aReceber,0);
  assert.equal(confeitariaFinance(f.store,'demo').encomendas,1);
  assert.equal(confeitariaFinance(f.store,'demo').aReceber,25000);
  assert.equal(confeitariaFinance(f.store,'all').encomendas,1);
  assert.equal(ordersOnDay(f.store,day,false),0,'demo não ocupa capacidade da loja');
  assert.equal(ordersOnDay(f.store,day,true),1);
  assert.equal(dayAvailability(f.store,config,day,undefined,false).count,0);
  // Seletor alterna listas e contadores de forma consistente.
  const data={customers:f.store.all('SELECT * FROM customers'),confeitaria:{orders:confeitariaOrders(f.store)}};
  assert.equal(scopedConfeitaria(data,'real').orders.length,0);
  assert.equal(scopedConfeitaria(data,'real').customers.some(c=>c.id===demo.id),false);
  assert.equal(scopedConfeitaria(data,'demo').orders.length,1);
  assert.equal(scopedConfeitaria(data,'demo').customers[0].id,demo.id,'cliente simulador só na demonstração');
  assert.equal(confeitariaFinanceOf(scopedConfeitaria(data,'real').orders).aReceber,0);
  assert.equal(confeitariaFinanceOf(scopedConfeitaria(data,'demo').orders).aReceber,25000);
  // Encomenda real entra só na loja e não lota a demonstração.
  createConfeitariaOrder(f.store,{customerId:real.id,selection:{kitId:'kit-10',massaId:'branca',recheio:'Ninho'},day});
  assert.equal(confeitariaFinance(f.store).encomendas,1);
  assert.equal(confeitariaFinance(f.store).aReceber,15000);
  assert.equal(ordersOnDay(f.store,day,false),1);
  assert.equal(ordersOnDay(f.store,day,true),1,'bases contam capacidade separadas');
  // UI usa o mode e o seletor fica visível no celular.
  const jsx=fs.readFileSync(new URL('../src/Confeitaria.jsx',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../src/confeitaria.css',import.meta.url),'utf8');
  const shell=fs.readFileSync(new URL('../src/AppShell.jsx',import.meta.url),'utf8');
  assert.match(jsx,/scopedConfeitaria\(d,mode\)/,'telas da confeitaria respeitam a base');
  assert.match(jsx,/<Demo value=\{o\.is_demo\}\/>/,'encomenda demo identificada');
  assert.doesNotMatch(css,/\.scope\{display:none\}/,'seletor visível no celular');
  assert.match(shell,/profile\?\.segment!=='drogaria'&&<div className=\{'scope-note/,'faixa de base visível na confeitaria');
});

test('encomendas dia, semana e mês retornam os períodos certos',()=>{
  // 2027-01-05 é terça; semana de segunda 04 a domingo 10.
  assert.deepEqual(confeitariaPeriod('2027-01-05','day'),{from:'2027-01-05',to:'2027-01-05'});
  assert.deepEqual(confeitariaPeriod('2027-01-05','week'),{from:'2027-01-04',to:'2027-01-10'});
  assert.deepEqual(confeitariaPeriod('2027-01-05','month'),{from:'2027-01-01',to:'2027-01-31'});
  assert.deepEqual(confeitariaPeriod('2027-02-10','month'),{from:'2027-02-01',to:'2027-02-28'});
  const orders=[
    {code:'A',day:'2027-01-04',status:'confirmada'},{code:'B',day:'2027-01-05',status:'aguardando_sinal'},
    {code:'C',day:'2027-01-10',status:'confirmada'},{code:'D',day:'2027-01-11',status:'confirmada'},
    {code:'E',day:'2027-01-31',status:'cancelada'},{code:'F',day:'2027-02-01',status:'confirmada'}
  ];
  assert.deepEqual(ordersInPeriod(orders,'2027-01-05','day').map(o=>o.code),['B']);
  assert.deepEqual(ordersInPeriod(orders,'2027-01-05','week').map(o=>o.code),['A','B','C']);
  assert.deepEqual(ordersInPeriod(orders,'2027-01-05','month').map(o=>o.code),['A','B','C','D','E']);
  const groups=groupOrdersByDay(ordersInPeriod(orders,'2027-01-05','month'),15);
  assert.deepEqual(groups.map(g=>g.day),['2027-01-04','2027-01-05','2027-01-10','2027-01-11','2027-01-31']);
  assert.equal(groups.at(-1).active,0,'cancelada não conta na capacidade');
  const jsx=fs.readFileSync(new URL('../src/Confeitaria.jsx',import.meta.url),'utf8');
  for(const label of ["['day','Dia']","['week','Semana']","['month','Mês']"])assert.ok(jsx.includes(label),`visão ${label}`);
});


test('página pública: design validado pela cliente',()=>{
  const jsx=fs.readFileSync(new URL('../src/Confeitaria.jsx',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../src/confeitaria.css',import.meta.url),'utf8');
  // Topo e hero da validação.
  for(const text of ['Monte seu kit','Catálogo','Sabores','Como encomendar','Pedir agora',
    'Encomendas todos os dias · conforme a agenda','Sua festa completa,','sem você sair de casa',
    'Montar meu kit','Ver o catálogo','Kits em destaque']){
    assert.ok(jsx.includes(text),`hero/topo validado: ${text}`);
  }
  assert.match(jsx,/className="conf-nav"/,'navegação por âncoras no topo');
  assert.match(jsx,/href="#sabores"/,'âncora Sabores');
  assert.match(jsx,/id="sabores"/,'seção Sabores');
  // Faixa rosa com as quatro condições, lendo o cadastro.
  assert.match(jsx,/className="conf-strip"/,'faixa rosa presente');
  for(const text of ['de antecedência','para reservar a data','Entrega ou retirada','Todos os dias']){
    assert.ok(jsx.includes(text),`faixa rosa: ${text}`);
  }
  // Catálogo Tudo mostra combos, completos e decorações avulsas do cadastro.
  assert.match(jsx,/useState\('tudo'\)/,'catálogo abre em Tudo');
  assert.match(jsx,/\['tudo','Tudo'\]/,'filtro Tudo');
  assert.match(jsx,/catalogItems=\[/,'itens unificados do cadastro');
  assert.match(jsx,/kind:'completos'/,'completos no Tudo');
  assert.match(jsx,/kind:'decoracao'/,'decorações avulsas no Tudo');
  assert.match(jsx,/conf-card-art/,'arte rosa onde não há foto');
  // Banner e FAQ com título validado.
  assert.match(jsx,/Bora garantir a data da festa\?/,'banner rosa');
  assert.match(jsx,/Antes de encomendar/,'FAQ Antes de encomendar');
  // Identidade validada: tokens, fontes, largura e cards.
  for(const token of ['--conf-primary:#c2437a','--conf-primary-strong:#9c2f5f','--conf-bg:#fff9f4','--conf-green:#1faa55']){
    assert.ok(css.includes(token),`token validado: ${token}`);
  }
  assert.match(css,/max-width:1140px/,'largura máxima validada');
  assert.match(css,/font-family:"Playfair Display"/,'títulos Playfair Display');
  assert.match(css,/font-family:"Nunito"/,'corpo Nunito');
  assert.match(jsx,/Playfair\+Display/,'fonte Playfair carrega na página');
  assert.match(jsx,/family=Nunito/,'fonte Nunito carrega na página');
  assert.match(css,/\.conf-hero\{display:grid;grid-template-columns:minmax\(0,1\.02fr\)/,'hero em duas colunas');
  assert.match(css,/\.conf-slide img\{[^}]*aspect-ratio:1\/1/,'carrossel quadrado');
  assert.match(css,/\.conf-strip\{[^}]*linear-gradient\(135deg,var\(--conf-primary\)/,'faixa rosa cheia');
  assert.match(css,/\.conf-banner\{[^}]*linear-gradient\(135deg,var\(--conf-primary\)/,'banner rosa');
  assert.match(css,/border-radius:26px/,'cards e faixas arredondados');
  // Foto discreta continua travada.
  assert.match(css,/width:min\(220px,68vw\);max-width:220px/,'foto discreta desktop');
});

test('Lara se apresenta na primeira fala e não repete na retomada',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store)),c=conversation(f.store);
  const first=bot.respond(c,'Oi');
  assert.match(first.text,/Eu sou a Lara, assistente da Denise Fonseca Confeitaria Personalizada/);
  assert.match(first.text,/Para quantas pessoas/);
  assert.doesNotMatch(first.text,/Kit Festa 10 pessoas —/,'não despeja o catálogo na saudação');
  const again=bot.respond(c,'Oi');
  assert.doesNotMatch(again.text,/Eu sou a Lara/,'retomada não repete a apresentação');
  // Primeira fala vinda da página também apresenta, já conduzindo o pedido.
  const c2=conversation(f.store);
  const order=bot.respond(c2,'Olá! Quero encomendar o Kit Completo 20 pessoas (R$ 345).');
  assert.match(order.text,/Eu sou a Lara/);
  assert.match(order.text,/tema/i);
});

test('pergunta de preço responde o fechado sem avançar o fluxo',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store)),c=conversation(f.store);
  const answer=bot.respond(c,'Quanto custa o Kit Completo para 20 pessoas?');
  assert.match(answer.text,/Kit Completo 20 pessoas custa R\$ 345,00/);
  assert.match(answer.text,/Quer montar esse kit/);
  assert.doesNotMatch(answer.text,/Qual massa/,'não pula para a massa como se fosse escolha');
  const next=bot.respond(c,'sim');
  assert.match(next.text,/tema/i,'só avança depois do sim, para o tema');
  // No meio do pedido, preço não troca a etapa.
  const c2=conversation(f.store);
  bot.respond(c2,'quero kit para 10 pessoas sem decoração');
  const mid=bot.respond(c2,'quanto custa o Kit Completo para 40 pessoas?');
  assert.match(mid.text,/R\$ 550,00/);
  assert.match(bot.respond(c2,'tema Carros').text,/massa/i,'etapa preservada após a pergunta');
});

test('pedido em andamento sobrevive ao handoff e à devolução ao bot',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store)),c=conversation(f.store);
  bot.respond(c,'quero o Kit Completo para 20 pessoas');
  bot.respond(c,'tema Carros, Matteo, 1 ano');
  bot.respond(c,'chocolate');bot.respond(c,'ninho');bot.respond(c,'nenhum');
  const day=futureDay(12);
  bot.respond(c,brDate(day));bot.respond(c,'10:00');
  assert.match(bot.respond(c,'retirada').text,/seu nome/i);
  const summary=bot.respond(c,'Maria');
  assert.match(summary.text,/Total: R\$ 355,00/);
  const handoff=bot.respond(c,'prefiro falar com uma atendente de verdade');
  assert.match(handoff.text,/Denise/);
  assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,1);
  // Painel devolve ao bot (mesma atualização da rota de conversas).
  f.store.run('UPDATE conversations SET human=0,handoff_at=NULL,handoff_reason=NULL,handoff_episode=NULL WHERE id=?',c.id);
  const resumed=bot.respond(c,'confirmar');
  assert.match(resumed.text,/Encomenda registrada! Código DF-/,'retoma do confirmar, sem reiniciar o menu');
  assert.equal(f.store.one('SELECT total FROM confeitaria_orders').total,35500);
});

test('preços fechados do cadastro e reconciliação dos valores errados de produção',t=>{
  const f=fixture();t.after(()=>f.close());
  assert.deepEqual(DENISE_CONFIG.kits.map(k=>[k.price,k.completePrice]),
    [[15000,23000],[25000,34500],[35000,45000],[45000,55000]]);
  // Tenant existente com os valores errados vistos em produção e horário genérico.
  const wrong=structuredClone(confeitariaConfig(f.store));
  wrong.kits[2].name='Combo 30 pessoas';wrong.kits[2].price=36000;wrong.kits[2].completePrice=49500;
  wrong.kits[3].name='Combo 40 pessoas';wrong.kits[3].price=46000;wrong.kits[3].completePrice=61500;
  wrong.kits[0].price=16000; // edição legítima da gerente: preserva
  f.store.saveSettings({confeitaria:wrong,businessHours:[0,1,2,3,4,5,6].map(day=>({day,open:day!==0,opening:480,closing:1080,lunchStart:720,lunchEnd:780}))});
  const config=ensureConfeitaria(f.store);
  assert.equal(config.kits[2].price,35000);assert.equal(config.kits[2].completePrice,45000);
  assert.equal(config.kits[3].price,45000);assert.equal(config.kits[3].completePrice,55000);
  assert.equal(config.kits[2].name,'Kit Festa 30 pessoas','nome unificado com o catálogo');
  assert.equal(config.kits[0].price,16000,'edição da gerente continua mandando');
  const catalog=publicCatalog(f.store);
  assert.match(catalog.hoursText,/Seg a sex, 10:00–18:00/,'horários do cadastro, não o genérico');
  assert.match(catalog.hoursText,/sáb 08:00–14:00; dom 08:00–12:00/);
});

test('topo incluso no Kit Completo, saldo do painel e botão flutuante',()=>{
  const jsx=fs.readFileSync(new URL('../src/Confeitaria.jsx',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../src/confeitaria.css',import.meta.url),'utf8');
  assert.match(jsx,/incluso no Kit Completo/,'topo aparece como incluso, sem cobrança');
  assert.match(jsx,/disabled aria-pressed="true" className="active conf-included"/,'topo incluso não é marcável');
  assert.match(jsx,/saldo após o sinal \{brl\(Math\.max\(0,o\.total-o\.deposit\)\)\}/,'painel mostra saldo após o sinal, igual à Lara');
  assert.match(jsx,/Bora garantir a data da festa\?/,'banner validado');
  assert.doesNotMatch(jsx,/Bora montar sua festa/);
  assert.match(css,/\.conf-total\{padding-bottom:84px\}/,'flutuante não cobre o detalhamento no celular');
  assert.match(css,/\.mobile-toggle\{flex:none;position:relative;z-index:2\}/,'hambúrguer sem sobrepor a logo');
  assert.match(jsx,/kitDisplayName\(k,true\)/,'catálogo e Lara usam Kit Completo');
  assert.doesNotMatch(jsx,/Combo/,'sem nomenclatura Combo na página');
});


test('ajustes da Denise: hero sem sair de casa, topo fora do Kit Festa e embalagem de viagem',t=>{
  const jsx=fs.readFileSync(new URL('../src/Confeitaria.jsx',import.meta.url),'utf8');
  assert.match(jsx,/Sua festa completa, <em>sem você sair de casa<\/em>/,'hero com o texto pedido pela Denise');
  assert.doesNotMatch(jsx,/sair da mesa/,'texto antigo fora da página');
  // Observação do topo nos kits sem decoração: catálogo, carrossel, montador, sabores e FAQ.
  assert.match(jsx,/Topo de bolo não incluído · incluir/,'observação derivada do cadastro');
  assert.match(jsx,/conf-slide-card[\s\S]*?topoNote/,'observação na legenda do carrossel');
  assert.match(jsx,/note:'topo'/,'cards do Kit Festa marcados com a observação');
  assert.match(jsx,/No Kit Festa, o \{topoNote/,'observação no montador sem decoração');
  assert.match(jsx,/O topo de bolo vem nos kits\?/,'FAQ do topo');
  assert.match(jsx,/Kit Festa 10, 20, 30 e 40 pessoas/,'FAQ cobre os quatro tamanhos sem decoração');
  // Embalagem fechada para viagem R$ 10, distinta da embalagem da entrega Uber.
  assert.match(jsx,/embalagem fechada para viagem/,'FAQ distingue as embalagens');
  assert.match(jsx,/cobrada uma vez só/,'página avisa cobrança única da embalagem');
  const viagem=DENISE_CONFIG.adicionais.find(a=>a.id==='embalagem-viagem');
  assert.equal(viagem.name,'Embalagem fechada para viagem');
  assert.equal(viagem.price,1000);
  // Mesmo pedido com adicional de viagem + entrega Uber: embalagem uma vez só.
  const quote=quoteConfeitaria(DENISE_CONFIG,{
    kitId:'kit-10',comDecoracao:false,massaId:'branca',recheio:'Ninho',
    adicionais:['embalagem-viagem'],fulfillment:'entrega'
  });
  assert.equal(quote.total,15000+1000,'embalagem não cobra duas vezes');
  assert.equal(quote.lines.filter(l=>/embalagem/i.test(l.label)).length,1);
  const entrega=quoteConfeitaria(DENISE_CONFIG,{
    kitId:'kit-10',comDecoracao:false,massaId:'branca',recheio:'Ninho',fulfillment:'entrega'
  });
  assert.equal(entrega.total,15000+1000,'entrega sem adicional segue com a embalagem da entrega');
  // Lara: lista, preço e adicionais com a observação, valores do cadastro.
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store));
  const c1=conversation(f.store);
  const list=bot.respond(c1,'quais os preços dos kits?');
  assert.match(list.text,/topo de bolo não incluído nos kits sem decoração; dá para incluir a partir de R\$ 25,00/);
  assert.match(list.text,/no Kit Completo ele já vem incluso/);
  const c2=conversation(f.store);
  const price=bot.respond(c2,'quanto custa o Kit Festa para 30 pessoas?');
  assert.match(price.text,/Kit Festa 30 pessoas custa R\$ 350,00/);
  assert.match(price.text,/topo de bolo não incluído/);
  const c3=conversation(f.store);
  bot.respond(c3,'quero kit para 10 pessoas sem decoração');
  bot.respond(c3,'tema Carros');bot.respond(c3,'branca');
  const extras=bot.respond(c3,'ninho');
  assert.match(extras.text,/Topo de bolo personalizado \(a partir de R\$ 25,00 — não incluído no Kit Festa\)/);
  assert.match(extras.text,/Embalagem fechada para viagem \(R\$ 10,00/);
  assert.match(extras.text,/cobrada uma vez só/);
});

test('nome da empresa nunca duplica o sufixo na apresentação, página ou cabeçalho',t=>{
  assert.equal(confeitariaDisplayName({name:'Denise Fonseca',brand:{name:'Denise Fonseca',tagline:'Confeitaria Personalizada'}}),
    'Denise Fonseca Confeitaria Personalizada');
  assert.equal(confeitariaDisplayName({name:'Denise Fonseca Confeitaria Personalizada',brand:{name:'Denise Fonseca',tagline:'Confeitaria Personalizada'}}),
    'Denise Fonseca Confeitaria Personalizada');
  const f=fixture();t.after(()=>f.close());
  f.store.saveSettings({name:'Denise Fonseca Confeitaria Personalizada'});
  assert.equal(publicCatalog(f.store).name,'Denise Fonseca Confeitaria Personalizada');
  const bot=createConfeitariaConversation(f.store,createCore(f.store)),c=conversation(f.store);
  const first=bot.respond(c,'Boa noite');
  assert.match(first.text,/Eu sou a Lara, assistente da Denise Fonseca Confeitaria Personalizada\./);
  assert.doesNotMatch(first.text,/Confeitaria Personalizada Confeitaria Personalizada/);
  assert.doesNotMatch(first.text,/Boa noite! Eu sou a Lara/,'saudação segue o horário real, não espelha o cliente');
  const jsx=fs.readFileSync(new URL('../src/Confeitaria.jsx',import.meta.url),'utf8');
  assert.match(jsx,/confeitariaShortName\(data\.name\)/,'cabeçalho e rodapé sem sufixo duplicado');
  assert.match(jsx,/document\.title=confeitariaFullName\(catalog\.name\)/,'título da aba sem duplicar');
});

test('contexto da Denise: nome, tema e data não são perguntados de novo; escolhendo não entra em loop',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store)),c=conversation(f.store);
  bot.respond(c,'Oi');
  assert.match(bot.respond(c,'Denise').text,/Prazer, Denise/);
  assert.match(bot.respond(c,'Denise').text,/já tinha anotado seu nome/);
  const day=futureDay(12);
  const start=bot.respond(c,`quero kit para 10 pessoas sem decoração, tema Princesas, para ${brDate(day)}`);
  assert.match(start.text,/massa/i,'tema e data voluntários são guardados e o fluxo segue');
  assert.doesNotMatch(start.text,/Qual é o tema|Para qual data/);
  const choosing=bot.respond(c,'Ainda estou escolhendo');
  assert.match(choosing.text,/Sem pressa\./,'pausa alterna sem repetir o nome');
  assert.doesNotMatch(choosing.text,/Denise/,'nome não aparece em toda fala');
  assert.match(choosing.text,/tema Princesas/);
  assert.match(choosing.text,new RegExp(brDate(day).replaceAll('/','\\/')));
  assert.doesNotMatch(choosing.text,/Qual massa você prefere/,'pausa não repete a pergunta');
  assert.match(bot.respond(c,'branca').text,/recheio/i,'retoma de onde parou');
  bot.respond(c,'ninho');bot.respond(c,'nenhum');
  assert.match(bot.respond(c,'10:00').text,/retirar|Uber/i,'data guardada não é pedida de novo');
});

test('produto fora do cadastro não ganha preço inventado nem oferta espontânea; Denise só se insistir e aceitar',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store));
  for(const [message,pattern] of [
    ['Quanto custa o bento cake de 4 fatias?',/bolinho pequeno/],
    ['Quanto custa o bento cake de 6 fatias?',/não vou inventar valor/],
    ['Quero um bolo personalizado para 10 pessoas, quanto sai?',/não vou inventar valor/],
    ['Vocês vendem docinhos avulsos? Quanto é a unidade?',/Nos kits já entram/]
  ]){
    const c=conversation(f.store),answer=bot.respond(c,message);
    assert.match(answer.text,pattern,message);
    assert.doesNotMatch(answer.text,/Quer que eu chame a Denise|atendente humana/,message+' sem oferta espontânea');
    assert.doesNotMatch(answer.text,/R\$ (65|75|85|2,50)/,message);
    assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,0,message+' sem escalação automática');
    assert.match(bot.respond(c,'quero esse mesmo, consegue cotar pra mim?').text,/Quer que eu chame a Denise/,message+' insistindo oferece');
    assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,0,message+' oferta não escala');
    assert.match(bot.respond(c,'sim').text,/chamei a Denise/,message);
    assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,1,message);
  }
});

test('troca de produto confirma descarte, resumo vem antes de endereço e endereço incompleto não passa',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store)),c=conversation(f.store);
  bot.respond(c,'quero kit para 20 pessoas sem decoração');
  bot.respond(c,'tema Princesas');bot.respond(c,'branca');
  assert.match(bot.respond(c,'quero trocar para docinhos').text,/Quer que eu chame a Denise/,'produto fora do cadastro oferece, não escala');
  assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c.id).human,0);
  assert.match(bot.respond(c,'não').text,/seguimos por aqui/);
  assert.match(bot.respond(c,'ninho').text,/adicional/i,'pedido anterior não ressuscita nem se perde');
  bot.respond(c,'nenhum');
  const day=futureDay(12);
  bot.respond(c,brDate(day));bot.respond(c,'10:00');
  assert.match(bot.respond(c,'entrega').text,/seu nome/i);
  const summary=bot.respond(c,'Ana');
  assert.match(summary.text,/Kit Festa 20 pessoas/,'tamanho certo no resumo');
  assert.match(summary.text,/Total: R\$ 260,00/,'resumo antes do endereço');
  assert.doesNotMatch(summary.text,/endereço completo/);
  assert.match(bot.respond(c,'confirmar').text,/endereço completo/);
  assert.match(bot.respond(c,'Rua das Flores').text,/incompleto/);
  assert.match(bot.respond(c,'Quadra 103, lote 5, Santa Maria').text,/Confira sua encomenda/);
  assert.match(bot.respond(c,'confirmar').text,/Encomenda registrada/);
});

class FakeClient extends EventEmitter { async initialize() {} async destroy() {} async logout() {} }

test('simulador: nova conversa limpa, apagar só demonstração e loja real intacta',async t=>{
  const f=fixture();t.after(()=>f.close());
  const auth=createAuth(f.store);
  auth.createUser({name:'Gerente',email:'gerente@simulador.local',password:'senha-teste-123',role:'manager'});
  const demo={id:id(),name:'Cliente simulador',phone:'550000000099'};
  f.store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,1,?)',demo.id,demo.name,demo.phone,'',now());
  const real=customer(f.store);
  const realConversation={id:id(),customer_id:real.id};
  f.store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,NULL,0,?,0,?)',
    realConversation.id,real.id,'whatsapp','{}',now());
  const runtime=createApp(f.store,{clientFactory:()=>new FakeClient()}),server=createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await runtime.wa.stop();await new Promise(resolve=>server.close(resolve));});
  const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email:'gerente@simulador.local',password:'senha-teste-123'})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const call=async(url,method='POST',body={})=>{
    const response=await fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json().catch(()=>({}))};
  };
  const first=await call('/api/simulator/new','POST',{customer_id:demo.id});
  assert.equal(first.status,200);
  await call('/api/simulator','POST',{customer_id:demo.id,conversation_id:first.data.conversation_id,text:'quero kit para 10 pessoas sem decoração'});
  const second=await call('/api/simulator/new','POST',{customer_id:demo.id});
  assert.notEqual(second.data.conversation_id,first.data.conversation_id,'nova conversa é outra conversa');
  const clean=f.store.one('SELECT state_json FROM conversations WHERE id=?',second.data.conversation_id);
  assert.equal(clean.state_json,'{}','estado zerado');
  assert.equal(f.store.one('SELECT COUNT(*) n FROM messages WHERE conversation_id=?',second.data.conversation_id).n,0,'sem histórico contaminado');
  const sent=await call('/api/simulator','POST',{customer_id:demo.id,conversation_id:second.data.conversation_id,text:'Oi'});
  assert.equal(sent.data.conversation_id,second.data.conversation_id,'mensagem vai para a conversa selecionada');
  const messages=f.store.all('SELECT body FROM messages WHERE conversation_id=? ORDER BY rowid',second.data.conversation_id);
  assert.match(messages.at(-1).body,/Eu sou a Lara, assistente da Denise Fonseca Confeitaria Personalizada/,'apresentação na primeira fala da conversa nova');
  assert.doesNotMatch(messages.at(-1).body,/Confeitaria Personalizada Confeitaria Personalizada/);
  const deleted=await call('/api/simulator/conversations/'+first.data.conversation_id,'DELETE');
  assert.equal(deleted.status,200);
  assert.equal(f.store.one('SELECT id FROM conversations WHERE id=?',first.data.conversation_id),undefined);
  assert.equal(f.store.one('SELECT COUNT(*) n FROM messages WHERE conversation_id=?',first.data.conversation_id).n,0);
  const refused=await call('/api/simulator/conversations/'+realConversation.id,'DELETE');
  assert.equal(refused.status,400,'conversa real não pode ser apagada pelo simulador');
  assert.ok(f.store.one('SELECT id FROM conversations WHERE id=?',realConversation.id),'loja real intacta');
  const inbox=fs.readFileSync(new URL('../src/Inbox.jsx',import.meta.url),'utf8');
  const retail=fs.readFileSync(new URL('../src/Retail.jsx',import.meta.url),'utf8');
  for(const ui of [inbox,retail]){
    assert.match(ui,/Nova conversa/);
    assert.match(ui,/Apagar conversa/);
    assert.match(ui,/simulator\/new/);
    assert.match(ui,/simulator\/conversations\//);
  }
  assert.doesNotMatch(inbox,/Preparar cenários|Abrir simulador/,'controles sem ambiguidade');
  assert.match(inbox,/assistantName=retail\|\|confeitaria\?'Lara':'MotoBot'/,'cabeçalho da confeitaria chama Lara');
});

test('simulador desktop: identidade sem quebra, ações agrupadas e sem resíduo de oficina na confeitaria',()=>{
  const inbox=fs.readFileSync(new URL('../src/Inbox.jsx',import.meta.url),'utf8');
  const css=fs.readFileSync(new URL('../src/kodex-theme.css',import.meta.url),'utf8');
  // Identity keeps a minimum width and never breaks letter by letter; actions wrap as a group.
  assert.match(inbox,/className="chat-identity"/);
  assert.match(inbox,/className="chat-actions" role="group" aria-label="Ações da conversa"/);
  assert.match(css,/\.chat-identity\{flex:1 1 220px;min-width:200px\}/);
  assert.match(css,/\.chat-title \.demo-tag\{[^}]*white-space:nowrap/);
  assert.match(css,/\.chat-actions\{[^}]*flex-wrap:wrap/);
  assert.match(css,/\.chat-actions \.sim-delete\{color:var\(--danger\)/,'apagar diferenciado como destrutiva');
  // Hierarchy: Nova conversa is the primary action in the header, same as the left panel.
  assert.match(inbox,/chat-actions[\s\S]*?<Button small disabled=\{busy\} onClick=\{\(\)=>\{setDemoCustomer\(c\.customer_id\);simulate\(true,c\.customer_id\);\}\}><MessageSquarePlus size=\{15\}\/> Nova conversa/);
  // Conectar does not compete on the Simulador tab; preparing a test client uses the button pattern.
  assert.match(inbox,/tab==='whatsapp'&&!\[.ready.,.syncing.,.awaiting_activation.,.paused.\]\.includes\(d\.whatsapp\.status\)/);
  assert.match(inbox,/className="sim-prepare"[^>]*>.*Preparar cliente de teste/);
  // MENU quick action sits with the composer, not isolated inside the message list.
  assert.ok(inbox.indexOf('quick-actions')>inbox.indexOf('className="messages"'),'MENU fora da lista de mensagens');
  assert.ok(inbox.indexOf('quick-actions')<inbox.indexOf('className="composer"'),'MENU junto ao campo de digitação');
  // State strip text cannot overlap: wrapped in its own span with normal wrapping.
  assert.match(inbox,/className="chat-state-text"/);
  assert.match(css,/\.chat-state-text\{min-width:0;overflow-wrap:normal;word-break:normal\}/);
  // Confeitaria details panel shows segment orders, never workshop residue.
  assert.match(inbox,/confeitaria\?<div className="details-card"><h3>Encomendas recentes<\/h3>/);
  assert.match(inbox,/d\.confeitaria\?\.orders/);
  // Mobile stays intact: identity floor and actions below it, full width.
  assert.match(css,/@media\(max-width:767px\)\{[\s\S]*?\.chat-identity\{flex:1 1 150px;min-width:150px\}[\s\S]*?\.chat-actions\{flex:1 1 100%/);
});

test('IA da confeitaria: só pergunta natural fora do fluxo consome API, igual à drogaria',async t=>{
  const f=fixture();t.after(()=>f.close());
  f.store.saveSettings({aiEnabled:true,aiProvider:'anthropic',aiModel:'claude-haiku-5-5',aiKey:'chave-de-teste'});
  let calls=0;const seen=[];
  const ai={complete:async messages=>{calls++;seen.push(messages);return 'Trabalhamos com kits de festa montados do seu jeito. Para quantas pessoas é a festa?';}};
  const bot=createConfeitariaConversation(f.store,createCore(f.store),ai);
  // Pergunta natural fora do fluxo: chama a IA, marca ia · modelo, contexto fechado sem chave/Pix.
  const c1=conversation(f.store);
  const natural=await bot.respond(c1,'Vocês fazem festa temática para criança? Como funciona o trabalho de vocês?');
  assert.equal(calls,1,'pergunta natural chama a IA');
  assert.equal(natural.engine,'ia · claude-haiku-5-5');
  assert.match(natural.text,/Eu sou a Lara/,'primeira fala continua apresentando');
  const system=seen[0][0].content;
  assert.match(system,/Kit Festa 20 pessoas/,'contexto fechado do cadastro');
  assert.doesNotMatch(system,/chave-de-teste/,'chave nunca vai no contexto');
  assert.doesNotMatch(system,new RegExp(DENISE_CONFIG.regras.pixKey),'chave Pix fora do contexto da IA');
  // Fluxo, preço e handoff não chamam a IA.
  const c2=conversation(f.store);
  assert.equal((await bot.respond(c2,'Quanto custa o Kit Completo para 20 pessoas?')).engine,'confeitaria');
  assert.equal((await bot.respond(c2,'sim')).engine,'confeitaria');
  assert.equal((await bot.respond(c2,'tema Carros')).engine,'confeitaria');
  const c3=conversation(f.store);
  assert.equal((await bot.respond(c3,'você faz um desconto?')).engine,'confeitaria');
  const c4=conversation(f.store);
  assert.equal((await bot.respond(c4,'ATENDENTE')).engine,'confeitaria');
  const c5=conversation(f.store);
  assert.equal((await bot.respond(c5,'Oi')).engine,'confeitaria','apresentação não consome API');
  assert.equal(calls,1,'fluxo/preço/handoff/apresentação não chamam a IA');
});

test('IA da confeitaria: preço inventado é barrado, falha e sem chave caem no determinístico',async t=>{
  const f=fixture();t.after(()=>f.close());
  f.store.saveSettings({aiEnabled:true,aiProvider:'anthropic',aiModel:'claude-haiku-5-5',aiKey:'chave-de-teste'});
  // Preço inventado nas duas tentativas: retry corretivo e fallback determinístico.
  let calls=0;
  const inventing={complete:async()=>{calls++;return 'Temos um kit especial por R$ 999,00 para você!';}};
  const bot1=createConfeitariaConversation(f.store,createCore(f.store),inventing);
  const rejected=await bot1.respond(conversation(f.store),'Me conta como vocês trabalham com festas infantis?');
  assert.equal(calls,2,'rejeição tenta uma correção');
  assert.equal(rejected.engine,'confeitaria','preço inventado não chega ao cliente');
  assert.doesNotMatch(rejected.text,/999/);
  // Correção válida no retry é aceita com marca de IA.
  let n=0;
  const correcting={complete:async()=>++n===1?'Sai por R$ 999,00!':'O Kit Festa 10 pessoas sai R$ 150,00. Para quantas pessoas é a festa?'};
  const bot2=createConfeitariaConversation(f.store,createCore(f.store),correcting);
  const fixed=await bot2.respond(conversation(f.store),'Me conta como vocês trabalham com festas infantis?');
  assert.equal(fixed.engine,'ia · claude-haiku-5-5');
  assert.match(fixed.text,/R\$ 150,00/);
  // Falha do provedor: fallback determinístico, sem erro técnico.
  const failing={complete:async()=>{throw Object.assign(new Error('boom'),{status:500});}};
  const bot3=createConfeitariaConversation(f.store,createCore(f.store),failing);
  const fallback=await bot3.respond(conversation(f.store),'Me conta como vocês trabalham com festas infantis?');
  assert.equal(fallback.engine,'confeitaria');
  assert.match(fallback.text,/Para quantas pessoas/);
  // Sem chave ou IA desligada: comportamento atual intacto, IA nem é chamada.
  f.store.saveSettings({aiEnabled:false});
  let offCalls=0;
  const bot4=createConfeitariaConversation(f.store,createCore(f.store),{complete:async()=>{offCalls++;return 'oi';}});
  const off=await bot4.respond(conversation(f.store),'Me conta como vocês trabalham com festas infantis?');
  assert.equal(offCalls,0,'IA desligada não chama');
  assert.equal(off.engine,'confeitaria');
});

test('horários da confeitaria: gerente edita em Empresa e página/Lara refletem; atendente não edita',async t=>{
  const f=fixture();t.after(()=>f.close());
  const auth=createAuth(f.store);
  auth.createUser({name:'Gerente',email:'gerente@horarios.local',password:'senha-teste-123',role:'manager'});
  auth.createUser({name:'Atendente',email:'atendente@horarios.local',password:'senha-teste-123',role:'attendant'});
  const runtime=createApp(f.store,{clientFactory:()=>new FakeClient()}),server=createServer(runtime.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await runtime.wa.stop();await new Promise(resolve=>server.close(resolve));});
  const login=async email=>{
    const response=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({email,password:'senha-teste-123'})});
    assert.equal(response.status,200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const call=async(cookie,url,method='GET',body)=>{
    const response=await fetch(base+url,{method,headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json().catch(()=>({}))};
  };
  const manager=await login('gerente@horarios.local'),attendant=await login('atendente@horarios.local');
  // Valores vigentes são o ponto de partida do editor, sem voltar ao genérico.
  const state=await call(manager,'/api/state');
  assert.equal(state.status,200);
  assert.match(state.data.settings.hoursText,/Seg a sex, 10:00–18:00; sáb 08:00–14:00; dom 08:00–12:00/);
  assert.equal(state.data.settings.businessHours.find(day=>day.day===1).opening,600);
  const edited=structuredClone(state.data.settings.businessHours);
  for(const day of edited){
    if(day.day===0)Object.assign(day,{open:false,opening:null,closing:null,lunchStart:null,lunchEnd:null});
    else if(day.day===6)Object.assign(day,{open:true,opening:540,closing:780,lunchStart:null,lunchEnd:null});
    else Object.assign(day,{open:true,opening:540,closing:1020,lunchStart:null,lunchEnd:null});
  }
  // Atendente vê, mas o servidor recusa a edição.
  const refused=await call(attendant,'/api/settings','PATCH',{businessHours:edited,closedDates:[]});
  assert.equal(refused.status,403,'atendente sem permissão de edição');
  assert.match(publicCatalog(f.store).hoursText,/10:00–18:00/,'recusa não altera o cadastro');
  // Horário incoerente é recusado com erro claro e nada muda.
  const incoherent=structuredClone(edited);
  incoherent.find(day=>day.day===1).closing=480;
  const invalid=await call(manager,'/api/settings','PATCH',{businessHours:incoherent,closedDates:[]});
  assert.equal(invalid.status,400);
  assert.match(invalid.data.error,/abertura|fechamento|horário/i);
  assert.match(publicCatalog(f.store).hoursText,/10:00–18:00/,'erro não altera o cadastro');
  // Gerente salva: página pública e Lara passam a responder o horário novo.
  const saved=await call(manager,'/api/settings','PATCH',{businessHours:edited,closedDates:[]});
  assert.equal(saved.status,200);
  assert.match(saved.data.hoursText,/Seg a sex, 09:00–17:00; sáb 09:00–13:00; dom fechado/);
  assert.match(publicCatalog(f.store).hoursText,/Seg a sex, 09:00–17:00; sáb 09:00–13:00; dom fechado/,'página pública reflete a edição');
  const bot=createConfeitariaConversation(f.store,createCore(f.store));
  const answer=await bot.respond(conversation(f.store),'Qual o horário de funcionamento?');
  assert.match(answer.text,/09:00–17:00/,'Lara reflete a edição');
  assert.match(answer.text,/dom fechado/);
  // A tela de Empresa volta a oferecer a edição no padrão oficina/drogaria.
  const jsx=fs.readFileSync(new URL('../src/Confeitaria.jsx',import.meta.url),'utf8');
  assert.match(jsx,/title="Horário de funcionamento"/);
  assert.match(jsx,/Editar horários e feriados/);
  assert.match(jsx,/BusinessHoursFields value=\{hours\}/);
  assert.match(jsx,/hoursForm\(d\.settings,\{today:d\.today\}\)/,'editor parte dos valores vigentes');
  assert.match(jsx,/api\('\/settings',hoursPayload\(hours\),'PATCH'\)/);
  assert.match(jsx,/canManage&&!editingHours/,'botão de edição só para gerente');
  assert.match(jsx,/HoursReadOnly settings=\{d\.settings\}/,'atendente vê somente leitura');
  assert.doesNotMatch(jsx,/Horários de atendimento: \{d\.settings\.hoursText/,'sem horário só em texto corrido');
});

test('correções do teste do simulador: kit certo, horário/feriado, Pix, info, typo e data natural',async t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store));
  // Data no dia 10 e horário 10:00 não podem trocar o kit escolhido.
  let tenth=addDays(localClock().day,10);
  while(!tenth.endsWith('-10'))tenth=addDays(tenth,1);
  for(const people of [10,20,30]){
    const c=conversation(f.store);
    bot.respond(c,`quero encomenda um kit pra ${people} pessoas sem decoração`);
    bot.respond(c,'tema dinossauro, é pra Alice q faz 5 anos');
    bot.respond(c,'branca');bot.respond(c,'ninho');bot.respond(c,'nenhum');
    bot.respond(c,brDate(tenth));bot.respond(c,'10:00');bot.respond(c,'retirada');
    const summary=bot.respond(c,'Ana');
    assert.match(summary.text,new RegExp(`Kit Festa ${people} pessoas`),`kit ${people} chega certo ao resumo`);
    assert.match(summary.text,/Tema: Dinossauro · Aniversariante: Alice · 5 anos/,'tema normalizado');
    assert.doesNotMatch(summary.text,/tema dinossauro, é pra Alice/);
  }
  // Troca de tamanho no meio e correção no resumo, confirmadas e aplicadas.
  const c2=conversation(f.store);
  bot.respond(c2,'quero encomendar um kit pra 30 pessoas sem decoração');
  bot.respond(c2,'tema unicornio');
  assert.match(bot.respond(c2,'voltei! mudei de ideia, melhor o kit pra 20 pessoas mesmo').text,/Troquei para o Kit Festa 20 pessoas, tá\?/);
  bot.respond(c2,'branca');bot.respond(c2,'ninho');bot.respond(c2,'nenhum');
  bot.respond(c2,brDate(futureDay(20)));bot.respond(c2,'10:00');bot.respond(c2,'retirada');
  assert.match(bot.respond(c2,'Bia').text,/Kit Festa 20 pessoas/);
  const corrected=bot.respond(c2,'pera, era kit pra 30 pessoas, não 20');
  assert.match(corrected.text,/Atualizei para o Kit Festa 30 pessoas/);
  assert.match(corrected.text,/Total: R\$ 350,00/);
  // Informações combinadas e antecedência, sem chave Pix.
  const c3=conversation(f.store);
  const info=bot.respond(c3,'qual o horario de funcionamento? onde fica pra retirar, aceita pix e cartão? e com quanta antecedencia precisa pedir?');
  assert.match(info.text,/10:00–18:00/);assert.match(info.text,/Quadra 103/);
  assert.match(info.text,/sinal de 50%/);assert.match(info.text,/pelo menos 3 dias de antecedência/);
  assert.doesNotMatch(info.text,new RegExp(DENISE_CONFIG.regras.pixKey));
  assert.match(bot.respond(conversation(f.store),'precisa pedir com quanta antecedencia?').text,/3 dias de antecedência/);
  // Bento + docinhos na mesma mensagem: responde os dois, sem oferta espontânea.
  const c4=conversation(f.store);
  const outside=bot.respond(c4,'e vcs fazem bento cake? e docinhos avulsos, tipo só 50 brigadeiros sem kit?');
  assert.match(outside.text,/bolinho pequeno/);assert.match(outside.text,/Nos kits já entram brigadeiros/);
  assert.doesNotMatch(outside.text,/Quer que eu chame a Denise|atendente humana/,'sem oferta espontânea de atendente');
  assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c4.id).human,0);
  assert.match(bot.respond(c4,'quero esse mesmo, consegue cotar?').text,/Quer que eu chame a Denise/,'insistindo, oferece');
  assert.match(bot.respond(c4,'não').text,/seguimos por aqui/,'sem silêncio depois da oferta');
  // Feriado/folga e horário fora do funcionamento recusados com alternativa.
  const closedDay=futureDay(20);
  f.store.saveSettings({closedDates:[{date:closedDay,reason:'Natal'}]});
  const c5=conversation(f.store);
  bot.respond(c5,'quero kit para 10 pessoas sem decoração');
  bot.respond(c5,'tema Carros');bot.respond(c5,'branca');bot.respond(c5,'ninho');bot.respond(c5,'nenhum');
  const holiday=bot.respond(c5,brDate(closedDay));
  assert.match(holiday.text,/não abre \(Natal\)/);assert.match(holiday.text,/próxima data disponível/);
  bot.respond(c5,brDate(futureDay(21)));
  const late=bot.respond(c5,'20:00');
  assert.match(late.text,/não está aberta/);assert.match(late.text,/nosso horário nesse dia é/);
  f.store.saveSettings({closedDates:[]});
  // Typo, data e hora naturais numa sexta-feira à tarde.
  let friday=futureDay(10);
  while(new Date(friday+'T12:00:00Z').getUTCDay()!==5)friday=addDays(friday,1);
  const months=['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
  const [fy,fm,fd]=friday.split('-').map(Number);
  const c6=conversation(f.store);
  bot.respond(c6,'quero kit pra 20 pessoas sem decoração');
  bot.respond(c6,'tema sereia');
  assert.match(bot.respond(c6,'chocolatte').text,/Você quis dizer massa de chocolate\?/);
  assert.match(bot.respond(c6,'chocolat').text,/Você quis dizer recheio de chocolate\?/);
  bot.respond(c6,'nenhum');
  assert.match(bot.respond(c6,`vai ser dia ${fd} de ${months[fm-1]} de ${fy}`).text,/horas/i,'data natural aceita');
  assert.match(bot.respond(c6,'umas 3 da tarde').text,/retirar|Uber/i,'hora natural aceita');
  bot.respond(c6,'retirada');
  const naturalSummary=bot.respond(c6,'Carol');
  assert.match(naturalSummary.text,new RegExp(`${brDate(friday).replaceAll('/','\\/')} às 15:00`));
  assert.match(naturalSummary.text,/Kit Festa 20 pessoas/);
  // Apresentação só na primeira fala; pergunta temática natural vai para a IA.
  f.store.saveSettings({aiEnabled:true,aiProvider:'anthropic',aiModel:'claude-haiku-5-5',aiKey:'chave-de-teste'});
  let calls=0;
  const aiBot=createConfeitariaConversation(f.store,createCore(f.store),{complete:async()=>{calls++;return 'Dá para combinar o tema na decoração da mesa e no topo do bolo. Para quantas pessoas é a festa?';}});
  const c7=conversation(f.store);
  const thematic=await aiBot.respond(c7,'oi, minha filha faz 5 anos e ama dinossauros, vcs têm alguma ideia pra deixar a festa dela bem tematica e combinando?');
  assert.equal(calls,1,'pergunta natural inicial aciona a IA');
  assert.equal(thematic.engine,'ia · claude-haiku-5-5');
  assert.match(thematic.text,/Eu sou a Lara/);
  const price=await aiBot.respond(c7,'por enqto só queria saber preço msm, quanto sai o kit pra 20 pessoas? não vou encomendar ainda não');
  assert.doesNotMatch(price.text,/Eu sou a Lara/,'apresentação não repete na segunda mensagem');
  assert.match(price.text,/Kit Festa 20 pessoas custa/);
});

test('reteste final: data/horário pré-informados validados, feriado e sem oferta espontânea',async t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store));
  const nextChristmas=()=>{let year=Number(localClock().day.slice(0,4));let day=`${year}-12-25`;
    if(day<addDays(localClock().day,10))day=`${year+1}-12-25`;return day;};
  const christmas=nextChristmas(),christmasBr=brDate(christmas);
  // 25/12 às 20h pré-informado na primeira mensagem: recusa o horário com
  // alternativa, sem resumo nem CONFIRMAR, preservando kit e tema.
  const c1=conversation(f.store);
  const refused=bot.respond(c1,`quero kit pra 20 pessoas sem decoração, tema dinossauro, retirada dia ${christmasBr} às 20:00`);
  assert.match(refused.text,/não está aberta/,'horário pré-informado fora do funcionamento é recusado');
  assert.match(refused.text,/nosso horário nesse dia é/,'recusa traz o horário do dia');
  assert.doesNotMatch(refused.text,/Confira sua encomenda|CONFIRMAR/,'não chega ao resumo');
  assert.match(bot.respond(c1,'11:00').text,/massa/i,'corrigido o horário, volta à etapa interrompida');
  bot.respond(c1,'branca');bot.respond(c1,'ninho');bot.respond(c1,'nenhum');
  assert.match(bot.respond(c1,'retirada').text,/seu nome/i,'data e horário guardados não são pedidos de novo');
  const summary=bot.respond(c1,'Mariana');
  assert.match(summary.text,/Kit Festa 20 pessoas/);
  assert.match(summary.text,new RegExp(`${christmasBr.replaceAll('/','\\/')} às 11:00`));
  assert.match(summary.text,/feriado de Natal/,'feriado sem cadastro não é aceito em silêncio');
  assert.match(summary.text,/Denise confirma/,'aviso sem travar a cliente');
  assert.match(bot.respond(c1,'confirmar').text,/Encomenda registrada/,'feriado sem cadastro não bloqueia');
  // Data fechada cadastrada pela gerente, pré-informada: recusada com alternativa.
  const closedDay=futureDay(20);
  f.store.saveSettings({closedDates:[{date:closedDay,reason:'Folga'}]});
  const c2=conversation(f.store);
  const closed=bot.respond(c2,`quero encomendar um kit pra 10 pessoas sem decoração para ${brDate(closedDay)} às 10:00`);
  assert.match(closed.text,/não abre \(Folga\)/,'data fechada cadastrada é respeitada pré-informada');
  assert.match(closed.text,/próxima data disponível/);
  assert.doesNotMatch(closed.text,/Confira sua encomenda|CONFIRMAR/);
  f.store.saveSettings({closedDates:[]});
  // Antecedência pré-informada: recusada com a primeira data possível.
  const c3=conversation(f.store);
  const soon=bot.respond(c3,`quero kit pra 10 pessoas sem decoração para ${brDate(futureDay(1))} às 10:00`);
  assert.match(soon.text,/dias de antecedência/);
  assert.match(soon.text,/primeira data que tenho disponível/);
  assert.doesNotMatch(soon.text,/Confira sua encomenda|CONFIRMAR/);
  // Correção no resumo para dia em que o horário atual não cabe: não resume.
  let sunday=futureDay(10);
  while(new Date(sunday+'T12:00:00Z').getUTCDay()!==0)sunday=addDays(sunday,1);
  const c4=conversation(f.store);
  bot.respond(c4,'quero kit pra 20 pessoas sem decoração');
  bot.respond(c4,'tema sereia');bot.respond(c4,'branca');bot.respond(c4,'ninho');bot.respond(c4,'nenhum');
  let weekday=futureDay(12);while(new Date(weekday+'T12:00:00Z').getUTCDay()===0)weekday=addDays(weekday,1);
  bot.respond(c4,brDate(weekday));bot.respond(c4,'15:00');bot.respond(c4,'retirada');
  assert.match(bot.respond(c4,'Ana').text,/Confira sua encomenda/);
  const moved=bot.respond(c4,`muda a data para ${brDate(sunday)}`);
  assert.match(moved.text,/não está aberta|nosso horário nesse dia é/,'correção de data valida o horário guardado');
  assert.doesNotMatch(moved.text,/Confira sua encomenda/,'sem resumo com horário inválido');
  assert.match(bot.respond(c4,'11:00').text,/Confira sua encomenda/,'corrigido, volta ao resumo');
  // IA não oferece atendente espontaneamente, mesmo se o modelo tentar.
  f.store.saveSettings({aiEnabled:true,aiProvider:'anthropic',aiModel:'claude-haiku-5-5',aiKey:'chave-de-teste'});
  const aiBot=createConfeitariaConversation(f.store,createCore(f.store),{complete:async()=>'Dá para combinar o tema na decoração da mesa. Posso chamar a Denise para te ajudar com isso. Para quantas pessoas é a festa?'});
  const thematic=await aiBot.respond(conversation(f.store),'oi, minha filha ama dinossauros, vcs têm ideia pra festa tematica combinando?');
  assert.equal(thematic.engine,'ia · claude-haiku-5-5');
  assert.doesNotMatch(thematic.text,/chamar a Denise|atendente/,'oferta espontânea da IA é removida');
  assert.match(thematic.text,/quantas pessoas/);
  // Remarcação oferece a Denise e só escala se a cliente aceitar.
  const c5=conversation(f.store);
  const reschedule=bot.respond(c5,'preciso remarcar minha encomenda');
  assert.match(reschedule.text,/Quer que eu chame a Denise/);
  assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c5.id).human,0,'oferta não escala');
  assert.match(bot.respond(c5,'sim').text,/chamei a Denise/);
  assert.equal(f.store.one('SELECT human FROM conversations WHERE id=?',c5.id).human,1);
  // Tela da gerente deixa claro como cadastrar feriado e o efeito na Lara.
  const jsx=fs.readFileSync(new URL('../src/Confeitaria.jsx',import.meta.url),'utf8');
  assert.match(jsx,/cadastre a data em Editar horários e feriados; a Lara recusa encomenda nesse dia/);
});


test('Lara chama pelo primeiro nome uma mensagem sim e outra não',t=>{
  const f=fixture();t.after(()=>f.close());
  const bot=createConfeitariaConversation(f.store,createCore(f.store));
  const count=(text,name)=>[...text.matchAll(new RegExp(`\\b${name}\\b`,'g'))].length;
  // Nome do perfil conhecido: alterna do começo ao fechamento, só o
  // primeiro nome, sem duplicar no resumo e sem repetir na confirmação.
  const c=namedConversation(f.store,'Mariana Costa Souza');
  const answers=[
    bot.respond(c,'Oi'),
    bot.respond(c,'Quanto custa o Kit Festa para 20 pessoas?'),
    bot.respond(c,'sim'),
    bot.respond(c,'não'),
    bot.respond(c,'tema sereia'),
    bot.respond(c,'branca'),
    bot.respond(c,'ninho'),
    bot.respond(c,'nenhum'),
    bot.respond(c,brDate(futureDay(10))),
    bot.respond(c,'10:00'),
    bot.respond(c,'retirada'),
    bot.respond(c,'confirmar')
  ];
  assert.deepEqual(answers.map(a=>count(a.text,'Mariana')>0),
    [true,false,true,false,true,false,true,false,true,false,true,false],
    'uma mensagem com nome, outra sem, em toda a conversa');
  assert.ok(answers.every(a=>count(a.text,'Mariana')<=1),'nome nunca duplicado na mesma fala');
  assert.ok(answers.every(a=>!/Costa|Souza/.test(a.text)),'só o primeiro nome, nunca o nome completo');
  assert.match(answers[0].text,/(Bom dia|Boa tarde|Boa noite), Mariana! Eu sou a Lara/,'abertura natural com nome');
  assert.match(answers[10].text,/Cliente: Mariana/,'resumo traz o nome uma vez');
  assert.match(answers[11].text,/Encomenda registrada! Código DF-/,'fechamento sem repetir o nome');
  // Estado é por conversa e por base: outra conversa da mesma cliente e a
  // demonstração começam a própria alternância, sem vazar uma para a outra.
  const loja2=namedConversation(f.store,'Mariana Costa Souza',0);
  const demo=namedConversation(f.store,'Mariana Costa Souza',1);
  assert.match(bot.respond(loja2,'Oi').text,/Mariana/,'nova conversa começa com nome');
  assert.match(bot.respond(demo,'Oi').text,/Mariana/,'demonstração tem estado próprio');
  assert.doesNotMatch(bot.respond(loja2,'Oi').text,/Mariana/,'loja alterna sem afetar a demonstração');
  assert.doesNotMatch(bot.respond(demo,'Oi').text,/Mariana/,'demonstração alterna no próprio estado');
  assert.match(bot.respond(loja2,'Quanto custa o Kit Festa para 10 pessoas?').text,/Mariana/);
  assert.match(bot.respond(demo,'Quanto custa o Kit Festa para 10 pessoas?').text,/Mariana/);
  // Nome coletado no fluxo: Prazer conta como a fala com nome, a seguinte
  // não repete e a outra volta a chamar, só pelo primeiro nome.
  const collected=conversation(f.store);
  assert.doesNotMatch(bot.respond(collected,'Oi').text,/Beatriz/,'sem nome conhecido, nada é inventado');
  const prazer=bot.respond(collected,'Meu nome é Beatriz Lima');
  assert.match(prazer.text,/Prazer, Beatriz!/);
  assert.doesNotMatch(prazer.text,/Lima/);
  assert.doesNotMatch(bot.respond(collected,'Oi').text,/Beatriz/,'fala seguinte sem nome');
  assert.match(bot.respond(collected,'Quanto custa o Kit Festa para 10 pessoas?').text,/Beatriz/,'depois volta a chamar pelo nome');
  // Sem nome conhecido o comportamento é o de sempre, sem vocativo inventado.
  const anonymous=conversation(f.store);
  assert.doesNotMatch(bot.respond(anonymous,'Oi').text,/Cliente,/);
  assert.doesNotMatch(bot.respond(anonymous,'Quanto custa o Kit Festa para 10 pessoas?').text,/Cliente,/);
});

test('IA da confeitaria respeita a alternância do nome',async t=>{
  const f=fixture();t.after(()=>f.close());
  f.store.saveSettings({aiEnabled:true,aiProvider:'anthropic',aiModel:'claude-haiku-5-5',aiKey:'chave-de-teste'});
  const seen=[];let calls=0;
  const replies=[
    // Turno com nome: modelo não usa, o sistema garante uma vez.
    'Dá para combinar o tema na decoração da mesa e no topo do bolo. Para quantas pessoas é a festa?',
    // Turno sem nome: modelo tenta usar, validação rejeita e o retry corrige.
    'Camila, dá para combinar o tema na decoração da mesa. Para quantas pessoas é a festa?',
    'Dá para combinar o tema na decoração da mesa. Para quantas pessoas é a festa?',
    // Turno com nome de novo: modelo repete, validação rejeita e corrige.
    'Camila, que legal! Camila, dá para combinar o tema na decoração. Para quantas pessoas é a festa?',
    'Oi, Camila! Dá para combinar o tema na decoração da mesa. Para quantas pessoas é a festa?'
  ];
  const ai={complete:async messages=>{seen.push(messages);return replies[calls++];}};
  const bot=createConfeitariaConversation(f.store,createCore(f.store),ai);
  const c=namedConversation(f.store,'Camila Rocha');
  const first=await bot.respond(c,'Vocês fazem festa temática para criança? Como funciona?');
  assert.equal(first.engine,'ia · claude-haiku-5-5');
  assert.equal([...first.text.matchAll(/\bCamila\b/g)].length,1,'nome uma única vez no turno dele');
  assert.doesNotMatch(first.text,/Rocha/,'só o primeiro nome');
  assert.match(seen[0][0].content,/chame a cliente pelo primeiro nome Camila uma única vez/,'instrução do turno com nome');
  const second=await bot.respond(c,'E vocês combinam as cores da decoração com o tema?');
  assert.equal(second.engine,'ia · claude-haiku-5-5');
  assert.doesNotMatch(second.text,/Camila/,'turno sem nome não usa, mesmo se o modelo tentar');
  assert.match(seen[1][0].content,/não chame a cliente pelo nome/,'instrução do turno sem nome');
  assert.match(seen[2].at(-1).content,/Não use o nome da cliente nesta resposta/,'retry reforça a alternância');
  const third=await bot.respond(c,'Vocês fazem topo de bolo combinando com o tema?');
  assert.equal(third.engine,'ia · claude-haiku-5-5');
  assert.equal([...third.text.matchAll(/\bCamila\b/g)].length,1,'nome repetido pelo modelo é barrado');
  assert.equal(calls,5,'duas rejeições com retry corretivo');
});

test('saudação pura responde na hora sem IA e saudação nunca vira nome da cliente',async t=>{
  const f=fixture();t.after(()=>f.close());
  f.store.saveSettings({aiEnabled:true,aiKey:'chave-teste',aiModel:'modelo-teste'});
  let calls=0;
  const ai={complete:async()=>{calls++;await new Promise(r=>setTimeout(r,5000));return 'resposta lenta';}};
  const bot=createConfeitariaConversation(f.store,createCore(f.store),ai);
  const c=namedConversation(f.store,'Olá');
  const startedAt=Date.now();
  const answer=await bot.respond(c,'Bom dia');
  assert.ok(Date.now()-startedAt<1000,'saudação em segundos, não minutos');
  assert.equal(calls,0,'saudação não chama a IA');
  assert.match(answer.text,/Eu sou a Lara/,'apresentação determinística');
  assert.doesNotMatch(answer.text,/,\s*Olá[!,.]/,'não chama a pessoa de Olá');
});
