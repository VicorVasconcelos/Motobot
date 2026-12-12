import React,{useId,useRef,useState} from 'react';
import {AlertCircle,Copy,Plus,X} from 'lucide-react';
import {Button,Field} from './components';
import {DAY_ORDER,MAX_CLOSED_DATES,MAX_REASON_LENGTH,WEEKDAYS,addClosedDate,brDate,closedDateProblem,copyHours,dayText,formatClock,parseClock,problemLines,removeClosedDate,weekdayShort} from './companyForm';

// Shared by the Empresa page and the Painel mestre. The parent owns the form model (hoursForm in companyForm.js):
// {days, closedDates}. Nothing here talks to the server.

// "Aberto agora · fecha às 18:00" / "Fechado agora · abre amanhã às 08:00", straight from the server's openStatus.
export function OpenNow({status}){
  if(!status||typeof status.text!=='string'||!status.text)return null;
  const tone=status.open?'online':'offline';
  return <p className="hours-status"><span className={'status-pill '+tone}><span className={'status-dot '+tone} aria-hidden="true"/>{status.text}</span></p>;
}

// One alert that lists everything to fix (the same wording as the server). Hidden while there is nothing wrong.
export function HoursProblems({problems}){
  const lines=problemLines(problems);
  if(!lines.length)return null;
  return <div role="alert" className="error hours-problems"><AlertCircle size={18} aria-hidden="true"/><div><b>{lines.length===1?'Corrija este ponto antes de salvar:':'Corrija estes pontos antes de salvar:'}</b><ul>{lines.map(line=><li key={line}>{line}</li>)}</ul></div></div>;
}

function DayCard({entry,error,onChange}){
  const id=useId(),name=WEEKDAYS[entry.day],set=changes=>onChange({...entry,...changes});
  // Plain text (not the browser's time input): that one cannot show 24:00, and closing at midnight is allowed.
  const time=key=>({type:'text',inputMode:'numeric',autoComplete:'off',placeholder:'HH:MM',maxLength:5,value:entry[key],'aria-invalid':error?true:undefined,'aria-describedby':error?id+'-erro':undefined,
    onChange:e=>set({[key]:e.target.value}),
    onBlur:()=>{const minutes=parseClock(entry[key]);if(minutes!==null&&formatClock(minutes)!==entry[key])set({[key]:formatClock(minutes)});}});
  const hidden=<span className="sr-only"> ({name})</span>;
  return <div className={'hours-day'+(entry.open?'':' closed')} role="group" aria-labelledby={id}>
    <div className="hours-day-head">
      <b id={id}>{name}</b>
      <label className="hours-switch"><input type="checkbox" role="switch" checked={entry.open} onChange={e=>set({open:e.target.checked})}/><span aria-hidden="true">{entry.open?'Aberto':'Fechado'}</span><span className="sr-only">Aberto neste dia</span></label>
    </div>
    {entry.open?<div className="hours-day-fields">
      <Field label={<>Abre{hidden}</>}><input {...time('opening')}/></Field>
      <Field label={<>Fecha{hidden}</>}><input {...time('closing')}/></Field>
      <label className="hours-lunch"><input type="checkbox" checked={entry.lunch} onChange={e=>set({lunch:e.target.checked})}/><span>Fecha para almoço{hidden}</span></label>
      {entry.lunch&&<>
        <Field label={<>Início do almoço{hidden}</>}><input {...time('lunchStart')}/></Field>
        <Field label={<>Fim do almoço{hidden}</>}><input {...time('lunchEnd')}/></Field>
      </>}
    </div>:<p className="muted hours-closed-note">Fechado o dia todo.</p>}
    {error&&<p id={id+'-erro'} className="error">{error}</p>}
  </div>;
}

