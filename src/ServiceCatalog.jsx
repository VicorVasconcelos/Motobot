import React from 'react';
import {Plus} from 'lucide-react';
import {brl} from './api';
import {Button,Panel,Form,Option,Table} from './components';
import {can} from './permissions';
import {STOCK_CHECK_HINT,STOCK_CHECK_LABEL,stockCheckTag} from './stockCheck';

// Service catalogue and appointment types. They are shown under the service orders (Serviços page) and, when that page
// is not available in the plan or segment, in the "Serviços" tab of the Company page (permissions.catalogOnCompany).
// Attendants, managers and KodeX register and change them; the shop floor (mechanic, stock) only reads. Nothing is
// ever deleted: a service is switched off instead.
// Server messages (duplicate name, service with future bookings, limits) are shown inside the form.
export default function ServiceCatalog({d,mutate,setModal}){
  const editable=can(d.user,'serviceEdit'),types=d.resources||[],services=d.services||[];
  const serviceForm=service=>setModal({title:service?'Editar serviço':'Novo serviço',body:<Form initial={service||{active:true,duration:60}} fields={[{key:'name',label:'Nome do serviço'},{key:'duration',label:'Duração (minutos)',type:'number',min:15,max:480},{key:'price',label:'Preço do serviço (R$)',type:'money'},{key:'resource_id',label:'Tipo de agendamento',options:types.map(r=>Option(r.id,r.name))},{key:'active',label:'Serviço disponível para agendamento',type:'checkbox'},{key:'requires_stock_check',label:STOCK_CHECK_LABEL,type:'switch',hint:STOCK_CHECK_HINT}]} onSubmit={v=>mutate('/services',{...v,...(service?{id:service.id}:{})})}/>});
  const typeForm=type=>setModal({title:type?'Editar tipo de agendamento':'Novo tipo de agendamento',body:<Form initial={type||{capacity:1}} fields={[{key:'name',label:'Nome do tipo de agendamento',hint:'Por exemplo: Bancada, Elevador ou Alinhamento.'},{key:'capacity',label:'Capacidade simultânea',type:'number',min:1,max:30,hint:'Quantos atendimentos deste tipo podem acontecer ao mesmo tempo.'}]} onSubmit={v=>type?mutate('/resources/'+type.id,{name:v.name,capacity:v.capacity},'PATCH'):mutate('/resources',{name:v.name,capacity:v.capacity})}/>});
  const columns=[["Serviço",s=><b>{s.name}</b>],["Duração",s=>s.duration+' min'],["Valor",s=>brl(s.price)],["Tipo de agendamento",s=>types.find(r=>r.id===s.resource_id)?.name||'—'],["Estoque",s=>{const tag=stockCheckTag(s);return <span className={'stock-tag '+(tag.on?'on':'off')}>{tag.text}</span>;}],["Situação",s=>s.active?'Disponível':'Inativo']];
  if(editable)columns.push(["Ações",s=><Button small secondary aria-label={'Editar serviço '+s.name} onClick={()=>serviceForm(s)}>Editar</Button>]);
  return <>
    <Panel title="Serviços oferecidos" detail="Nome, duração, preço, tipo de agendamento e conferência de estoque de cada serviço. Nada é excluído: para deixar de oferecer, desative o serviço." action={editable&&<Button small secondary disabled={!types.length} reason="Cadastre um tipo de agendamento antes de criar um serviço." onClick={()=>serviceForm()}><Plus size={15}/> Novo serviço</Button>}>
      {!editable&&<p className="quiet-note" role="note">Seu perfil só consulta os serviços. O cadastro é feito pelo atendimento e pelo gerente.</p>}
      <Table rows={services} columns={columns} empty="Nenhum serviço cadastrado."/>
    </Panel>
    <Panel title="Tipos de agendamento e capacidade" detail="Cada serviço usa um tipo de agendamento, e a capacidade define quantos atendimentos acontecem ao mesmo tempo." action={editable&&<Button small secondary onClick={()=>typeForm()}><Plus size={15}/> Novo tipo de agendamento</Button>}>
      {types.length?<div className="resource-grid">{types.map(r=><div className="resource-card" key={r.id}><h3>{r.name}</h3><p><strong>{r.capacity}</strong> {r.capacity===1?'atendimento simultâneo':'atendimentos simultâneos'}</p>{editable&&<Button small secondary aria-label={'Editar tipo de agendamento '+r.name} onClick={()=>typeForm(r)}>Editar</Button>}</div>)}</div>:<p className="muted">Nenhum tipo de agendamento cadastrado.</p>}
    </Panel>
  </>;
}
