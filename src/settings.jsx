import React,{useEffect,useState} from 'react';
import {Radio,CheckCircle2,RefreshCw,ArrowUpRight,ShieldCheck,Unlink,Play,AlertTriangle} from 'lucide-react';
import {api} from './api';
import {Button,Badge,Panel,ConfirmAction} from './components';
import {can} from './permissions';
// The AI provider, key, model, persona and reply scope are set only in the master panel; this page never reads or sends them.
// The company data, hours and services are kept on the Empresa and Serviços pages; everything else is in the master panel.

const RESTART_STATES=['qr','error','starting','authenticating'];

// Disconnecting stops the assistant right away and unlinks this connected
// device. Whoever may connect (attendant, manager, KodeX) may disconnect.
function DisconnectWhatsApp({act,setModal,onDisconnected}){
  const open=()=>setModal({title:'Desconectar o WhatsApp?',body:<ConfirmAction label="Desconectar WhatsApp" onConfirm={async()=>{const status=await act(()=>api('/whatsapp/disconnect',{}),'WhatsApp desconectado. A Lara parou de responder por aqui.');if(status&&onDisconnected)onDisconnected(status);setModal(null);}}>
    <p>A Lara para de responder e de enviar mensagens neste número na hora.</p>
    <p>Conversas, clientes, encomendas e cadastros ficam guardados no sistema, sem apagar nada. O WhatsApp do celular continua funcionando normalmente: só este aparelho conectado é removido.</p>
    <p>Para voltar a atender por aqui, será preciso conectar de novo e ler um novo QR code.</p>
  </ConfirmAction>});
  return <Button secondary onClick={open}><Unlink size={16}/> Desconectar WhatsApp</Button>;
}

// Whoever answers the customers (attendant, manager, KodeX) reads the QR code and reconnects here.
// There is no configuration on this page: the assistant and the automatic replies belong to the master panel.
export function Connections({d,act,setModal}){
  const [wa,setWa]=useState(d.whatsapp||{status:'disconnected'}),[busy,setBusy]=useState(false),[error,setError]=useState(''),waAllowed=!d.modules||d.modules.includes('whatsapp'),allowed=can(d.user,'whatsappConnect');
  useEffect(()=>{if(!waAllowed||!allowed)return;let live=true;const refresh=()=>api('/whatsapp').then(r=>{if(live)setWa(r);}).catch(()=>{});refresh();const t=setInterval(refresh,4000);return()=>{live=false;clearInterval(t);};},[waAllowed,allowed]);
  async function connect(){setBusy(true);setError('');try{setWa(await api('/whatsapp/'+(RESTART_STATES.includes(wa.status)?'restart':'start'),{}));}catch(e){setError(e.message);}finally{setBusy(false);}}
  async function resume(){setBusy(true);setError('');try{setWa(await api('/whatsapp/resume',{}));}catch(e){setError(e.message);}finally{setBusy(false);}}
  if(!allowed)return <><div className="page-heading"><div><span className="eyebrow">Atendimento conectado</span><h1>WhatsApp</h1></div></div><Panel title="Acesso restrito"><p>A conexão do WhatsApp é feita pelo atendimento e pelo gerente da empresa.</p></Panel></>;
  const starting=['starting','authenticating'].includes(wa.status);
  return <><div className="page-heading"><div><span className="eyebrow">Atendimento conectado</span><h1>WhatsApp</h1><p>Leia o QR code com o WhatsApp do telefone da empresa para conectar o atendimento.</p></div><Badge value={wa.status}>{wa.status==='ready'?'Conectado':wa.status==='syncing'?'Sincronizando':wa.status==='paused'?'Atendimento pausado':null}</Badge></div>{error&&<p role="alert" className="error">{error}</p>}
    {waAllowed?<Panel title="Conectar WhatsApp" detail="Abra o WhatsApp no celular e leia o código abaixo."><div className="qr-space">{wa.qr?<><img className="qr" src={wa.qr} alt="QR code para conectar o WhatsApp da empresa"/><b>Aponte a câmera pelo WhatsApp</b><p>No celular: Configurações → Dispositivos conectados → Conectar dispositivo.</p></>:wa.status==='syncing'?<><div className="connection-placeholder pulse"><Radio size={46} strokeWidth={1.2}/></div><h3>Sincronizando conversas…</h3><p>{wa.name} · +{wa.number}</p><small>As conversas antigas estão sendo carregadas e a Lara ainda não está respondendo, para não responder conversa antiga como se fosse nova. Aguarde sair deste estado antes de testar.</small></>:wa.status==='paused'?<><div className="connection-placeholder"><AlertTriangle size={42}/></div><h3>Atendimento pausado por segurança</h3><p>{wa.name} · +{wa.number}</p><small>{wa.pausedReason||'A Lara foi pausada automaticamente. Confira as conversas e reative o atendimento.'}</small></>:wa.status==='ready'?<><div className="connection-success"><CheckCircle2 size={42}/></div><h3>WhatsApp conectado</h3><p>{wa.name} · +{wa.number}</p><small>A sessão é restaurada após reiniciar o servidor.</small>{wa.syncHeldExisting>0&&<small>{wa.syncHeldExisting} {wa.syncHeldExisting===1?'mensagem de conversa existente chegou':'mensagens de conversas existentes chegaram'} durante a sincronização e não {wa.syncHeldExisting===1?'foi respondida':'foram respondidas'} automaticamente. Confira no WhatsApp.</small>}</>:<><div className={'connection-placeholder '+(starting?'pulse':'')}><Radio size={46} strokeWidth={1.2}/></div><h3>{starting?'Preparando a conexão…':'Pronto para conectar.'}</h3><p>Clique em conectar para gerar o QR code.</p></>}</div>{wa.error&&<p className="error" role="alert">{wa.error}</p>}
      <div className="row-actions">{wa.status==='paused'?<Button busy={busy} disabled={busy} reason="Aguarde a reativação terminar." onClick={resume}><Play size={16}/>Reativar atendimento</Button>:<Button busy={busy} disabled={busy||wa.status==='syncing'} reason={wa.status==='syncing'?'Aguarde a sincronização das conversas terminar.':'Aguarde a conexão em andamento terminar.'} onClick={connect}><RefreshCw size={16}/>{wa.status==='ready'?'Verificar conexão':wa.status==='syncing'?'Sincronizando…':wa.qr?'Gerar novo QR code':'Conectar WhatsApp'}</Button>}{['ready','syncing','paused','starting','authenticating','qr'].includes(wa.status)&&<DisconnectWhatsApp act={act} setModal={setModal} onDisconnected={setWa}/>}</div>
      </Panel>:<Panel title="WhatsApp não incluído no plano"><p>A conexão de mensagens pode ser liberada pela administração da plataforma.</p></Panel>}
    <p className="quiet-note"><ShieldCheck size={16}/> A assistente já vem configurada para a sua empresa. Para qualquer ajuste, fale com a equipe de suporte.</p></>;
}

