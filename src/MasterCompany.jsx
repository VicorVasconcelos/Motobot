import React,{useCallback,useEffect,useState} from 'react';
import {Bot,Copy,KeyRound,Plug,RefreshCw,Plus} from 'lucide-react';
import {Badge,Button,Empty,Form,Option,Panel,Table} from './components';
import {api,brl,date,stamp} from './api';
import {masterPath} from './masterRoutes';
import {KIND_LABELS,LIFECYCLE,MODULE_LABELS,PROVIDER_LABELS,WorkshopForm} from './MasterForms';

const DIRECTION_LABELS={both:'Nos dois sentidos',to_google:'Somente do MotoBot para o Google',from_google:'Somente do Google para o MotoBot'};

export function Link({to,go,children,...props}){
  return <a href={to} onClick={e=>{if(e.metaKey||e.ctrlKey||e.shiftKey||e.button!==0)return;e.preventDefault();go(to);}} {...props}>{children}</a>;
}

function Tabs({id,tab,go}){
  const items=[['summary','Resumo',masterPath.company(id)],['bots','Bots e chaves',masterPath.bots(id)],['integrations','Integrações',masterPath.integrations(id)]];
  return <nav className="settings-tabs" aria-label="Seções da empresa">{items.map(([key,label,to])=><Link key={key} to={to} go={go} className={key===tab?'active':''} aria-current={key===tab?'page':undefined}>{label}</Link>)}</nav>;
}

function useDetail(id){
  const [detail,setDetail]=useState(null),[error,setError]=useState('');
  const reload=useCallback(()=>api('/workshops/'+id).then(d=>{setDetail(d);setError('');}).catch(e=>setError(e.message)),[id]);
  useEffect(()=>{setDetail(null);reload();},[reload]);
  return {detail,error,reload};
}

// Shows the plain key exactly once, in a modal that exists only while this component is mounted.
function KeyReveal({secret}){
  const [copied,setCopied]=useState(false);
  return <>
    <p role="alert" className="key-warning"><b>Copie agora.</b> Esta chave não será exibida novamente. Depois só ficam o prefixo e os últimos caracteres.</p>
    <p><code className="mono key-secret" data-testid="api-key-once">{secret}</code></p>
    <div className="form-actions"><Button onClick={async()=>{try{await navigator.clipboard.writeText(secret);setCopied(true);}catch{setCopied(false);}}}><Copy size={16}/> {copied?'Copiado':'Copiar chave'}</Button></div>
  </>;
}

function SummaryTab({detail,ctx,reload}){
  const {data,act,setModal,openCharge}=ctx,w=detail.workshop,life=LIFECYCLE[w.lifecycle]||LIFECYCLE.active;
  const run=(fn,message,close)=>act(fn,message,close).then(r=>{reload();return r;});
  function edit(){setModal({title:'Editar '+w.name,body:<WorkshopForm data={data} workshop={w} onSubmit={v=>run(()=>api('/workshops/'+w.id,v,'PATCH'),'Empresa atualizada')}/>});}
  function activation(){act(()=>api('/workshops/'+w.id+'/activation'),'',false).then(a=>setModal({title:'Código de ativação · '+w.name,body:<><p>Entregue ao responsável pela empresa. O código vale só para criar o administrador.</p><p><b>Link:</b> <a href={a.url} target="_blank" rel="noreferrer">{location.origin+a.url}</a></p><p><b>Código:</b> <code className="mono">{a.token}</code></p></>})).catch(()=>{});}
  return <>
    <Panel title="Plano e acesso" detail="O plano vem do catálogo e define valor, módulos, teste e limites." action={<div className="row-actions"><Button small secondary onClick={edit}>Editar empresa</Button>{w.id!=='legacy'&&<Button small secondary onClick={activation}>Código de ativação</Button>}</div>}>
      <dl className="detail-list">
        <div><dt>Plano vigente</dt><dd>{w.plan?<b>{w.plan.name}</b>:'Sem plano do catálogo'}</dd></div>
        <div><dt>Mensalidade</dt><dd>{brl(w.monthly)}</dd></div>
        <div><dt>Situação</dt><dd><Badge value={life.badge}>{life.label}</Badge></dd></div>
        <div><dt>Teste gratuito</dt><dd>{w.trial_ends_on?'até '+date(w.trial_ends_on):'Sem prazo de teste'}</dd></div>
        <div><dt>Módulos</dt><dd>{w.modules.map(m=>MODULE_LABELS[m]||m).join(', ')||'—'}</dd></div>
        <div><dt>Limites</dt><dd>{w.plan?`${w.plan.limits.users??'sem limite'} usuários · ${w.plan.limits.bots??'sem limite'} bots`:'—'}</dd></div>
        <div><dt>Acesso</dt><dd>{w.access?<span role="alert">Bloqueado: {w.access}</span>:'Liberado'}</dd></div>
      </dl>
      {!w.plan&&<p className="muted">Esta empresa é anterior ao catálogo e mantém o acesso. Para cobrar, atribua um plano em “Editar empresa”.</p>}
    </Panel>
    <Panel title="Cobranças da empresa" detail={data.billing.configured?`Provedor de cobrança: ${data.billing.provider}`:'Cobrança manual: nenhum provedor configurado. Os recebimentos são registrados à mão.'} action={<Button small onClick={()=>openCharge(w.id)}><Plus size={15}/> Lançar cobrança</Button>}>
      {detail.charges.length?<Table rows={detail.charges} columns={[["Descrição",c=><>{c.description}<small>{KIND_LABELS[c.kind]}{c.period?' · '+c.period:''}</small></>],["Valor",c=>brl(c.amount)],["Vencimento",c=>date(c.due_on)],["Situação",c=><Badge value={c.received_at?'completed':'pending'}>{c.received_at?'Recebida':'Em aberto'}</Badge>]]}/>:<Empty title="Nenhuma cobrança lançada">Lance a adesão ou a mensalidade para acompanhar os recebimentos.</Empty>}
    </Panel>
  </>;
}

