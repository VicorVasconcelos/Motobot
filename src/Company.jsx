import React,{useRef,useState} from 'react';
import {Download,Pencil} from 'lucide-react';
import {api,stamp} from './api';
import {auditLabel,auditActor,auditDetail,groupAudit} from './auditLabels';
import {Badge,Button,DownloadLink,Field,Panel,Table} from './components';
import {can,catalogOnCompany,exportAvailable} from './permissions';
import {safeUrl} from './safeUrl';
import ServiceCatalog from './ServiceCatalog';
import BusinessHoursFields,{HoursProblems,HoursReadOnly} from './BusinessHours';
import {affectedNotice,companyPayload,validateCompany,hoursForm,hoursPayload,validateHours} from './companyForm';

const JOB_KINDS={ready:'Moto pronta',reminder:'Lembrete',followup:'Pós-serviço',oil:'Retorno de óleo'};

function CompanyEditor({settings:s,act,close}){
  const [form,setForm]=useState(()=>({name:s.name||'',phone:s.phone||'',address:s.address||''})),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const patch=(key,value)=>setForm(f=>({...f,[key]:value}));
  async function submit(e){
    e.preventDefault();
    const problem=validateCompany(form);
    if(problem){setError(problem);return;}
    setBusy(true);setError('');
    try{await act(()=>api('/settings',companyPayload(form),'PATCH'),'Dados da empresa atualizados');close();}
    catch(err){setError(err.message);setBusy(false);}
  }
  return <form onSubmit={submit}>
    <div className="form-grid">
      <Field label="Nome da empresa"><input name="name" value={form.name} onChange={e=>patch('name',e.target.value)} required minLength={2} maxLength={120} autoComplete="organization"/></Field>
      <Field label="Telefone comercial"><input name="phone" type="tel" value={form.phone} onChange={e=>patch('phone',e.target.value)} maxLength={20} autoComplete="tel"/></Field>
      <Field label="Endereço"><input name="address" value={form.address} onChange={e=>patch('address',e.target.value)} maxLength={500} autoComplete="street-address"/></Field>
    </div>
    {error&&<p role="alert" className="error">{error}</p>}
    <div className="form-actions"><Button type="submit" busy={busy}>Salvar dados da empresa</Button><Button secondary disabled={busy} reason="Aguarde o salvamento terminar." onClick={close}>Cancelar</Button></div>
  </form>;
}

// Weekly hours and closed dates. The server answers 400 in plain Portuguese; it is shown inside the form, next to the client-side checks.
function HoursEditor({settings:s,today,act,close,saved}){
  const [form,setForm]=useState(()=>hoursForm(s,{today})),[showErrors,setShowErrors]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false),root=useRef(null);
  const problems=validateHours(form,{today});
  async function submit(e){
    e.preventDefault();
    setError('');
    // The first flagged field gets the focus once the errors are on screen, so keyboard and screen-reader users land on the problem.
    if(problems.count){setShowErrors(true);requestAnimationFrame(()=>root.current?.querySelector('[aria-invalid="true"]')?.focus());return;}
    setBusy(true);
    try{const result=await act(()=>api('/settings',hoursPayload(form),'PATCH'),'Horário de funcionamento atualizado');saved(result?.affectedAppointments);close();}
    catch(err){setError(err.message);setBusy(false);}
  }
  return <form onSubmit={submit} ref={root} noValidate aria-label="Horário de funcionamento">
    <BusinessHoursFields value={form} onChange={setForm} errors={showErrors?problems:null} today={today}/>
    <HoursProblems problems={showErrors?problems:null}/>
    {error&&<p role="alert" className="error">{error}</p>}
    <div className="form-actions"><Button type="submit" busy={busy}>Salvar horário de funcionamento</Button><Button type="button" secondary disabled={busy} reason="Aguarde o salvamento terminar." onClick={close}>Cancelar</Button></div>
  </form>;
}

