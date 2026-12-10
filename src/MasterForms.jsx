import React,{useId,useState} from 'react';
import {AlertCircle} from 'lucide-react';
import {Button,Field,Form,Option} from './components';
import {clock} from './companyForm';

export const MODULE_LABELS={inbox:'Atendimento',agenda:'Agenda',workshop:'Orçamentos e serviços',stock:'Estoque',maintenance:'Trocas de óleo',campaigns:'Campanhas',insights:'Oportunidades',ai:'Inteligência artificial',whatsapp:'WhatsApp',export:'Exportação'};
export const KIND_LABELS={setup:'Adesão',monthly:'Mensalidade',extra:'Extra'};
export const LIFECYCLE={trial:{label:'Em teste',badge:'pending'},active:{label:'Ativo',badge:'active'},suspended:{label:'Suspenso',badge:'failed'},canceled:{label:'Cancelado',badge:'failed'},no_plan:{label:'Sem plano',badge:'failed'},trial_expired:{label:'Teste encerrado',badge:'failed'}};
export const PROVIDER_LABELS={nvidia:'NVIDIA',anthropic:'Anthropic (Claude)',google:'Google (Gemini)',openai:'OpenAI'};
export const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});

// Profiles of a company's people. "Administrador" is KodeX staff only; the owner and the people in charge are Gerentes.
export const ROLE_LABELS={manager:'Gerente (dono/responsável)',attendant:'Atendente',mechanic:'Mecânico',stock:'Estoque',admin:'Administrador (equipe KodeX)'};
const ROLE_ORDER=['manager','attendant','mechanic','stock','admin'];
export const roleOptions=()=>ROLE_ORDER.map(role=>Option(role,role==='admin'?'Administrador (exclusivo da equipe KodeX)':ROLE_LABELS[role]));
// The server reports effective_role: the profile the person really has inside the company (a stored "admin" outside the
// KodeX list acts as Gerente). role stays as stored; counts_seat is only the plan-seat indicator.
export const roleKey=user=>user.effective_role||user.role;
export const roleCounts=users=>ROLE_ORDER.map(role=>[role,users.filter(u=>u.active&&roleKey(u)===role).length]).filter(([,count])=>count>0);

// One submit at a time: the button stays busy and a refusal from the server is shown right next to it.
function useSubmit(run){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const submit=async event=>{event.preventDefault();setError('');setBusy(true);try{await run();}catch(e){setError(e.message);}finally{setBusy(false);}};
  return {busy,error,submit};
}
const FormError=({message})=>message?<p role="alert" className="error"><AlertCircle size={18}/>{message}</p>:null;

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

