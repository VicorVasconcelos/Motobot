import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {brandCacheKey, normalizeBrand, readBrandCache, saveBrandCache, slugDisplayName} from '../src/brandCache.js';
import {clockLabel, formatPhone, hoursLines, scopedRetail, scopeRows} from '../src/retailView.js';
import {presetContent} from '../server/presentation-presets.js';
import {renderRetailPresentation} from '../server/retail-presentation.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const settings = (presentation, extra = {}) => ({
  name: 'Drogaria Nacional', phone: '5561999990000',
  profile: {segment: 'drogaria', assistantName: 'Lara'}, presentation, ...extra
});

// Item 2 — horários: nome do dia + HH:MM, nunca minutos crus nem número do dia.
test('horários da Empresa: dia por extenso e 08:00 às 18:00 / Fechado', () => {
  const week = [0, 1, 2, 3, 4, 5, 6].map(day => ({
    day, open: day !== 0,
    opening: day === 0 ? null : 480, closing: day === 0 ? null : 1080,
    lunchStart: day === 0 ? null : 720, lunchEnd: day === 0 ? null : 780
  }));
  const lines = hoursLines({businessHours: week});
  assert.deepEqual(lines[0], ['Segunda-feira', '08:00 às 18:00 · almoço 12:00–13:00']);
  assert.deepEqual(lines.at(-1), ['Domingo', 'Fechado']);
  assert.equal(lines.length, 7);
  for (const [day, text] of lines) {
    assert.doesNotMatch(day, /^\d$/, 'dia nunca é o número cru');
    assert.doesNotMatch(text, /\b480\b|\b1080\b/, 'minutos crus nunca aparecem');
  }
  // Formato antigo (global + workingDays numérico) também formata.
  assert.deepEqual(
    hoursLines({opening: 480, closing: 1080, workingDays: [1, 2, 3, 4, 5, 6]}),
    [['Segunda-feira, Terça-feira, Quarta-feira, Quinta-feira, Sexta-feira, Sábado', '08:00 às 18:00']]
  );
  assert.equal(clockLabel(1440), '24:00');
  assert.equal(clockLabel('8:00'), '08:00');
  assert.equal(clockLabel(null), '');
  assert.deepEqual(hoursLines({}), []);
});

// Item 10 — telefone dos cards igual ao de Clientes, com hífen também no fixo/demo de 8 dígitos.
test('telefone: hífen em celular e em número de 8 dígitos', () => {
  assert.equal(formatPhone('550000000093'), '+55 00 0000-0093');
  assert.equal(formatPhone('5561999999999'), '+55 61 99999-9999');
  assert.equal(formatPhone('61999999999'), '(61) 99999-9999');
  assert.equal(formatPhone('6133334444'), '(61) 3333-4444');
  assert.equal(formatPhone(''), '—');
});

// Item 3 — filtro Loja/Demonstração/Tudo de verdade em pedidos, clientes e conversas.
test('filtro de escopo: Loja não vaza demonstração e Demonstração não vaza loja', () => {
  const data = {
    customers: [
      {id: 'c1', name: 'Cliente real', is_demo: 0},
      {id: 'c2', name: 'Cliente demo', is_demo: 1}
    ],
    retailOrders: [
      {id: 'o1', customer_id: 'c1', status: 'received'},
      {id: 'o2', customer_id: 'c2', status: 'received'},
      {id: 'o3', customer_id: 'c1', status: 'delivered', is_demo: 0}
    ],
    conversations: [
      {id: 'v1', is_demo: 0, human: 0},
      {id: 'v2', is_demo: 1, human: 0}
    ]
  };
  const loja = scopedRetail(data, 'real');
  assert.deepEqual(loja.customers.map(c => c.id), ['c1']);
  assert.deepEqual(loja.orders.map(o => o.id), ['o1', 'o3'], 'pedido demo (pelo cliente) fora da Loja');
  assert.deepEqual(loja.conversations.map(c => c.id), ['v1']);
  const demo = scopedRetail(data, 'demo');
  assert.deepEqual(demo.customers.map(c => c.id), ['c2']);
  assert.deepEqual(demo.orders.map(o => o.id), ['o2']);
  assert.deepEqual(demo.conversations.map(c => c.id), ['v2']);
  const tudo = scopedRetail(data, 'all');
  assert.equal(tudo.orders.length, 3);
  assert.equal(tudo.customers.length, 2);
  assert.deepEqual(scopeRows('real', [{is_demo: 1}, {is_demo: 0}]).length, 1);
  // As telas retail usam o escopo (contadores e listas), não os dados crus.
  const retail = read('src/Retail.jsx');
  for (const screen of ['RetailOverview', 'RetailQueue', 'RetailCustomers']) {
    assert.match(retail, new RegExp(screen + '\\(\\{[^}]*mode'), screen + ' recebe o modo');
  }
  assert.ok((retail.match(/scopedRetail\(d, mode\)/g) || []).length >= 3, 'Operação/Pedidos/Clientes filtram');
  // O servidor manda is_demo no pedido (escopo do cliente dono do pedido).
  assert.match(read('server/app.js'), /c\.phone,c\.is_demo FROM retail_orders/);
});

