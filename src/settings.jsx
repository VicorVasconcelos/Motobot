import React,{useEffect,useState} from 'react';
import {Radio,CheckCircle2,RefreshCw,ArrowUpRight,ShieldCheck,Unlink} from 'lucide-react';
import {api} from './api';
import {Button,Badge,Panel,ConfirmAction} from './components';
import {can} from './permissions';
// The AI provider, key, model, persona and reply scope are set only in the master panel; this page never reads or sends them.
// The company data, hours and services are kept on the Empresa and Serviços pages; everything else is in the master panel.

const RESTART_STATES=['qr','error','starting','authenticating'];

// Unlinking forgets the saved WhatsApp session. Only KodeX does it, and only after confirming in a dialog.
function UnlinkNumber({act,setModal}){
  const open=()=>setModal({title:'Desvincular número do WhatsApp',body:<ConfirmAction label="Desvincular número" onConfirm={async()=>{await act(()=>api('/whatsapp/disconnect',{}),'Número desvinculado do WhatsApp');setModal(null);}}>
    <p>O número deixa de receber e responder mensagens por este sistema e a sessão salva é apagada.</p>
    <p>Para atender de novo será preciso ler um novo QR code. Use somente quando o número da empresa for trocado ou a conexão estiver presa.</p>
  </ConfirmAction>});
  return <Button secondary onClick={open}><Unlink size={16}/> Desvincular número</Button>;
}

// Whoever answers the customers (attendant, manager, KodeX) reads the QR code and reconnects here.
// There is no configuration on this page: the assistant and the automatic replies belong to the master panel.
export function Connections({d,act,setModal}){
  const [wa,setWa]=useState(d.whatsapp||{status:'disconnected'}),[busy,setBusy]=useState(false),[error,setError]=useState(''),waAllowed=!d.modules||d.modules.includes('whatsapp'),allowed=can(d.user,'whatsappConnect'),unlink=can(d.user,'whatsappUnlink');
  useEffect(()=>{if(!waAllowed||!allowed)return;let live=true;const refresh=()=>api('/whatsapp').then(r=>{if(live)setWa(r);}).catch(()=>{});refresh();const t=setInterval(refresh,4000);return()=>{live=false;clearInterval(t);};},[waAllowed,allowed]);
  async function connect(){setBusy(true);setError('');try{setWa(await api('/whatsapp/'+(RESTART_STATES.includes(wa.status)?'restart':'start'),{}));}catch(e){setError(e.message);}finally{setBusy(false);}}
  if(!allowed)return <><div className="page-heading"><div><span className="eyebrow">Atendimento conectado</span><h1>WhatsApp</h1></div></div><Panel title="Acesso restrito"><p>A conexão do WhatsApp é feita pelo atendimento e pelo gerente da oficina.</p></Panel></>;
  const starting=['starting','authenticating'].includes(wa.status);
  return <><div className="page-heading"><div><span className="eyebrow">Atendimento conectado</span><h1>WhatsApp</h1><p>Leia o QR code com o WhatsApp do telefone da empresa para conectar o atendimento.</p></div><Badge value={wa.status}>{wa.status==='ready'?'Conectado':null}</Badge></div>{error&&<p role="alert" className="error">{error}</p>}
    {waAllowed?<Panel title="Conectar WhatsApp" detail="Abra o WhatsApp no celular e leia o código abaixo."><div className="qr-space">{wa.qr?<><img className="qr" src={wa.qr} alt="QR code para conectar o WhatsApp da empresa"/><b>Aponte a câmera pelo WhatsApp</b><p>No celular: Configurações → Dispositivos conectados → Conectar dispositivo.</p></>:wa.status==='ready'?<><div className="connection-success"><CheckCircle2 size={42}/></div><h3>WhatsApp conectado</h3><p>{wa.name} · +{wa.number}</p><small>A sessão é restaurada após reiniciar o servidor.</small></>:<><div className={'connection-placeholder '+(starting?'pulse':'')}><Radio size={46} strokeWidth={1.2}/></div><h3>{starting?'Preparando a conexão…':'Pronto para conectar.'}</h3><p>Clique em conectar para gerar o QR code.</p></>}</div>{wa.error&&<p className="error" role="alert">{wa.error}</p>}
      <div className="row-actions"><Button busy={busy} disabled={busy} reason="Aguarde a conexão em andamento terminar." onClick={connect}><RefreshCw size={16}/>{wa.status==='ready'?'Verificar conexão':wa.qr?'Gerar novo QR code':'Conectar WhatsApp'}</Button>{unlink&&<UnlinkNumber act={act} setModal={setModal}/>}</div>
      {unlink&&<p className="quiet-note">Desvincular o número é exclusivo da equipe KodeX: o aparelho é desconectado e um novo QR code passa a ser necessário.</p>}</Panel>:<Panel title="WhatsApp não incluído no plano"><p>A conexão de mensagens pode ser liberada pela administração da plataforma.</p></Panel>}
    <p className="quiet-note"><ShieldCheck size={16}/> A assistente já vem configurada para a sua empresa. Para qualquer ajuste, fale com a equipe de suporte.</p></>;
}

// KodeX area (/configuracoes): everything that used to live here is now in the master panel.
export function SettingsPage({d,act,setModal,go}){
  const ready=d.whatsapp?.status==='ready';
  return <><div className="page-heading"><div><span className="eyebrow">Área exclusiva KodeX</span><h1>Configurações</h1><p>As configurações da empresa ficam no Painel mestre. O cliente não vê esta área.</p></div></div>
    <div className="connection-grid"><Panel title="Painel mestre" detail="Usuários e perfis, aprendizado da Lara, configuração completa da assistente, demonstração, backup e atividade de cada empresa."><p className="quiet-note"><ShieldCheck size={16}/> Dados da empresa, horários e serviços são mantidos pela própria oficina nas páginas Empresa e Serviços.</p><div className="row-actions"><a className="button" href="/master/" target="_blank" rel="noopener noreferrer">Abrir Painel mestre <ArrowUpRight size={15}/><span className="sr-only"> (abre em nova aba)</span></a></div></Panel>
      <Panel title="WhatsApp da empresa" detail="Conexão do número usado no atendimento."><p><span className={'status-pill '+(ready?'online':'offline')}><span className={'status-dot '+(ready?'online':'offline')}/>{ready?'WhatsApp conectado':'WhatsApp desconectado'}</span></p><div className="row-actions"><Button secondary onClick={()=>go('connections')}><Radio size={16}/> Abrir WhatsApp</Button><UnlinkNumber act={act} setModal={setModal}/></div><p className="quiet-note">Desvincular o número apaga a sessão salva: será preciso ler um novo QR code para voltar a atender.</p></Panel></div></>;
}
