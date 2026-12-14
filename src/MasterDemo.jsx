import React,{useCallback,useEffect,useRef,useState} from 'react';
import {AlertCircle,ArrowUpRight,CheckCircle2,Copy,RefreshCw} from 'lucide-react';
import {Badge,Button,ConfirmAction,Panel} from './components';
import {api} from './api';
import {masterPath,seg} from './masterRoutes';
import {DEMO_NOTICE,demoState} from './retailForm';

const ENDPOINT='/demo/drogaria-nacional';

function publicUrl(path){
  return typeof path==='string'&&/^\/w\/[a-z0-9-]+\/apresentacao$/.test(path)?new URL(path,location.origin).href:'';
}

export function MasterDemo({go,setModal}){
  const [view,setView]=useState(null),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[copied,setCopied]=useState(false),[copyFailed,setCopyFailed]=useState(false);
  const latest=useRef(0),linkRef=useRef(null),state=demoState(view),href=publicUrl(view?.url);
  const reload=useCallback(async()=>{
    const mine=++latest.current;
    try{const next=await api(ENDPOINT);if(mine===latest.current){setView(next);setError('');}}
    catch(e){if(mine===latest.current)setError(e.message);}
  },[]);
  useEffect(()=>{reload();return()=>{latest.current+=1;};},[reload]);
  useEffect(()=>{if(!copied)return;const timer=setTimeout(()=>setCopied(false),3500);return()=>clearTimeout(timer);},[copied]);

  async function seed(reapply=false){
    setBusy(true);setError('');setMessage('');setCopyFailed(false);
    try{
      const next=await api(ENDPOINT,reapply?{reapply:true}:{});
      setView(next);setMessage(next.message||'Demonstração atualizada.');
    }catch(e){setError(e.message);}
    finally{setBusy(false);}
  }
  function confirmReapply(){
    setModal?.({title:'Reaplicar modelo da Drogaria Nacional',body:<ConfirmAction label="Reaplicar modelo" onConfirm={()=>seed(true)}><p>Isto SOBRESCREVE a apresentação e as regras da drogaria com o modelo original. Edições feitas no painel serão perdidas.</p></ConfirmAction>});
  }
  async function copyLink(){
    if(!href)return;
    try{await navigator.clipboard.writeText(href);setCopied(true);setCopyFailed(false);}
    catch{
      setCopied(false);setCopyFailed(true);
      const selection=window.getSelection?.(),range=document.createRange();
      if(selection&&linkRef.current){range.selectNodeContents(linkRef.current);selection.removeAllRanges();selection.addRange(range);}
    }
  }
  function openCompany(event){
    if(!view?.company?.id)return;
    event.preventDefault();go(masterPath.company(seg(view.company.id)));
  }

  return <Panel title="Demonstração: Drogaria Nacional" detail="Cria a empresa demo pelo mesmo fluxo de provisionamento de “Nova empresa”, sem criar usuários, clientes ou pedidos.">
    <div className="retail-demo">
      {!view&&!error&&<p role="status">Consultando a demonstração…</p>}
      {error&&<div role="alert" className="error"><AlertCircle size={18}/><span>{error}</span><Button type="button" small secondary onClick={reload}><RefreshCw size={15}/> Tentar novamente</Button></div>}
      {view&&<>
        <div className="retail-demo-status"><span>Situação</span><Badge value={state.badge}>{state.label}</Badge>{state.detail&&<span className="retail-demo-access">{state.detail}</span>}</div>
        <p className="key-warning retail-demo-notice">{DEMO_NOTICE}</p>
        {view.exists&&<div className="retail-demo-links">
          {href&&<code className="mono pres-url" ref={linkRef}>{href}</code>}
          {href&&<a className="button small" href={href} target="_blank" rel="noopener noreferrer">Abrir página<span className="sr-only"> (abre em uma nova aba)</span><ArrowUpRight size={15}/></a>}
          {href&&<Button type="button" small secondary onClick={copyLink}><Copy size={15}/>{copied?'Link copiado':'Copiar link'}</Button>}
          {view.company?.id&&<a className="button secondary small" href={masterPath.company(seg(view.company.id))} onClick={openCompany}>Abrir empresa no mestre</a>}
        </div>}
        <div className="row-actions">
          {!view.exists&&<Button type="button" busy={busy} onClick={()=>seed(false)}>Criar Drogaria Nacional (demonstração)</Button>}
          {view.exists&&<Button type="button" small secondary busy={busy} onClick={confirmReapply}>Reaplicar modelo</Button>}
          <Button type="button" small secondary disabled={busy} onClick={reload}><RefreshCw size={15}/> Atualizar estado</Button>
        </div>
        {message&&<p role="status" className="success"><CheckCircle2 size={17}/>{message}</p>}
        {copyFailed&&<p role="alert" className="error"><AlertCircle size={17}/>Não foi possível copiar automaticamente. O link está selecionado: copie com Ctrl+C.</p>}
      </>}
    </div>
  </Panel>;
}