// Itens 4 + 7 — página pública da loja, sem proposta, preço com espaço.
test('página pública: configuração antiga de proposta vira página da loja', () => {
  const old = presetContent('drogaria-nacional');
  old.hero.headline = 'Quantos pedidos sua drogaria perde por demorar a responder no WhatsApp?';
  old.hero.subtitle = 'A Lara é a atendente virtual da sua drogaria: responde na hora e, na implantação, é configurada para confirmar produto, preço e estoque.';
  old.steps = [
    {title: 'O cliente pede pelo WhatsApp', text: 'Ele escreve o que precisa, a qualquer hora, e a Lara responde na hora.'},
    {title: 'A Lara confirma produto, preço e estoque', text: 'Na implantação, o catálogo da drogaria é cadastrado.'},
    {title: 'O pedido é separado', text: 'Objetivo da implantação: o pedido chega organizado para a equipe.'}
  ];
  old.benefits = [
    {title: 'Pedidos organizados', text: 'Objetivo da implantação: os pedidos chegam organizados.'},
    {title: 'Estoque mínimo avisando antes de faltar', text: 'O painel avisa quando um item chega ao estoque mínimo.'},
    {title: 'Histórico do cliente e dos pedidos', text: 'As conversas ficam registradas no painel.'}
  ];
  old.footer = {text: 'Demonstração preparada pela KodeX Software House.'};
  const html = renderRetailPresentation({
    settings: settings(old, {address: 'Rua A, 100'}),
    products: [{name: 'Dipirona 500mg', price: 990, stock: 12, active: 1}]
  });
  assert.ok(html);
  assert.doesNotMatch(html, /Quantos pedidos|implanta[çc][ãa]o|atendente virtual da sua|Demonstra[çc][ãa]o preparada|preparada pela KodeX|estoque m[íi]nimo|registradas no painel/i);
  assert.match(html, /<h1[^>]*>[^<]*pedido pelo WhatsApp<\/h1>/);
  assert.match(html, /Por que pedir pelo WhatsApp/);
  assert.doesNotMatch(html, /Receba em casa|Entrega ou retirada|Escolha entrega|a qualquer hora/, 'entrega desligada e sem horário 24h: nenhuma dessas promessas');
  assert.match(html, /Retire na loja/, 'retirada, que é o que a loja oferece, continua na página');
  assert.match(html, /Rua A, 100/, 'endereço cadastrado aparece');
  assert.match(html, /Tecnologia KodeX/, 'crédito discreto');
  assert.match(html, /R\$ 9,90/, 'preço com espaço');
  assert.doesNotMatch(html, /R\$9,90/);
  // CTA: com telefone no topo e fixo mobile; sem telefone, nenhum CTA quebrado.
  assert.match(html, /class="btn top-cta"[^>]*|href="https:\/\/wa\.me\/5561999990000[^"]*"[^>]*class="btn top-cta"|class="btn top-cta"/);
  assert.ok(html.includes('class="btn cta-fixed"'), 'CTA fixo mobile com telefone');
  const semTelefone = renderRetailPresentation({settings: settings(presetContent('drogaria-nacional'), {phone: '', address: ''})});
  assert.doesNotMatch(semTelefone, /wa\.me|class="btn cta-fixed"|class="btn top-cta"/, 'sem telefone o CTA some sem quebrar o layout');
  assert.doesNotMatch(semTelefone, /WhatsApp|a qualquer hora|Receba em casa|Entrega ou retirada/, 'sem telefone, nenhum texto manda pedir pelo WhatsApp');
  assert.match(semTelefone, /Conheça os produtos da Drogaria Nacional/);
  assert.doesNotMatch(semTelefone, /Endereço/, 'sem endereço cadastrado, sem bloco de endereço');
});

