import React,{useState} from 'react';
import {Download,Pencil} from 'lucide-react';
import {api,stamp} from './api';
import {auditLabel,auditActor,groupAudit} from './auditLabels';
import {Badge,Button,DownloadLink,Field,Panel,Table} from './components';
import {can,catalogOnCompany,exportAvailable} from './permissions';
import {safeUrl} from './safeUrl';
import ServiceCatalog from './ServiceCatalog';
import {companyPayload,validateCompany,hoursSummary,lunchSummary,daysSummary,clock,WEEKDAYS,WEEKDAYS_SHORT} from './companyForm';

const JOB_KINDS={ready:'Moto pronta',reminder:'Lembrete',followup:'Pós-serviço',oil:'Retorno de óleo'};

function CompanyEditor({settings:s,act,close}){
  const [form,setForm]=useState(()=>({name:s.name||'',phone:s.phone||'',address:s.address||'',opening:s.opening,closing:s.closing,lunchStart:s.lunchStart,lunchEnd:s.lunchEnd,workingDays:[...(s.workingDays||[])]})),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const patch=(key,value)=>setForm(f=>({...f,[key]:value}));
  const toggleDay=(n,on)=>patch('workingDays',on?[...form.workingDays,n]:form.workingDays.filter(x=>x!==n));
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
    <fieldset className="form-section"><legend>Horário de funcionamento</legend>
      <div className="form-grid">{[['opening','Abre às'],['closing','Fecha às'],['lunchStart','Início do intervalo'],['lunchEnd','Fim do intervalo']].map(([key,label])=><Field key={key} label={label}><input name={key} type="time" value={Number.isInteger(form[key])?clock(form[key]):''} onChange={e=>{if(!e.target.value)return;const [h,m]=e.target.value.split(':').map(Number);patch(key,h*60+m);}} required/></Field>)}</div>
      <p className="muted">Para não ter intervalo, use o mesmo horário de início e de fim.</p>
    </fieldset>
    <fieldset className="form-section"><legend>Dias de atendimento</legend>
      <div className="weekdays">{WEEKDAYS_SHORT.map((name,n)=><label key={n}><input type="checkbox" name="workingDays" value={n} checked={form.workingDays.includes(n)} onChange={e=>toggleDay(n,e.target.checked)}/>{name}<span className="sr-only"> ({WEEKDAYS[n]})</span></label>)}</div>
    </fieldset>
    {error&&<p role="alert" className="error">{error}</p>}
    <div className="form-actions"><Button type="submit" busy={busy}>Salvar dados da empresa</Button><Button secondary disabled={busy} reason="Aguarde o salvamento terminar." onClick={close}>Cancelar</Button></div>
  </form>;
}

function KodexContact({contact}){
  const whatsapp=safeUrl(contact?.whatsapp,{allowRelative:false}),phone=typeof contact?.phone==='string'?contact.phone.trim():'';
  if(!phone)return <p>As demais configurações da oficina são feitas pela KodeX. Fale com a KodeX para pedir uma mudança.</p>;
  return <p>As demais configurações da oficina são feitas pela KodeX. Para pedir uma mudança, fale com a KodeX: {whatsapp?<a className="text-link" href={whatsapp} target="_blank" rel="noopener noreferrer">{phone}<span className="sr-only"> (abre o WhatsApp em nova aba)</span></a>:<b>{phone}</b>}.</p>;
}

function CompanyData({d,act,contact}){
  const s=d.settings||{},canEdit=can(d.user,'companyEdit'),[editing,setEditing]=useState(false);
  return <>
    <Panel title="Dados da empresa" detail={canEdit?'Nome, contato e horário de funcionamento usados na agenda e no atendimento.':'Somente leitura. O gerente da oficina altera estes dados.'} action={canEdit&&!editing&&<Button small secondary onClick={()=>setEditing(true)}><Pencil size={15}/> Editar</Button>}>
      {editing?<CompanyEditor settings={s} act={act} close={()=>setEditing(false)}/>:<dl className="detail-list">
        <div><dt>Nome da empresa</dt><dd>{s.name||'—'}</dd></div>
        <div><dt>Telefone</dt><dd>{s.phone||'Não informado'}</dd></div>
        <div><dt>Endereço</dt><dd>{s.address||'Não informado'}</dd></div>
        <div><dt>Horário de funcionamento</dt><dd>{hoursSummary(s)}</dd></div>
        <div><dt>Intervalo</dt><dd>{lunchSummary(s)}</dd></div>
        <div><dt>Dias de atendimento</dt><dd>{daysSummary(s.workingDays)}</dd></div>
      </dl>}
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
      <Table rows={rows} empty="Nenhuma atividade registrada." columns={[["Quando",a=>a.count>1?<>{stamp(a.created_at)}<small>desde {stamp(a.since)}</small></>:stamp(a.created_at)],["O que aconteceu",a=><><b>{auditLabel(a.action)}</b>{a.count>1&&<small className="audit-count">{a.count} vezes seguidas</small>}<details className="audit-tech"><summary>Detalhes técnicos</summary><code className="mono">{a.action}</code>{a.entity&&<code className="mono">{a.entity}</code>}</details></>],["Quem",actor]]}/>
    </Panel>
    <Panel title="Envios automáticos recentes" detail="Lembretes e avisos enviados pelo WhatsApp conectado.">
      <Table rows={jobs} empty="Nenhum envio automático recente." columns={[["Cliente",j=>j.customer],["Tipo",j=>JOB_KINDS[j.kind]||'Aviso automático'],["Situação",j=><Badge value={j.status}/>],["Detalhe",j=>j.error||stamp(j.due_at)]]}/>
    </Panel>
  </>;
}

export default function CompanyPage({d,act,contact,mutate,setModal}){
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
    <div id="company-tabpanel" role="tabpanel" aria-labelledby={'company-tab-'+tab}>{tab==='dados'&&<CompanyData d={d} act={act} contact={contact}/>}{tab==='servicos'&&showCatalog&&<ServiceCatalog d={d} mutate={mutate} setModal={setModal}/>}{tab==='atividade'&&showActivity&&<CompanyActivity d={d}/>}</div></>;
}
