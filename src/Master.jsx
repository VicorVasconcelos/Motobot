import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Building2,Wallet,ListChecks,LogOut,Menu,X,RefreshCw,Plus,ArrowUpRight} from 'lucide-react';
import Auth from './Auth';
import ThemeToggle from './ThemeToggle';
import {Button,Badge,Panel,Table,Modal,Form,Option,Toast,LoadingScreen,Empty,ConfirmAction} from './components';
import {api,brl,date} from './api';
import {MASTER_HOME,masterPath,parseMasterPath,seg} from './masterRoutes';
import {safeUrl} from './safeUrl';
import {KIND_LABELS,LIFECYCLE,MODULE_LABELS,PlanForm,WorkshopForm,today} from './MasterForms';
import {CompanyPage,KeysPage,Link} from './MasterCompany';
import {MasterDemo} from './MasterDemo';

const NAV=[['workshops','Empresas',Building2,masterPath.workshops()],['plans','Planos',ListChecks,masterPath.plans()],['charges','Cobranças',Wallet,masterPath.charges()]];
const HEADINGS={
  workshops:['Empresas','Empresas atendidas, segmento, plano e situação de acesso.'],
  plans:['Planos','Catálogo de planos: valor, módulos, teste e limites. Cada empresa tem um plano daqui.'],
  charges:['Cobranças','Cobranças das empresas e registro de recebimentos.'],
  company:['Empresa','Plano, usuários, configuração, aprendizado, bots, chaves de integração, integrações e atividade da empresa.'],
  keys:['Chaves de integração','Gerar, rotacionar e revogar as chaves de integração de um bot. Não é a chave do provedor de IA.'],
  notfound:['Página não encontrada','Esta seção do painel mestre não existe.']
};

// Fixed messages for the ?google_erro=<code> the server sends back; anything else (old links, tampered URLs) becomes the generic one.
const GOOGLE_ERRORS={
  cancelado:'A autorização do Google foi cancelada.',
  estado_invalido:'Autorização expirada ou inválida. Tente conectar novamente.',
  sem_codigo:'O Google não devolveu o código de autorização. Tente conectar novamente.',
  revogado:'O acesso à conta Google foi revogado. Conecte novamente.',
  recusado:'O Google recusou a autorização.',
  sem_acesso_continuo:'O Google não devolveu permissão de acesso contínuo. Remova o acesso do MotoBot na conta Google e conecte de novo.',
  conta_nao_identificada:'Não foi possível identificar a conta Google conectada. Tente conectar novamente.',
  falha:'Não foi possível concluir a conexão com o Google. Tente novamente.'
};
const googleErrorMessage=code=>Object.hasOwn(GOOGLE_ERRORS,code)?GOOGLE_ERRORS[code]:GOOGLE_ERRORS.falha;