function ClosedDates({list,error,today,onChange}){
  const [draft,setDraft]=useState({date:'',reason:''}),[problem,setProblem]=useState(''),dateRef=useRef(null);
  const full=list.length>=MAX_CLOSED_DATES;
  function add(){
    const found=closedDateProblem(draft.date,draft.reason,list,today);
    if(found){setProblem(found);return;}
    onChange(addClosedDate(list,draft.date,draft.reason));setDraft({date:'',reason:''});setProblem('');dateRef.current?.focus();
  }
  function remove(date){onChange(removeClosedDate(list,date));dateRef.current?.focus();}
  // Enter here adds the date; it must not submit the form this editor sits in.
  const enter=e=>{if(e.key==='Enter'){e.preventDefault();if(!full)add();}};
  return <fieldset className="form-section hours-closed"><legend>Feriados e folgas</legend>
    <p className="muted">Datas em que a oficina não abre, mesmo no dia da semana em que costuma funcionar. Até {MAX_CLOSED_DATES} datas.</p>
    <div className="closed-add">
      <Field label="Data"><input ref={dateRef} type="date" value={draft.date} disabled={full} onChange={e=>{setDraft({...draft,date:e.target.value});setProblem('');}} onKeyDown={enter}/></Field>
      <Field label="Motivo (opcional)"><input type="text" value={draft.reason} maxLength={MAX_REASON_LENGTH} disabled={full} autoComplete="off" placeholder="Ex.: Natal" onChange={e=>setDraft({...draft,reason:e.target.value})} onKeyDown={enter}/></Field>
      <Button type="button" secondary disabled={full} reason={`Limite de ${MAX_CLOSED_DATES} datas atingido.`} onClick={add}><Plus size={16}/> Adicionar data</Button>
    </div>
    {problem&&<p role="alert" className="error">{problem}</p>}
    {full&&<p role="status" className="muted">Limite de {MAX_CLOSED_DATES} datas atingido. Remova uma data para adicionar outra.</p>}
    {list.length?<ul className="closed-dates" aria-label="Datas fechadas">{list.map(item=><li key={item.date}>
      <span><b>{brDate(item.date)}</b> <span className="muted">({weekdayShort(item.date)})</span>{item.reason&&<> · {item.reason}</>}</span>
      <Button type="button" small secondary aria-label={`Remover ${brDate(item.date)}`} onClick={()=>remove(item.date)}><X size={14}/> Remover</Button>
    </li>)}</ul>:<p className="muted closed-empty">Nenhuma data cadastrada.</p>}
    <p className="muted closed-count">{list.length} de {MAX_CLOSED_DATES} datas.</p>
    {error&&<p className="error">{error}</p>}
  </fieldset>;
}

// The editor: seven weekdays (Monday first) and the closed dates. `errors` is validateHours(...) or null while nothing should be flagged.
export default function BusinessHoursFields({value,onChange,errors=null,today=''}){
  const [note,setNote]=useState('');
  const setDay=entry=>onChange({...value,days:value.days.map(day=>day.day===entry.day?entry:day)});
  function copy(scope){
    const result=copyHours(value.days,scope);
    if(result.source===null){setNote('Abra pelo menos um dia para copiar o horário.');return;}
    onChange({...value,days:result.days});
    setNote(`Horário de ${WEEKDAYS[result.source]} copiado para ${scope==='all'?'todos os dias':'segunda a sexta'}.`);
  }
  return <>
    <fieldset className="form-section hours-week"><legend>Horário por dia da semana</legend>
      <p className="muted">A Lara usa estes horários para informar clientes e só marca agendamentos dentro do expediente.</p>
      <p className="muted">Use o formato HH:MM (24:00 para fechar à meia-noite). Os botões de copiar usam o horário de segunda-feira, ou do primeiro dia aberto.</p>
      <div className="row-actions hours-copy">
        <Button type="button" small secondary onClick={()=>copy('weekdays')}><Copy size={15}/> Copiar para os outros dias úteis</Button>
        <Button type="button" small secondary onClick={()=>copy('all')}><Copy size={15}/> Copiar para todos os dias</Button>
      </div>
      <p role="status" className="quiet-note hours-note">{note}</p>
      <div className="hours-days">{value.days.map(entry=><DayCard key={entry.day} entry={entry} error={errors?.days?.[entry.day]} onChange={setDay}/>)}</div>
      {errors?.general&&<p className="error">{errors.general}</p>}
    </fieldset>
    <ClosedDates list={value.closedDates} error={errors?.dates} today={today} onChange={closedDates=>onChange({...value,closedDates})}/>
  </>;
}

// Read-only view: same information, no controls. `settings` is what /api/state (or the master panel) sends.
export function HoursReadOnly({settings}){
  const days=Array.isArray(settings?.businessHours)?settings.businessHours:[],closed=Array.isArray(settings?.closedDates)?settings.closedDates:[];
  return <div className="hours-read">
    <OpenNow status={settings?.openStatus}/>
    {settings?.hoursText&&<p className="hours-text">{settings.hoursText}</p>}
    <dl className="hours-list">{DAY_ORDER.map(day=><div key={day}><dt>{WEEKDAYS[day]}</dt><dd>{dayText(days.find(entry=>entry?.day===day))}</dd></div>)}</dl>
    <h3 className="hours-sub">Feriados e folgas</h3>
    {closed.length?<ul className="closed-dates" aria-label="Datas fechadas">{closed.map(item=><li key={item.date}><span><b>{brDate(item.date)}</b> <span className="muted">({weekdayShort(item.date)})</span>{item.reason&&<> · {item.reason}</>}</span></li>)}</ul>:<p className="muted">Nenhuma data fechada cadastrada.</p>}
  </div>;
}
