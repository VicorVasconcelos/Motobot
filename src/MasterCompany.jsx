import React,{useCallback,useEffect,useRef,useState} from 'react';
import {AlertCircle,Bot,CheckCircle2,Copy,Download,KeyRound,Plug,RefreshCw,Plus} from 'lucide-react';
import {Badge,Button,ConfirmAction,DownloadLink,Empty,Field,Form,Option,Panel,Table} from './components';
import {api,brl,date,stamp} from './api';
import {isValidId,masterPath,seg} from './masterRoutes';
import {safeUrl} from './safeUrl';
import {auditActor,auditDetail,auditLabel,groupAudit} from './auditLabels';
import {KIND_LABELS,LIFECYCLE,MODULE_LABELS,PROVIDER_LABELS,ROLE_LABELS,SettingsForm,WorkshopForm,roleCounts,roleKey,roleOptions} from './MasterForms';
import {RetailRulesPanel} from './MasterRetail';

const DIRECTION_LABELS={both:'Nos dois sentidos',to_google:'Somente do MotoBot para o Google',from_google:'Somente do Google para o MotoBot'};

// Router link: a plain <a href> (new tab, copy link) that navigates in-app only on a normal left click.
export function Link({to,go,children,onClick,target,download,...props}){
  function click(e){
    onClick?.(e);
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||(target&&target!=='_self')||download!==undefined)return;
    e.preventDefault();go(to);
  }
  return <a href={to} target={target} download={download} onClick={click} {...props}>{children}</a>;
}

function Tabs({id,tab,go}){
  const items=[['summary','Resumo',masterPath.company(id)],['bots','Bots e chaves',masterPath.bots(id)],['integrations','Integrações',masterPath.integrations(id)],['users','Usuários',masterPath.users(id)],['settings','Configuração',masterPath.settings(id)],['learning','Aprendizado',masterPath.learning(id)],['activity','Atividade',masterPath.activity(id)]];
  return <nav className="settings-tabs" aria-label="Seções da empresa">{items.map(([key,label,to])=><Link key={key} to={to} go={go} className={key===tab?'active':''} aria-current={key===tab?'page':undefined}>{label}</Link>)}</nav>;
}

// Loads the company and reloads it whenever `version` changes (the panel bumps it after every action and
// every refresh). A failed reload keeps the last good data; the error is shown next to it.
function useDetail(id,version){
  const [detail,setDetail]=useState(null),[error,setError]=useState(''),latest=useRef(0);
  const reload=useCallback(()=>{
    const mine=++latest.current;
    return api('/workshops/'+seg(id)).then(d=>{if(mine===latest.current){setDetail(d);setError('');}}).catch(e=>{if(mine===latest.current)setError(e.message);});
  },[id]);
  useEffect(()=>{setDetail(null);setError('');},[id]);
  useEffect(()=>{reload();},[reload,version]);
  return {detail,error,reload};
}

function LoadError({message,retry}){
  return <div role="alert" className="error load-error"><span>{message}</span><Button small secondary onClick={retry}><RefreshCw size={15}/> Tentar novamente</Button></div>;
}

const Banner=({error,retry})=>error?<LoadError message={error} retry={retry}/>:null;

// Loads one of the company's admin resources (users, settings, memory, audit). A newer request always wins and a
// failed reload keeps the last good data, with the error next to it. Nothing is cached across companies: the page is keyed by id.
function useResource(path){
  const [state,setState]=useState({data:null,error:''}),latest=useRef(0);
  const reload=useCallback(()=>{
    const mine=++latest.current;
    return api(path).then(data=>{if(mine===latest.current)setState({data,error:''});}).catch(e=>{if(mine===latest.current)setState(current=>({...current,error:e.message}));});
  },[path]);
  useEffect(()=>{reload();return()=>{latest.current+=1;};},[reload]);
  return {...state,reload};
}

const Loading=({error,retry})=>error?<LoadError message={error} retry={retry}/>:<p role="status">Carregando…</p>;

// Shows the plain key exactly once. The key lives only in this dialog's props: closing the dialog (or leaving
// the route, or losing the session) drops it, and the server never returns it again.
function KeyReveal({secret,onDone}){
  const [copied,setCopied]=useState(false),[failed,setFailed]=useState(false),code=useRef(null);
  function selectKey(){
    const selection=window.getSelection?.();
    if(!selection||!code.current)return;
    const range=document.createRange();range.selectNodeContents(code.current);selection.removeAllRanges();selection.addRange(range);
  }
  async function copy(){
    try{await navigator.clipboard.writeText(secret);setCopied(true);setFailed(false);}
    catch{setCopied(false);setFailed(true);selectKey();}
  }
  return <>
    <p role="alert" className="key-warning"><b>Copie agora.</b> Esta chave não será exibida novamente. Depois só ficam o prefixo e os últimos caracteres.</p>
    <p><code ref={code} className="mono key-secret" data-testid="api-key-once">{secret}</code></p>
    {failed&&<p role="alert" className="error">Não foi possível copiar automaticamente. A chave está selecionada: copie manualmente (Ctrl+C) antes de fechar.</p>}
    <p role="status" className="sr-only">{copied?'Chave copiada.':''}</p>
    <div className="form-actions"><Button secondary onClick={onDone}>Já copiei</Button><Button data-autofocus onClick={copy}><Copy size={16}/> {copied?'Copiado':'Copiar chave'}</Button></div>
  </>;
}

