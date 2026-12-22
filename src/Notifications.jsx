import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Bell,CheckCheck,X,MessageSquare,BellRing,Volume2,VolumeX} from 'lucide-react';
import {stamp} from './api';
import {can} from './permissions';
import {flowNotification,sortNotifications} from './stockCheck';
import {handoffAlerts,shouldSystemNotify,shouldRepeatSound,shouldRequestPermission,alertUiState,systemTag,SOUND_REPEAT_MS,MAX_VISIBLE} from './handoffAlerts';

// Notifications are derived from data the app already loads: no new table, and
// read marks are kept per user in this browser. A changed state creates a new key,
// so an item that worsens (more unread messages, lower stock) shows up again.
export function buildNotifications(d){
  const items=[];
  for(const c of (d.conversations||[]).filter(x=>x.unread>0&&!x.is_demo))items.push({key:`unread:${c.id}:${c.unread}`,page:'inbox',title:`${c.unread} ${c.unread===1?'mensagem nova':'mensagens novas'} de ${c.customer}`,detail:c.preview||'',at:c.updated_at});
  for(const a of handoffAlerts(d))items.push({key:a.key,page:'inbox',conversationId:a.conversationId,urgent:true,title:`Cliente aguardando atendimento: ${a.customer}`,detail:a.reason,at:a.at});
  for(const f of (d.serviceFlows||[]).filter(x=>x.status==='stock_pending'&&!x.is_demo))items.push(flowNotification(f));
  for(const q of (d.quotes||[]).filter(x=>x.status==='analysis'&&!x.is_demo))items.push({key:`quote:${q.id}`,page:'quotes',title:`Solicitação de orçamento ${q.code}`,detail:`${q.customer} · ${q.description.slice(0,70)}`,at:q.created_at});
  for(const p of (d.parts||[]).filter(x=>!x.is_demo&&x.available<=x.minimum))items.push({key:`stock:${p.id}:${p.available}`,page:'stock',title:'Estoque no mínimo',detail:`${p.name} · disponível ${p.available} (mínimo ${p.minimum})`,at:''});
  if(d.whatsapp&&d.whatsapp.status!=='ready'&&(!d.modules||d.modules.includes('whatsapp'))&&can(d.user,'whatsappConnect')){
    const waStatus=d.whatsapp.status;
    const notice=waStatus==='syncing'?{title:'WhatsApp sincronizando conversas',detail:'A Lara ainda não está respondendo. Aguarde terminar de carregar na tela de WhatsApp.'}
      :waStatus==='awaiting_activation'?{title:'WhatsApp aguardando ativação',detail:'As conversas carregaram e a Lara ainda não está respondendo. Confira e ative o atendimento na tela de WhatsApp.',urgent:true}
      :waStatus==='paused'?{title:'Atendimento da Lara pausado',detail:'Pausa automática de segurança. Confira as conversas e reative na tela de WhatsApp.',urgent:true}
      :{title:'WhatsApp desconectado',detail:'Abra WhatsApp para ler o QR code e reconectar.'};
    items.push({key:`whatsapp:${waStatus}`,page:'connections',at:'',...notice});
  }
  return sortNotifications(items);
}

const readKey=user=>`motobot:notifications-read:${user}`;
const seenKey=user=>`motobot:handoff-seen:${user}`;
const soundKey=user=>`motobot:handoff-sound:${user}`;
function loadSet(key){try{return new Set(JSON.parse(localStorage.getItem(key)||'[]'));}catch{return new Set();}}
function saveSet(key,set){try{localStorage.setItem(key,JSON.stringify([...set].slice(-300)));}catch{}}
const loadRead=user=>loadSet(readKey(user));

// Som gerado por WebAudio (sem arquivo): dois tons curtos. Só toca depois que o
// usuário ativa os alertas (interação), respeitando a política de autoplay.
let audioCtx=null;
export function beep(){
  try{
    audioCtx=audioCtx||new (window.AudioContext||window.webkitAudioContext)();
    if(audioCtx.state==='suspended')audioCtx.resume();
    [880,1174].forEach((freq,i)=>{
      const osc=audioCtx.createOscillator(),gain=audioCtx.createGain(),start=audioCtx.currentTime+i*0.16;
      osc.frequency.value=freq;gain.gain.setValueAtTime(0.0001,start);
      gain.gain.exponentialRampToValueAtTime(0.18,start+0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001,start+0.15);
      osc.connect(gain).connect(audioCtx.destination);osc.start(start);osc.stop(start+0.16);
    });
  }catch{}
}
const permission=()=>('Notification' in window?Notification.permission:'unsupported');

