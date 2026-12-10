import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Bell,CheckCheck} from 'lucide-react';
import {stamp} from './api';
import {can} from './permissions';

// Notifications are derived from data the app already loads: no new table, and
// read marks are kept per user in this browser. A changed state creates a new key,
// so an item that worsens (more unread messages, lower stock) shows up again.
export function buildNotifications(d){
  const items=[];
  for(const c of (d.conversations||[]).filter(x=>x.unread>0&&!x.is_demo))items.push({key:`unread:${c.id}:${c.unread}`,page:'inbox',title:`${c.unread} ${c.unread===1?'mensagem nova':'mensagens novas'} de ${c.customer}`,detail:c.preview||'',at:c.updated_at});
  for(const f of (d.serviceFlows||[]).filter(x=>x.status==='stock_pending'&&!x.is_demo))items.push({key:`review:${f.id}`,page:'inbox',title:'Conferir estoque (atendente humano)',detail:`${f.service_name} · ${f.customer}`,at:f.updated_at});
  for(const q of (d.quotes||[]).filter(x=>x.status==='analysis'&&!x.is_demo))items.push({key:`quote:${q.id}`,page:'quotes',title:`Solicitação de orçamento ${q.code}`,detail:`${q.customer} · ${q.description.slice(0,70)}`,at:q.created_at});
  for(const p of (d.parts||[]).filter(x=>!x.is_demo&&x.available<=x.minimum))items.push({key:`stock:${p.id}:${p.available}`,page:'stock',title:'Estoque no mínimo',detail:`${p.name} · disponível ${p.available} (mínimo ${p.minimum})`,at:''});
  if(d.whatsapp&&d.whatsapp.status!=='ready'&&(!d.modules||d.modules.includes('whatsapp'))&&can(d.user,'whatsappConnect'))items.push({key:`whatsapp:${d.whatsapp.status}`,page:'connections',title:'WhatsApp desconectado',detail:'Abra WhatsApp para ler o QR code e reconectar.',at:''});
  return items.sort((a,b)=>String(b.at).localeCompare(String(a.at)));
}

const readKey=user=>`motobot:notifications-read:${user}`;
function loadRead(user){try{return new Set(JSON.parse(localStorage.getItem(readKey(user))||'[]'));}catch{return new Set();}}

export default function Notifications({data,go}){
  const [open,setOpen]=useState(false),[read,setRead]=useState(()=>loadRead(data.user.id)),root=useRef(null);
  const items=useMemo(()=>buildNotifications(data),[data]),unread=items.filter(x=>!read.has(x.key));
  const save=next=>{setRead(next);try{localStorage.setItem(readKey(data.user.id),JSON.stringify([...next].slice(-300)));}catch{}};
  useEffect(()=>{if(!open)return;const onKey=e=>{if(e.key==='Escape')setOpen(false);},onClick=e=>{if(root.current&&!root.current.contains(e.target))setOpen(false);};document.addEventListener('keydown',onKey);document.addEventListener('mousedown',onClick);return()=>{document.removeEventListener('keydown',onKey);document.removeEventListener('mousedown',onClick);};},[open]);
  const visit=item=>{save(new Set([...read,item.key]));setOpen(false);go(item.page);};
  return <div className="notify" ref={root}>
    <button type="button" className="icon-button" aria-haspopup="dialog" aria-expanded={open} aria-controls="notification-panel" aria-label={unread.length?`Notificações: ${unread.length} não lidas`:'Notificações'} onClick={()=>setOpen(!open)}><Bell size={18}/>{unread.length>0&&<b className="notify-count">{unread.length>9?'9+':unread.length}</b>}</button>
    {open&&<div id="notification-panel" className="notify-panel" role="dialog" aria-label="Notificações">
      <header><b>Notificações</b>{unread.length>0&&<button type="button" className="text-button" onClick={()=>save(new Set([...read,...items.map(x=>x.key)]))}><CheckCheck size={15}/> Marcar todas como lidas</button>}</header>
      {items.length?<ul>{items.map(item=><li key={item.key} className={read.has(item.key)?'read':''}><button type="button" onClick={()=>visit(item)}><span className="notify-dot" aria-hidden="true"/><span><b>{item.title}</b><small>{item.detail}</small>{item.at&&<small>{stamp(item.at)}</small>}</span></button></li>)}</ul>:<p className="notify-empty">Nada novo por aqui. Quando houver mensagens, orçamentos ou estoque no mínimo, eles aparecem nesta lista.</p>}
    </div>}
  </div>;
}