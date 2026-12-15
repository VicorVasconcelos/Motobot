import React,{useCallback,useEffect,useRef,useState} from 'react';
import {AlertCircle,CheckCircle2,RefreshCw} from 'lucide-react';
import {Badge,Button,ConfirmAction,Panel} from './components';
import {api} from './api';
import {masterPath,seg} from './masterRoutes';
import {DEMO_NOTICE,demoState} from './retailForm';

const ENDPOINT='/demo/drogaria-nacional';

export function MasterDemo({go,setModal}){
  const [view,setView]=useState(null),[error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const latest=useRef(0),state=demoState(view);
  const reload=useCallback(async()=>{
    const mine=++latest.current;
    try{const next=await api(ENDPOINT);if(mine===latest.current){setView(next);setError('');}}
    catch(e){if(mine===latest.current)setError(e.message);}
  },[]);
  useEffect(()=>{reload();return()=>{latest.current+=1;};},[reload]);

  async function seed(reapply=false){
    setBusy(true);setError('');setMessage('');
    try{
      const next=await api(ENDPOINT,reapply?{reapply:true}:{});
      setView(next);setMessage(next.message||'Demonstração atualizada.');
    }catch(e){setError(e.message);}
    finally{setBusy(false);}
  }
  function confirmReapply(){
    setModal?.({title:'Reaplicar modelo da Drogaria Nacional',body:<ConfirmAction label="Reaplicar modelo" onConfirm={()=>seed(true)}><p>Isto SOBRESCREVE a marca e as regras da drogaria com o modelo original. Edições feitas no painel serão perdidas.</p></ConfirmAction>});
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
        {view.exists&&view.company?.id&&<div className="retail-demo-links">
          <a className="button secondary small" href={masterPath.company(seg(view.company.id))} onClick={openCompany}>Abrir empresa no mestre</a>
        </div>}
        <div className="row-actions">
          {!view.exists&&<Button type="button" busy={busy} onClick={()=>seed(false)}>Criar Drogaria Nacional (demonstração)</Button>}
          {view.exists&&<Button type="button" small secondary busy={busy} onClick={confirmReapply}>Reaplicar modelo</Button>}
          <Button type="button" small secondary disabled={busy} onClick={reload}><RefreshCw size={15}/> Atualizar estado</Button>
        </div>
        {message&&<p role="status" className="success"><CheckCircle2 size={17}/>{message}</p>}
      </>}
    </div>
  </Panel>;
}