function BotForm({bot,onSubmit}){
  const fields=[
    {key:'name',label:'Nome do bot'},
    {key:'provider',label:'Provedor de IA',options:Object.entries(PROVIDER_LABELS).map(([v,l])=>Option(v,l))},
    {key:'model',label:'Modelo',required:false,hint:'Use um modelo de conversa. Classificadores e embeddings são recusados.'},
    {key:'provider_key',label:'Chave do provedor',type:'password',required:false,autoComplete:'off',hint:bot?.is_primary?'Deixe vazio para manter a atual. Ela é guardada criptografada e nunca é exibida.':'Só o bot principal usa a chave no atendimento.'},
    {key:'personality',label:'Regras e personalidade da assistente',type:'textarea',required:false},
    {key:'ai_enabled',label:'IA ativada',type:'checkbox'},
    {key:'auto_reply',label:'Resposta automática ligada',type:'checkbox'},
    {key:'reply_scope',label:'Escopo da resposta automática',options:[Option('test','Somente o número de teste'),Option('all','Todos os clientes')]},
    {key:'test_phone',label:'Telefone de teste (DDI + DDD)',required:false,placeholder:'5561999999999'}
  ];
  return <Form initial={bot||{provider:'anthropic',reply_scope:'test'}} fields={fields} label={bot?'Salvar bot':'Criar bot'} onSubmit={onSubmit}/>;
}

function BotsTab({detail,ctx,reload}){
  const {act,setModal,go}=ctx,w=detail.workshop;
  const run=(fn,message)=>act(fn,message).then(r=>{reload();return r;});
  const open=bot=>setModal({title:bot?'Configurar '+bot.name:'Novo bot',body:<BotForm bot={bot} onSubmit={v=>run(()=>bot?api(`/workshops/${w.id}/bots/${bot.id}`,v,'PATCH'):api(`/workshops/${w.id}/bots`,{name:v.name,provider:v.provider,model:v.model,reply_scope:v.reply_scope,test_phone:v.test_phone}),bot?'Bot atualizado':'Bot criado')}/>});
  return <Panel title="Bots da empresa" detail="Provedor, modelo, regras e chaves de API de cada bot são definidos só aqui. O cliente nunca recebe esses dados." action={<Button small onClick={()=>open()}><Plus size={15}/> Novo bot</Button>}>
    <div className="bot-list">{detail.bots.map(bot=>{const active=bot.keys.filter(k=>k.status==='active').length;return <article className="bot-card" key={bot.id} aria-label={'Bot '+bot.name}>
      <header><Bot size={20}/><div><b>{bot.name}</b>{bot.is_primary&&<span className="demo-tag">Principal · responde no WhatsApp</span>}</div></header>
      <dl className="detail-list compact"><div><dt>Provedor</dt><dd>{PROVIDER_LABELS[bot.provider]||bot.provider}</dd></div><div><dt>Modelo</dt><dd>{bot.model||'—'}</dd></div><div><dt>IA</dt><dd>{bot.ai_enabled?'Ativada':'Desativada'}</dd></div><div><dt>Chaves de API</dt><dd>{active} {active===1?'ativa':'ativas'}</dd></div><div><dt>Criado</dt><dd>{stamp(bot.created_at)} por {bot.created_by}</dd></div></dl>
      <div className="row-actions"><Button small secondary onClick={()=>open(bot)}>Configurar</Button><Link className="button small" to={masterPath.keys(w.id,bot.id)} go={go}><KeyRound size={15}/> Chaves de API</Link></div>
    </article>;})}</div>
  </Panel>;
}