// Short view of the company's people by profile; the full list and the actions are in the Users tab.
function PeopleCard({id,go}){
  const {data,error,reload}=useResource(`/workshops/${seg(id)}/users`);
  const counts=data?roleCounts(data.users):[],inactive=data?data.users.filter(u=>!u.active).length:0;
  return <Panel title="Pessoas e perfis" detail="Quem usa o sistema da empresa, por perfil. O Gerente é o dono ou o responsável pela empresa." action={<Link className="button secondary small" to={masterPath.users(id)} go={go}>Gerenciar usuários</Link>}>
    {!data?<Loading error={error} retry={reload}/>:<>
      <Banner error={error} retry={reload}/>
      {counts.length?<dl className="detail-list compact">
        {counts.map(([role,count])=><div key={role}><dt>{ROLE_LABELS[role]}</dt><dd>{count}</dd></div>)}
        {inactive>0&&<div><dt>Inativos</dt><dd>{inactive}</dd></div>}
        <div><dt>Vagas do plano</dt><dd>{data.seats.used} de {data.seats.limit??'sem limite'}</dd></div>
      </dl>:<p className="muted">Nenhum usuário ativo ainda. O código de ativação cria o primeiro Gerente da empresa.</p>}
    </>}
  </Panel>;
}

function SummaryTab({detail,ctx}){
  const {data,act,setModal,openCharge}=ctx,w=detail.workshop,life=LIFECYCLE[w.lifecycle]||LIFECYCLE.active,[supportReason,setSupportReason]=useState(''),[supportMinutes,setSupportMinutes]=useState(30),[support,setSupport]=useState(null),[supportError,setSupportError]=useState('');
  async function createSupport(e){e.preventDefault();setSupportError('');try{const result=await api(`/workshops/${seg(w.id)}/support-access`,{reason:supportReason,minutes:Number(supportMinutes)});setSupport(result);}catch(error){setSupportError(error.message);}}
  function edit(){setModal({title:'Editar '+w.name,body:data=><WorkshopForm data={data} workshop={w} onSubmit={v=>act(()=>api('/workshops/'+seg(w.id),v,'PATCH'),'Empresa atualizada')}/>});}
  function activation(){return act(()=>api('/workshops/'+seg(w.id)+'/activation'),'',false).then(a=>{const href=safeUrl(a.url);setModal({title:'Código de ativação · '+w.name,body:<><p>Entregue ao responsável pela empresa. O código vale só para o primeiro acesso: ele cria o responsável (Gerente) da empresa.</p>{href?<p><b>Link:</b> <a href={href} target="_blank" rel="noreferrer">{new URL(href,location.origin).href}</a></p>:<p role="alert" className="error">O servidor devolveu um link de ativação inválido. Use o código abaixo.</p>}<p><b>Código:</b> <code className="mono">{a.token}</code></p></>});}).catch(()=>{});}
  return <>
    <Panel title="Plano e acesso" detail="O plano vem do catálogo e define valor, módulos, teste e limites." action={<div className="row-actions"><Button small secondary onClick={edit}>Editar empresa</Button>{w.id!=='legacy'&&<Button small secondary onClick={activation}>Código de ativação</Button>}</div>}>
      <dl className="detail-list">
        <div><dt>Plano vigente</dt><dd>{w.plan?<b>{w.plan.name}</b>:'Sem plano do catálogo'}</dd></div>
        <div><dt>Mensalidade</dt><dd>{brl(w.monthly)}</dd></div>
        <div><dt>Situação</dt><dd><Badge value={life.badge}>{life.label}</Badge></dd></div>
        <div><dt>Teste gratuito</dt><dd>{w.trial_ends_on?'até '+date(w.trial_ends_on):'Sem prazo de teste'}</dd></div>
        <div><dt>Módulos</dt><dd>{w.modules.filter(m=>w.segment==='drogaria'?!['workshop','maintenance','insights'].includes(m):w.segment==='confeitaria'?!['workshop','maintenance'].includes(m):true).map(m=>w.segment==='drogaria'&&m==='agenda'?'Pedidos':w.segment==='confeitaria'&&m==='agenda'?'Encomendas':MODULE_LABELS[m]||m).join(', ')||'—'}</dd></div>
        <div><dt>Limites</dt><dd>{w.plan?`${w.plan.limits.users??'sem limite'} usuários · ${w.plan.limits.bots??'sem limite'} bots`:'—'}</dd></div>
        <div><dt>Acesso</dt><dd>{w.access?<span role="alert">Bloqueado: {w.access}</span>:'Liberado'}</dd></div>
      </dl>
      {!w.plan&&<p className="muted">Esta empresa é anterior ao catálogo e mantém o acesso. Para cobrar, atribua um plano em “Editar empresa”.</p>}
    </Panel>
    <Panel title="Acesso assistido KodeX" detail="Gera um link individual, registrado para esta empresa e motivo, com expiração automática."><form onSubmit={createSupport}><Field label="Motivo do acesso"><textarea value={supportReason} onChange={e=>setSupportReason(e.target.value)} minLength={8} maxLength={500} required/></Field><Field label="Expiração"><select value={supportMinutes} onChange={e=>setSupportMinutes(Number(e.target.value))}><option value={15}>15 minutos</option><option value={30}>30 minutos</option><option value={60}>60 minutos</option></select></Field><Button>Gerar acesso temporário</Button></form>{supportError&&<p role="alert" className="error">{supportError}</p>}{support&&<div role="status"><p>Link individual para {support.company}. Expira em {stamp(support.expires_at)}.</p><p><a href={safeUrl(support.url)} target="_blank" rel="noreferrer">Abrir acesso assistido</a></p><p>O acesso e o motivo foram registrados na auditoria.</p></div>}</Panel>
    <PeopleCard id={w.id} go={ctx.go}/>
    <Panel title="Cobranças da empresa" detail={data.billing.configured?`Provedor de cobrança: ${data.billing.provider}`:'Cobrança manual: nenhum provedor configurado. Os recebimentos são registrados à mão.'} action={<Button small onClick={()=>openCharge(w.id)}><Plus size={15}/> Lançar cobrança</Button>}>
      {detail.charges.length?<Table rows={detail.charges} columns={[["Descrição",c=><>{c.description}<small>{KIND_LABELS[c.kind]}{c.period?' · '+c.period:''}</small></>],["Valor",c=>brl(c.amount)],["Vencimento",c=>date(c.due_on)],["Situação",c=><Badge value={c.received_at?'completed':'pending'}>{c.received_at?'Recebida':'Em aberto'}</Badge>]]}/>:<Empty title="Nenhuma cobrança lançada">Lance a adesão ou a mensalidade para acompanhar os recebimentos.</Empty>}
    </Panel>
  </>;
}