// Relê a permissão real do navegador: ao montar, ao focar a janela e ao voltar
// para a aba. Liberar a notificação manualmente nas configurações do navegador
// faz o aviso de bloqueio sumir sem recarregar a página.
function useNotificationPermission(){
  const [perm,setPerm]=useState(permission);
  useEffect(()=>{
    const reread=()=>setPerm(permission());
    reread();
    window.addEventListener('focus',reread);
    document.addEventListener('visibilitychange',reread);
    return()=>{window.removeEventListener('focus',reread);document.removeEventListener('visibilitychange',reread);};
  },[]);
  return [perm,setPerm];
}
const soundOn=userId=>{try{return localStorage.getItem(soundKey(userId))==='1';}catch{return false;}};

// Ativação com contexto: o clique chama Notification.requestPermission() como
// primeira ação (gesto do usuário, exigência do navegador) e liga o som.
// Nunca pede no carregamento da página: sem gesto o prompt não aparece.
export function AlertActivation({userId,compact=false}){
  const [perm,setPerm]=useNotificationPermission();
  const [sound,setSound]=useState(()=>soundOn(userId));
  const ui=alertUiState({permission:perm,sound});
  const setSoundPref=value=>{setSound(value);try{localStorage.setItem(soundKey(userId),value?'1':'0');}catch{}};
  async function activate(){
    // requestPermission primeiro, ainda dentro do gesto do clique.
    let next=permission();
    if(shouldRequestPermission(next)&&'Notification' in window){
      try{next=await Notification.requestPermission();}catch{next=permission();}
    }
    setPerm(next);setSoundPref(true);beep();
  }
  if(ui.state==='activated')return compact?null:<p className="notify-alerts-ok"><BellRing size={14}/> Alertas sonoros e do sistema ativados — cliente aguardando avisa mesmo com a janela minimizada. <button type="button" className="text-button" onClick={()=>setSoundPref(false)}><VolumeX size={14}/> Desligar som</button></p>;
  return <div className="notify-alerts">
    <button type="button" className="button small" onClick={activate}><Volume2 size={15}/> Ativar alertas sonoros</button>
    <small>{ui.state==='blocked'?'A notificação do sistema está bloqueada neste navegador: libere nas configurações do site (cadeado na barra de endereço) e volte para esta aba — o aviso some sozinho. O popup interno e o som continuam funcionando com a aba aberta.'
      :ui.state==='unsupported'?'Este navegador não suporta notificação do sistema; o popup interno e o som funcionam com a aba aberta.'
      :ui.state==='sound-off'?'A notificação do sistema está liberada; falta ligar o som dos alertas.'
      :'Avisa com som e notificação do sistema quando um cliente for encaminhado para a equipe, mesmo com a janela minimizada. O navegador vai pedir sua autorização.'}</small>
    {sound&&<button type="button" className="text-button" onClick={()=>setSoundPref(false)}><VolumeX size={14}/> Desligar som</button>}
  </div>;
}

export default function Notifications({data,go,openConversation}){
  const [open,setOpen]=useState(false),[read,setRead]=useState(()=>loadRead(data.user.id)),root=useRef(null);
  const items=useMemo(()=>buildNotifications(data),[data]),unread=items.filter(x=>!read.has(x.key));
  const save=next=>{setRead(next);saveSet(readKey(data.user.id),next);};
  useEffect(()=>{if(!open)return;const onKey=e=>{if(e.key==='Escape')setOpen(false);},onClick=e=>{if(root.current&&!root.current.contains(e.target))setOpen(false);};document.addEventListener('keydown',onKey);document.addEventListener('mousedown',onClick);return()=>{document.removeEventListener('keydown',onKey);document.removeEventListener('mousedown',onClick);};},[open]);
  const visit=item=>{save(new Set([...read,item.key]));setOpen(false);if(item.conversationId&&openConversation)openConversation(item.conversationId);else go(item.page);};
  return <div className="notify" ref={root}>
    <button type="button" className="icon-button" aria-haspopup="dialog" aria-expanded={open} aria-controls="notification-panel" aria-label={unread.length?`Notificações: ${unread.length>9?'9+':unread.length} não lidas`:'Notificações'} onClick={()=>setOpen(!open)}><Bell size={18}/>{unread.length>0&&<b className="notify-count">{unread.length>9?'9+':unread.length}</b>}</button>
    {open&&<div id="notification-panel" className="notify-panel" role="dialog" aria-label="Notificações">
      <header><b>Notificações</b>{unread.length>0&&<button type="button" className="text-button" onClick={()=>save(new Set([...read,...items.map(x=>x.key)]))}><CheckCheck size={15}/> Marcar todas como lidas</button>}</header>
      <AlertActivation userId={data.user.id}/>
      {items.length?<ul>{items.map(item=><li key={item.key} className={(read.has(item.key)?'read':'')+(item.urgent?' urgent':'')}><button type="button" onClick={()=>visit(item)}><span className="notify-dot" aria-hidden="true"/><span><b>{item.title}</b><small>{item.detail}</small>{item.at&&<small>{stamp(item.at)}</small>}</span></button></li>)}</ul>:<p className="notify-empty">Nada novo por aqui. Quando houver mensagens, orçamentos ou estoque no mínimo, eles aparecem nesta lista.</p>}
    </div>}
  </div>;
}