export function KeysPage({id,botId,ctx}){
  const {act,setModal,go}=ctx,{detail,error,reload}=useDetail(id);
  if(error)return <p role="alert" className="error">{error}</p>;
  if(!detail)return <p role="status">Carregando…</p>;
  const bot=detail.bots.find(b=>b.id===botId);
  if(!bot)return <Empty title="Bot não encontrado">Volte para a lista de bots da empresa.</Empty>;
  const reveal=(title,secret)=>setModal({title,body:<KeyReveal secret={secret}/>});
  const issue=rotate=>act(()=>api(`/workshops/${id}/bots/${botId}/keys`,{rotate}),'',false).then(r=>{reload();reveal(rotate?'Nova chave (rotacionada)':'Chave gerada',r.key);}).catch(()=>{});
  const askRotate=()=>setModal({title:'Rotacionar chave',body:<><p>Uma nova chave será gerada e <b>todas as chaves ativas deste bot serão revogadas na hora</b>. Integrações que usam a chave antiga deixam de funcionar.</p><div className="form-actions"><Button onClick={()=>{setModal(null);issue(true);}}>Rotacionar agora</Button></div></>});
  const askRevoke=key=>setModal({title:'Revogar chave',body:<><p>A chave <code className="mono">{key.masked}</code> deixará de autenticar imediatamente. Não dá para desfazer.</p><div className="form-actions"><Button onClick={()=>act(()=>api(`/workshops/${id}/bots/${botId}/keys/${key.id}/revoke`,{}),'Chave revogada').then(reload).catch(()=>{})}>Revogar chave</Button></div></>});
  return <>
    <p><Link to={masterPath.bots(id)} go={go}>← Bots de {detail.workshop.name}</Link></p>
    <Panel title={`Chaves de API · ${bot.name}`} detail="A chave completa aparece uma única vez, ao ser criada. Depois só o prefixo e os últimos caracteres." action={<div className="row-actions"><Button small onClick={()=>issue(false)}><Plus size={15}/> Gerar nova chave</Button><Button small secondary onClick={askRotate}><RefreshCw size={15}/> Rotacionar</Button></div>}>
      {bot.keys.length?<Table rows={bot.keys} columns={[["Chave",k=><code className="mono">{k.masked}</code>],["Situação",k=><Badge value={k.status==='active'?'active':'failed'}>{k.status==='active'?'Ativa':'Revogada'}</Badge>],["Criada",k=><>{stamp(k.created_at)}<small>por {k.created_by}</small></>],["Último uso",k=>k.last_used_at?stamp(k.last_used_at):'Nunca usada'],["Ações",k=>k.status==='active'&&<Button small secondary onClick={()=>askRevoke(k)}>Revogar</Button>]]}/>:<Empty title="Nenhuma chave gerada">Gere uma chave para este bot autenticar integrações.</Empty>}
      <p className="muted">Uso: <code className="mono">GET {location.origin}/bot-api/{detail.workshop.slug}/{bot.id}/status</code> com o cabeçalho <code className="mono">Authorization: Bearer &lt;chave&gt;</code>.</p>
    </Panel>
  </>;
}

