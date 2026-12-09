import React,{useCallback,useEffect,useState} from 'react';
import {Building2,Wallet,LogOut,Menu,X,RefreshCw,Plus,ArrowUpRight} from 'lucide-react';
import Auth from './Auth';
import {Button,Badge,Panel,Table,Modal,Form,Option,Toast,LoadingScreen,Empty} from './components';
import {api,brl,date} from './api';

const MODULE_LABELS={inbox:'Atendimento',agenda:'Agenda',workshop:'Orçamentos e serviços',stock:'Estoque',maintenance:'Trocas de óleo',campaigns:'Campanhas',insights:'Oportunidades',ai:'Inteligência artificial',whatsapp:'WhatsApp',export:'Exportação'};
const KIND_LABELS={setup:'Adesão',monthly:'Mensalidade',extra:'Extra'};
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});

function ModulePicker({all,value,onChange}){
  return <fieldset className="module-picker"><legend>Módulos contratados</legend>{all.map(module=><label key={module}><input type="checkbox" checked={value.includes(module)} onChange={e=>onChange(e.target.checked?[...value,module]:value.filter(x=>x!==module))}/> {MODULE_LABELS[module]||module}</label>)}</fieldset>;
}

function WorkshopForm({data,workshop,onSubmit}){
  const [modules,setModules]=useState(workshop?.modules||data.modules);
  const fields=[
    {key:'name',label:'Nome da empresa'},
    ...(workshop?[]:[{key:'slug',label:'Endereço (letras minúsculas e hífens)',placeholder:'minha-oficina',hint:'Fica em /w/endereço. Não pode ser alterado depois.'}]),
    {key:'segment',label:'Segmento',options:data.segments.map(s=>Option(s.id,s.label))},
    {key:'plan_name',label:'Plano',required:false,placeholder:'Ex.: Essencial'},
    {key:'monthly',label:'Mensalidade (R$)',type:'money'},
    {key:'setup_fee',label:'Adesão (R$)',type:'money'},
    {key:'trial_ends_on',label:'Teste gratuito até',type:'date',required:false,hint:'Depois desta data o acesso é bloqueado até haver um plano ativo. Deixe vazio para não limitar.'},
    {key:'joined_on',label:'Início',type:'date',max:today()}
  ];
  return <Form initial={workshop||{segment:'oficina',monthly:0,setup_fee:0,joined_on:today()}} fields={fields} label={workshop?'Salvar alterações':'Criar empresa'} onSubmit={v=>onSubmit({...v,trial_ends_on:v.trial_ends_on||null,modules})}><ModulePicker all={data.modules} value={modules} onChange={setModules}/></Form>;
}