// Popup no canto inferior direito, em qualquer tela do painel: fica até abrir ou
// dispensar (cliente esperando não pode sumir sozinho), empilha até 3 + contador.
// Aba oculta/minimizada: notificação do sistema (tag por conversa, sem duplicar)
// + som repetido a cada 30s, no máximo 10 vezes, até abrir/dispensar.
export function HandoffAlerts({data,mode,openConversation}){
  const [seen,setSeen]=useState(()=>loadSet(seenKey(data.user.id)));
  const alerts=useMemo(()=>handoffAlerts(data,{mode,seen}),[data,mode,seen]);
  const announced=useRef(new Set()),repeats=useRef(0);
  const dismiss=keys=>{const next=new Set([...seen,...keys]);setSeen(next);saveSet(seenKey(data.user.id),next);};
  const open=alert=>{dismiss([alert.key]);openConversation(alert.conversationId);};
  useEffect(()=>{
    const fresh=alerts.filter(a=>!announced.current.has(a.key));
    if(!fresh.length)return;
    fresh.forEach(a=>announced.current.add(a.key));repeats.current=0;
    const soundOn=(()=>{try{return localStorage.getItem(soundKey(data.user.id))==='1';}catch{return false;}})();
    if(soundOn)beep();
    if(shouldSystemNotify({hidden:document.hidden,permission:permission()})){
      for(const a of fresh){
        try{
          const n=new Notification(`Cliente aguardando atendimento: ${a.customer}`,{body:`${a.reason} · ${data.settings.name}`,icon:data.settings.brand?.logo?.src||undefined,tag:systemTag(a)});
          n.onclick=()=>{window.focus();open(a);n.close();};
        }catch{}
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[alerts]);
  const hasAlerts=alerts.length>0;
  useEffect(()=>{
    if(!hasAlerts)return;
    const timer=setInterval(()=>{
      const soundOn=(()=>{try{return localStorage.getItem(soundKey(data.user.id))==='1';}catch{return false;}})();
      if(shouldRepeatSound({enabled:soundOn,pending:1,repeats:repeats.current})){repeats.current+=1;beep();}
    },SOUND_REPEAT_MS);
    return()=>clearInterval(timer);
  },[hasAlerts,data.user.id]);
  const [perm]=useNotificationPermission();
  const [chipOff,setChipOff]=useState(()=>{try{return sessionStorage.getItem('motobot:handoff-activation-off:'+data.user.id)==='1';}catch{return false;}});
  const needsActivation=['admin','manager','attendant'].includes(data.user.role)&&alertUiState({permission:perm,sound:soundOn(data.user.id)}).state!=='activated'&&!chipOff;
  if(!alerts.length&&!needsActivation)return null;
  const visible=alerts.slice(0,MAX_VISIBLE),extra=alerts.length-visible.length;
  return <div className="handoff-alerts" aria-live="polite">
    {needsActivation&&<div className="handoff-alert handoff-activation" role="status">
      <BellRing size={18} aria-hidden="true"/>
      <div className="handoff-alert-body">
        <b>Alertas de atendimento</b>
        <span>Ative som e notificação para ser avisado quando um cliente for encaminhado, mesmo com a janela minimizada.</span>
        <AlertActivation userId={data.user.id} compact/>
      </div>
      <button type="button" className="icon-button" aria-label="Dispensar ativação de alertas nesta sessão" onClick={()=>{setChipOff(true);try{sessionStorage.setItem('motobot:handoff-activation-off:'+data.user.id,'1');}catch{}}}><X size={16}/></button>
    </div>}
    {visible.map(a=><div key={a.key} className="handoff-alert" role="alert">
      <MessageSquare size={18} aria-hidden="true"/>
      <div className="handoff-alert-body">
        <b>Cliente aguardando atendimento{a.demo?' · DEMONSTRAÇÃO':''}</b>
        <span>{a.customer} — {a.reason}</span>
        <small>{stamp(a.at)}</small>
        <div className="handoff-alert-actions">
          <button type="button" className="button small" onClick={()=>open(a)}>Abrir conversa</button>
          <button type="button" className="button small secondary" onClick={()=>dismiss([a.key])}>Dispensar</button>
        </div>
      </div>
      <button type="button" className="icon-button" aria-label={`Fechar alerta de ${a.customer}`} onClick={()=>dismiss([a.key])}><X size={16}/></button>
    </div>)}
    {extra>0&&<button type="button" className="handoff-alert-more" onClick={()=>open(alerts[MAX_VISIBLE])}>+{extra} {extra===1?'cliente aguardando':'clientes aguardando'} — abrir o próximo</button>}
  </div>;
}