function IntegrationsTab({id,ctx}){
  const {act,setModal,setToast}=ctx,[google,setGoogle]=useState(null),[calendars,setCalendars]=useState([]),[error,setError]=useState('');
  const load=useCallback(async()=>{try{const g=await api(`/workshops/${id}/google`);setGoogle(g);setError('');if(g.connected)setCalendars((await api(`/workshops/${id}/google/calendars`).catch(()=>({calendars:[]}))).calendars);}catch(e){setError(e.message);}},[id]);
  useEffect(()=>{load();},[load]);
  useEffect(()=>{if(new URLSearchParams(location.search).get('google')==='conectado'){setToast('Conta Google conectada. Escolha o calendário e a direção.');history.replaceState(null,'',location.pathname);}},[setToast]);
  if(error)return <p role="alert" className="error">{error}</p>;
  if(!google)return <p role="status">Carregando…</p>;
  const connect=()=>act(()=>api(`/workshops/${id}/google/connect`,{}),'',false).then(r=>{location.href=r.url;}).catch(()=>{});
  const save=change=>act(()=>api(`/workshops/${id}/google`,change,'PATCH'),'Integração atualizada',false).then(load).catch(()=>{});
  const sync=()=>act(()=>api(`/workshops/${id}/google/sync`,{}),'',false).then(r=>{setToast(`Sincronizado: ${r.pushed??0} enviados, ${r.pulled??0} recebidos${r.conflicts?`, ${r.conflicts} conflitos (valeu o MotoBot)`:''}.`);load();}).catch(()=>load());
  const disconnect=()=>setModal({title:'Desconectar Google Calendar',body:<><p>O acesso é revogado e os vínculos entre agendamentos e eventos são apagados. Os eventos já criados no Google permanecem.</p><div className="form-actions"><Button onClick={()=>act(()=>api(`/workshops/${id}/google/disconnect`,{}),'Google Calendar desconectado').then(load).catch(()=>{})}>Desconectar</Button></div></>});
  return <Panel title="Google Calendar" detail="Conta, calendário e direção da sincronização são configurados só aqui, por empresa.">
    {!google.configured&&<p role="alert" className="error">O servidor não tem as credenciais do Google (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET). Configure-as para poder conectar.</p>}
    {google.connected?<>
      <dl className="detail-list"><div><dt>Situação</dt><dd><Badge value="active">Conectado</Badge></dd></div><div><dt>Conta</dt><dd>{google.account}</dd></div><div><dt>Calendário</dt><dd>{google.calendar}</dd></div><div><dt>Direção</dt><dd>{DIRECTION_LABELS[google.direction]}</dd></div><div><dt>Última sincronização</dt><dd>{google.last_sync_at?stamp(google.last_sync_at):'Ainda não sincronizado'}</dd></div></dl>
      {google.last_error&&<p role="alert" className="error">Última falha: {google.last_error}</p>}
      <Form key={google.calendar_id+google.direction} initial={{calendar_id:google.calendar_id,direction:google.direction}} label="Salvar escolha" fields={[{key:'calendar_id',label:'Calendário',options:(calendars.length?calendars:[{id:google.calendar_id,name:google.calendar}]).map(c=>Option(c.id,c.name))},{key:'direction',label:'Direção da sincronização',options:Object.entries(DIRECTION_LABELS).map(([v,l])=>Option(v,l))}]} onSubmit={v=>save({calendar_id:v.calendar_id,calendar_name:(calendars.find(c=>c.id===v.calendar_id)||{}).name,direction:v.direction})}/>
      <div className="row-actions"><Button secondary onClick={sync}><RefreshCw size={16}/> Sincronizar agora</Button><Button secondary onClick={disconnect}>Desconectar</Button></div>
      <p className="muted">Mudanças feitas nos agendamentos criados pelo MotoBot voltam do Google. Eventos criados direto no Google não viram agendamento. Se os dois lados mudarem o mesmo horário, vale a versão do MotoBot.</p>
    </>:<>
      <p><Plug size={16}/> Nenhuma conta Google conectada. A empresa não vê a opção de sincronizar enquanto isto não estiver conectado.</p>
      <div className="row-actions"><Button onClick={connect} disabled={!google.configured} reason="O servidor ainda não tem as credenciais do Google (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET).">Conectar conta Google</Button></div>
      <p className="muted">URI de redirecionamento a cadastrar no Google Cloud: <code className="mono">{google.redirect_uri}</code></p>
    </>}
  </Panel>;
}

export function CompanyPage({id,tab,ctx}){
  const {detail,error,reload}=useDetail(id);
  if(error)return <p role="alert" className="error">{error}</p>;
  if(!detail)return <p role="status">Carregando…</p>;
  return <>
    <p><Link to={masterPath.workshops()} go={ctx.go}>← Empresas</Link></p>
    <Tabs id={id} tab={tab} go={ctx.go}/>
    {tab==='summary'&&<SummaryTab detail={detail} ctx={ctx} reload={reload}/>}
    {tab==='bots'&&<BotsTab detail={detail} ctx={ctx} reload={reload}/>}
    {tab==='integrations'&&<IntegrationsTab id={id} ctx={ctx}/>}
  </>;
}
