import React,{useEffect,useMemo,useRef,useState} from 'react';
import {api,brl,date,APP_BASE} from './api';
import {Button,Panel,Table,Empty,Field,Demo} from './components';
import {scopedConfeitaria,confeitariaFinanceOf,confeitariaPeriod,ordersInPeriod,groupOrdersByDay,addDays,addMonths} from './confeitariaView';
import ContactImport from './ContactImport';
import BusinessHoursFields,{HoursProblems,HoursReadOnly} from './BusinessHours';
import {hoursForm,hoursPayload,validateHours} from './companyForm';
import './confeitaria.css';
const confeitariaShortName=name=>String(name||'').replace(/\s+Confeitaria Personalizada$/i,'').trim()||name;
const confeitariaFullName=name=>/Confeitaria Personalizada$/i.test(String(name||''))?name:`${name} — Confeitaria Personalizada`;

// Painel e página pública da confeitaria leem o mesmo cadastro do tenant
// (settings.confeitaria). O cálculo abaixo espelha server/confeitaria.js;
// quem fecha o pedido é sempre o servidor.

// Mesmo nome da Lara e do cadastro: Kit Festa / Kit Completo.
export const kitDisplayName=(kit,comDecoracao=false)=>
  /^(combo|kit festa|kit completo)\b/i.test(kit.name||'')
    ? `${comDecoracao?'Kit Completo':'Kit Festa'} ${kit.people} pessoas`
    : comDecoracao&&!/decora/i.test(kit.name)?`${kit.name} com decoração`:kit.name;

export function quoteLocal(config,sel){
  const kit=config.kits.find(k=>k.id===sel.kitId);
  if(!kit)return null;
  const comDecoracao=sel.comDecoracao&&kit.completePrice!=null;
  const lines=[{label:kitDisplayName(kit,comDecoracao),amount:comDecoracao?kit.completePrice:kit.price}];
  const massa=config.massas.find(m=>m.id===sel.massaId);
  if(massa&&massa.extra>0)lines.push({label:`Massa de ${massa.name.toLocaleLowerCase('pt-BR')}`,amount:massa.extra});
  if(sel.recheio&&config.recheiosEspeciais.includes(sel.recheio)){
    lines.push({label:`Recheio especial ${sel.recheio} (${String(kit.cakeKg).replace('.',',')} kg)`,amount:Math.round(config.recheioEspecialPorKg*kit.cakeKg)});
  }
  for(const extraId of sel.adicionais||[]){
    const extra=config.adicionais.find(a=>a.id===extraId);
    if(!extra||extra.price==null)continue;
    if(comDecoracao&&extra.id==='topo')continue;
    lines.push({label:extra.name,amount:extra.price});
  }
  // Embalagem fechada para viagem (adicional) e embalagem da entrega Uber são
  // a mesma embalagem: cobra uma vez só no pedido.
  if(sel.fulfillment==='entrega'&&config.regras.embalagemEntrega>0&&!(sel.adicionais||[]).includes('embalagem-viagem')){
    lines.push({label:'Embalagem para entrega (Uber Entregas)',amount:config.regras.embalagemEntrega});
  }
  const total=lines.reduce((s,l)=>s+l.amount,0);
  const deposit=Math.ceil(total*config.regras.sinalPercent/100);
  return {kit,comDecoracao,lines,total,deposit,balance:total-deposit};
}

const STATUS=[['aguardando_sinal','Aguardando sinal'],['confirmada','Confirmada'],['em_producao','Em produção'],['pronta','Pronta'],['entregue','Entregue'],['cancelada','Cancelada']];
const statusLabel=value=>STATUS.find(([id])=>id===value)?.[1]||value;

function Heading({title,children,action}){
  return <div className="page-heading"><div><span className="eyebrow">Confeitaria</span><h1>{title}</h1>{children&&<p>{children}</p>}</div>{action}</div>;
}

export function ConfeitariaOverview({d,go,mode='real'}){
  const {orders}=scopedConfeitaria(d,mode),finance=confeitariaFinanceOf(orders);
  const today=orders.filter(o=>o.day===d.today&&o.status!=='cancelada');
  const upcoming=orders.filter(o=>o.day>=d.today&&o.status!=='cancelada').slice(0,8);
  return <>
    <Heading title="Operação" action={go&&<Button onClick={()=>go('agenda')}>Abrir encomendas</Button>}>
      Encomendas, agenda do dia e faturamento da {mode==='demo'?'demonstração':'confeitaria'}.
    </Heading>
    <div className="retail-stats">
      {[['Encomendas hoje',today.length],['Aguardando sinal',finance.aguardandoSinal||0],['Recebido',brl(finance.recebido)],['A receber',brl(finance.aReceber)]].map(([label,value])=>
        <section className="retail-stat" key={label}><span className="retail-stat-text"><b>{value}</b><small>{label}</small></span></section>)}
    </div>
    <Panel title="Próximas encomendas">
      <Table rows={upcoming} empty="Nenhuma encomenda próxima nesta base." columns={[
        ['Código',o=><b>{o.code} <Demo value={o.is_demo}/></b>],['Cliente',o=>o.customer],['Kit',o=>o.kit_name],
        ['Data',o=>`${date(o.day)}${o.time?' às '+o.time:''}`],['Situação',o=>statusLabel(o.status)],['Total',o=>brl(o.total)]
      ]}/>
    </Panel>
  </>;
}