// Confirmed appointments left outside the new hours: up to five are listed, the Agenda has the rest.
function AffectedNotice({notice,go,agenda,dismiss}){
  return <div className="hours-notice" role="status">
    <p><b>{notice.message}</b></p>
    <ul>{notice.items.map(item=><li key={item.code+item.when}><b>{item.code}</b> · {item.when}{item.reason&&<span className="muted"> ({item.reason})</span>}</li>)}</ul>
    {notice.more>0&&<p className="muted">e mais {notice.more}.</p>}
    <div className="row-actions">{agenda&&<Button small secondary type="button" onClick={()=>go('agenda')}>Abrir Agenda</Button>}<Button small secondary type="button" onClick={dismiss}>Dispensar aviso</Button></div>
  </div>;
}

function KodexContact({contact}){
  const whatsapp=safeUrl(contact?.whatsapp,{allowRelative:false}),phone=typeof contact?.phone==='string'?contact.phone.trim():'';
  if(!phone)return <p>As demais configurações da oficina são feitas pela KodeX. Fale com a KodeX para pedir uma mudança.</p>;
  return <p>As demais configurações da oficina são feitas pela KodeX. Para pedir uma mudança, fale com a KodeX: {whatsapp?<a className="text-link" href={whatsapp} target="_blank" rel="noopener noreferrer">{phone}<span className="sr-only"> (abre o WhatsApp em nova aba)</span></a>:<b>{phone}</b>}.</p>;
}

function CompanyData({d,act,contact,go}){
  const s=d.settings||{},canEdit=can(d.user,'companyEdit'),[editing,setEditing]=useState(false),[editingHours,setEditingHours]=useState(false),[notice,setNotice]=useState(null);
  return <>
    <Panel title="Dados da empresa" detail={canEdit?'Nome e contato usados na agenda e no atendimento.':'Somente leitura. O gerente da oficina altera estes dados.'} action={canEdit&&!editing&&<Button small secondary onClick={()=>setEditing(true)}><Pencil size={15}/> Editar</Button>}>
      {editing?<CompanyEditor settings={s} act={act} close={()=>setEditing(false)}/>:<dl className="detail-list">
        <div><dt>Nome da empresa</dt><dd>{s.name||'—'}</dd></div>
        <div><dt>Telefone</dt><dd>{s.phone||'Não informado'}</dd></div>
        <div><dt>Endereço</dt><dd>{s.address||'Não informado'}</dd></div>
      </dl>}
    </Panel>
    <Panel title="Horário de funcionamento" detail={canEdit?'A Lara usa estes horários para informar clientes e só marca agendamentos dentro do expediente.':'Somente leitura. O gerente da oficina altera o horário. A Lara usa estes horários para informar clientes e só marca agendamentos dentro do expediente.'} action={canEdit&&!editingHours&&<Button small secondary onClick={()=>{setNotice(null);setEditingHours(true);}}><Pencil size={15}/> Editar horários</Button>}>
      {notice&&<AffectedNotice notice={notice} go={go} agenda={!d.modules||d.modules.includes('agenda')} dismiss={()=>setNotice(null)}/>}
      {editingHours?<HoursEditor settings={s} today={d.today} act={act} close={()=>setEditingHours(false)} saved={affected=>setNotice(affectedNotice(affected))}/>:<HoursReadOnly settings={s}/>}
    </Panel>
    <Panel title="Outras configurações"><KodexContact contact={contact}/></Panel>
    {exportAvailable({user:d.user,modules:d.modules})&&<Panel title="Exportar dados" detail="Cópia dos cadastros da oficina (clientes, motos, serviços, agendamentos, peças, orçamentos, ordens e reservas) em um arquivo JSON.">
      <p className="quiet-note">O arquivo contém dados pessoais dos clientes. Guarde em local seguro e não o envie por canais abertos. Cada exportação fica registrada na atividade da empresa.</p>
      <p><DownloadLink path="/export" filename="motobot-export.json"><Download size={16}/> Exportar dados (JSON)</DownloadLink></p>
    </Panel>}
  </>;
}