// Item 1 + 5 + 6 — marca desde o primeiro paint, logo reservada, nome uma vez.
test('marca do tenant: cache por slug, splash no index e hierarquia única', () => {
  const store = new Map();
  const storage = {getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v)};
  const tenant = {
    name: 'Drogaria Nacional', profile: {segment: 'drogaria'},
    brand: {logo: {src: '/brand/drogaria-nacional/logo-drogaria-nacional-256.png', alt: 'Logo', width: 256, height: 256},
      colors: {primary: '#094606', accent: '#FCC705', focus: '#092B7A'}}
  };
  saveBrandCache(storage, '/w/drogaria-nacional', tenant);
  assert.ok(store.has(brandCacheKey('/w/drogaria-nacional')));
  const cached = readBrandCache(storage, '/w/drogaria-nacional');
  assert.equal(cached.name, 'Drogaria Nacional');
  assert.equal(cached.colors.focus, '#092B7A');
  assert.equal(readBrandCache(storage, '/w/outra'), null, 'cache é por tenant');
  assert.equal(slugDisplayName('/w/drogaria-nacional/pedidos'), 'Drogaria Nacional');
  assert.equal(normalizeBrand({name: 'X', brand: {logo: {src: 'javascript:alert(1)'}}}).logo, null);

  const index = read('index.html');
  assert.ok(index.includes("motobot:brand:'+(base||'root')"), 'splash lê o mesmo cache');
  assert.ok(index.includes('boot-splash') && index.includes('document.title=name'), 'título e splash da empresa no primeiro paint');
  assert.doesNotMatch(index, /MOTOBOT|MotoBot/, 'sem marca genérica no carregamento');
  const components = read('src/components.jsx');
  assert.ok(components.includes('readBrandCache') && components.includes('applyBrand'), 'LoadingScreen usa cache e salva a marca');
  const shell = read('src/AppShell.jsx');
  assert.ok(shell.includes('Loja em operação'), 'sidebar não repete o nome sob a logo');
  assert.ok(!shell.includes("system-title\">{logo?data.settings.name"), 'topo não repete logo + nome');
  assert.ok(shell.includes('tenant-logo') && shell.includes('fetchPriority="high"'), 'logo reservada e prioritária');
  const css = read('src/kodex-theme.css');
  assert.match(css, /\.retail-app \.sidebar-brand \.tenant-logo\{height:96px/, 'espaço da logo reservado');
  assert.match(css, /\.retail-app \.tenant-header-logo\{display:none\}/, 'logo do topo só no mobile');
});

// Item 8 + 9 — cor azul na Empresa e Operação sem espaço morto.
test('Empresa mostra a cor azul e Operação tem painéis de resumo', () => {
  const retail = read('src/Retail.jsx');
  assert.ok(retail.includes("['Cor de apoio', brand.colors?.focus]"), 'azul #092B7A (focus) nas cores da Empresa');
  for (const panel of ['Pedidos hoje', 'Atendimento', 'Estoque', 'retail-overview-grid']) {
    assert.ok(retail.includes(panel), panel);
  }
});