// ---------- Company configuration (master panel) ----------
const WEEKDAYS=['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];
const SETTING_KEYS=['name','phone','address','opening','closing','lunchStart','lunchEnd','workingDays','welcome','reminderHours','followupDays','automations'];
const BUSINESS_KEYS=['segment','assistantName','desiredImprovements'];
const clean=value=>typeof value==='string'?value.trim():value;
const sameValue=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

function settingValues(settings){
  const business=settings.business||{};
  return {
    name:settings.name??'',phone:settings.phone??'',address:settings.address??'',welcome:settings.welcome??'',
    opening:settings.opening,closing:settings.closing,lunchStart:settings.lunchStart,lunchEnd:settings.lunchEnd,
    workingDays:[...(settings.workingDays||[])].sort((a,b)=>a-b),
    reminderHours:settings.reminderHours,followupDays:settings.followupDays,automations:!!settings.automations,
    segment:business.segment||settings.profile?.segment||'oficina',assistantName:business.assistantName??'',desiredImprovements:business.desiredImprovements??''
  };
}

// Only what changed goes to the server, so the company's trail lists exactly the fields that were edited.
function settingsPatch(before,after){
  const patch={},business={};
  for(const key of SETTING_KEYS){const next=clean(after[key]);if(!sameValue(next,clean(before[key])))patch[key]=next;}
  for(const key of BUSINESS_KEYS){const next=clean(after[key]);if(next!==clean(before[key]))business[key]=next;}
  if(Object.keys(business).length)patch.business=business;
  return patch;
}

// Every field the company can configure except the AI ones (those stay on the main bot). The parent remounts this
// form with the saved values (key), so the fields always show what the server holds.
export function SettingsForm({settings,segments,onSubmit}){
  const [before]=useState(()=>settingValues(settings)),[v,setV]=useState(before);
  const set=(key,value)=>setV(current=>({...current,[key]:value}));
  const number=key=>e=>set(key,e.target.value===''?'':Number(e.target.value));
  const hour=key=>e=>{const [h,m]=e.target.value.split(':').map(Number);if(Number.isInteger(h)&&Number.isInteger(m))set(key,h*60+m);};
  const {busy,error,submit}=useSubmit(async()=>{
    if(!v.workingDays.length)throw Error('Marque ao menos um dia de funcionamento.');
    const patch=settingsPatch(before,v);
    if(!Object.keys(patch).length)throw Error('Nenhuma alteração para salvar.');
    await onSubmit(patch);
  });
  const segmentOptions=[...segments.map(s=>Option(s.id,s.label)),...(segments.some(s=>s.id===v.segment)?[]:[Option(v.segment,v.segment)])];
  return <form onSubmit={submit} aria-label="Configuração da empresa">
    <fieldset className="form-section"><legend>Dados da empresa</legend>
      <div className="form-grid">
        <Field label="Nome da empresa"><input value={v.name} onChange={e=>set('name',e.target.value)} required minLength={2} maxLength={120} autoComplete="off"/></Field>
        <Field label="Telefone comercial"><input value={v.phone} onChange={e=>set('phone',e.target.value)} maxLength={20} inputMode="tel" autoComplete="off"/></Field>
        <Field label="Endereço"><input value={v.address} onChange={e=>set('address',e.target.value)} maxLength={500} autoComplete="off"/></Field>
      </div>
    </fieldset>
    <fieldset className="form-section"><legend>Horário de funcionamento</legend>
      <div className="form-grid">{[['opening','Abre às'],['closing','Fecha às'],['lunchStart','Início do intervalo'],['lunchEnd','Fim do intervalo']].map(([key,label])=><Field key={key} label={label}><input type="time" value={clock(v[key])} onChange={hour(key)} required/></Field>)}</div>
      <fieldset className="form-section weekdays-set"><legend>Dias de funcionamento</legend><div className="weekdays">{WEEKDAYS.map((name,n)=><label key={n}><input type="checkbox" checked={v.workingDays.includes(n)} onChange={e=>set('workingDays',(e.target.checked?[...v.workingDays,n]:v.workingDays.filter(x=>x!==n)).sort((a,b)=>a-b))}/>{name}</label>)}</div></fieldset>
      <p className="muted">Para não ter intervalo, use o mesmo horário de início e de fim.</p>
    </fieldset>
    <fieldset className="form-section"><legend>Atendimento e avisos</legend>
      <Field label="Mensagem de boas-vindas" hint="É a primeira mensagem que o cliente recebe no WhatsApp."><textarea rows={4} value={v.welcome} onChange={e=>set('welcome',e.target.value)} required minLength={2} maxLength={1500}/></Field>
      <label className="toggle"><input type="checkbox" checked={v.automations} onChange={e=>set('automations',e.target.checked)}/><span><b>Enviar lembretes e avisos automáticos</b><small>Lembrete antes do agendamento, moto pronta e acompanhamento depois da entrega. Respeita o alcance do bot principal e a pausa para atendimento humano.</small></span></label>
      <div className="form-grid">
        <Field label="Lembrar o agendamento com antecedência (horas)" hint="De 1 a 72 horas."><input type="number" min={1} max={72} step={1} value={v.reminderHours} onChange={number('reminderHours')} required/></Field>
        <Field label="Acompanhamento depois da entrega (dias)" hint="De 1 a 30 dias."><input type="number" min={1} max={30} step={1} value={v.followupDays} onChange={number('followupDays')} required/></Field>
      </div>
    </fieldset>
    <fieldset className="form-section"><legend>Segmento e assistente</legend>
      <div className="form-grid">
        <Field label="Segmento do negócio"><select value={v.segment} onChange={e=>set('segment',e.target.value)}>{segmentOptions.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}</select></Field>
        <Field label="Nome da assistente" hint="Usado nas conversas e nas instruções da IA. Vazio usa o nome padrão do segmento."><input value={v.assistantName} onChange={e=>set('assistantName',e.target.value)} maxLength={40} autoComplete="off"/></Field>
      </div>
      <Field label="Melhorias desejadas na implantação"><textarea rows={3} value={v.desiredImprovements} onChange={e=>set('desiredImprovements',e.target.value)} maxLength={3000}/></Field>
    </fieldset>
    <FormError message={error}/>
    <div className="form-actions"><Button type="submit" busy={busy}>Salvar configuração</Button></div>
  </form>;
}

// Presentation mode. The bot scope is shown, never edited here: it belongs to the company's main bot.
export function DemoForm({settings,botLink,onSubmit}){
  const [before]=useState(()=>({demoWhatsApp:!!settings.demoWhatsApp,demoCustomerId:settings.demoCustomerId||''})),[v,setV]=useState(before);
  const scope=settings.botScope||{},limited=scope.replyScope==='test'&&!!scope.testPhone,customers=settings.demoCustomers||[],noteId=useId();
  const {busy,error,submit}=useSubmit(async()=>{
    if(v.demoWhatsApp&&!v.demoCustomerId)throw Error('Selecione o cliente DEMO da apresentação.');
    const patch={};
    if(v.demoWhatsApp!==before.demoWhatsApp)patch.demoWhatsApp=v.demoWhatsApp;
    if(v.demoCustomerId!==before.demoCustomerId)patch.demoCustomerId=v.demoCustomerId;
    if(!Object.keys(patch).length)throw Error('Nenhuma alteração para salvar.');
    await onSubmit(patch);
  });
  const blocked=!limited&&!v.demoWhatsApp;
  return <form onSubmit={submit} aria-label="Demonstração">
    <dl className="detail-list compact">
      <div><dt>Resposta automática do bot principal</dt><dd>{scope.autoReply?'Ligada':'Desligada'}</dd></div>
      <div><dt>Alcance do bot principal</dt><dd>{scope.replyScope==='test'?'Somente o número de teste':'Todos os clientes'}</dd></div>
      <div><dt>Número de teste</dt><dd>{scope.testPhone||'Não definido'}</dd></div>
    </dl>
    <p id={noteId} className="quiet-note">A demonstração exige alcance somente para o número de teste, definido no bot principal.{botLink&&<> {botLink}</>}</p>
    {blocked&&<p className="key-warning">Para ligar a demonstração, deixe o bot principal com o alcance “somente o número de teste” e informe o número de teste.</p>}
    {v.demoWhatsApp&&!limited&&<p role="alert" className="error"><AlertCircle size={18}/>O bot principal não está mais limitado ao número de teste. Desligue a demonstração ou ajuste o bot principal.</p>}
    <label className="toggle"><input type="checkbox" checked={v.demoWhatsApp} disabled={blocked} aria-describedby={noteId} onChange={e=>setV(c=>({...c,demoWhatsApp:e.target.checked}))}/><span><b>Usar a demonstração no WhatsApp de teste</b><small>Somente o número de teste conversa como o cliente fictício. Reservas, orçamentos e agendamentos recebem a marca DEMO. Desligada, o atendimento usa o cadastro real.</small></span></label>
    <Field label="Cliente da demonstração" hint={customers.length?undefined:'Nenhum cliente DEMO cadastrado. Peça para a oficina carregar os dados de demonstração.'}><select value={v.demoCustomerId} onChange={e=>setV(c=>({...c,demoCustomerId:e.target.value}))}><option value="">Selecione um cliente DEMO</option>{v.demoCustomerId&&!customers.some(c=>c.id===v.demoCustomerId)&&<option value={v.demoCustomerId}>Cliente atual (fora da lista DEMO)</option>}{customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
    <FormError message={error}/>
    <div className="form-actions"><Button type="submit" busy={busy}>Salvar demonstração</Button></div>
  </form>;
}