// Only managers and KodeX reach this tab. The server sends audit and jobs to them alone as well.
function CompanyActivity({d}){
  const rows=groupAudit(d.audit||[]),jobs=d.jobs||[];
  // The state carries no user list for the workshop, so an actor that is not the signed-in person is shown generically.
  const actor=a=>{const name=auditActor(a.actor,[d.user]);return name==='Usuário removido'?'Outro usuário':name;};
  return <>
    <Panel title="Trilha de atividade" detail="O que foi feito no sistema, do mais recente para o mais antigo.">
      <Table rows={rows} empty="Nenhuma atividade registrada." columns={[["Quando",a=>a.count>1?<>{stamp(a.created_at)}<small>desde {stamp(a.since)}</small></>:stamp(a.created_at)],["O que aconteceu",a=>{const detail=auditDetail(a.action,a.entity);return <><b>{auditLabel(a.action)}</b>{detail&&<small className="audit-detail">{detail}</small>}{a.count>1&&<small className="audit-count">{a.count} vezes seguidas</small>}<details className="audit-tech"><summary>Detalhes técnicos</summary><code className="mono">{a.action}</code>{a.entity&&<code className="mono">{a.entity}</code>}</details></>;}],["Quem",actor]]}/>
    </Panel>
    <Panel title="Envios automáticos recentes" detail="Lembretes e avisos enviados pelo WhatsApp conectado.">
      <Table rows={jobs} empty="Nenhum envio automático recente." columns={[["Cliente",j=>j.customer],["Tipo",j=>JOB_KINDS[j.kind]||'Aviso automático'],["Situação",j=><Badge value={j.status}/>],["Detalhe",j=>j.error||stamp(j.due_at)]]}/>
    </Panel>
  </>;
}

export default function CompanyPage({d,act,contact,mutate,setModal,go}){
  // The catalogue tab exists only where the Serviços page does not (see catalogOnCompany); otherwise it lives there.
  const showActivity=can(d.user,'activityView'),showCatalog=catalogOnCompany({user:d.user,modules:d.modules,profile:d.settings?.profile}),tabs=[['dados','Dados e horários'],...(showCatalog?[['servicos','Serviços']]:[]),...(showActivity?[['atividade','Atividade']]:[])];
  const [selected,setSelected]=useState('dados'),tab=tabs.some(([id])=>id===selected)?selected:'dados';
  // Arrow keys, Home and End move between tabs (WAI-ARIA tabs pattern).
  function onKeyDown(e){
    const index=tabs.findIndex(([id])=>id===tab),last=tabs.length-1;
    const next={ArrowRight:index===last?0:index+1,ArrowLeft:index===0?last:index-1,Home:0,End:last}[e.key];
    if(next===undefined)return;
    e.preventDefault();setSelected(tabs[next][0]);document.getElementById('company-tab-'+tabs[next][0])?.focus();
  }
  return <><div className="page-heading"><div><span className="eyebrow">Dados da oficina</span><h1>Empresa</h1><p>Dados, horário de funcionamento e acompanhamento da atividade da oficina.</p></div></div>
    <div className="settings-tabs" role="tablist" aria-label="Seções da empresa">{tabs.map(([id,label])=><button type="button" role="tab" key={id} id={'company-tab-'+id} aria-selected={tab===id} aria-controls="company-tabpanel" tabIndex={tab===id?0:-1} className={tab===id?'active':''} onKeyDown={onKeyDown} onClick={()=>setSelected(id)}>{label}</button>)}</div>
    <div id="company-tabpanel" role="tabpanel" aria-labelledby={'company-tab-'+tab}>{tab==='dados'&&<CompanyData d={d} act={act} contact={contact} go={go}/>}{tab==='servicos'&&showCatalog&&<ServiceCatalog d={d} mutate={mutate} setModal={setModal}/>}{tab==='atividade'&&showActivity&&<CompanyActivity d={d}/>}</div></>;
}
