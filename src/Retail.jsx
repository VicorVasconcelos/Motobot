import React, {useEffect, useMemo, useState} from 'react';
import {
  BadgeCheck, Bot, Boxes, ClipboardList, Download, Headset, History,
  MapPin, Minus, PackageCheck, Phone, Pill, Plus, Receipt, Search, ShoppingBag, Store,
  TriangleAlert, Palette, Truck, Upload, Users
} from 'lucide-react';
import {api, brl, dayOf, stamp} from './api';
import {formatPhone, scopedRetail} from './retailView';
import {Button, Demo, Empty, Field, Form, Panel} from './components';
import BusinessHoursFields,{HoursProblems,HoursReadOnly} from './BusinessHours';
import {hoursForm,hoursPayload,validateHours} from './companyForm';
import {can} from './permissions';
import ContactImport from './ContactImport';

// Telas da drogaria (segmento retail). Todas recebem o contexto inteiro do main.jsx
// ({d, go, mutate, setModal, act, ...}); cada tela usa só o que precisa.
// mutate(path, body, method): o 3º argumento é o MÉTODO HTTP (vai direto para api/fetch),
// não uma mensagem — por isso PATCH é explícito onde o servidor pede PATCH.

const STATUSES = [
  ['received', 'Recebido'],
  ['separating', 'Em separação'],
  ['out_for_delivery', 'Saiu para entrega'],
  ['ready_for_pickup', 'Pronto para retirada'],
  ['delivered', 'Entregue'],
  ['cancelled', 'Cancelado']
];
const STATUS_LABEL = Object.fromEntries(STATUSES);

const norm = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const digits = value => String(value || '').replace(/\D/g, '');
const orderTotal = order => Number(order?.subtotal || 0) + Number(order?.delivery_fee || 0);
const fulfillmentLabel = order => (order?.fulfillment === 'delivery' ? 'Entrega' : 'Retirada');

function Heading({eyebrow, title, children, action}) {
  return (
    <header className="page-heading retail-heading">
      <div>
        <span className="eyebrow">{eyebrow}</span>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {action && <div className="retail-heading-actions">{action}</div>}
    </header>
  );
}

function SearchBox({label, placeholder, value, onChange}) {
  return (
    <div className="retail-search">
      <Search size={17} aria-hidden="true" />
      <input type="search" aria-label={label} placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} />
    </div>
  );
}

function StatusChip({status, label}) {
  return <span className={`retail-chip retail-chip-${status || 'received'}`}>{label || STATUS_LABEL[status] || status}</span>;
}

function ProductThumb({product, size = 40}) {
  if (product?.image_url) {
    return <img className="retail-thumb" src={product.image_url} alt="" width={size} height={size} loading="lazy" style={{width: size, height: size}} />;
  }
  return (
    <span className="retail-thumb retail-thumb-empty" aria-hidden="true" style={{width: size, height: size}}>
      <Pill size={Math.round(size * 0.52)} />
    </span>
  );
}

const stockState = product => {
  const stock = Number(product?.stock || 0), minimum = Number(product?.minimum || 0);
  if (stock <= 0) return ['out', 'Sem estoque'];
  if (stock <= minimum) return ['low', 'Repor'];
  return ['ok', 'Em estoque'];
};