// KodeX area (/configuracoes): everything that used to live here is now in the master panel.
export function SettingsPage({d,act,setModal,go}){
  const ready=d.whatsapp?.status==='ready',syncing=d.whatsapp?.status==='syncing',paused=d.whatsapp?.status==='paused';
  return <><div className="page-heading"><div><span className="eyebrow">Área exclusiva KodeX</span><h1>Configurações</h1><p>As configurações da empresa ficam no Painel mestre. O cliente não vê esta área.</p></div></div>
    <div className="connection-grid"><Panel title="Painel mestre" detail="Usuários e perfis, aprendizado da Lara, configuração completa da assistente, backup e atividade de cada empresa."><p className="quiet-note"><ShieldCheck size={16}/> Dados da empresa, horários e serviços são mantidos pela própria empresa nas páginas Empresa e Serviços.</p><div className="row-actions"><a className="button" href="/master/" target="_blank" rel="noopener noreferrer">Abrir Painel mestre <ArrowUpRight size={15}/><span className="sr-only"> (abre em nova aba)</span></a></div></Panel>
      <Panel title="WhatsApp da empresa" detail="Conexão do número usado no atendimento."><p><span className={'status-pill '+(ready||syncing||paused?'online':'offline')}><span className={'status-dot '+(ready||syncing||paused?'online':'offline')}/>{ready?'WhatsApp conectado':syncing?'WhatsApp sincronizando conversas':paused?'Atendimento pausado por segurança':'WhatsApp desconectado'}</span></p><div className="row-actions"><Button secondary onClick={()=>go('connections')}><Radio size={16}/> Abrir WhatsApp</Button><DisconnectWhatsApp act={act} setModal={setModal}/></div><p className="quiet-note">Desconectar para a Lara na hora e remove este aparelho conectado: será preciso ler um novo QR code para voltar a atender.</p></Panel></div></>;
}