export default function Master(){
  const [session,setSession]=useState(null),[data,setData]=useState(null),[fatal,setFatal]=useState(''),[modal,setModal]=useState(null),[toast,setToast]=useState(''),[tab,setTab]=useState('workshops'),[mobile,setMobile]=useState(false),[refreshing,setRefreshing]=useState(false);
  const load=useCallback(async()=>{try{const s=await api('/session');setSession(s);setData(s.user?await api('/state'):null);setFatal('');}catch(e){setFatal(e.message);}},[]);
  useEffect(()=>{load();const timer=setInterval(load,15000);return()=>clearInterval(timer);},[load]);
  useEffect(()=>{if(toast){const t=setTimeout(()=>setToast(''),6000);return()=>clearTimeout(t);}},[toast]);
  const act=async(fn,message='Salvo com sucesso',close=true)=>{try{const result=await fn();await load();if(close)setModal(null);if(message)setToast(message);return result;}catch(e){setToast({message:e.message,tone:'error'});throw e;}};
  if(!session)return <LoadingScreen error={fatal} retry={load}/>;
  if(!session.user)return <Auth session={session} onLogin={load}/>;
  if(!data)return <LoadingScreen error={fatal} retry={load}/>;
  const segmentLabel=id=>data.segments.find(s=>s.id===id)?.label||id,t=data.totals;
  const logout=()=>act(()=>api('/logout',{}),'Sessão encerrada').catch(()=>{});
  const navigate=next=>{setTab(next);setMobile(false);};
  const nav=[['workshops','Empresas',Building2],['charges','Cobranças',Wallet]];

  function openWorkshop(workshop){setModal({title:workshop?'Editar '+workshop.name:'Nova empresa',body:<WorkshopForm data={data} workshop={workshop} onSubmit={v=>act(()=>workshop?api('/workshops/'+workshop.id,v,'PATCH'):api('/workshops',v),workshop?'Empresa atualizada':'Empresa criada')}/>});}
  function showActivation(workshop){act(()=>api('/workshops/'+workshop.id+'/activation'),'',false).then(a=>setModal({title:'Código de ativação · '+workshop.name,body:<><p>Entregue ao responsável pela empresa. O link abre a tela de primeiro acesso; o código vale só para criar o administrador.</p><p><b>Link:</b> <a href={a.url} target="_blank" rel="noreferrer">{location.origin+a.url}</a></p><p><b>Código:</b> <code className="mono">{a.token}</code></p></>})).catch(()=>{});}
  function openCharge(workshopId=''){setModal({title:'Lançar cobrança',body:<Form initial={{workshop_id:workshopId,kind:'monthly',due_on:today(),period:today().slice(0,7)}} fields={[{key:'workshop_id',label:'Empresa',options:data.workshops.map(w=>Option(w.id,w.name))},{key:'kind',label:'Tipo',options:Object.entries(KIND_LABELS).map(([v,l])=>Option(v,l))},{key:'description',label:'Descrição'},{key:'amount',label:'Valor (R$)',type:'money',min:0.01},{key:'due_on',label:'Vencimento',type:'date'},{key:'period',label:'Mês da mensalidade',type:'month',required:false}]} label="Lançar" onSubmit={({workshop_id,period,...v})=>act(()=>api('/workshops/'+workshop_id+'/charges',{...v,...(v.kind==='monthly'?{period}:{})}),'Cobrança lançada')}/>});}
  function confirmReceipt(charge){setModal({title:'Confirmar recebimento',body:<><p>Registre somente após confirmar que o valor de <b>{brl(charge.amount)}</b> de {charge.workshop} foi recebido. Esta ação não cobra ninguém.</p><div className="form-actions"><Button onClick={()=>act(()=>api('/charges/'+charge.id+'/receive',{confirmation:'RECEBIDO'}),'Recebimento registrado').catch(()=>{})}>Confirmar recebimento</Button></div></>});}
  function billingLink(charge){act(()=>api('/charges/'+charge.id+'/billing-link',{}),'',false).then(r=>setModal({title:'Link de cobrança',body:<p>{r.url?<a href={r.url} target="_blank" rel="noreferrer">{r.url}</a>:'Referência: '+r.reference}</p>})).catch(()=>{});}

  return <div className="app operations-app master-app"><a className="skip-link" href="#workspace">Ir para o conteúdo</a>
    <aside id="main-navigation" aria-label="Navegação do painel mestre" className={'sidebar '+(mobile?'open':'')}><div className="sidebar-brand"><div className="brand"><img className="brand-wordmark" src="/logo-kodex.png" alt="KodeX Software House" width="150" height="136"/></div><button className="icon-button mobile-close" onClick={()=>setMobile(false)} aria-label="Fechar menu"><X size={20}/></button></div><div className="workspace-label"><span className="status-dot online"/><span>Painel mestre</span></div>
      <nav aria-label="Áreas do painel mestre">{nav.map(([id,label,Icon])=><button key={id} onClick={()=>navigate(id)} className={id===tab?'active':''} aria-current={id===tab?'page':undefined}><Icon size={18}/><span>{label}</span></button>)}</nav>
      <div className="sidebar-bottom"><a className="master-entry" href="/">Abrir o sistema <ArrowUpRight size={15}/></a><button className="logout-row" onClick={logout}><LogOut size={17}/><span>Sair da conta</span></button></div></aside>{mobile&&<button aria-label="Fechar navegação" className="scrim" onClick={()=>setMobile(false)}/>}
    <main id="workspace" tabIndex={-1}><header className="topbar"><div className="breadcrumb"><button className="mobile-toggle icon-button" onClick={()=>setMobile(!mobile)} aria-label="Abrir menu" aria-expanded={mobile} aria-controls="main-navigation"><Menu size={22}/></button><span className="system-title">MotoBot</span><b>Painel mestre</b></div><div className="top-tools"><button className="icon-button" disabled={refreshing} aria-label="Atualizar dados" onClick={async()=>{setRefreshing(true);try{await load();}finally{setRefreshing(false);}}}><RefreshCw size={17}/></button><div className="top-user"><span className="avatar round" aria-hidden="true">{session.user.name.slice(0,2).toUpperCase()}</span><div><b>{session.user.name}</b><small>Administrador KodeX</small></div></div></div></header>
      <div className="page">{fatal&&<div role="alert" className="error">{fatal}</div>}
        <div className="page-heading"><div><h1>{tab==='workshops'?'Empresas':'Cobranças'}</h1><p>{tab==='workshops'?'Empresas atendidas, segmento, plano e situação de acesso.':'Cobranças das empresas e registro de recebimentos.'}</p></div><div className="heading-actions">{tab==='workshops'?<Button onClick={()=>openWorkshop()}><Plus size={17}/> Nova empresa</Button>:<Button onClick={()=>openCharge()} disabled={!data.workshops.length}><Plus size={17}/> Lançar cobrança</Button>}</div></div>
        <section className="business-numbers" aria-label="Resumo da plataforma"><div className="primary-number"><span>Mensalidade contratada</span><strong>{brl(t.monthlyContracted)}</strong><small>Empresas com acesso ativo</small></div><div><span>Recebido</span><strong>{brl(t.platformReceived)}</strong><small>Cobranças confirmadas</small></div><div><span>A receber</span><strong>{brl(t.platformOutstanding)}</strong><small>Cobranças em aberto</small></div><div><span>Conversas atendidas</span><strong>{t.conversations}</strong><small>Reais, desde a adesão</small></div></section>
        {tab==='workshops'&&<Panel title="Empresas" detail={`${data.workshops.length} ${data.workshops.length===1?'empresa':'empresas'} · cobrança por ${data.billing.provider}${data.billing.configured?'':' (não configurado)'}`}><Table rows={data.workshops} empty="Nenhuma empresa cadastrada" columns={[["Empresa",w=><><b>{w.name}</b><small>{w.id==='legacy'?'Principal':w.slug}</small></>],["Segmento",w=>segmentLabel(w.segment)],["Plano",w=><>{w.plan_name||'Sem plano nomeado'}<small>{brl(w.monthly)}/mês · {w.modules.length} módulos</small></>],["Acesso",w=><><Badge value={w.access?'failed':'active'}>{w.access?'Bloqueado':'Ativo'}</Badge><small>{w.trial_ends_on?'Teste até '+date(w.trial_ends_on):'Sem prazo de teste'}</small>{w.access&&<small>{w.access}</small>}</>],["Uso",w=><>{w.conversations} conversas<small>{w.services} serviços · {w.leads} clientes</small></>],["Ações",w=><div className="row-actions"><a className="button secondary small" href={w.url} target="_blank" rel="noreferrer">Abrir</a><Button small secondary onClick={()=>openWorkshop(w)}>Editar</Button><Button small secondary onClick={()=>act(()=>api('/workshops/'+w.id,{status:w.status==='active'?'suspended':'active'}, 'PATCH'),w.status==='active'?'Empresa suspensa':'Empresa ativada').catch(()=>{})}>{w.status==='active'?'Suspender':'Ativar'}</Button>{w.id!=='legacy'&&<Button small secondary onClick={()=>showActivation(w)}>Código de ativação</Button>}</div>]]}/></Panel>}
        {tab==='charges'&&<Panel title="Cobranças" detail={data.billing.configured?`Provedor: ${data.billing.provider}`:'Provedor de cobrança não configurado: registre os recebimentos manualmente.'}>{data.charges.length?<Table rows={data.charges} columns={[["Empresa",c=><b>{c.workshop}</b>],["Descrição",c=><>{c.description}<small>{KIND_LABELS[c.kind]}{c.period?' · '+c.period:''}</small></>],["Valor",c=>brl(c.amount)],["Vencimento",c=>date(c.due_on)],["Situação",c=><><Badge value={c.received_at?'completed':'pending'}>{c.received_at?'Recebida':'Em aberto'}</Badge>{c.payment_url&&<small><a href={c.payment_url} target="_blank" rel="noreferrer">Link de pagamento</a></small>}</>],["Ações",c=>!c.received_at&&<div className="row-actions"><Button small secondary onClick={()=>confirmReceipt(c)}>Marcar recebido</Button>{data.billing.configured&&<Button small secondary onClick={()=>billingLink(c)}>Gerar link</Button>}</div>]]}/>:<Empty title="Nenhuma cobrança lançada">Lance a adesão ou a mensalidade de uma empresa para acompanhar os recebimentos.</Empty>}</Panel>}
      </div></main>
    {modal&&<Modal title={modal.title} close={()=>setModal(null)}>{modal.body}</Modal>}{toast&&<Toast value={toast} close={()=>setToast('')}/>}</div>;
}