// ---------------------------------------------------------------- 7 · Operação
export function RetailOverview({d, go, mode = 'real'}) {
  const {orders, conversations} = scopedRetail(d, mode), products = d.products || [];
  const count = status => orders.filter(o => o.status === status).length;
  const low = products.filter(p => Number(p.stock || 0) <= Number(p.minimum || 0));
  const stats = [
    [Receipt, 'Pedidos recebidos', count('received')],
    [PackageCheck, 'Em separação', count('separating')],
    [Truck, 'Saiu para entrega', count('out_for_delivery')],
    [BadgeCheck, 'Entregues', count('delivered')],
    [Bot, 'Atendimento automático', conversations.filter(c => !c.human).length],
    [Headset, 'Atendimento da equipe', conversations.filter(c => c.human).length]
  ];
  const recent = orders.slice(0, 6);
  const valid = orders.filter(o => o.status !== 'cancelled');
  const todayOrders = valid.filter(o => dayOf(o.created_at) === d.today);
  const revenue = list => list.reduce((sum, o) => sum + orderTotal(o), 0);
  const outOfStock = products.filter(p => Number(p.stock || 0) <= 0);
  const summary = [
    ['Pedidos hoje', [
      ['Recebidos hoje', todayOrders.length],
      ['Valor de hoje', brl(revenue(todayOrders))],
      ['Ticket médio', valid.length ? brl(Math.round(revenue(valid) / valid.length)) : '—'],
      ['Aguardando separação', count('received')]
    ]],
    ['Atendimento', [
      ['Conversas com a Lara', conversations.filter(c => !c.human).length],
      ['Conversas com a equipe', conversations.filter(c => c.human).length],
      ['WhatsApp da loja', d.whatsapp?.status === 'ready' ? 'Conectado' : 'Desconectado']
    ]],
    ['Estoque', [
      ['Produtos no catálogo', products.length],
      ['No estoque mínimo ou abaixo', low.length],
      ['Sem estoque', outOfStock.length]
    ]]
  ];
  return (
    <>
      <Heading eyebrow="Resumo da loja" title="Operação" action={go && <Button className="retail-cta" onClick={() => go('agenda')}>Abrir fila de pedidos</Button>}>
        Acompanhe os pedidos e o atendimento da drogaria em tempo real.
      </Heading>
      <div className="retail-stats">
        {stats.map(([Icon, label, value]) => (
          <section className="retail-stat" key={label}>
            <span className="retail-stat-icon" aria-hidden="true"><Icon size={19} /></span>
            <span className="retail-stat-text"><b>{value}</b><small>{label}</small></span>
          </section>
        ))}
      </div>
      {low.length > 0 && (
        <div className="retail-alert" role="alert">
          <TriangleAlert size={19} aria-hidden="true" />
          <p>
            <b>{low.length} {low.length === 1 ? 'produto precisa' : 'produtos precisam'} de reposição:</b>{' '}
            {low.slice(0, 5).map(p => p.name).join(', ')}{low.length > 5 ? '…' : ''}
          </p>
          {go && <Button small secondary onClick={() => go('stock')}>Ver estoque</Button>}
        </div>
      )}
      <Panel title="Pedidos recentes" detail={orders.length ? `${orders.length} ${orders.length === 1 ? 'pedido no total' : 'pedidos no total'}` : 'Os pedidos do WhatsApp e do simulador aparecem aqui.'}
        action={go && <Button small secondary onClick={() => go('agenda')}>Abrir fila</Button>}>
        <div className="retail-table-scroll">
          <table className="retail-table">
            <caption className="sr-only">Pedidos recentes</caption>
            <thead>
              <tr><th scope="col">Pedido</th><th scope="col">Cliente</th><th scope="col">Situação</th><th scope="col">Entrega</th><th scope="col" className="retail-num">Total</th><th scope="col">Quando</th></tr>
            </thead>
            <tbody>
              {recent.map(o => (
                <tr key={o.id}>
                  <td data-label="Pedido"><b className="retail-code">{o.code}</b></td>
                  <td data-label="Cliente">{o.customer} <Demo value={o.is_demo} /><small>{formatPhone(o.phone)}</small></td>
                  <td data-label="Situação"><StatusChip status={o.status} label={o.status_label} /></td>
                  <td data-label="Entrega">{fulfillmentLabel(o)}</td>
                  <td data-label="Total" className="retail-num"><b>{brl(orderTotal(o))}</b></td>
                  <td data-label="Quando">{stamp(o.created_at)}</td>
                </tr>
              ))}
              {!recent.length && (
                <tr className="retail-empty-row">
                  <td colSpan={6}>
                    <span className="retail-empty-inline"><ShoppingBag size={18} aria-hidden="true" /> Nenhum pedido recebido ainda. Assim que um cliente pedir pelo WhatsApp, ele aparece aqui.</span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
      <div className="retail-overview-grid">
        {summary.map(([title, rows]) => (
          <Panel key={title} title={title}>
            <dl className="retail-summary">
              {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </Panel>
        ))}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- 8 · Pedidos
function NewOrderHelp({go, setModal}) {
  return (
    <div className="retail-modal-text">
      <p>Os pedidos entram pelo <b>WhatsApp da loja</b>: o cliente conversa com a Lara, escolhe os produtos e o pedido cai nesta fila automaticamente, já com itens, total e forma de entrega.</p>
      <p>Para registrar um pedido de balcão ou testar o fluxo, abra o <b>simulador de atendimento</b> e faça o pedido como se fosse o cliente — ele aparece aqui na hora.</p>
      <div className="form-actions">
        {go && <Button className="retail-cta" onClick={() => { setModal(null); go('inbox'); }}>Abrir atendimento e simulador</Button>}
        <Button secondary onClick={() => setModal(null)}>Fechar</Button>
      </div>
    </div>
  );
}

function OrderCard({order, mutate, onError}) {
  const items = order.items || [];
  async function change(status) {
    onError('');
    try { await mutate(`/retail-orders/${order.id}`, {status}, 'PATCH'); }
    catch (e) { onError(e.message); }
  }
  return (
    <article className="retail-order-card">
      <header>
        <b className="retail-code">{order.code}</b>
        <small>{stamp(order.created_at)}</small>
      </header>
      <p className="retail-order-customer"><b>{order.customer}</b> <Demo value={order.is_demo} /><small>{formatPhone(order.phone)}</small></p>
      <ul className="retail-order-items">
        {items.map((item, i) => (
          <li key={i}><span>{item.quantity} × {item.name}</span><span>{brl(Number(item.quantity || 0) * Number(item.unit_price || 0))}</span></li>
        ))}
        {!items.length && <li><span>Sem itens registrados</span></li>}
      </ul>
      <p className="retail-order-meta">
        {order.fulfillment === 'delivery'
          ? <><Truck size={15} aria-hidden="true" /> Entrega{order.address ? ` · ${order.address}` : ''}</>
          : <><Store size={15} aria-hidden="true" /> Retirada na loja</>}
      </p>
      <p className="retail-order-total">
        <span>Total{Number(order.delivery_fee) > 0 ? ` (inclui entrega de ${brl(order.delivery_fee)})` : ''}</span>
        <b>{brl(orderTotal(order))}</b>
      </p>
      {order.rating ? <p className="retail-order-meta">Avaliação do cliente: <b>{order.rating} de 5</b></p> : null}
      <label className="retail-status-field">
        <span>Situação</span>
        <select aria-label={`Situação do pedido ${order.code}`} value={order.status} onChange={e => change(e.target.value)}>
          {STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
    </article>
  );
}

export function RetailQueue({d, mutate, go, setModal, mode = 'real'}) {
  const [search, setSearch] = useState(''), [fulfillment, setFulfillment] = useState(''), [error, setError] = useState('');
  const {orders} = scopedRetail(d, mode);
  const term = norm(search), termDigits = digits(search);
  const visible = orders.filter(o =>
    (!fulfillment || o.fulfillment === fulfillment) &&
    (!term || norm(o.code).includes(term) || norm(o.customer).includes(term) || (termDigits && digits(o.phone).includes(termDigits))));
  return (
    <>
      <Heading eyebrow="Acompanhamento" title="Pedidos"
        action={setModal && <Button className="retail-cta" onClick={() => setModal({title: 'Novo pedido', body: <NewOrderHelp go={go} setModal={setModal} />})}><Plus size={16} aria-hidden="true" /> Novo pedido</Button>}>
        Atualize a situação de cada pedido; o cliente recebe o aviso no WhatsApp.
      </Heading>
      <div className="retail-toolbar">
        <SearchBox label="Buscar pedido" placeholder="Buscar por código, cliente ou telefone" value={search} onChange={setSearch} />
        <Field label="Entrega">
          <select value={fulfillment} onChange={e => setFulfillment(e.target.value)}>
            <option value="">Entrega e retirada</option>
            <option value="delivery">Só entrega</option>
            <option value="pickup">Só retirada</option>
          </select>
        </Field>
        <p className="retail-toolbar-count" role="status">{visible.length} de {orders.length} {orders.length === 1 ? 'pedido' : 'pedidos'}</p>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="retail-board" aria-label="Pedidos por situação">
        {STATUSES.map(([status, label]) => {
          const column = visible.filter(o => o.status === status);
          return (
            <section className="retail-column" key={status} aria-label={`${label}: ${column.length} ${column.length === 1 ? 'pedido' : 'pedidos'}`}>
              <header><h2>{label}</h2><span className="retail-column-count">{column.length}</span></header>
              <div className="retail-column-body">
                {column.map(o => <OrderCard key={o.id} order={o} mutate={mutate} onError={setError} />)}
                {!column.length && <p className="retail-column-empty">Nenhum pedido nesta etapa.</p>}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- 13 · Produtos
const PRODUCT_FIELDS = [
  {key: 'name', label: 'Nome do produto'},
  {key: 'sku', label: 'Código (SKU)'},
  {key: 'category', label: 'Categoria', required: false, placeholder: 'Ex.: Analgésicos'},
  {key: 'price', label: 'Preço (R$)', type: 'money'},
  {key: 'stock', label: 'Estoque (unidades)', type: 'number', min: 0},
  {key: 'minimum', label: 'Alerta de estoque mínimo', type: 'number', min: 0, default: 2}
];

const CSV_TEMPLATE = [
  'nome,codigo,preco,estoque,minimo,categoria',
  'Dipirona 500mg 20 comprimidos,DIP500,"12,90",40,5,Analgésicos',
  'Vitamina C 1g 20 comprimidos,VITC1G,"24,90",25,5,Vitaminas',
  'Álcool 70% 500ml,ALC500,"8,50",60,10,Higiene'
].join('\n') + '\n';

function downloadTemplate() {
  const blob = new Blob(['\uFEFF' + CSV_TEMPLATE], {type: 'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url;
  link.download = 'modelo-produtos-drogaria.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function ImportProducts({mutate}) {
  const [csv, setCsv] = useState(''), [fileName, setFileName] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function pick(file) {
    setError('');
    if (!file) { setCsv(''); setFileName(''); return; }
    setFileName(file.name);
    setCsv(await file.text());
  }
  async function run() {
    setBusy(true);
    setError('');
    try { await mutate('/products/import', {csv}); }
    catch (e) { setError(e.message); setBusy(false); }
  }
  return (
    <div className="retail-modal-text">
      <p>Importe vários produtos de uma vez com uma planilha CSV. As colunas são <b>nome, codigo, preco, estoque, minimo</b> e <b>categoria</b> (opcional). Produtos com o mesmo código são atualizados.</p>
      <div className="retail-import-actions">
        <Button type="button" secondary onClick={downloadTemplate}><Download size={16} aria-hidden="true" /> Baixar modelo em português</Button>
        <label className="button secondary retail-file-button">
          <Upload size={16} aria-hidden="true" /> {fileName ? 'Trocar arquivo' : 'Escolher arquivo CSV'}
          <input type="file" accept=".csv,text/csv" className="sr-only" aria-label="Arquivo CSV de produtos" onChange={e => pick(e.target.files?.[0])} />
        </label>
      </div>
      {fileName && <p className="retail-file-name" role="status">Arquivo selecionado: <b>{fileName}</b></p>}
      {error && <p role="alert" className="error">{error}</p>}
      <div className="form-actions">
        <Button className="retail-cta" busy={busy} disabled={!csv} reason="Escolha o arquivo CSV para importar." onClick={run}>Importar produtos</Button>
      </div>
    </div>
  );
}

function ProductForm({product, products, mutate}) {
  const [complements, setComplements] = useState(product?.complements || []);
  const options = products.filter(p => p.id !== product?.id);
  const toggle = id => setComplements(current =>
    current.includes(id) ? current.filter(x => x !== id) : current.length >= 3 ? current : [...current, id]);
  return (
    <Form initial={product || {}} fields={PRODUCT_FIELDS} label={product ? 'Salvar produto' : 'Cadastrar produto'}
      onSubmit={v => mutate('/products', {...v, ...(product ? {id: product.id} : {}), complements})}>
      <Field label="Costuma levar junto (até 3)" hint="A Lara oferece um destes itens, em estoque, quando o cliente pede só este produto.">
        <div className="retail-complements">
          {options.length ? options.map(p => (
            <label key={p.id} className="toggle">
              <input type="checkbox" checked={complements.includes(p.id)}
                disabled={!complements.includes(p.id) && complements.length >= 3}
                onChange={() => toggle(p.id)} />
              <span><b>{p.name}</b><small>{brl(p.price)} · estoque {p.stock}</small></span>
            </label>
          )) : <p className="quiet-note">Cadastre outros produtos para montar os complementares.</p>}
        </div>
      </Field>
    </Form>
  );
}

export function RetailProducts({d, mutate, setModal}) {
  const [search, setSearch] = useState(''), [category, setCategory] = useState('');
  const products = d.products || [];
  const categories = useMemo(
    () => [...new Set((d.products || []).map(p => String(p.category || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR')),
    [d.products]
  );
  const term = norm(search);
  const visible = products.filter(p =>
    (!category || String(p.category || '').trim() === category) &&
    (!term || norm(p.name).includes(term) || norm(p.sku).includes(term) || norm(p.category).includes(term)));
  const openForm = product => setModal({
    title: product ? 'Editar produto' : 'Novo produto',
    body: <ProductForm product={product} products={products} mutate={mutate} />
  });
  return (
    <>
      <Heading eyebrow="Catálogo e disponibilidade" title="Produtos"
        action={<>
          <Button secondary onClick={() => setModal({title: 'Importar produtos (CSV)', body: <ImportProducts mutate={mutate} />})}><Upload size={16} aria-hidden="true" /> Importar CSV</Button>
          <Button className="retail-cta" onClick={() => openForm(null)}><Plus size={16} aria-hidden="true" /> Novo produto</Button>
        </>}>
        O que a Lara oferece aos clientes, com preço e saldo atual.
      </Heading>
      <div className="retail-toolbar">
        <SearchBox label="Buscar produto" placeholder="Buscar por nome, código ou categoria" value={search} onChange={setSearch} />
        <Field label="Categoria">
          <select value={category} onChange={e => setCategory(e.target.value)}>
            <option value="">Todas as categorias</option>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
        <p className="retail-toolbar-count" role="status">{visible.length} de {products.length} {products.length === 1 ? 'produto' : 'produtos'}</p>
      </div>
      <Panel title="Catálogo" detail="Preços em reais; estoque em unidades.">
        <div className="retail-table-scroll">
          <table className="retail-table">
            <caption className="sr-only">Catálogo de produtos</caption>
            <thead>
              <tr><th scope="col">Produto</th><th scope="col">Categoria</th><th scope="col" className="retail-num">Preço</th><th scope="col" className="retail-num">Estoque</th><th scope="col" className="retail-num">Mínimo</th><th scope="col">Ações</th></tr>
            </thead>
            <tbody>
              {visible.map(p => {
                const [state, stateLabel] = stockState(p);
                return (
                  <tr key={p.id}>
                    <td data-label="Produto">
                      <span className="retail-product-cell">
                        <ProductThumb product={p} />
                        <span><b>{p.name}</b><small>Código {p.sku}</small></span>
                      </span>
                    </td>
                    <td data-label="Categoria">{p.category ? <span className="retail-chip retail-chip-category">{p.category}</span> : '—'}</td>
                    <td data-label="Preço" className="retail-num"><b>{brl(p.price)}</b></td>
                    <td data-label="Estoque" className="retail-num">{p.stock}{state !== 'ok' && <span className={`retail-chip retail-chip-stock-${state}`}>{stateLabel}</span>}</td>
                    <td data-label="Mínimo" className="retail-num">{p.minimum}</td>
                    <td data-label="Ações"><Button small secondary onClick={() => openForm(p)}>Editar</Button></td>
                  </tr>
                );
              })}
              {!visible.length && (
                <tr className="retail-empty-row">
                  <td colSpan={6}>
                    <span className="retail-empty-inline"><Pill size={18} aria-hidden="true" /> {products.length ? 'Nenhum produto encontrado com essa busca.' : 'Nenhum produto cadastrado ainda. Use “Novo produto” ou importe um CSV.'}</span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- 9 · Estoque
function StockRow({product, mutate, onError}) {
  const [value, setValue] = useState(String(product.stock ?? 0)), [busy, setBusy] = useState(false);
  const [state, stateLabel] = stockState(product);
  // Mesmo payload do formulário de edição de produto — nada além dos campos conhecidos.
  async function save(stock) {
    const next = Math.max(0, Math.round(Number(stock)));
    if (!Number.isFinite(next) || next === Number(product.stock)) { setValue(String(product.stock ?? 0)); return; }
    setBusy(true);
    onError('');
    try {
      await mutate('/products', {
        id: product.id, name: product.name, sku: product.sku, category: product.category || '',
        price: product.price, stock: next, minimum: product.minimum, complements: product.complements || []
      });
    } catch (e) {
      onError(e.message);
      setValue(String(product.stock ?? 0));
    } finally { setBusy(false); }
  }
  const dirty = value !== String(product.stock ?? 0);
  return (
    <tr>
      <td data-label="Produto">
        <span className="retail-product-cell">
          <ProductThumb product={product} size={34} />
          <span><b>{product.name}</b><small>Código {product.sku}{product.category ? ` · ${product.category}` : ''}</small></span>
        </span>
      </td>
      <td data-label="Situação"><span className={`retail-chip retail-chip-stock-${state}`}>{stateLabel}</span></td>
      <td data-label="Mínimo" className="retail-num">{product.minimum}</td>
      <td data-label="Estoque atual">
        <span className="retail-stock-adjust">
          <button type="button" className="icon-button" aria-label={`Diminuir estoque de ${product.name}`} disabled={busy || Number(product.stock) <= 0} onClick={() => save(Number(product.stock) - 1)}><Minus size={16} aria-hidden="true" /></button>
          <input type="number" min="0" inputMode="numeric" aria-label={`Estoque de ${product.name} em unidades`} value={value} disabled={busy}
            onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(value); }} />
          <button type="button" className="icon-button" aria-label={`Aumentar estoque de ${product.name}`} disabled={busy} onClick={() => save(Number(product.stock) + 1)}><Plus size={16} aria-hidden="true" /></button>
          {dirty && <Button small busy={busy} onClick={() => save(value)}>Salvar</Button>}
        </span>
      </td>
    </tr>
  );
}

export function RetailStock({d, mutate, go}) {
  const [search, setSearch] = useState(''), [filter, setFilter] = useState('all'), [error, setError] = useState('');
  const products = d.products || [];
  const low = products.filter(p => stockState(p)[0] !== 'ok');
  const units = products.reduce((sum, p) => sum + Number(p.stock || 0), 0);
  const term = norm(search);
  const visible = products.filter(p =>
    (filter === 'all' || (filter === 'low' && stockState(p)[0] === 'low') || (filter === 'out' && stockState(p)[0] === 'out')) &&
    (!term || norm(p.name).includes(term) || norm(p.sku).includes(term) || norm(p.category).includes(term)));
  return (
    <>
      <Heading eyebrow="Disponibilidade" title="Estoque"
        action={go && <Button secondary onClick={() => go('orders')}><Pill size={16} aria-hidden="true" /> Abrir produtos</Button>}>
        Saldo de todos os produtos, com ajuste rápido de quantidade.
      </Heading>
      <div className="retail-stats retail-stats-3">
        <section className="retail-stat"><span className="retail-stat-icon" aria-hidden="true"><Boxes size={19} /></span><span className="retail-stat-text"><b>{products.length}</b><small>Produtos cadastrados</small></span></section>
        <section className="retail-stat"><span className="retail-stat-icon" aria-hidden="true"><ClipboardList size={19} /></span><span className="retail-stat-text"><b>{units}</b><small>Unidades em estoque</small></span></section>
        <section className="retail-stat"><span className="retail-stat-icon" aria-hidden="true"><TriangleAlert size={19} /></span><span className="retail-stat-text"><b>{low.length}</b><small>Precisam de reposição</small></span></section>
      </div>
      <div className="retail-toolbar">
        <SearchBox label="Buscar no estoque" placeholder="Buscar por nome, código ou categoria" value={search} onChange={setSearch} />
        <Field label="Situação">
          <select value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">Todos os produtos</option>
            <option value="low">Precisam repor</option>
            <option value="out">Sem estoque</option>
          </select>
        </Field>
        <p className="retail-toolbar-count" role="status">{visible.length} de {products.length} {products.length === 1 ? 'produto' : 'produtos'}</p>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      <Panel title="Saldo por produto" detail="Use − e + para ajustar uma unidade, ou digite a quantidade e salve.">
        <div className="retail-table-scroll">
          <table className="retail-table">
            <caption className="sr-only">Estoque por produto</caption>
            <thead>
              <tr><th scope="col">Produto</th><th scope="col">Situação</th><th scope="col" className="retail-num">Mínimo</th><th scope="col">Estoque atual (un.)</th></tr>
            </thead>
            <tbody>
              {visible.map(p => <StockRow key={`${p.id}-${p.stock}`} product={p} mutate={mutate} onError={setError} />)}
              {!visible.length && (
                <tr className="retail-empty-row">
                  <td colSpan={4}>
                    <span className="retail-empty-inline"><Boxes size={18} aria-hidden="true" /> {products.length ? 'Nenhum produto encontrado com esse filtro.' : 'Nenhum produto cadastrado ainda.'}</span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- 10 · Clientes
function CustomerHistory({customer, orders}) {
  if (!orders.length) return <p className="retail-modal-text">{customer.name} ainda não fez nenhum pedido.</p>;
  return (
    <div className="retail-history">
      {orders.map(o => (
        <article key={o.id} className="retail-history-item">
          <header><b className="retail-code">{o.code}</b><StatusChip status={o.status} label={o.status_label} /></header>
          <p>{(o.items || []).map(i => `${i.quantity} × ${i.name}`).join(', ') || 'Sem itens registrados'}</p>
          <footer><span>{stamp(o.created_at)} · {fulfillmentLabel(o)}</span><b>{brl(orderTotal(o))}</b></footer>
        </article>
      ))}
    </div>
  );
}

export function RetailCustomers({d, setModal, mode = 'real', load}) {
  const canManage = can(d.user, 'management');
  const [search, setSearch] = useState('');
  const {customers, orders} = scopedRetail(d, mode);
  const rows = useMemo(() => customers.map(customer => {
    const phone = digits(customer.phone), name = norm(customer.name);
    const mine = orders.filter(o => o.customer_id === customer.id || (phone && digits(o.phone) === phone) || (name && norm(o.customer) === name));
    const paid = mine.filter(o => o.status !== 'cancelled');
    return {
      customer,
      orders: mine,
      count: mine.length,
      total: paid.reduce((sum, o) => sum + orderTotal(o), 0),
      last: mine.reduce((latest, o) => (!latest || String(o.created_at) > String(latest) ? o.created_at : latest), null)
    };
  }).sort((a, b) => String(b.last || '').localeCompare(String(a.last || '')) || a.customer.name.localeCompare(b.customer.name, 'pt-BR')),
  [customers, orders]);
  const term = norm(search), termDigits = digits(search);
  const visible = rows.filter(({customer}) =>
    !term || norm(customer.name).includes(term) || (termDigits && digits(customer.phone).includes(termDigits)));
  return (
    <>
      <Heading eyebrow="Relacionamento" title="Clientes" action={canManage && setModal && <Button secondary onClick={() => setModal({title: 'Importar contatos', body: <ContactImport onImported={load} />})}>Importar contatos</Button>}>
        Quem já comprou ou conversou com a loja, com o histórico de pedidos de cada um.
      </Heading>
      <div className="retail-toolbar">
        <SearchBox label="Buscar cliente" placeholder="Buscar por nome ou telefone" value={search} onChange={setSearch} />
        <p className="retail-toolbar-count" role="status">{visible.length} de {customers.length} {customers.length === 1 ? 'cliente' : 'clientes'}</p>
      </div>
      <Panel title="Clientes da loja" detail="Última compra e total gasto vêm dos pedidos registrados (cancelados fora do total).">
        <div className="retail-table-scroll">
          <table className="retail-table">
            <caption className="sr-only">Clientes da loja</caption>
            <thead>
              <tr><th scope="col">Cliente</th><th scope="col">Telefone</th><th scope="col" className="retail-num">Pedidos</th><th scope="col">Última compra</th><th scope="col" className="retail-num">Total gasto</th><th scope="col">Histórico</th></tr>
            </thead>
            <tbody>
              {visible.map(({customer, orders: mine, count, total, last}) => (
                <tr key={customer.id}>
                  <td data-label="Cliente"><b>{customer.name}</b> <Demo value={customer.is_demo} /></td>
                  <td data-label="Telefone">{formatPhone(customer.phone)}</td>
                  <td data-label="Pedidos" className="retail-num">{count}</td>
                  <td data-label="Última compra">{last ? stamp(last) : '—'}</td>
                  <td data-label="Total gasto" className="retail-num"><b>{count ? brl(total) : '—'}</b></td>
                  <td data-label="Histórico">
                    {setModal && <Button small secondary onClick={() => setModal({title: `Pedidos de ${customer.name}`, body: <CustomerHistory customer={customer} orders={mine} />})}><History size={15} aria-hidden="true" /> Ver pedidos</Button>}
                  </td>
                </tr>
              ))}
              {!visible.length && (
                <tr className="retail-empty-row">
                  <td colSpan={6}>
                    <span className="retail-empty-inline"><Users size={18} aria-hidden="true" /> {customers.length ? 'Nenhum cliente encontrado com essa busca.' : 'Nenhum cliente ainda. Quem chamar no WhatsApp aparece aqui.'}</span>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- Atendimento (simulador)
export function RetailInbox({d, act, mode = 'real'}) {
  const {conversations} = scopedRetail(d, mode);
  const [selected, setSelected] = useState(''), [messages, setMessages] = useState([]), [text, setText] = useState(''),
    [error, setError] = useState(''), [busy, setBusy] = useState(false),
    conversation = conversations.find(c => c.id === selected);
  useEffect(() => {
    if (!selected) { setMessages([]); return; }
    let live = true;
    api(`/conversations/${selected}/messages`)
      .then(r => { if (live) setMessages(r.messages || []); })
      .catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [selected, d.conversations?.length]);
  async function start(fresh = false) {
    setBusy(true);
    setError('');
    try {
      const ready = await act(() => api('/demo', {}), 'Cliente de demonstração pronto');
      const opened = await act(() => api(fresh ? '/simulator/new' : '/simulator/open', {customer_id: ready.customer_id}), fresh ? 'Nova conversa do simulador iniciada' : null);
      setSelected(opened.conversation_id);
      setMessages([]);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function deleteDemoConversation() {
    if (!conversation || conversation.channel !== 'demo' || !window.confirm('Apagar esta conversa do simulador? As mensagens deste teste serão removidas. Conversas reais da loja não são afetadas.')) return;
    setBusy(true);
    setError('');
    try {
      await act(() => api('/simulator/conversations/' + conversation.id, {}, 'DELETE'), 'Conversa do simulador apagada');
      setSelected('');
      setMessages([]);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function send(e) {
    e.preventDefault();
    if (!text.trim() || !conversation) return;
    setBusy(true);
    setError('');
    const value = text;
    setText('');
    try {
      if (conversation.channel === 'demo') await act(() => api('/simulator', {customer_id: conversation.customer_id, conversation_id: conversation.id, text: value}), 'Mensagem enviada no simulador');
      else await act(() => api(`/conversations/${conversation.id}/send`, {text: value}), 'Mensagem enviada');
      const result = await api(`/conversations/${conversation.id}/messages`);
      setMessages(result.messages || []);
    } catch (err) { setText(value); setError(err.message); } finally { setBusy(false); }
  }
  return (
    <>
      <Heading eyebrow="Mensagens" title="Atendimento" action={<><Button className="retail-cta" busy={busy} onClick={() => start(true)}>Nova conversa</Button><Button className="retail-cta" busy={busy} onClick={() => start(false)}>Abrir última conversa</Button></>}>
        Converse com clientes e experimente o atendimento da loja.
      </Heading>
      <div className="retail-inbox">
        {conversations.map(c => (
          <button key={c.id} type="button" className={selected === c.id ? 'active' : ''} onClick={() => setSelected(c.id)}>
            <b>{c.customer}</b>
            <span>{c.preview || 'Conversa iniciada'}</span>
            <small>{c.human ? 'Com a equipe' : 'Atendimento automático'}</small>
          </button>
        ))}
        {!conversations.length && <Empty>Inicie uma nova conversa no simulador para experimentar o atendimento do zero.</Empty>}
        <section className="retail-chat" aria-label="Conversa selecionada">
          {conversation ? (
            <>
              <h2>{conversation.customer}</h2>{conversation.channel === 'demo' && <div className="sim-actions"><Button small secondary busy={busy} onClick={() => start(true)}>Nova conversa</Button><Button small secondary busy={busy} onClick={deleteDemoConversation}>Apagar conversa</Button></div>}
              <div className="retail-messages">
                {messages.map(m => <p key={m.id} className={m.direction === 'in' ? 'incoming' : 'outgoing'}>{m.body}</p>)}
              </div>
              <form onSubmit={send}>
                <Field label="Mensagem"><input value={text} onChange={e => setText(e.target.value)} maxLength={6000} /></Field>
                <Button busy={busy} disabled={!text.trim()}>Enviar</Button>
              </form>
            </>
          ) : <p>Selecione uma conversa para abrir as mensagens.</p>}
          {error && <p role="alert" className="error">{error}</p>}
        </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- 12 · Campanhas / Oportunidades
export function RetailGrowth({page}) {
  const campaigns = page === 'campaigns';
  return (
    <>
      <Heading eyebrow="Relacionamento com clientes" title={campaigns ? 'Campanhas' : 'Oportunidades'}>
        {campaigns
          ? 'Ofertas e avisos para quem já comprou na drogaria, pelo WhatsApp.'
          : 'Sinais de recompra e produtos que merecem destaque, a partir dos pedidos da loja.'}
      </Heading>
      <Panel title={campaigns ? 'Suas campanhas' : 'Oportunidades da loja'}>
        <Empty title={campaigns ? 'Nenhuma campanha criada ainda' : 'Nenhuma oportunidade no momento'}>
          {campaigns
            ? 'Quando houver clientes e pedidos suficientes, você poderá montar campanhas de ofertas e lembretes de recompra por aqui.'
            : 'Conforme os pedidos entrarem, esta área mostra clientes que costumam recomprar e produtos em alta para você agir na hora certa.'}
        </Empty>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------- 14 · Empresa
export function RetailCompany({d, mutate, act}) {
  const canEdit = can(d.user, 'companyEdit');
  const settings = d.settings || {}, operations = d.retailOperations || {}, brand = settings.brand || {};
  const [phone, setPhone] = useState(settings.phone || ''), [address, setAddress] = useState(settings.address || ''),
    [deliveryEnabled, setDeliveryEnabled] = useState(operations.deliveryEnabled === true),
    [pickupEnabled, setPickupEnabled] = useState(operations.pickupEnabled !== false),
    [fee, setFee] = useState(((operations.deliveryFeeAmount || 0) / 100).toFixed(2).replace('.', ',')),
    [areas, setAreas] = useState((operations.deliveryAreas || []).join(', ')),
    [error, setError] = useState(''), [busy, setBusy] = useState(''), [editingHours, setEditingHours] = useState(false),
    [hours, setHours] = useState(null), [showHoursErrors, setShowHoursErrors] = useState(false);

  async function saveData(e) {
    e.preventDefault();
    setBusy('data');
    setError('');
    try { await mutate('/settings', {phone: phone.trim(), address: address.trim()}, 'PATCH'); }
    catch (err) { setError(err.message); } finally { setBusy(''); }
  }
  async function saveRules(e) {
    e.preventDefault();
    const feeText = String(fee).trim(), amount = Math.round(Number(feeText.includes(',') ? feeText.replace(/\./g, '').replace(',', '.') : feeText) * 100);
    if (deliveryEnabled && (!Number.isFinite(amount) || amount < 0)) { setError('Informe a taxa de entrega em reais, por exemplo 6,00.'); return; }
    setBusy('rules');
    setError('');
    try {
      await mutate('/retail-settings', {
        deliveryEnabled, pickupEnabled,
        deliveryFeeAmount: Number.isFinite(amount) && amount > 0 ? amount : 0,
        deliveryAreas: areas.split(',').map(area => area.trim()).filter(Boolean)
      }, 'PATCH');
    } catch (err) { setError(err.message); } finally { setBusy(''); }
  }

  async function saveHours(e) {
    e.preventDefault();
    const problems = validateHours(hours, {today: d.today});
    if (problems.count) { setShowHoursErrors(true); return; }
    setBusy('hours'); setError('');
    try {
      await act(() => api('/settings', hoursPayload(hours), 'PATCH'), 'Horário de funcionamento atualizado');
      setEditingHours(false);
    } catch (err) { setError(err.message); } finally { setBusy(''); }
  }

  return (
    <>
      <Heading eyebrow="Identidade da loja" title="Empresa">
        Dados, horários e regras de entrega da {settings.name || 'drogaria'}.
      </Heading>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="retail-company-grid">
        <Panel title="Dados da empresa" detail="Nome, telefone e endereço mostrados aos clientes.">
          <div className="retail-company-identity">
            {brand.logo?.src
              ? <img className="retail-company-logo" src={brand.logo.src} alt={brand.logo.alt || `Logo da ${settings.name || 'loja'}`} width="76" height="76" decoding="async" />
              : <span className="retail-thumb retail-thumb-empty retail-company-logo-fallback" aria-hidden="true"><Store size={26} /></span>}
            <div>
              <b>{settings.name || 'Drogaria'}</b>
              <small><Phone size={13} aria-hidden="true" /> {settings.phone ? formatPhone(settings.phone) : 'Telefone não informado'}</small>
              <small><MapPin size={13} aria-hidden="true" /> {settings.address || 'Endereço não informado'}</small>
            </div>
          </div>
          {canEdit ? <form onSubmit={saveData} className="retail-form">
            <Field label="WhatsApp comercial (DDI + DDD)" hint="Número que a Lara usa para atender os clientes.">
              <input value={phone} onChange={e => setPhone(e.target.value)} maxLength={20} inputMode="tel" autoComplete="tel" placeholder="5561999999999" />
            </Field>
            <Field label="Endereço da loja">
              <input value={address} onChange={e => setAddress(e.target.value)} maxLength={500} autoComplete="street-address" placeholder="Rua, número, bairro, cidade" />
            </Field>
            <div className="form-actions"><Button className="retail-cta" type="submit" busy={busy === 'data'}>Salvar dados</Button></div>
          </form> : <p className="retail-muted">Somente o gerente da loja altera estes dados.</p>}
        </Panel>

        <Panel title="Horário de funcionamento" detail={canEdit ? 'Abertura, fechamento, pausa de almoço e feriados. A Lara informa estes horários aos clientes.' : 'Somente o gerente da loja altera o horário. A Lara informa estes horários aos clientes.'} action={canEdit && !editingHours && <Button small secondary onClick={() => { setHours(hoursForm(settings, {today: d.today})); setShowHoursErrors(false); setEditingHours(true); }}>Editar horários e feriados</Button>}>
          {editingHours && hours ? (
            <form onSubmit={saveHours} noValidate aria-label="Horário de funcionamento">
              <BusinessHoursFields value={hours} onChange={setHours} errors={showHoursErrors ? validateHours(hours, {today: d.today}) : null} today={d.today} />
              <HoursProblems problems={showHoursErrors ? validateHours(hours, {today: d.today}) : null} />
              <div className="form-actions">
                <Button className="retail-cta" type="submit" busy={busy === 'hours'}>Salvar horário de funcionamento</Button>
                <Button type="button" secondary disabled={busy === 'hours'} reason="Aguarde o salvamento terminar." onClick={() => setEditingHours(false)}>Cancelar</Button>
              </div>
            </form>
          ) : <HoursReadOnly settings={settings} />}
        </Panel>

        <Panel title="Entrega e retirada" detail="Como o cliente recebe o pedido e quanto custa a entrega.">
          {canEdit ? <form onSubmit={saveRules} className="retail-form">
            <label className="toggle">
              <input type="checkbox" role="switch" checked={deliveryEnabled} onChange={e => setDeliveryEnabled(e.target.checked)} />
              <span><b>Entrega disponível</b><small>A Lara oferece entrega nos bairros atendidos.</small></span>
            </label>
            <Field label="Áreas atendidas (separe por vírgula)">
              <input value={areas} onChange={e => setAreas(e.target.value)} placeholder="Centro, Asa Sul, Taguatinga" disabled={!deliveryEnabled} />
            </Field>
            <Field label="Taxa de entrega (R$)">
              <input value={fee} onChange={e => setFee(e.target.value)} inputMode="decimal" placeholder="6,00" disabled={!deliveryEnabled} />
            </Field>
            <label className="toggle">
              <input type="checkbox" role="switch" checked={pickupEnabled} onChange={e => setPickupEnabled(e.target.checked)} />
              <span><b>Retirada na loja disponível</b><small>O cliente pede pelo WhatsApp e retira no balcão.</small></span>
            </label>
            <div className="form-actions"><Button className="retail-cta" type="submit" busy={busy === 'rules'}>Salvar regras</Button></div>
          </form> : <p className="retail-muted">Somente o gerente da loja altera a entrega e a retirada.</p>}
        </Panel>

        <Panel title="Marca da loja" detail="Logo e cores exibidas no painel da loja.">
          <div className="retail-brand-preview">
            {brand.logo?.src
              ? <img className="retail-brand-logo" src={brand.logo.src} alt={brand.logo.alt || `Logo da ${settings.name || 'loja'}`} width="170" height="84" decoding="async" />
              : <span className="retail-thumb retail-thumb-empty" aria-hidden="true" style={{width: 56, height: 56}}><Store size={28} /></span>}
            <div className="retail-brand-colors">
              {[['Cor principal', brand.colors?.primary], ['Cor de destaque', brand.colors?.accent], ['Cor de apoio', brand.colors?.focus], ['Cor dos links', brand.colors?.link]].filter(([, color]) => color).map(([label, color]) => (
                <span key={label} className="retail-swatch"><i style={{background: color}} aria-hidden="true" />{label}<small>{color}</small></span>
              ))}
              {!brand.colors?.primary && !brand.colors?.accent && !brand.colors?.focus && <span className="retail-muted">Cores padrão do sistema.</span>}
            </div>
          </div>
          <p className="retail-muted"><Palette size={14} aria-hidden="true" /> Para trocar a logo ou as cores da loja, fale com a equipe KodeX.</p>
        </Panel>
      </div>
    </>
  );
}