// Primary bot only: list models and run the two connection tests through the master API. The key is read from
// the form field when a button is clicked and goes straight into the request; it is never kept in state or shown back.
function ProviderTools({workshopId,bot}){
  const box=useRef(null),alive=useRef(true),[busy,setBusy]=useState(''),[models,setModels]=useState([]),[listed,setListed]=useState(''),[picked,setPicked]=useState(''),[result,setResult]=useState(null),[error,setError]=useState('');
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const field=name=>box.current?.closest('form')?.elements.namedItem(name),base=`/workshops/${seg(workshopId)}/bots/${seg(bot.id)}`;
  async function run(kind,path,needsModel){
    const provider=field('provider')?.value||bot.provider,apiKey=field('provider_key')?.value.trim()||undefined,model=field('model')?.value.trim()||undefined;
    setError('');setResult(null);
    if(needsModel&&!model){setError('Informe ou selecione um modelo primeiro.');return;}
    setBusy(kind);
    try{
      const r=await api(base+path,{provider,...(apiKey?{apiKey}:{}),...(needsModel?{model}:{})});
      if(!alive.current)return;
      if(kind==='models'){setModels(Array.isArray(r.models)?r.models:[]);setListed(provider);setPicked('');}
      else setResult({kind,model:r.model,response:r.response,latency:r.latency});
    }catch(e){if(alive.current)setError(e.message);}
    finally{if(alive.current)setBusy('');}
  }
  const wait='Aguarde a ação em andamento terminar.';
  return <div ref={box} className="provider-tools">
    <div className="row-actions">
      <Button type="button" small secondary busy={busy==='models'} disabled={!!busy} reason={wait} onClick={()=>run('models','/models',false)}>Carregar modelos</Button>
      <Button type="button" small secondary busy={busy==='test'} disabled={!!busy} reason={wait} onClick={()=>run('test','/test',true)}>Testar modelo</Button>
      <Button type="button" small secondary busy={busy==='flow'} disabled={!!busy} reason={wait} onClick={()=>run('flow','/test-flow',true)}>Testar fluxo da Lara</Button>
    </div>
    <p className="muted">Usa o provedor e a chave informados acima; com o campo da chave vazio, usa a chave salva. O teste executa uma resposta real no provedor.</p>
    {models.length>0&&<Field label={`${models.length} modelos disponíveis · ${PROVIDER_LABELS[listed]||listed}`} hint="Escolher um modelo preenche o campo Modelo. Clique em Salvar bot para guardar."><select value={picked} onChange={e=>{const value=e.target.value,input=field('model');setPicked(value);setResult(null);if(value&&input)input.value=value;}}><option value="">Escolher modelo</option>{models.map(m=><option key={m} value={m}>{m}</option>)}</select></Field>}
    {error&&<p role="alert" className="error"><AlertCircle size={18}/>{error}</p>}
    {result&&<div role="status" className="success-note"><CheckCircle2 size={18}/><div><b>{result.kind==='flow'?'Fluxo da assistente validado':'Modelo respondeu'} em {(Number(result.latency||0)/1000).toFixed(1)} s</b><small>{result.model} · {result.response}</small></div></div>}
  </div>;
}

// Creating a bot sends only name, provider, model, reply scope and test phone; the key, the rules and the
// switches are set when editing the bot, so the create form does not offer fields that would be discarded.
function BotForm({bot,workshopId,onSubmit}){
  const fields=[
    {key:'name',label:'Nome do bot'},
    {key:'provider',label:'Provedor de IA',options:Object.entries(PROVIDER_LABELS).map(([v,l])=>Option(v,l))},
    {key:'model',label:'Modelo',required:false,hint:'Use um modelo de conversa. Classificadores e embeddings são recusados.'},
    ...(bot?[
      {key:'provider_key',label:'Chave do provedor',type:'password',required:false,autoComplete:'off',placeholder:bot.is_primary?(bot.has_provider_key?'Chave já cadastrada — deixe vazio para manter':'Cole a chave do provedor'):undefined,hint:!bot.is_primary?'Só o bot principal usa a chave no atendimento.':bot.has_provider_key?'Já existe uma chave cadastrada. Deixe vazio para manter a atual; preencha só para trocar. Ela é guardada criptografada e nunca é exibida.':'Nenhuma chave cadastrada ainda. Ela é guardada criptografada e nunca é exibida.'},
      {key:'personality',label:'Regras e personalidade da assistente',type:'textarea',required:false},
      {key:'ai_enabled',label:'IA ativada',type:'checkbox'},
      {key:'auto_reply',label:'Resposta automática ligada',type:'checkbox'}
    ]:[]),
    {key:'reply_scope',label:'Escopo da resposta automática',options:[Option('test','Somente o número de teste'),Option('all','Todos os clientes')]},
    {key:'test_phone',label:'Telefone de teste (DDI + DDD)',required:false,placeholder:'5561999999999'}
  ];
  return <Form initial={bot||{provider:'anthropic',reply_scope:'test'}} fields={fields} label={bot?'Salvar bot':'Criar bot'} onSubmit={onSubmit}>{bot?.is_primary&&<ProviderTools workshopId={workshopId} bot={bot}/>}</Form>;
}