export function ConfeitariaOrders({d,mutate,canManage,mode='real'}){
  const config=d.confeitaria?.config,{orders}=scopedConfeitaria(d,mode);
  const [day,setDay]=useState(d.today),[range,setRange]=useState('day'),[status,setStatus]=useState(''),[search,setSearch]=useState('');
  const capacity=config?.regras?.capacidadeDia||0;
  const {from,to}=confeitariaPeriod(day,range);
  const period=ordersInPeriod(orders,day,range);
  const rows=period.filter(o=>(!status||o.status===status)&&(o.code+o.customer+o.phone+o.kit_name).toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')));
  const groups=groupOrdersByDay(rows,capacity);
  const step=dir=>setDay(range==='month'?addMonths(day,dir):addDays(day,dir*(range==='week'?7:1)));
  const title=range==='day'?date(day):range==='week'?`${date(from)} a ${date(to)}`:new Date(from+'T12:00:00Z').toLocaleDateString('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'});
  const columns=[
    ['Código',o=><b>{o.code} <Demo value={o.is_demo}/></b>],
    ['Cliente',o=><>{o.customer}<small>{o.phone}</small></>],
    ['Kit',o=><>{o.kit_name}{o.theme&&<small>{o.theme}</small>}</>],
    ['Horário',o=>o.time||'—'],
    ['Entrega',o=>o.fulfillment==='entrega'?'Uber Entregas (cliente chama)':'Retirada'],
    ['Total / pago',o=><>{brl(o.total)}<small>pago {brl(o.paid)} · sinal {brl(o.deposit)} · saldo após o sinal {brl(Math.max(0,o.total-o.deposit))} antes da {o.fulfillment==='entrega'?'entrega':'retirada'} · a receber {brl(Math.max(0,o.total-o.paid))}</small></>],
    ['Situação',o=>canManage
      ? <select aria-label={`Situação da encomenda ${o.code}`} value={o.status} onChange={e=>mutate(`/confeitaria-orders/${o.id}`,{status:e.target.value},'PATCH')}>
          {STATUS.map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select>
      : statusLabel(o.status)],
    ['Pagamento',o=>canManage&&<span className="row-actions">
        <Button small secondary onClick={()=>mutate(`/confeitaria-orders/${o.id}`,{paid:o.deposit,status:o.status==='aguardando_sinal'?'confirmada':o.status},'PATCH')}>Sinal recebido</Button>
        <Button small secondary onClick={()=>mutate(`/confeitaria-orders/${o.id}`,{paid:o.total},'PATCH')}>Pago total</Button>
      </span>]
  ];
  return <>
    <Heading title="Encomendas">Encomendas do dia, da semana ou do mês, com capacidade de {capacity} por dia na base {mode==='demo'?'de demonstração':mode==='all'?'combinada (demonstração identificada)':'da loja'}.</Heading>
    <div className="toolbar agenda-toolbar">
      <Field label="Período"><div className="segmented" role="group" aria-label="Período das encomendas">{[['day','Dia'],['week','Semana'],['month','Mês']].map(([v,l])=><button type="button" key={v} aria-pressed={range===v} className={range===v?'active':''} onClick={()=>setRange(v)}>{l}</button>)}</div></Field>
      <Field label="Data"><div className="date-stepper"><button type="button" className="icon-button" aria-label="Período anterior" onClick={()=>step(-1)}>‹</button><input type="date" value={day} onChange={e=>{if(e.target.value)setDay(e.target.value);}}/><button type="button" className="icon-button" aria-label="Próximo período" onClick={()=>step(1)}>›</button></div></Field>
      <Field label="Situação"><select value={status} onChange={e=>setStatus(e.target.value)}><option value="">Todas</option>{STATUS.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></Field>
      <Field label="Buscar"><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Código, cliente ou kit"/></Field>
    </div>
    <p className="muted">{title} · {rows.length} {rows.length===1?'encomenda':'encomendas'} nesta base</p>
    {groups.length?groups.map(group=>
      <Panel key={group.day} title={`Encomendas de ${date(group.day)}`} detail={`${group.active} de ${capacity} encomendas${group.full?' — agenda lotada':''}`}>
        <Table rows={group.rows} columns={columns}/>
      </Panel>)
    :<Panel title={title}><Table rows={[]} empty="Nenhuma encomenda neste período nesta base." columns={columns}/></Panel>}
  </>;
}

const reais=cents=>String((cents||0)/100).replace('.',',');
const cents=value=>Math.round(Number(String(value).replace(/\./g,'').replace(',','.'))*100)||0;

export function ConfeitariaCatalog({d,mutate,canManage}){
  const config=d.confeitaria?.config;
  const [draft,setDraft]=useState(null);
  const configKey=JSON.stringify(config);
  useEffect(()=>{setDraft(configKey==='null'?null:JSON.parse(configKey));},[configKey]);
  if(!config||!draft)return <Empty title="Cadastro não configurado">O cadastro da confeitaria ainda não foi criado.</Empty>;
  const setKit=(i,patch)=>setDraft(current=>({...current,kits:current.kits.map((k,j)=>j===i?{...k,...patch}:k)}));
  const setRule=(key,value)=>setDraft(current=>({...current,regras:{...current.regras,[key]:value}}));
  const setExtra=(i,patch)=>setDraft(current=>({...current,adicionais:current.adicionais.map((a,j)=>j===i?{...a,...patch}:a)}));
  return <>
    <Heading title="Catálogo e regras" action={canManage&&<Button onClick={()=>mutate('/confeitaria-settings',draft,'PATCH')}>Salvar cadastro</Button>}>
      O que mudar aqui aparece na página pública e a Lara já responde com o valor novo.
    </Heading>
    <Panel title="Kits">
      <div className="conf-edit-list">
        {draft.kits.map((kit,i)=><fieldset key={kit.id} className="conf-edit">
          <legend>{kit.name}</legend>
          <Field label="Preço do kit (R$)"><input inputMode="decimal" disabled={!canManage} value={reais(kit.price)} onChange={e=>setKit(i,{price:cents(e.target.value)})}/></Field>
          <Field label="Preço com decoração (R$)"><input inputMode="decimal" disabled={!canManage} value={kit.completePrice==null?'':reais(kit.completePrice)} onChange={e=>setKit(i,{completePrice:e.target.value===''?null:cents(e.target.value)})}/></Field>
          <Field label="Descrição"><input disabled={!canManage} value={kit.description} onChange={e=>setKit(i,{description:e.target.value})}/></Field>
          <Field label="Foto (URL)"><input disabled={!canManage} value={kit.photo} onChange={e=>setKit(i,{photo:e.target.value})}/></Field>
          <label className="toggle"><input type="checkbox" disabled={!canManage} checked={kit.active} onChange={e=>setKit(i,{active:e.target.checked})}/><span>Kit ativo na página e na Lara</span></label>
        </fieldset>)}
      </div>
    </Panel>
    <Panel title="Adicionais">
      <div className="conf-edit-list">
        {draft.adicionais.map((extra,i)=><fieldset key={extra.id} className="conf-edit">
          <legend>{extra.name}</legend>
          <Field label="Preço (R$, vazio = consultar)"><input inputMode="decimal" disabled={!canManage} value={extra.price==null?'':reais(extra.price)} onChange={e=>setExtra(i,{price:e.target.value===''?null:cents(e.target.value)})}/></Field>
          <label className="toggle"><input type="checkbox" disabled={!canManage} checked={extra.active} onChange={e=>setExtra(i,{active:e.target.checked})}/><span>Adicional ativo</span></label>
        </fieldset>)}
      </div>
    </Panel>
    <Panel title="Regras da encomenda">
      <div className="form-grid">
        <Field label="Antecedência mínima (dias)"><input type="number" min="0" disabled={!canManage} value={draft.regras.antecedenciaDias} onChange={e=>setRule('antecedenciaDias',Number(e.target.value))}/></Field>
        <Field label="Capacidade por dia"><input type="number" min="1" disabled={!canManage} value={draft.regras.capacidadeDia} onChange={e=>setRule('capacidadeDia',Number(e.target.value))}/></Field>
        <Field label="Sinal (%)"><input type="number" min="1" max="100" disabled={!canManage} value={draft.regras.sinalPercent} onChange={e=>setRule('sinalPercent',Number(e.target.value))}/></Field>
        <Field label="Chave Pix"><input disabled={!canManage} value={draft.regras.pixKey} onChange={e=>setRule('pixKey',e.target.value)}/></Field>
        <Field label="Nome no Pix"><input disabled={!canManage} value={draft.regras.pixName} onChange={e=>setRule('pixName',e.target.value)}/></Field>
        <Field label="Recheio especial (R$/kg)"><input inputMode="decimal" disabled={!canManage} value={reais(draft.recheioEspecialPorKg)} onChange={e=>setDraft(c=>({...c,recheioEspecialPorKg:cents(e.target.value)}))}/></Field>
        <Field label="Embalagem de entrega (R$)"><input inputMode="decimal" disabled={!canManage} value={reais(draft.regras.embalagemEntrega)} onChange={e=>setRule('embalagemEntrega',cents(e.target.value))}/></Field>
        <Field label="Cartão por link (+%)"><input type="number" min="0" disabled={!canManage} value={draft.regras.cartaoLinkPercent} onChange={e=>setRule('cartaoLinkPercent',Number(e.target.value))}/></Field>
      </div>
      <p className="muted">Saldo restante: pode ser pago até a data, sempre antes da retirada ou da entrega. Remarcação com {draft.regras.remarcarDias} dias de antecedência.</p>
    </Panel>
  </>;
}

export function ConfeitariaCustomers({d,canManage,load,mode='real'}){
  const [search,setSearch]=useState('');
  const rows=scopedConfeitaria(d,mode).customers.filter(c=>(c.name+c.phone).toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')));
  return <>
    <Heading title="Clientes" action={canManage&&mode==='real'&&<ContactImport onImported={load}/>}>
      Base de clientes da confeitaria. Contato importado só entra em campanha depois de comprar, conversar ou autorizar.
    </Heading>
    <div className="toolbar"><Field label="Buscar"><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Nome ou telefone"/></Field></div>
    <Panel title="Clientes cadastrados">
      <Table rows={rows} empty="Nenhum cliente nesta base ainda." columns={[
        ['Nome',c=><b>{c.name} <Demo value={c.is_demo}/></b>],['WhatsApp',c=>c.phone],
        ['Origem',c=>c.origin==='importado'?'Importado':'Cadastro']
      ]}/>
    </Panel>
  </>;
}

export function ConfeitariaFinance({d,mode='real'}){
  const scoped=scopedConfeitaria(d,mode).orders,finance=confeitariaFinanceOf(scoped),orders=scoped.filter(o=>o.status!=='cancelada');
  return <>
    <Heading title="Faturamento">Sinais recebidos e saldos a receber das encomendas.</Heading>
    <div className="retail-stats">
      {[['Encomendas',finance.encomendas||0],['Total vendido',brl(finance.total)],['Recebido',brl(finance.recebido)],['A receber',brl(finance.aReceber)]].map(([label,value])=>
        <section className="retail-stat" key={label}><span className="retail-stat-text"><b>{value}</b><small>{label}</small></span></section>)}
    </div>
    <Panel title="Encomendas">
      <Table rows={orders} empty="Nenhuma encomenda nesta base ainda." columns={[
        ['Código',o=><b>{o.code} <Demo value={o.is_demo}/></b>],['Data',o=>date(o.day)],['Cliente',o=>o.customer],
        ['Situação',o=>statusLabel(o.status)],['Total',o=>brl(o.total)],['Recebido',o=>brl(o.paid)],['Saldo após o sinal',o=>brl(Math.max(0,o.total-o.deposit))],['A receber',o=>brl(Math.max(0,o.total-o.paid))]
      ]}/>
    </Panel>
  </>;
}

export function ConfeitariaCompany({d,mutate,act,canManage}){
  const config=d.confeitaria?.config;
  const [draft,setDraft]=useState(null);
  const [editingHours,setEditingHours]=useState(false),[hours,setHours]=useState(null);
  const [showHoursErrors,setShowHoursErrors]=useState(false),[hoursError,setHoursError]=useState(''),[savingHours,setSavingHours]=useState(false);
  const hoursRoot=useRef(null);
  const configKey=JSON.stringify(config);
  useEffect(()=>{setDraft(configKey==='null'?null:JSON.parse(configKey));},[configKey]);
  if(!config||!draft)return <Empty title="Cadastro não configurado"/>;
  const setContact=(key,value)=>setDraft(c=>({...c,contato:{...c.contato,[key]:value}}));
  const startEditingHours=()=>{
    // Ponto de partida é sempre o horário vigente do tenant, sem sobrescrever
    // edição anterior da gerente com os valores iniciais do cadastro.
    setHours(hoursForm(d.settings,{today:d.today}));
    setShowHoursErrors(false);setHoursError('');setEditingHours(true);
  };
  const saveHours=async e=>{
    e.preventDefault();
    const problems=validateHours(hours,{today:d.today});
    if(problems.count){
      setShowHoursErrors(true);
      requestAnimationFrame(()=>hoursRoot.current?.querySelector('[aria-invalid="true"]')?.focus());
      return;
    }
    setSavingHours(true);setHoursError('');
    try{
      await act(()=>api('/settings',hoursPayload(hours),'PATCH'),'Horário de funcionamento atualizado');
      setEditingHours(false);
    }catch(err){setHoursError(err.message);}
    finally{setSavingHours(false);}
  };
  return <>
    <Heading title="Empresa" action={canManage&&<Button onClick={()=>mutate('/confeitaria-settings',draft,'PATCH')}>Salvar</Button>}>
      Dados que a página pública e a Lara mostram para os clientes.
    </Heading>
    <Panel title="Contato e retirada">
      <div className="form-grid">
        <Field label="WhatsApp do negócio"><input disabled={!canManage} value={draft.contato.whatsapp} onChange={e=>setContact('whatsapp',e.target.value)}/></Field>
        <Field label="Instagram"><input disabled={!canManage} value={draft.contato.instagram} onChange={e=>setContact('instagram',e.target.value)}/></Field>
        <Field label="Endereço de retirada"><input disabled={!canManage} value={draft.contato.enderecoRetirada} onChange={e=>setContact('enderecoRetirada',e.target.value)}/></Field>
      </div>
      <p className="muted">Página pública: <a href={`${APP_BASE}/catalogo`} target="_blank" rel="noreferrer">{APP_BASE}/catalogo</a></p>
    </Panel>
    <Panel title="Horário de funcionamento" detail={canManage?'Abertura, fechamento, pausa de almoço e feriados. A página pública e a Lara usam estes horários. Feriado ou folga: cadastre a data em Editar horários e feriados; a Lara recusa encomenda nesse dia. Sem cadastro, vale o horário normal do dia da semana.':'Somente a gerente altera o horário. A página pública e a Lara usam estes horários.'} action={canManage&&!editingHours&&<Button small secondary onClick={startEditingHours}>Editar horários e feriados</Button>}>
      {editingHours&&hours?(
        <form onSubmit={saveHours} ref={hoursRoot} noValidate aria-label="Horário de funcionamento">
          <BusinessHoursFields value={hours} onChange={setHours} errors={showHoursErrors?validateHours(hours,{today:d.today}):null} today={d.today}/>
          <HoursProblems problems={showHoursErrors?validateHours(hours,{today:d.today}):null}/>
          {hoursError&&<p role="alert" className="error">{hoursError}</p>}
          <div className="form-actions">
            <Button type="submit" busy={savingHours}>Salvar horário de funcionamento</Button>
            <Button type="button" secondary disabled={savingHours} reason="Aguarde o salvamento terminar." onClick={()=>setEditingHours(false)}>Cancelar</Button>
          </div>
        </form>
      ):<HoursReadOnly settings={d.settings}/>}
    </Panel>
  </>;
}

// ------------------------------------------------------------ página pública
export function PublicCatalog(){
  const [data,setData]=useState(null),[error,setError]=useState('');
  const [slide,setSlide]=useState(0),[paused,setPaused]=useState(false),[progress,setProgress]=useState(0);
  const [filter,setFilter]=useState('tudo');
  const [sel,setSel]=useState({kitId:'',comDecoracao:false,massaId:'',recheio:'',adicionais:[],fulfillment:'retirada'});
  const started=useRef(null),elapsed=useRef(0),deniseRef=useRef(null);
  const [deniseVisible,setDeniseVisible]=useState(false);
  useEffect(()=>{api('/public/catalogo').then(catalog=>{
    setData(catalog);
    setSel(s=>({...s,kitId:catalog.kits[0]?.id||'',massaId:catalog.massas[0]?.id||'',recheio:catalog.recheiosInclusos[0]||''}));
    document.title=confeitariaFullName(catalog.name);
    if(!document.querySelector('link[data-conf-fonts]')){
      const pre=document.createElement('link');pre.rel='preconnect';pre.href='https://fonts.googleapis.com';document.head.append(pre);
      const pre2=document.createElement('link');pre2.rel='preconnect';pre2.href='https://fonts.gstatic.com';pre2.crossOrigin='anonymous';document.head.append(pre2);
      const fonts=document.createElement('link');fonts.rel='stylesheet';fonts.dataset.confFonts='true';
      fonts.href='https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800;900&family=Playfair+Display:ital,wght@0,600;0,700;0,800;1,600;1,700&display=swap';
      document.head.append(fonts);
    }
    if(catalog.brand?.logo?.src){
      let link=document.querySelector('link[rel="icon"]');
      if(!link){link=document.createElement('link');link.rel='icon';document.head.append(link);}
      link.href=catalog.brand.logo.src;
    }
  }).catch(e=>setError(e.message));},[]);
  const kits=data?.kits||[];
  // Carrossel: um único ciclo por slide, inclusive no primeiro acesso.
  useEffect(()=>{
    if(!kits.length||paused)return undefined;
    let frame;started.current=null;
    const tick=timestamp=>{
      if(started.current==null)started.current=timestamp-elapsed.current;
      const done=timestamp-started.current;
      setProgress(Math.min(1,done/5200));
      if(done>=5200){elapsed.current=0;setProgress(0);setSlide(s=>(s+1)%kits.length);return;}
      frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return ()=>{cancelAnimationFrame(frame);elapsed.current=progress*5200;};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[kits.length,paused,slide]);
  useEffect(()=>{
    const node=deniseRef.current;
    if(!node||deniseVisible)return undefined;
    if(typeof IntersectionObserver==='undefined'){setDeniseVisible(true);return undefined;}
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){setDeniseVisible(true);observer.disconnect();}
    },{threshold:.35});
    observer.observe(node);
    return ()=>observer.disconnect();
  },[data,deniseVisible]);
  const quote=useMemo(()=>data&&sel.kitId?quoteLocal(data,sel):null,[data,sel]);
  if(error)return <main className="conf-public"><p role="alert">{error}</p></main>;
  if(!data)return <main className="conf-public"><p>Carregando o catálogo…</p></main>;
  const kit=kits[slide%Math.max(1,kits.length)];
  const whatsapp=String(data.contato.whatsapp||'').replace(/\D/g,'');
  const orderLink=quote?`https://wa.me/${whatsapp}?text=${encodeURIComponent(`Olá! Quero encomendar o ${quote.lines[0].label} (${brl(quote.total)}). Pode me passar os detalhes?`)}`:`https://wa.me/${whatsapp}`;
  const toggleExtra=id=>setSel(s=>({...s,adicionais:s.adicionais.includes(id)?s.adicionais.filter(x=>x!==id):[...s.adicionais,id]}));
  const instagramHandle=String(data.contato.instagram||'').replace(/^@/,'');
  const whatsappLabel=whatsapp.length>=12
    ? `(${whatsapp.slice(2,4)}) ${whatsapp.slice(4,-4)}-${whatsapp.slice(-4)}`
    : whatsapp;
  const catalogItems=[
    ...kits.map(k=>({id:'kit-'+k.id,kind:'kits',name:kitDisplayName(k),description:k.description,price:k.price,photo:k.photo,note:'topo'})),
    ...kits.filter(k=>k.completePrice!=null).map(k=>({id:'completo-'+k.id,kind:'completos',name:kitDisplayName(k,true),description:k.completeDescription||k.description,price:k.completePrice,photo:k.photo})),
    ...data.decoracaoAvulsa.map(item=>({id:'decoracao-'+item.id,kind:'decoracao',name:item.name,description:item.description,price:item.price,photo:item.photo||''}))
  ];
  const visibleItems=filter==='tudo'?catalogItems:catalogItems.filter(item=>item.kind===filter);
  const topoExtra=data.adicionais.find(a=>a.id==='topo');
  const topoNote=topoExtra&&topoExtra.price!=null
    ? `Topo de bolo não incluído · incluir ${topoExtra.note?topoExtra.note+' ':''}${brl(topoExtra.price)}`
    : 'Topo de bolo não incluído';
  const viagemExtra=data.adicionais.find(a=>a.id==='embalagem-viagem');
  return <main className="conf-public">
    <header className="conf-header">
      {data.brand?.logo?.src&&<img className="conf-logo" src={data.brand.logo.src} alt={data.brand.logo.alt||''} width="52" height="52"/>}
      <div className="conf-header-text"><strong>{confeitariaShortName(data.name)}</strong><small>Confeitaria Personalizada</small></div>
      <nav className="conf-nav" aria-label="Navegação da página">
        <a href="#montar">Monte seu kit</a><a href="#catalogo">Catálogo</a><a href="#sabores">Sabores</a><a href="#como-encomendar">Como encomendar</a>
      </nav>
      <a className="conf-cta" href={orderLink} target="_blank" rel="noreferrer">Pedir agora</a>
    </header>

    <section className="conf-hero" id="inicio">
      <div className="conf-hero-copy">
        <p className="conf-badge">Encomendas todos os dias · conforme a agenda</p>
        <h1>Sua festa completa, <em>sem você sair de casa</em></h1>
        <p className="conf-hero-text">Kits de festa com bolo, doces e decoração Mini Festa na Mesa, montados do seu jeito. Escolha o tamanho, a massa e o recheio: o valor e o sinal atualizam na hora e a mensagem já chega prontinha no WhatsApp.</p>
        <div className="conf-hero-actions">
          <a className="conf-cta big conf-hero-primary" href="#montar">Montar meu kit</a>
          <a className="conf-button-secondary" href="#catalogo">Ver o catálogo</a>
        </div>
        <p className="conf-rules">Antecedência mínima de {data.regras.antecedenciaDias} dias · Retirada na {data.contato.enderecoRetirada}</p>
      </div>
      {kit&&<div className="conf-featured" id="destaques">
      <h2 className="conf-visually-hidden" id="conf-destaques-title">Kits em destaque</h2>
      <div className="conf-carousel"
      onMouseEnter={()=>setPaused(true)} onMouseLeave={()=>setPaused(false)}
      onTouchStart={()=>setPaused(true)} onTouchEnd={()=>setPaused(false)}>
      <div className="conf-slide" key={kit.id}>
        {kit.photo&&<img src={kit.photo} alt={kitDisplayName(kit)}/>}
        <div className="conf-slide-card"><h2>{kitDisplayName(kit)}</h2><p>{kit.description}</p><p className="conf-card-note">{topoNote}</p><strong>{brl(kit.price)}</strong></div>
      </div>
      <div className="conf-progress" aria-hidden="true"><span style={{width:`${progress*100}%`}}/></div>
      <div className="conf-dots">
        {kits.map((k,i)=><button key={k.id} type="button" aria-label={`Ver ${kitDisplayName(k)}`} aria-current={i===slide} className={i===slide?'active':''} onClick={()=>{elapsed.current=0;setProgress(0);setSlide(i);}}/>)}
      </div>
      <button type="button" className="conf-arrow prev" aria-label="Kit anterior" onClick={()=>{elapsed.current=0;setProgress(0);setSlide((slide-1+kits.length)%kits.length);}}>‹</button>
      <button type="button" className="conf-arrow next" aria-label="Próximo kit" onClick={()=>{elapsed.current=0;setProgress(0);setSlide((slide+1)%kits.length);}}>›</button>
      </div>
      </div>}
    </section>

    <section className="conf-strip" aria-label="Condições da encomenda">
      <div><strong>{data.regras.antecedenciaDias} dias</strong><span>de antecedência</span></div>
      <div><strong>Sinal de {data.regras.sinalPercent}%</strong><span>para reservar a data</span></div>
      <div><strong>Entrega ou retirada</strong><span>Uber Entregas ou {data.contato.enderecoRetirada}</span></div>
      <div><strong>Todos os dias</strong><span>{data.hoursText}</span></div>
    </section>

    <section className="conf-builder" id="montar" aria-labelledby="conf-montar-title">
      <p className="conf-eyebrow">Do seu jeito</p><h2 className="conf-section-title" id="conf-montar-title">Monte seu kit</h2><p className="conf-section-intro">Tipo de kit, tamanho da festa, massa, recheio e adicionais. O total e o sinal de {data.regras.sinalPercent}% atualizam na hora.</p>
      <div className="conf-builder-grid">
      {quote?.kit?.photo&&<div className="conf-builder-photo"><img src={quote.kit.photo} alt={kitDisplayName(quote.kit,sel.comDecoracao)}/><span>{kitDisplayName(quote.kit,sel.comDecoracao)}</span></div>}
      <div className="conf-builder-controls">
      <fieldset className="conf-group"><legend>Tipo de kit</legend>
        <button type="button" aria-pressed={!sel.comDecoracao} className={!sel.comDecoracao?'active':''} onClick={()=>setSel(s=>({...s,comDecoracao:false}))}>Kit Festa · bolo e doces</button>
        <button type="button" aria-pressed={sel.comDecoracao} className={sel.comDecoracao?'active':''} onClick={()=>setSel(s=>({...s,comDecoracao:true,adicionais:s.adicionais.filter(x=>x!=='topo')}))}>Kit Completo · com decoração</button>
      </fieldset>
      {!sel.comDecoracao&&<p className="conf-builder-note">No Kit Festa, o {topoNote.charAt(0).toLocaleLowerCase('pt-BR')+topoNote.slice(1)}. No Kit Completo ele já vem incluso.</p>}
      <fieldset className="conf-group"><legend>Para quantas pessoas</legend>
        {kits.map(k=><button key={k.id} type="button" aria-pressed={sel.kitId===k.id} className={sel.kitId===k.id?'active':''} onClick={()=>setSel(s=>({...s,kitId:k.id}))}>{k.people} pessoas</button>)}
      </fieldset>
      <fieldset className="conf-group"><legend>Massa</legend>
        {data.massas.map(m=><button key={m.id} type="button" aria-pressed={sel.massaId===m.id} className={sel.massaId===m.id?'active':''} onClick={()=>setSel(s=>({...s,massaId:m.id}))}>Massa {m.name.toLocaleLowerCase('pt-BR')}{m.extra>0?` (+${brl(m.extra)})`:''}</button>)}
      </fieldset>
      <label className="conf-field"><span className="conf-group-label">Recheio</span>
        <select value={sel.recheio} onChange={e=>setSel(s=>({...s,recheio:e.target.value}))}>
          {data.recheiosInclusos.map(r=><option key={r} value={r}>{r} (incluso)</option>)}
          {data.recheiosEspeciais.map(r=><option key={r} value={r}>{r} (+{brl(data.recheioEspecialPorKg)}/kg)</option>)}
        </select>
      </label>
      <fieldset className="conf-group"><legend>Adicionais</legend>
        {data.adicionais.filter(a=>a.price!=null).map(a=>sel.comDecoracao&&a.id==='topo'
          ? <button key={a.id} type="button" disabled aria-pressed="true" className="active conf-included">{a.name} · incluso no Kit Completo</button>
          : <button key={a.id} type="button" aria-pressed={sel.adicionais.includes(a.id)} className={sel.adicionais.includes(a.id)?'active':''} onClick={()=>toggleExtra(a.id)}>{a.name} · {a.note?`${a.note} `:''}{brl(a.price)}</button>)}
      </fieldset>
      {viagemExtra&&viagemExtra.price!=null&&<p className="conf-builder-note">{viagemExtra.name}: {brl(viagemExtra.price)}, adicional opcional para levar o bolo fechado. Não confundir com a embalagem da entrega pelo Uber Entregas ({brl(data.regras.embalagemEntrega)}); no mesmo pedido a embalagem é cobrada uma vez só.</p>}
      <fieldset className="conf-group"><legend>Entrega ou retirada</legend>
        <button type="button" aria-pressed={sel.fulfillment==='retirada'} className={sel.fulfillment==='retirada'?'active':''} onClick={()=>setSel(s=>({...s,fulfillment:'retirada'}))}>Retirada</button>
        <button type="button" aria-pressed={sel.fulfillment==='entrega'} className={sel.fulfillment==='entrega'?'active':''} onClick={()=>setSel(s=>({...s,fulfillment:'entrega'}))}>Entrega Uber Entregas</button>
      </fieldset>
      {quote&&<div className="conf-total">
        {quote.lines.map(line=><p key={line.label}><span>{line.label}</span><b>{brl(line.amount)}</b></p>)}
        <p className="conf-total-main"><span>Total</span><b>{brl(quote.total)}</b></p>
        <p><span>Sinal de {data.regras.sinalPercent}% para reservar</span><b>{brl(quote.deposit)}</b></p>
        <p className="conf-note">Saldo de {brl(quote.balance)} pode ser pago até a data, sempre antes da retirada ou da entrega.{sel.fulfillment==='entrega'?' Você chama e paga o Uber Entregas no aplicativo.':''}</p>
        <a className="conf-cta big" href={orderLink} target="_blank" rel="noreferrer">Pedir pelo WhatsApp</a>
      </div>}
      </div>
      </div>
    </section>

    <section className="conf-catalog" id="catalogo" aria-labelledby="conf-catalogo-title">
      <p className="conf-eyebrow">Catálogo</p><h2 className="conf-section-title" id="conf-catalogo-title">Kits, decoração e preços fechados</h2>
      <p className="conf-section-intro">Kits Festa, kits completos com decoração Mini Festa na Mesa e decoração avulsa, com os valores do cadastro.</p>
      <div className="conf-group" role="group" aria-label="Filtrar catálogo">
        {[['tudo','Tudo'],['kits','Kits Festa'],['completos','Com decoração'],['decoracao','Decoração avulsa']].map(([id,label])=>
          <button key={id} type="button" aria-pressed={filter===id} className={filter===id?'active':''} onClick={()=>setFilter(id)}>{label}</button>)}
      </div>
      <div className="conf-grid">
        {visibleItems.map(item=><article key={item.id} className="conf-card">
          {item.photo?<img src={item.photo} alt={item.name}/>:<div className="conf-card-art" aria-hidden="true"><span>{item.kind==='decoracao'?'Mini Festa na Mesa':'Denise Fonseca'}</span></div>}
          <h3>{item.name}</h3><p>{item.description}</p>{item.note==='topo'&&<p className="conf-card-note">{topoNote}</p>}<strong>{item.price!=null?brl(item.price):'Consultar'}</strong>
          <a href={`https://wa.me/${whatsapp}?text=${encodeURIComponent(`Olá! Quero encomendar ${item.name}${item.price!=null?` (${brl(item.price)})`:''}. Pode me passar os detalhes?`)}`} target="_blank" rel="noreferrer">Pedir pelo WhatsApp</a>
        </article>)}
      </div>
    </section>

    <section className="conf-options" id="sabores" aria-labelledby="conf-opcoes-title">
      <p className="conf-eyebrow">Sabores</p><h2 className="conf-section-title" id="conf-opcoes-title">Massas, recheios e adicionais</h2>
      <div className="conf-options-grid">
        <article className="conf-option-card">
          <h3>Massas</h3>
          <ul>
            {data.massas.map(m=><li key={m.id}><span>Massa {m.name.toLocaleLowerCase('pt-BR')}</span><b>{m.extra>0?`+${brl(m.extra)} nos kits`:'inclusa'}</b></li>)}
          </ul>
        </article>
        <article className="conf-option-card">
          <h3>Recheios</h3>
          <p><b>Inclusos nos kits:</b> {data.recheiosInclusos.join(' e ').toLocaleLowerCase('pt-BR')}.</p>
          <p><b>Especiais</b> (+{brl(data.recheioEspecialPorKg)} por kg de bolo): {data.recheiosEspeciais.join(', ').toLocaleLowerCase('pt-BR')}.</p>
        </article>
        <article className="conf-option-card">
          <h3>Adicionais</h3>
          <ul>
            {data.adicionais.map(a=><li key={a.id}><span>{a.name}</span><b>{a.price!=null?`${a.note?a.note+' ':''}${brl(a.price)}`:'sob consulta'}</b></li>)}
          </ul>
          <p className="conf-option-note">Nos kits sem decoração, o {topoNote.charAt(0).toLocaleLowerCase('pt-BR')+topoNote.slice(1)}; no Kit Completo ele já vem incluso.</p>
          {viagemExtra&&viagemExtra.price!=null&&<p className="conf-option-note">{viagemExtra.name} ({brl(viagemExtra.price)}) é o adicional opcional para levar o bolo fechado, diferente da embalagem da entrega pelo Uber Entregas. No mesmo pedido, a embalagem é cobrada uma vez só.</p>}
          <p className="conf-option-note">Itens sob consulta dependem de disponibilidade e valor confirmados no atendimento.</p>
        </article>
      </div>
    </section>

    <section className="conf-how" id="como-encomendar" aria-labelledby="conf-como-title">
      <p className="conf-eyebrow">Passo a passo</p><h2 className="conf-section-title" id="conf-como-title">Como encomendar</h2>
      <ol className="conf-steps">
        <li><b>Escolha o kit</b><span>Monte o kit nesta página ou chame no WhatsApp com o tamanho da festa.</span></li>
        <li><b>Reserve a data</b><span>Antecedência mínima de {data.regras.antecedenciaDias} dias, conforme a agenda. São até {data.regras.capacidadeDia} encomendas por dia.</span></li>
        <li><b>Pague o sinal</b><span>Sinal de {data.regras.sinalPercent}% para confirmar e reservar a data. O saldo pode ser pago até a data, sempre antes da retirada ou da entrega.</span></li>
        <li><b>Retire ou receba</b><span>Retirada na {data.contato.enderecoRetirada} ou entrega pelo Uber Entregas, chamado e pago por você, com {brl(data.regras.embalagemEntrega)} de embalagem.</span></li>
      </ol>
      <ul className="conf-how-rules">
        <li>Pagamento: Pix, dinheiro, débito ou crédito à vista por link (+{data.regras.cartaoLinkPercent}%).</li>
        <li>Remarcação com pelo menos {data.regras.remarcarDias} dias de antecedência da data agendada.</li>
        <li>Atendimento: {data.hoursText}.</li>
      </ul>
    </section>

    <section className="conf-faq" id="faq" aria-labelledby="conf-faq-title">
      <p className="conf-eyebrow">Perguntas frequentes</p><h2 className="conf-section-title" id="conf-faq-title">Antes de encomendar</h2>
      <div className="conf-faq-list">
        <details>
          <summary>Com quanta antecedência preciso encomendar?</summary>
          <p>Pelo menos {data.regras.antecedenciaDias} dias, conforme a disponibilidade da agenda. Aceitamos até {data.regras.capacidadeDia} encomendas por dia; quando a data lota, oferecemos outras datas.</p>
        </details>
        <details>
          <summary>Como funciona o sinal e o restante?</summary>
          <p>O sinal de {data.regras.sinalPercent}% confirma e reserva a data. O saldo restante pode ser pago até a data da festa, mas precisa estar pago antes da retirada ou da entrega.</p>
        </details>
        <details>
          <summary>Quais são as formas de pagamento?</summary>
          <p>Pix, dinheiro, cartão de débito e cartão de crédito à vista por link de pagamento, com acréscimo de {data.regras.cartaoLinkPercent}% sobre o valor pago no crédito.</p>
        </details>
        <details>
          <summary>Vocês entregam?</summary>
          <p>A entrega é pelo Uber Entregas: você chama e paga o transporte direto no aplicativo, conforme o endereço, e a embalagem para essa entrega custa {brl(data.regras.embalagemEntrega)}. É diferente da embalagem fechada para viagem{viagemExtra&&viagemExtra.price!=null?` (${brl(viagemExtra.price)})`:''}, adicional opcional para levar o bolo fechado na retirada; no mesmo pedido a embalagem é cobrada uma vez só. Também dá para retirar na {data.contato.enderecoRetirada}.</p>
        </details>
        <details>
          <summary>Quais recheios estão inclusos?</summary>
          <p>Os recheios inclusos nos kits são {data.recheiosInclusos.join(' e ').toLocaleLowerCase('pt-BR')}. Recheio especial custa +{brl(data.recheioEspecialPorKg)} por kg de bolo: {data.recheiosEspeciais.join(', ').toLocaleLowerCase('pt-BR')}.</p>
        </details>
        <details>
          <summary>O topo de bolo vem nos kits?</summary>
          <p>Nos kits sem decoração (Kit Festa 10, 20, 30 e 40 pessoas), o {topoNote.charAt(0).toLocaleLowerCase('pt-BR')+topoNote.slice(1)}. No Kit Completo, com decoração Mini Festa na Mesa, o topo personalizado já vem incluso.</p>
        </details>
        <details>
          <summary>Posso remarcar ou cancelar?</summary>
          <p>A remarcação pede pelo menos {data.regras.remarcarDias} dias de antecedência da data agendada. {data.regras.cancelamentoVoluntario?'Para cancelamento, fale com a Denise pelo WhatsApp.':'O cancelamento voluntário não está previsto na política comercial, respeitados os direitos de cancelamento e reembolso da legislação aplicável.'}</p>
        </details>
        <details>
          <summary>Qual é o horário de atendimento?</summary>
          <p>{data.hoursText}. Retirada na {data.contato.enderecoRetirada}.</p>
        </details>
      </div>
    </section>

    <section className="conf-banner">
      <div><h2>Bora garantir a data da festa?</h2><p>Antecedência mínima de {data.regras.antecedenciaDias} dias e até {data.regras.capacidadeDia} encomendas por dia. Chame no WhatsApp e reserve com o sinal de {data.regras.sinalPercent}%.</p></div>
      <a className="conf-cta big" href={orderLink} target="_blank" rel="noreferrer">Pedir pelo WhatsApp</a>
    </section>

    {data.fotoDenise&&<figure ref={deniseRef} className={`conf-denise${deniseVisible?' is-visible':''}`}>
      <span className="conf-denise-photo"><img src={data.fotoDenise} alt="Denise" width="220" height="336" loading="lazy"/></span>
      <figcaption>Denise</figcaption>
    </figure>}

    <footer className="conf-footer">
      <div className="conf-footer-grid">
        <div className="conf-footer-brand">
          {data.brand?.logo?.src&&<img className="conf-logo" src={data.brand.logo.src} alt={data.brand.logo.alt||''} width="52" height="52"/>}
          <div><strong>{confeitariaShortName(data.name)}</strong><small>Confeitaria Personalizada</small></div>
        </div>
        <nav className="conf-footer-nav" aria-label="Navegação da página">
          <h3>Navegação</h3>
          <a href="#destaques">Kits em destaque</a>
          <a href="#montar">Monte seu kit</a>
          <a href="#catalogo">Catálogo</a>
          <a href="#sabores">Sabores</a>
          <a href="#como-encomendar">Como encomendar</a>
          <a href="#faq">Antes de encomendar</a>
        </nav>
        <div className="conf-footer-info">
          <h3>Atendimento e retirada</h3>
          <p>{data.hoursText}</p>
          <p>Retirada: {data.contato.enderecoRetirada}</p>
        </div>
        <div className="conf-footer-info">
          <h3>Contato</h3>
          <p><a href={orderLink} target="_blank" rel="noreferrer">WhatsApp {whatsappLabel}</a></p>
          {instagramHandle&&<p><a href={`https://www.instagram.com/${instagramHandle}/`} target="_blank" rel="noreferrer">Instagram @{instagramHandle}</a></p>}
        </div>
      </div>
      <small className="conf-footer-tech">Tecnologia KodeX</small>
    </footer>
    <a className="conf-float" href={orderLink} target="_blank" rel="noreferrer" aria-label="Pedir pelo WhatsApp">WhatsApp</a>
  </main>;
}