export default function Master(){
  const [session,setSession]=useState(null),[data,setData]=useState(null),[fatal,setFatal]=useState(''),[modal,setModalState]=useState(null),[toast,setToast]=useState(''),[mobile,setMobile]=useState(false),[refreshing,setRefreshing]=useState(false),[where,setWhere]=useState(()=>location.pathname),[version,setVersion]=useState(0);
  const route=parseMasterPath(where),modalSeq=useRef(0),loadSeq=useRef(0),shownWhere=useRef(where),signedIn=Boolean(session?.user);
  // Every modal gets a new id: a modal that replaces another one (confirmation → one-time key) is a new dialog.
  const setModal=useCallback(next=>setModalState(next?{...next,id:++modalSeq.current}:null),[]);
  // Same URL: no new history entry. A new URL: pushState (or replaceState), then the route state follows.
  const go=useCallback((to,{replace=false}={})=>{
    const next=new URL(to,location.origin);
    if(next.pathname!==location.pathname||next.search!==location.search)history[replace?'replaceState':'pushState'](null,'',next.pathname+next.search+next.hash);
    setWhere(next.pathname);setMobile(false);window.scrollTo?.(0,0);
  },[]);
  useEffect(()=>{const sync=()=>setWhere(location.pathname);window.addEventListener('popstate',sync);return()=>window.removeEventListener('popstate',sync);},[]);
  useEffect(()=>{if(/^\/master\/?$/.test(where))go(MASTER_HOME,{replace:true});},[where,go]);
  // Return from Google (any route): ?google=conectado or ?google_erro=<code> becomes a fixed message and leaves the URL.
  useEffect(()=>{
    const params=new URLSearchParams(location.search),failure=params.get('google_erro'),connected=params.get('google')==='conectado';
    if(!failure&&!connected)return;
    setToast(failure?{message:googleErrorMessage(failure),tone:'error'}:'Conta Google conectada. Escolha o calendário e a direção.');
    params.delete('google_erro');params.delete('google');
    const rest=params.toString();
    history.replaceState(null,'',location.pathname+(rest?'?'+rest:'')+location.hash);
    const here=parseMasterPath(location.pathname);
    if(!failure&&here.name==='company'&&here.tab==='summary')go(masterPath.integrations(here.id),{replace:true});
  },[go]);
  // Latest answer wins: a slow poll that started before an action can never overwrite newer data.
  const load=useCallback(async()=>{
    const mine=++loadSeq.current;
    try{
      const s=await api('/session');
      if(mine!==loadSeq.current)return;
      setSession(s);
      const state=s.user?await api('/state'):null;
      if(mine!==loadSeq.current)return;
      setData(state);setFatal('');setVersion(v=>v+1);
    }catch(e){if(mine===loadSeq.current)setFatal(e.message);}
  },[]);
  useEffect(()=>{
    load();
    const tick=()=>{if(!document.hidden)load();};
    const timer=setInterval(tick,15000);
    document.addEventListener('visibilitychange',tick);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',tick);};
  },[load]);
  useEffect(()=>{if(toast){const t=setTimeout(()=>setToast(''),6000);return()=>clearTimeout(t);}},[toast]);
  // A one-time key or activation code never follows the user to another page or into another session.
  useEffect(()=>{if(!signedIn)setModal(null);},[signedIn,setModal]);
  const [heading,subtitle]=HEADINGS[route.name]||HEADINGS.notfound,companyName=route.name==='company'||route.name==='keys'?data?.workshops.find(w=>w.id===route.id)?.name:undefined,title=companyName||heading;
  useEffect(()=>{document.title=`${title} · Painel mestre`;},[title]);
  useEffect(()=>{
    if(shownWhere.current===where)return;
    shownWhere.current=where;
    setModal(null);
    document.getElementById('page-title')?.focus({preventScroll:true});
  },[where,setModal]);
  const act=async(fn,message='Salvo com sucesso',close=true)=>{try{const result=await fn();await load();if(close)setModal(null);if(message)setToast(message);return result;}catch(e){setToast({message:e.message,tone:'error'});throw e;}};
  if(!session)return <LoadingScreen error={fatal} retry={load}/>;
  if(!session.user)return <Auth session={session} onLogin={load}/>;
  if(!data)return <LoadingScreen error={fatal} retry={load}/>;
  const segmentLabel=id=>data.segments.find(s=>s.id===id)?.label||id,t=data.totals;
  const logout=()=>act(()=>api('/logout',{}),'Sessão encerrada').catch(()=>{});

  // Modal bodies given as a function are rendered with the current data, not the data of the moment they opened.
  function openWorkshop(){setModal({title:'Nova empresa',body:current=><WorkshopForm data={current} onSubmit={v=>act(()=>api('/workshops',v),'Empresa criada')}/>});}
  function openPlan(plan){setModal({title:plan?'Editar plano '+plan.name:'Novo plano',body:current=><PlanForm data={current} plan={plan} onSubmit={v=>act(()=>plan?api('/plans/'+seg(plan.id),v,'PATCH'):api('/plans',v),plan?'Plano atualizado':'Plano criado')}/>});}
  function openCharge(workshopId=''){setModal({title:'Lançar cobrança',body:current=><Form initial={{workshop_id:workshopId,kind:'monthly',due_on:today(),period:today().slice(0,7)}} fields={[{key:'workshop_id',label:'Empresa',options:current.workshops.map(w=>Option(w.id,w.name))},{key:'kind',label:'Tipo',options:Object.entries(KIND_LABELS).map(([v,l])=>Option(v,l))},{key:'description',label:'Descrição'},{key:'amount',label:'Valor (R$)',type:'money',min:0.01},{key:'due_on',label:'Vencimento',type:'date'},{key:'period',label:'Mês da mensalidade',type:'month',required:false}]} label="Lançar" onSubmit={({workshop_id,period,...v})=>act(()=>api('/workshops/'+seg(workshop_id)+'/charges',{...v,...(v.kind==='monthly'?{period}:{})}),'Cobrança lançada')}/>});}
  function confirmReceipt(charge){setModal({title:'Confirmar recebimento',body:<ConfirmAction label="Confirmar recebimento" onConfirm={()=>act(()=>api('/charges/'+seg(charge.id)+'/receive',{confirmation:'RECEBIDO'}),'Recebimento registrado')}><p>Registre somente após confirmar que o valor de <b>{brl(charge.amount)}</b> de {charge.workshop} foi recebido. Esta ação não cobra ninguém.</p></ConfirmAction>});}
  function billingLink(charge){return act(()=>api('/charges/'+seg(charge.id)+'/billing-link',{}),'',false).then(r=>{const href=safeUrl(r.url);setModal({title:'Link de cobrança',body:<p>{href?<a href={href} target="_blank" rel="noreferrer">{href}</a>:(r.url?'O link recebido foi recusado por segurança. ':'')+'Referência: '+(r.reference||'—')}</p>});}).catch(()=>{});}
  const ctx={data,act,go,setModal,setToast,openCharge,version};
  const showNumbers=['workshops','charges'].includes(route.name);

  return <div className="app operations-app master-app"><a className="skip-link" href="#workspace">Ir para o conteúdo</a>
    <aside id="main-navigation" aria-label="Navegação do painel mestre" className={'sidebar '+(mobile?'open':'')}><div className="sidebar-brand"><div className="brand"><img className="brand-wordmark" src="/logo-kodex.png" alt="KodeX Software House" width="150" height="136"/></div><button className="icon-button mobile-close" onClick={()=>setMobile(false)} aria-label="Fechar menu"><X size={20}/></button></div><div className="workspace-label"><span className="status-dot online"/><span>Painel mestre</span></div>
      <nav aria-label="Áreas do painel mestre">{NAV.map(([id,label,Icon,to])=><Link key={id} to={to} go={go} className={id===route.nav?'active':''} aria-current={id===route.nav?'page':undefined}><Icon size={18}/><span>{label}</span></Link>)}</nav>
      <div className="sidebar-bottom"><a className="master-entry" href="/">Abrir o sistema <ArrowUpRight size={15}/></a><button className="logout-row" onClick={logout}><LogOut size={17}/><span>Sair da conta</span></button></div></aside>{mobile&&<button aria-label="Fechar navegação" className="scrim" onClick={()=>setMobile(false)}/>}
    <main id="workspace" tabIndex={-1}><header className="topbar"><div className="breadcrumb"><button className="mobile-toggle icon-button" onClick={()=>setMobile(!mobile)} aria-label="Abrir menu" aria-expanded={mobile} aria-controls="main-navigation"><Menu size={22}/></button><span className="system-title">MotoBot</span><b>Painel mestre</b></div><div className="top-tools"><ThemeToggle/><button className="icon-button" disabled={refreshing} title={refreshing?'Atualizando dados…':'Atualizar dados'} aria-label="Atualizar dados" onClick={async()=>{setRefreshing(true);try{await load();}finally{setRefreshing(false);}}}><RefreshCw size={17}/></button><div className="top-user"><span className="avatar round" aria-hidden="true">{session.user.name.slice(0,2).toUpperCase()}</span><div><b>{session.user.name}</b><small>Administrador KodeX</small></div></div></div></header>
      <div className="page">{fatal&&<div role="alert" className="error">{fatal}</div>}
        <div className="page-heading"><div><h1 id="page-title" tabIndex={-1}>{title}</h1><p>{subtitle}</p></div><div className="heading-actions">{route.name==='workshops'&&<Button onClick={openWorkshop} disabled={!data.plans.some(p=>p.active)} reason="Crie um plano em Planos antes de cadastrar uma empresa."><Plus size={17}/> Nova empresa</Button>}{route.name==='plans'&&<Button onClick={()=>openPlan()}><Plus size={17}/> Novo plano</Button>}{route.name==='charges'&&<Button onClick={()=>openCharge()} disabled={!data.workshops.length} reason="Cadastre uma empresa antes de lançar uma cobrança."><Plus size={17}/> Lançar cobrança</Button>}</div></div>
        {showNumbers&&<section className="business-numbers" aria-label="Resumo da plataforma"><div className="primary-number"><span>Mensalidade contratada</span><strong>{brl(t.monthlyContracted)}</strong><small>Empresas com acesso ativo</small></div><div><span>Recebido</span><strong>{brl(t.platformReceived)}</strong><small>Cobranças confirmadas</small></div><div><span>A receber</span><strong>{brl(t.platformOutstanding)}</strong><small>Cobranças em aberto</small></div><div><span>Conversas atendidas</span><strong>{t.conversations}</strong><small>Reais, desde a adesão</small></div></section>}

        {route.name==='workshops'&&<><MasterDemo go={go} setModal={setModal}/><Panel title="Empresas" detail={`${data.workshops.length} ${data.workshops.length===1?'empresa':'empresas'} · cobrança por ${data.billing.provider}${data.billing.configured?'':' (manual)'}`}>{!data.plans.some(p=>p.active)&&<p role="alert" className="error">Crie um plano em “Planos” antes de cadastrar uma empresa.</p>}<Table rows={data.workshops} empty="Nenhuma empresa cadastrada" columns={[["Empresa",w=><><Link to={masterPath.company(w.id)} go={go}><b>{w.name}</b></Link><small>{w.id==='legacy'?'Principal':w.slug}</small></>],["Segmento",w=>segmentLabel(w.segment)],["Plano",w=><>{w.plan?.name||'Sem plano do catálogo'}<small>{brl(w.monthly)}/mês · {w.modules.length} módulos</small></>],["Situação",w=>{const life=LIFECYCLE[w.lifecycle]||LIFECYCLE.active;return <><Badge value={life.badge}>{life.label}</Badge><small>{w.trial_ends_on?'Teste até '+date(w.trial_ends_on):'Sem prazo de teste'}</small>{w.access&&<small>{w.access}</small>}</>;}],["Uso",w=><>{w.conversations} conversas<small>{w.services} serviços · {w.leads} clientes</small></>],["Ações",w=>{const open=safeUrl(w.url);return <div className="row-actions"><Link className="button small" to={masterPath.company(w.id)} go={go}>Gerenciar</Link>{open&&<a className="button secondary small" href={open} target="_blank" rel="noreferrer">Abrir sistema</a>}<Button small secondary onClick={()=>act(()=>api('/workshops/'+seg(w.id),{status:w.status==='active'?'suspended':'active'},'PATCH'),w.status==='active'?'Empresa suspensa':'Empresa ativada').catch(()=>{})} disabled={w.status==='canceled'} reason="Empresa cancelada: reative em Gerenciar > Editar empresa.">{w.status==='active'?'Suspender':'Ativar'}</Button></div>;}]]}/></Panel></>}

        {route.name==='plans'&&<Panel title="Catálogo de planos" detail={`${data.plans.length} ${data.plans.length===1?'plano':'planos'}`}>{data.plans.length?<Table rows={data.plans} columns={[["Plano",p=><><b>{p.name}</b>{p.public_signup&&<small>Plano do cadastro aberto</small>}</>],["Mensalidade",p=>brl(p.monthly)],["Adesão",p=>brl(p.setup_fee)],["Teste",p=>p.trial_days?p.trial_days+' dias':'—'],["Módulos",p=>p.modules.map(m=>MODULE_LABELS[m]||m).join(', ')],["Limites",p=>`${p.limits.users??'∞'} usuários · ${p.limits.bots??'∞'} bots`],["Situação",p=><Badge value={p.active?'active':'failed'}>{p.active?'Disponível':'Inativo'}</Badge>],["Empresas",p=>data.workshops.filter(w=>w.plan_id===p.id).length],["Ações",p=><Button small secondary onClick={()=>openPlan(p)}>Editar</Button>]]}/>:<Empty title="Nenhum plano criado">Crie o primeiro plano para poder cadastrar empresas.</Empty>}<p className="muted">Editar um plano atualiza o valor mensal e os módulos das empresas que o usam. A adesão não é cobrada de novo.</p></Panel>}

        {route.name==='charges'&&<Panel title="Cobranças" detail={data.billing.configured?`Provedor: ${data.billing.provider}`:'Cobrança manual: nenhum provedor configurado. Registre os recebimentos manualmente.'}>{data.charges.length?<Table rows={data.charges} columns={[["Empresa",c=><><b>{c.workshop}</b><small>Plano: {data.workshops.find(w=>w.id===c.workshop_id)?.plan?.name||'sem plano do catálogo'}</small></>],["Descrição",c=><>{c.description}<small>{KIND_LABELS[c.kind]}{c.period?' · '+c.period:''}</small></>],["Valor",c=>brl(c.amount)],["Vencimento",c=>date(c.due_on)],["Situação",c=>{const pay=safeUrl(c.payment_url);return <><Badge value={c.received_at?'completed':'pending'}>{c.received_at?'Recebida':'Em aberto'}</Badge>{pay&&<small><a href={pay} target="_blank" rel="noreferrer">Link de pagamento</a></small>}</>;}],["Ações",c=>!c.received_at&&<div className="row-actions"><Button small secondary onClick={()=>confirmReceipt(c)}>Marcar recebido</Button>{data.billing.configured&&<Button small secondary onClick={()=>billingLink(c)}>Gerar link</Button>}</div>]]}/>:<Empty title="Nenhuma cobrança lançada">Lance a adesão ou a mensalidade de uma empresa para acompanhar os recebimentos.</Empty>}</Panel>}

        {route.name==='company'&&<CompanyPage key={route.id} id={route.id} tab={route.tab} ctx={ctx}/>}
        {route.name==='keys'&&<KeysPage key={route.botId} id={route.id} botId={route.botId} ctx={ctx}/>}
        {route.name==='notfound'&&<Empty title="Página não encontrada"><Link to={MASTER_HOME} go={go}>Voltar para Empresas</Link></Empty>}
      </div></main>
    {modal&&<Modal key={modal.id} title={modal.title} locked={modal.locked} close={()=>setModal(null)}>{typeof modal.body==='function'?modal.body(data):modal.body}</Modal>}<Toast value={toast} close={()=>setToast('')}/></div>;
}