function BotsTab({detail,ctx}){
  const {act,setModal,go}=ctx,w=detail.workshop;
  const open=bot=>setModal({title:bot?'Configurar '+bot.name:'Novo bot',body:<BotForm bot={bot} workshopId={w.id} onSubmit={v=>{
    if(!bot)return act(()=>api(`/workshops/${seg(w.id)}/bots`,{name:v.name,provider:v.provider,model:v.model,reply_scope:v.reply_scope,test_phone:v.test_phone}),'Bot criado');
    const {provider_key,...rest}=v;
    return act(()=>api(`/workshops/${seg(w.id)}/bots/${seg(bot.id)}`,provider_key?{...rest,provider_key}:rest,'PATCH'),'Bot atualizado');
  }}/>});
  return <Panel title="Bots da empresa" detail="Provedor, modelo, regras e chaves de integração de cada bot são definidos só aqui. O cliente nunca recebe esses dados." action={<Button small onClick={()=>open()}><Plus size={15}/> Novo bot</Button>}>
    <div className="bot-list">{detail.bots.map(bot=>{const active=bot.keys.filter(k=>k.status==='active').length;return <article className="bot-card" key={bot.id} aria-label={'Bot '+bot.name}>
      <header><Bot size={20}/><div><b>{bot.is_primary&&bot.name==='Assistente principal'?(detail.workshop.profile?.assistantName||'Lara'):bot.name}</b>{bot.is_primary&&<span className="demo-tag">Principal · responde no WhatsApp</span>}</div></header>
      <dl className="detail-list compact"><div><dt>Provedor</dt><dd>{PROVIDER_LABELS[bot.provider]||bot.provider}</dd></div><div><dt>Modelo</dt><dd>{bot.model||'—'}</dd></div><div><dt>IA</dt><dd>{bot.ai_enabled?'Ativada':'Desativada'}</dd></div><div><dt>Chave do provedor</dt><dd>{bot.is_primary?(bot.has_provider_key?'Cadastrada':'Não cadastrada'):'Só no bot principal'}</dd></div><div><dt>Chaves de integração</dt><dd>{active} {active===1?'ativa':'ativas'}</dd></div><div><dt>Criado</dt><dd>{stamp(bot.created_at)} por {bot.created_by}</dd></div></dl>
      <div className="row-actions"><Button small secondary onClick={()=>open(bot)}>Configurar</Button><Link className="button small" to={masterPath.keys(w.id,bot.id)} go={go}><KeyRound size={15}/> Chaves de integração</Link></div>
    </article>;})}</div>
  </Panel>;
}

export function KeysPage({id,botId,ctx}){
  const {act,setModal,go}=ctx,{detail,error,reload}=useDetail(id,ctx.version);
  if(!detail)return error?<LoadError message={error} retry={reload}/>:<p role="status">Carregando…</p>;
  const bot=detail.bots.find(b=>b.id===botId);
  if(!bot)return <><Banner error={error} retry={reload}/><Empty title="Bot não encontrado">Volte para a lista de bots da empresa.</Empty></>;
  const keysPath=`/workshops/${seg(id)}/bots/${seg(botId)}/keys`;
  const done=()=>setModal(null);
  const reveal=(title,secret)=>setModal({title,locked:true,body:<KeyReveal secret={secret} onDone={done}/>});
  // Resolves after the key is shown and rejects when the server refuses (the caller decides where to show it).
  const issue=rotate=>act(()=>api(keysPath,{rotate}),'',false).then(r=>reveal(rotate?'Nova chave (rotacionada)':'Chave gerada',r.key));
  const askRotate=()=>setModal({title:'Rotacionar chave',body:<ConfirmAction label="Rotacionar agora" onConfirm={()=>issue(true)}><p>Uma nova chave será gerada e <b>todas as chaves ativas deste bot serão revogadas na hora</b>. Integrações que usam a chave antiga deixam de funcionar.</p></ConfirmAction>});
  const askRevoke=key=>setModal({title:'Revogar chave',body:<ConfirmAction label="Revogar chave" onConfirm={()=>act(()=>api(`${keysPath}/${seg(key.id)}/revoke`,{}),'Chave revogada')}><p>A chave <code className="mono">{key.masked}</code> deixará de autenticar imediatamente. Não dá para desfazer.</p></ConfirmAction>});
  return <>
    <Banner error={error} retry={reload}/>
    <p><Link to={masterPath.bots(id)} go={go}>← Bots de {detail.workshop.name}</Link></p>
    <Panel title={`Chaves de integração · ${bot.name}`} detail="Chaves para integrações autenticarem neste bot — não é a chave do provedor de IA. A chave completa aparece uma única vez, ao ser criada. Depois só o prefixo e os últimos caracteres." action={<div className="row-actions"><Button small onClick={()=>issue(false).catch(()=>{})}><Plus size={15}/> Gerar nova chave</Button><Button small secondary onClick={askRotate}><RefreshCw size={15}/> Rotacionar</Button></div>}>
      {bot.keys.length?<Table rows={bot.keys} columns={[["Chave",k=><code className="mono">{k.masked}</code>],["Situação",k=><Badge value={k.status==='active'?'active':'failed'}>{k.status==='active'?'Ativa':'Revogada'}</Badge>],["Criada",k=><>{stamp(k.created_at)}<small>por {k.created_by}</small></>],["Último uso",k=>k.last_used_at?stamp(k.last_used_at):'Nunca usada'],["Ações",k=>k.status==='active'&&<Button small secondary onClick={()=>askRevoke(k)}>Revogar</Button>]]}/>:<Empty title="Nenhuma chave gerada">Gere uma chave para este bot autenticar integrações.</Empty>}
      <p className="muted">Uso: <code className="mono">GET {location.origin}/bot-api/{detail.workshop.slug}/{bot.id}/status</code> com o cabeçalho <code className="mono">Authorization: Bearer &lt;chave&gt;</code>.</p>
    </Panel>
  </>;
}