// Menores 1, 4, 5, 6, 7 (14/12) — página pública conforme a configuração,
// carregamento sem piscar, horários dentro do card, código sem quebra e
// menu com destaque só na tela atual.
test('página pública: promessa só com a configuração correspondente (entrega, telefone, horário)', () => {
  const old = presetContent('drogaria-nacional');
  // Configuração antiga gravada no tenant, com as promessas de antes.
  old.steps[0] = {title: 'Peça pelo WhatsApp', text: 'Escreva o que você precisa, a qualquer hora, e a Lara responde na hora.'};
  const hours = {opening: 480, closing: 1080, workingDays: [1, 2, 3, 4, 5, 6]};
  // Produção: sem telefone, entrega desligada, seg–sáb 08:00–18:00.
  const prod = renderRetailPresentation({settings: settings(old, {...hours, phone: '', retail: {delivery: {enabled: false}, pickup: {enabled: true}}})});
  assert.doesNotMatch(prod, /WhatsApp|wa\.me|a qualquer hora|Receba em casa|Entrega ou retirada|Escolha entrega/);
  assert.match(prod, /Segunda-feira a sábado, das 08:00 às 18:00/, 'horário real na página');
  assert.match(prod, /Retire na loja/);
  assert.match(prod, /rel="preload" as="image"[^>]*fetchpriority="high"/, 'logo do hero com preload');
  assert.match(prod, /counter\(step\)/, 'número do passo com espaço reservado, sem colar no título');
  // Com telefone e entrega desligada: CTA existe, entrega não é prometida e
  // o "a qualquer hora" vira o horário real.
  const phone = renderRetailPresentation({settings: settings(old, {...hours, retail: {delivery: {enabled: false}}})});
  assert.match(phone, /class="btn top-cta" href="https:\/\/wa\.me\/5561999990000/);
  assert.doesNotMatch(phone, /Receba em casa|Entrega ou retirada|Escolha entrega|a qualquer hora/);
  assert.match(phone, /Horário de atendimento: segunda-feira a sábado, das 08:00 às 18:00/);
  assert.match(phone, /Retire na loja/);
  // Com entrega ativada e telefone: as promessas de entrega voltam.
  const delivery = renderRetailPresentation({settings: settings(old, {...hours, retail: {delivery: {enabled: true, areas: [{name: 'Ceilândia'}], fee: {amount: 600, example: false}}}})});
  assert.match(delivery, /Escolha entrega ou retirada/);
  assert.match(delivery, /Receba em casa, nas áreas atendidas, ou retire na loja/);
  assert.match(delivery, /Entregamos em Ceilândia/);
  assert.doesNotMatch(delivery, /a qualquer hora/, 'horário seg–sáb não é "a qualquer hora" nem com entrega');
  // "A qualquer hora" só numa loja realmente 24/7.
  const always = renderRetailPresentation({settings: settings(old, {opening: 0, closing: 1440, workingDays: [0, 1, 2, 3, 4, 5, 6], retail: {delivery: {enabled: true}}})});
  assert.match(always, /a qualquer hora/);
  assert.match(always, /Todos os dias, 24 horas/);
});

test('carregamento, Empresa, Pedidos e menu: sem piscar, sem vazar, sem quebrar, destaque só no atual', () => {
  const index = read('index.html'), css = read('src/kodex-theme.css'), inbox = read('src/Inbox.jsx');
  // 4: splash e LoadingScreen com a mesma superfície/texto; título legível.
  assert.ok(index.includes("'Preparando '+brand.name"), 'splash com as mesmas palavras do LoadingScreen');
  assert.ok(!index.includes("--boot-bg',brand.primary"), 'splash não troca o fundo para o verde da marca');
  assert.match(css, /\.loading-retail h2\{color:var\(--text\)\}/, 'título do carregamento na cor do tema, não no verde-escuro');
  assert.doesNotMatch(css, /\.loading-retail h2\{color:var\(--tenant-primary\)\}/);
  assert.ok(read('src/components.jsx').includes('fetchPriority="high" decoding="sync"'), 'logo do carregamento prioritária');
  // 5: horários com a margem interna do card.
  assert.match(css, /\.retail-company-grid \.retail-hours\{margin:12px 24px 20px/, 'lista de horários dentro do card da Empresa');
  // 6: código do pedido em uma linha só.
  assert.match(css, /\.retail-code\{white-space:nowrap/, 'código do pedido sem quebra de linha');
  // 7: sem banner interno e destaque do menu só no item ativo.
  assert.ok(!inbox.includes('Fluxo aprovado') && !inbox.includes('retail-flow-block'));
  assert.match(css, /\.retail-app \.sidebar nav button:not\(\.active\)[^{]*\{background:transparent/, 'item inativo do menu sem fundo');
});
