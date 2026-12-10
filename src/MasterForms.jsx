import React,{useState} from 'react';
import {Form,Option} from './components';

export const MODULE_LABELS={inbox:'Atendimento',agenda:'Agenda',workshop:'Orçamentos e serviços',stock:'Estoque',maintenance:'Trocas de óleo',campaigns:'Campanhas',insights:'Oportunidades',ai:'Inteligência artificial',whatsapp:'WhatsApp',export:'Exportação'};
export const KIND_LABELS={setup:'Adesão',monthly:'Mensalidade',extra:'Extra'};
export const LIFECYCLE={trial:{label:'Em teste',badge:'pending'},active:{label:'Ativo',badge:'active'},suspended:{label:'Suspenso',badge:'failed'},canceled:{label:'Cancelado',badge:'failed'},no_plan:{label:'Sem plano',badge:'failed'},trial_expired:{label:'Teste encerrado',badge:'failed'}};
export const PROVIDER_LABELS={nvidia:'NVIDIA',anthropic:'Anthropic (Claude)',google:'Google (Gemini)',openai:'OpenAI'};
export const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});

export function ModulePicker({all,value,onChange}){
  return <fieldset className="module-picker"><legend>Módulos incluídos</legend>{all.map(module=><label key={module}><input type="checkbox" checked={value.includes(module)} onChange={e=>onChange(e.target.checked?[...value,module]:value.filter(x=>x!==module))}/> {MODULE_LABELS[module]||module}</label>)}</fieldset>;
}

// A company holds exactly one plan from the catalog: money, modules and trial come from it.
export function WorkshopForm({data,workshop,onSubmit}){
  const plans=data.plans.filter(p=>p.active||p.id===workshop?.plan_id);
  const fields=[
    {key:'name',label:'Nome da empresa'},
    ...(workshop?[]:[{key:'slug',label:'Endereço (letras minúsculas e hífens)',placeholder:'minha-oficina',hint:'Fica em /w/endereço. Não pode ser alterado depois.'}]),
    {key:'segment',label:'Segmento',options:data.segments.map(s=>Option(s.id,s.label))},
    {key:'plan_id',label:'Plano do catálogo',required:!workshop||!!workshop.plan_id,options:[...(workshop&&!workshop.plan_id?[Option('','Sem plano do catálogo (acesso mantido)')]:[]),...plans.map(p=>Option(p.id,`${p.name}${p.active?'':' (inativo)'}`))]},
    ...(workshop?[{key:'status',label:'Situação',options:[Option('active','Ativa'),Option('suspended','Suspensa'),Option('canceled','Cancelada')]}]:[]),
    {key:'trial_ends_on',label:'Teste gratuito até',type:'date',required:false,hint:'Vazio usa o período de teste do plano. Depois da data, o acesso é bloqueado até haver um plano ativo.'},
    {key:'joined_on',label:'Início',type:'date',max:today()}
  ];
  return <Form initial={workshop||{segment:'oficina',plan_id:plans[0]?.id||'',joined_on:today()}} fields={fields} label={workshop?'Salvar alterações':'Criar empresa'} onSubmit={v=>{
    const body={...v};
    if(workshop){if((v.trial_ends_on||null)===(workshop.trial_ends_on||null))delete body.trial_ends_on;else body.trial_ends_on=v.trial_ends_on||null;}
    else if(!v.trial_ends_on)delete body.trial_ends_on;
    if(!body.plan_id)delete body.plan_id;
    return onSubmit(body);
  }}/>;
}

export function PlanForm({data,plan,onSubmit}){
  const [modules,setModules]=useState(plan?.modules||data.modules);
  const fields=[
    {key:'name',label:'Nome do plano'},
    {key:'monthly',label:'Mensalidade (R$)',type:'money'},
    {key:'setup_fee',label:'Adesão (R$)',type:'money'},
    {key:'trial_days',label:'Dias de teste gratuito',type:'number',min:0,max:365,hint:'0 = sem período de teste.'},
    {key:'limit_users',label:'Limite de usuários ativos',type:'number',min:0,max:10000,hint:'0 = sem limite.'},
    {key:'limit_bots',label:'Limite de bots por empresa',type:'number',min:0,max:50,hint:'0 = sem limite (o máximo é de 50 bots por empresa).'},
    {key:'active',label:'Disponível para novas empresas',type:'checkbox'},
    {key:'public_signup',label:'Plano do cadastro aberto (/cadastro)',type:'checkbox',hint:'Só um plano por vez. Quem se cadastra sozinho entra neste plano.'}
  ];
  const initial=plan?{...plan,limit_users:plan.limits.users||0,limit_bots:plan.limits.bots||0}:{monthly:0,setup_fee:0,trial_days:0,limit_users:0,limit_bots:0,active:true,public_signup:false};
  return <Form initial={initial} fields={fields} label={plan?'Salvar plano':'Criar plano'} onSubmit={({limit_users,limit_bots,...v})=>onSubmit({...v,modules,limits:{users:limit_users||null,bots:limit_bots||null}})}>
    <ModulePicker all={data.modules} value={modules} onChange={setModules}/>
  </Form>;
}