function IntegrationsTab({id,ctx}){
  const {act,setModal,setToast}=ctx,[google,setGoogle]=useState(null),[calendars,setCalendars]=useState([]),[error,setError]=useState(''),[calendarsError,setCalendarsError]=useState(''),latest=useRef(0);
  const load=useCallback(async()=>{
    const mine=++latest.current;
    try{
      const g=await api(`/workshops/${seg(id)}/google`);
      if(mine!==latest.current)return;
      setGoogle(g);setError('');
      if(!g.connected){setCalendars([]);setCalendarsError('');return;}
      // A failed calendar list is reported, never turned into an empty list: the current calendar stays selectable.
      try{const list=await api(`/workshops/${seg(id)}/google/calendars`);if(mine===latest.current){setCalendars(list.calendars||[]);setCalendarsError('');}}
      catch(e){if(mine===latest.current)setCalendarsError(e.message);}
    }catch(e){if(mine===latest.current)setError(e.message);}
  },[id]);
  useEffect(()=>{load();},[load]);
  if(!google)return error?<LoadError message={error} retry={load}/>:<p role="status">Carregando…</p>;
  const connect=()=>act(()=>api(`/workshops/${seg(id)}/google/connect`,{}),'',false).then(r=>{
    const url=safeUrl(r.url,{allowRelative:false});
    if(!url){setToast({message:'O servidor devolveu um endereço de autorização inválido. A conexão com o Google não foi aberta.',tone:'error'});return;}
    location.href=url;
  }).catch(()=>{});
  const save=change=>act(()=>api(`/workshops/${seg(id)}/google`,change,'PATCH'),'Integração atualizada',false).then(load).catch(()=>{});
  const sync=()=>act(()=>api(`/workshops/${seg(id)}/google/sync`,{}),'',false).then(r=>{if(r.skipped){setToast('Já há uma sincronização em andamento.');return load();}setToast(`Sincronizado: ${r.pushed??0} enviados, ${r.pulled??0} recebidos${r.conflicts?`, ${r.conflicts} conflitos (valeu o MotoBot)`:''}${r.failed?`, ${r.failed} com falha`:''}.`);return load();}).catch(()=>load());
  const disconnect=()=>setModal({title:'Desconectar Google Calendar',body:<ConfirmAction label="Desconectar" onConfirm={()=>act(()=>api(`/workshops/${seg(id)}/google/disconnect`,{}),'').then(r=>{setToast(r?.revoked===false?{message:'Google Calendar desconectado, mas o Google não confirmou a revogação. Remova o acesso do MotoBot em myaccount.google.com/permissions.',tone:'error'}:'Google Calendar desconectado');return load();})}><p>O acesso é revogado e os vínculos entre agendamentos e eventos são apagados. Os eventos já criados no Google permanecem.</p></ConfirmAction>});
  return <Panel title="Google Calendar" detail="Conta, calendário e direção da sincronização são configurados só aqui, por empresa.">
    <Banner error={error} retry={load}/>
    {!google.configured&&<p role="alert" className="error">O servidor não tem as credenciais do Google (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET). Configure-as para poder conectar.</p>}
    {google.connected?<>
      <dl className="detail-list"><div><dt>Situação</dt><dd><Badge value="active">Conectado</Badge></dd></div><div><dt>Conta</dt><dd>{google.account}</dd></div><div><dt>Calendário</dt><dd>{google.calendar}</dd></div><div><dt>Direção</dt><dd>{DIRECTION_LABELS[google.direction]}</dd></div><div><dt>Última sincronização</dt><dd>{google.last_sync_at?stamp(google.last_sync_at):'Ainda não sincronizado'}</dd></div></dl>
      {google.last_error&&<p role="alert" className="error">Última falha: {google.last_error}</p>}
      {calendarsError&&<div role="alert" className="error load-error"><span>Não foi possível listar os calendários do Google: {calendarsError}</span><Button small secondary onClick={load}><RefreshCw size={15}/> Tentar novamente</Button></div>}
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

const ROLE_HINT='Gerente é o dono ou um responsável da oficina. O perfil Administrador é exclusivo da equipe KodeX: só vale para e-mails da lista de administradores KodeX.';

// People of the company. Every change goes through the master API and is refused there when it breaks a rule
// (seat limit, KodeX-only profile, last Gerente); the refusal is shown inside the dialog that asked for it.
// Passwords are read from the form field at submit time and go straight into the request: they are never kept in state.
function UsersTab({id,ctx,segment='oficina'}){
  const {act,setModal}=ctx,base=`/workshops/${seg(id)}/users`,{data,error,reload}=useResource(base);
  if(!data)return <Loading error={error} retry={reload}/>;
  const {users,seats}=data,full=seats.limit!=null&&seats.used>=seats.limit;
  // Closes the dialog on success and reloads the list; a refusal rejects, so the dialog shows it.
  const apply=(request,message)=>act(request,message).then(reload);
  const create=()=>setModal({title:'Novo usuário',body:<Form fields={[
    {key:'name',label:'Nome',autoComplete:'off',maxLength:200},
    {key:'email',label:'E-mail',type:'email',autoComplete:'off',maxLength:254},
    {key:'password',label:'Senha provisória',type:'password',autoComplete:'new-password',hint:'Mínimo de 12 caracteres. Informe-a à pessoa por um canal seguro.'},
    {key:'role',label:'Perfil',options:roleOptions(segment),hint:['drogaria','confeitaria'].includes(segment)?'Gerente \u00e9 o respons\u00e1vel pela loja. Administrador \u00e9 exclusivo da equipe KodeX.':ROLE_HINT}
  ]} initial={{role:'attendant'}} label="Criar usuário" onSubmit={v=>apply(()=>api(base,{name:v.name.trim(),email:v.email.trim(),password:v.password,role:v.role}),'Usuário criado')}/>});
  const changeRole=u=>setModal({title:'Alterar perfil · '+u.name,body:<Form fields={[{key:'role',label:'Perfil',options:roleOptions(segment),hint:['drogaria','confeitaria'].includes(segment)?'Gerente \u00e9 o respons\u00e1vel pela loja. Administrador \u00e9 exclusivo da equipe KodeX.':ROLE_HINT}]} initial={{role:u.role}} label="Salvar perfil" onSubmit={v=>{
    if(v.role===u.role)throw Error('Escolha um perfil diferente do atual.');
    return apply(()=>api(`${base}/${seg(u.id)}`,{role:v.role},'PATCH'),'Perfil atualizado');
  }}/>});
  const toggle=u=>setModal({title:(u.active?'Desativar · ':'Reativar · ')+u.name,body:<ConfirmAction label={u.active?'Desativar usuário':'Reativar usuário'} onConfirm={()=>apply(()=>api(`${base}/${seg(u.id)}`,{active:!u.active},'PATCH'),u.active?'Usuário desativado':'Usuário reativado')}>
    {u.active
      ?<p><b>{u.name}</b> deixa de entrar no sistema e é desconectado(a) de todos os dispositivos agora. Os registros feitos por essa pessoa continuam no histórico.{u.counts_seat&&' A vaga do plano é liberada.'}</p>
      :<p><b>{u.name}</b> volta a poder entrar no sistema.{u.counts_seat&&` Passa a ocupar uma vaga do plano (hoje ${seats.used} de ${seats.limit??'sem limite'} em uso).`}</p>}
  </ConfirmAction>});
  const resetPassword=u=>setModal({title:'Nova senha · '+u.name,body:<Form fields={[{key:'password',label:'Nova senha provisória',type:'password',autoComplete:'new-password',hint:'Mínimo de 12 caracteres. Informe-a à pessoa por um canal seguro.'}]} label="Salvar nova senha" onSubmit={v=>apply(()=>api(`${base}/${seg(u.id)}/password`,{password:v.password}),'Senha redefinida. A pessoa foi desconectada de todos os dispositivos.')}>
    <p className="muted">A pessoa é desconectada de todos os dispositivos e entra com a nova senha. A senha não fica registrada na atividade da empresa.</p>
  </Form>});
  const remove=u=>setModal({title:'Excluir definitivamente · '+u.name,body:<Form fields={[{key:'confirmEmail',label:'Digite o e-mail da pessoa para confirmar',type:'email',autoComplete:'off',hint:u.email}]} label="Excluir definitivamente" onSubmit={v=>{
    if(v.confirmEmail.trim().toLowerCase()!==u.email.toLowerCase())throw Error('Digite o e-mail exato da pessoa para confirmar a exclusão.');
    return apply(()=>api(`${base}/${seg(u.id)}`,{confirmEmail:v.confirmEmail.trim()},'DELETE'),'Usuário excluído definitivamente');
  }}>
    <p><b>{u.name}</b> ({u.email}) será removido de vez: some da lista, sessões e links de senha são revogados, chaves de API criadas pela pessoa são revogadas e o histórico fica sem o nome dela. <b>Não dá para desfazer.</b></p>
  </Form>});
  return <Panel title="Usuários da empresa" detail="Pessoas que entram no sistema da oficina. O Gerente é o dono ou o responsável da oficina." action={<Button small onClick={create}><Plus size={15}/> Novo usuário</Button>}>
    <Banner error={error} retry={reload}/>
    <p className={'seat-meter'+(full?' full':'')}><b>Vagas usadas: {seats.used}{seats.limit==null?' (plano sem limite de usuários)':` de ${seats.limit}`}</b>{full&&<span> · limite do plano atingido</span>}</p>
    <p className="muted">Gerente é o dono ou os responsáveis da oficina; deve haver sempre ao menos um Gerente ativo. Atendente, Mecânico e Estoque são os perfis da equipe. O perfil Administrador é exclusivo da equipe KodeX e não ocupa vaga do plano.</p>
    <Table rows={users} empty="Nenhum usuário cadastrado" columns={[
      ['Nome',u=><b>{u.name}</b>],
      ['E-mail',u=>u.email],
      ['Perfil',u=><>{ROLE_LABELS[u.role]||u.role}{u.role==='admin'&&roleKey(u)==='manager'&&<small>Perfil antigo: age como Gerente</small>}</>],
      ['Situação',u=><Badge value={u.active?'active':'failed'}>{u.active?'Ativo':'Inativo'}</Badge>],
      ['Vaga do plano',u=>!u.counts_seat?'Equipe KodeX':u.active?'Ocupa vaga':'Libera a vaga (inativo)'],
      ['Ações',u=><div className="row-actions"><Button small secondary onClick={()=>changeRole(u)} aria-label={'Alterar perfil de '+u.name}>Alterar perfil</Button><Button small secondary onClick={()=>toggle(u)} aria-label={(u.active?'Desativar ':'Reativar ')+u.name}>{u.active?'Desativar':'Reativar'}</Button><Button small secondary onClick={()=>resetPassword(u)} aria-label={'Definir nova senha de '+u.name}>Definir nova senha</Button><Button small secondary onClick={()=>remove(u)} aria-label={'Excluir definitivamente '+u.name}>Excluir</Button></div>]
    ]}/>
  </Panel>;
}

// The file is a complete copy of the company's database. The link is a real <a href download>, but a plain click goes
// through DownloadLink, which reads the server's refusal (e.g. 429 "Muitos backups seguidos") and shows it in role=alert.
// The id is validated again here even though the route already did.
function BackupPanel({id}){
  return <Panel title="Cópia de segurança" detail="Cópia completa do banco de dados desta empresa (SQLite). Cada download fica registrado na atividade da empresa.">
    <p className="key-warning"><b>Atenção:</b> o arquivo contém dados da empresa, como clientes, conversas, usuários e configurações. Guarde em local seguro, não envie por canais abertos e apague quando não precisar mais.</p>
    {isValidId(id)
      ?<div><DownloadLink path={`/workshops/${seg(id)}/backup`} filename="motobot-backup.sqlite"><Download size={16}/> Baixar backup do banco</DownloadLink></div>
      :<p role="alert" className="error">Identificador de empresa inválido. O download foi bloqueado.</p>}
  </Panel>;
}

// All company settings except the AI ones (they stay on the main bot, tab "Bots e chaves"). The server answers 400 with a
// plain-language reason; it is shown inside the form that sent the change.
function SettingsTab({id,ctx}){
  const {act,data:state}=ctx,path=`/workshops/${seg(id)}/settings`,{data,error,reload}=useResource(path);
  if(!data)return <Loading error={error} retry={reload}/>;
  // A saved change remounts its form with what the server holds now; the other form keeps whatever is being typed.
  const mainKey=JSON.stringify([data.name,data.phone,data.address,data.businessHours,data.closedDates,data.welcome,data.reminderHours,data.followupDays,data.automations,data.stockCheckTimeoutMinutes,data.stockHoldMinutes,data.business]);
  const save=(patch,message)=>act(()=>api(path,patch,'PATCH'),message,false).then(reload);
  const segment=data.profile?.segment||data.business?.segment;
  return <>
    <Banner error={error} retry={reload}/>
    <Panel title="Configuração da empresa" detail="Dados, horários, mensagem de boas-vindas, avisos automáticos e segmento. A inteligência artificial (provedor, chave, modelo e regras) é configurada em “Bots e chaves”.">
      <SettingsForm key={mainKey} settings={data} segments={state.segments} onSubmit={patch=>save(patch,'Configuração salva')}/>
    </Panel>
    {/* Only for a company of the Drogaria segment; it reloads when the segment changes. */}
    {segment==='drogaria'&&<RetailRulesPanel key={segment} id={id} ctx={ctx}/>}
    <BackupPanel id={id}/>
  </>;
}

const REVIEW_KINDS={ai_failure:'Falha da IA',unmatched:'Mensagem não entendida',negative_feedback:'Reclamação do cliente',lesson_suggestion:'Sugestão da Lara'};
const LESSON_MIN=10,LESSON_MAX=400;
const Rows=({rows,empty,columns})=>rows.length?<Table rows={rows} columns={columns}/>:<p className="muted">{empty}</p>;

// What the assistant learned for this company. Individual memories and error reviews only count after a person approves
// them; approving is one click, anything that deletes asks for confirmation inside a dialog.
function LearningTab({id,ctx}){
  const {act,setModal}=ctx,base=`/workshops/${seg(id)}/memory`,{data,error,reload}=useResource(base),[drafts,setDrafts]=useState({}),[failure,setFailure]=useState('');
  if(!data)return <Loading error={error} retry={reload}/>;
  const memories=data.memories||[],reviews=data.reviews||[],lessons=data.lessons||[],knowledge=data.knowledge||[],candidates=data.candidates||[];
  const approved=Object.values(memories.filter(m=>m.status==='approved').reduce((groups,m)=>{const group=groups[m.customer_id]||{id:m.customer_id,customer:m.customer,facts:[]};group.facts.push(m.fact);groups[m.customer_id]=group;return groups;},{}));
  // Resolves when the change and the reload are done (the button stays busy); a refusal stays visible on the page.
  const approve=(path,body,message)=>{setFailure('');return act(()=>api(base+path,body,'PATCH'),message,false).then(reload).catch(e=>setFailure(e.message));};
  const confirm=({title,label,text,path,method,body,message})=>setModal({title,body:<ConfirmAction label={label} onConfirm={async()=>{setFailure('');await act(()=>api(base+path,body,method),message);await reload();}}>{text}</ConfirmAction>});
  const reject=(title,label,path,message,text)=>confirm({title,label,path,method:'PATCH',body:{status:'rejected'},message,text:<p>{text} O item é apagado e não dá para desfazer.</p>});
  const remove=(title,label,path,message,text)=>confirm({title,label,path,method:'DELETE',message,text:<p>{text} Não dá para desfazer.</p>});
  const lessonOf=row=>drafts[row.id]??row.suggested_lesson??'';
  const when=wait=>wait?stamp(wait):'—';
  return <Panel title="Aprendizado da Lara" detail="O conhecimento geral é aprendido automaticamente. Memórias individuais e revisões de erros só passam a valer depois da aprovação de uma pessoa.">
    {failure&&<p role="alert" className="error"><AlertCircle size={18}/>{failure}</p>}
    <Banner error={error} retry={reload}/>
    <p className="quiet-note">A captura ocorre na mesma chamada da resposta da IA, sem uma chamada paga adicional. O modelo não é treinado com as conversas: o que a Lara aprende entra como contexto das próximas respostas.</p>

    <h3>Revisões de erros e sugestões aguardando aprovação</h3>
    <Rows rows={reviews} empty="Nenhuma revisão aguardando aprovação." columns={[
      ['Situação',row=><div className="description-cell"><b>{REVIEW_KINDS[row.kind]||row.kind}</b>{row.customer&&<small>{row.customer}</small>}{row.trigger_text&&<p>Cliente: {row.trigger_text}</p>}{row.reply_text&&<p>Lara: {row.reply_text}</p>}{row.detail&&<small>{row.detail}</small>}<small>{when(row.created_at)}</small></div>],
      ['Orientação para a Lara',row=><div className="lesson-edit"><textarea rows={4} maxLength={LESSON_MAX} aria-label="Orientação aprovada para a Lara" placeholder="Explique, sem dados pessoais, como a Lara deve agir numa situação parecida." value={lessonOf(row)} onChange={e=>setDrafts(current=>({...current,[row.id]:e.target.value}))}/><small>{lessonOf(row).length}/{LESSON_MAX} caracteres · mínimo {LESSON_MIN}</small></div>],
      ['Revisão',row=><div className="row-actions"><Button small onClick={()=>approve('/reviews/'+seg(row.id),{status:'approved',lesson:lessonOf(row).trim()},'Orientação aprovada para a Lara')} disabled={lessonOf(row).trim().length<LESSON_MIN} reason={`Escreva uma orientação de ${LESSON_MIN} a ${LESSON_MAX} caracteres.`}>Aprovar</Button><Button small secondary onClick={()=>reject('Descartar revisão','Descartar revisão','/reviews/'+seg(row.id),'Revisão descartada','A revisão deixa de aparecer e nada é aprendido com ela.')}>Descartar</Button></div>]
    ]}/>

    <h3>Orientações aprovadas</h3>
    <Rows rows={lessons} empty="Nenhuma orientação aprovada ainda." columns={[
      ['Orientação',row=><div className="description-cell">{row.lesson}</div>],
      ['Aprovada',row=>when(row.reviewed_at)],
      ['Ações',row=><Button small secondary onClick={()=>remove('Remover orientação','Remover orientação','/lessons/'+seg(row.id),'Orientação removida','A Lara deixa de usar esta orientação nas próximas respostas.')}>Remover</Button>]
    ]}/>

    <h3>Memórias individuais aguardando aprovação</h3>
    <Rows rows={memories.filter(m=>m.status==='pending')} empty="Nenhuma memória individual aguardando aprovação." columns={[
      ['Cliente',row=><b>{row.customer}</b>],
      ['Informação sugerida',row=><div className="description-cell">{row.fact}</div>],
      ['Recebida',row=>when(row.updated_at)],
      ['Revisão',row=><div className="row-actions"><Button small onClick={()=>approve('/memories/'+seg(row.id),{status:'approved'},'Memória aprovada')}>Aprovar</Button><Button small secondary onClick={()=>reject('Rejeitar memória','Rejeitar memória','/memories/'+seg(row.id),'Memória rejeitada',`A informação sugerida sobre ${row.customer} não será usada.`)}>Rejeitar</Button></div>]
    ]}/>

    <h3>Memórias individuais aprovadas</h3>
    <Rows rows={approved} empty="Nenhuma memória individual em uso." columns={[
      ['Cliente',row=><b>{row.customer}</b>],
      ['Informações em uso',row=><div className="description-cell">{row.facts.map((fact,i)=><p key={i}>{fact}</p>)}</div>],
      ['Ações',row=><Button small secondary onClick={()=>remove('Apagar memória individual','Apagar memória','/customers/'+seg(row.id),'Memória individual apagada',`Tudo o que a Lara guardou sobre ${row.customer} é apagado.`)}>Apagar</Button>]
    ]}/>

    <h3>Conhecimento geral aprendido automaticamente</h3>
    <Rows rows={knowledge} empty="Nenhum conhecimento geral aprendido ainda." columns={[
      ['Conhecimento',row=><div className="description-cell">{row.fact}</div>],
      ['Aprendido',row=>when(row.approved_at)],
      ['Ações',row=><Button small secondary onClick={()=>remove('Remover conhecimento','Remover conhecimento','/knowledge/'+seg(row.id),'Conhecimento removido','A Lara deixa de usar este conhecimento nas próximas respostas.')}>Remover</Button>]
    ]}/>

    {candidates.length>0&&<>
      <h3>Sugestões gerais antigas aguardando aprovação</h3>
      <Table rows={candidates} columns={[
        ['Sugestão',row=><div className="description-cell">{row.fact}</div>],
        ['Recebida',row=>when(row.created_at)],
        ['Revisão',row=><div className="row-actions"><Button small onClick={()=>approve('/candidates/'+seg(row.id),{status:'approved'},'Conhecimento aprovado para esta empresa')}>Aprovar</Button><Button small secondary onClick={()=>reject('Rejeitar sugestão','Rejeitar sugestão','/candidates/'+seg(row.id),'Sugestão rejeitada','A sugestão geral não será usada.')}>Rejeitar</Button></div>]
      ]}/>
    </>}
  </Panel>;
}

// The company's audit trail in workshop language. The technical code stays one click away.
function ActivityTab({id}){
  const {data,error,reload}=useResource(`/workshops/${seg(id)}/audit`);
  if(!data)return <Loading error={error} retry={reload}/>;
  return <Panel title="Atividade da empresa" detail="Os últimos 100 eventos registrados no sistema desta empresa, do mais recente ao mais antigo." action={<Button small secondary onClick={reload}><RefreshCw size={15}/> Atualizar</Button>}>
    <Banner error={error} retry={reload}/>
    <Rows rows={groupAudit(data.audit||[])} empty="Nenhuma atividade registrada ainda." columns={[
      ['Quando',a=>a.count>1?<>{stamp(a.created_at)}<small>desde {stamp(a.since)}</small></>:stamp(a.created_at)],
      ['O que aconteceu',a=>{const detail=auditDetail(a.action,a.entity);return <><b>{auditLabel(a.action)}</b>{detail&&<small className="audit-detail">{detail}</small>}{a.count>1&&<small className="audit-count">{a.count} vezes seguidas</small>}<details className="audit-tech"><summary>Detalhes técnicos</summary><code className="mono">{a.action}</code>{a.entity&&<code className="mono">{a.entity}</code>}</details></>;}],
      ['Quem',a=>auditActor(a.actor,[],a.actor_name)]
    ]}/>
  </Panel>;
}

export function CompanyPage({id,tab,ctx}){
  const {detail,error,reload}=useDetail(id,ctx.version);
  if(!detail)return error?<LoadError message={error} retry={reload}/>:<p role="status">Carregando…</p>;
  return <>
    <Banner error={error} retry={reload}/>
    <p className="back-link"><Link to={masterPath.workshops()} go={ctx.go}>← Empresas</Link></p>
    <Tabs id={id} tab={tab} go={ctx.go}/>
    {tab==='summary'&&<SummaryTab detail={detail} ctx={ctx}/>}
    {tab==='bots'&&<BotsTab detail={detail} ctx={ctx}/>}
    {tab==='integrations'&&<IntegrationsTab id={id} ctx={ctx}/>}
    {tab==='users'&&<UsersTab id={id} ctx={ctx} segment={detail.workshop?.segment||'oficina'}/>}
    {tab==='settings'&&<SettingsTab id={id} ctx={ctx}/>}
    {tab==='learning'&&<LearningTab id={id} ctx={ctx}/>}
    {tab==='activity'&&<ActivityTab id={id}/>}
  </>;
}
