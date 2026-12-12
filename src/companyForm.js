import {time} from './api.js';

// The company data form sends only these three fields. The opening hours travel in their own request (hoursPayload):
// the server accepts both in /api/settings and refuses anything else (400). Never send the whole settings object.
export const COMPANY_KEYS=['name','phone','address'];
export const HOURS_KEYS=['businessHours','closedDates'];
// True when a settings patch touches the week or the closed dates (only then do the hours need to be checked before saving).
export const hoursChanged=patch=>!!patch&&HOURS_KEYS.some(key=>Object.hasOwn(patch,key));
export const WEEKDAYS=['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];
export const WEEKDAYS_SHORT=['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];
// The week starts on Monday on screen; the server numbers the days 0 (Sunday) to 6 (Saturday).
export const DAY_ORDER=[1,2,3,4,5,6,0];
export const MAX_CLOSED_DATES=60,MAX_REASON_LENGTH=60,MIN_OPEN_MINUTES=30,EXPIRED_AFTER_DAYS=60;
const DEFAULT_TIMES={opening:'08:00',closing:'18:00',lunchStart:'12:00',lunchEnd:'13:00'};

export function companyPayload(source){
  const text=key=>String(source?.[key]??'').trim();
  return {name:text('name'),phone:text('phone'),address:text('address')};
}

// Returns the first problem in plain Portuguese, or '' when the form can be sent.
export function validateCompany(form){
  if(companyPayload(form).name.length<2)return 'Informe o nome da empresa (mínimo de 2 letras).';
  return '';
}

// ---------- Opening hours per weekday ----------
// "HH:MM" (also "H:MM" and "HHMM") to minutes since midnight; 24:00 is 1440 (closing at midnight). null when it is not a time.
export function parseClock(text){
  const match=/^(\d{1,2}):?(\d{2})$/.exec(String(text??'').trim());
  if(!match)return null;
  const minutes=Number(match[1])*60+Number(match[2]);
  return Number(match[2])<60&&minutes<=1440?minutes:null;
}
// Minutes to "HH:MM" ("24:00" for 1440); '' when it is not a valid number of minutes.
export const formatClock=minutes=>Number.isInteger(minutes)&&minutes>=0&&minutes<=1440?time(minutes):'';

const isLunch=entry=>Number.isInteger(entry?.lunchStart)&&Number.isInteger(entry?.lunchEnd)&&entry.lunchEnd>entry.lunchStart;
// One weekday of the server (minutes) as the form holds it (texts the person types). Closed days keep sensible defaults for when they are opened.
export function dayForm(entry,day){
  const open=!!entry?.open,lunch=open&&isLunch(entry);
  return {day,open,
    opening:open?formatClock(entry.opening):DEFAULT_TIMES.opening,closing:open?formatClock(entry.closing):DEFAULT_TIMES.closing,
    lunch,lunchStart:lunch?formatClock(entry.lunchStart):DEFAULT_TIMES.lunchStart,lunchEnd:lunch?formatClock(entry.lunchEnd):DEFAULT_TIMES.lunchEnd};
}
const byDate=(a,b)=>a.date.localeCompare(b.date);
export const isoDay=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const parsed=new Date(value+'T12:00:00Z');
  return !Number.isNaN(parsed.valueOf())&&parsed.toISOString().slice(0,10)===value;
};
export const addDays=(day,amount)=>{const parsed=new Date(day+'T12:00:00Z');parsed.setUTCDate(parsed.getUTCDate()+amount);return parsed.toISOString().slice(0,10);};
export const brDate=day=>isoDay(day)?day.split('-').reverse().join('/'):'';
export const weekdayName=day=>WEEKDAYS[new Date(day+'T12:00:00Z').getUTCDay()];
export const weekdayShort=day=>WEEKDAYS_SHORT[new Date(day+'T12:00:00Z').getUTCDay()];

// The editable model of what the server sends in settings: {days: 7 entries, Monday first; closedDates: [{date, reason}] sorted}.
export function hoursForm(settings,{today=''}={}){
  const list=Array.isArray(settings?.businessHours)?settings.businessHours:[],oldest=isoDay(today)?addDays(today,-EXPIRED_AFTER_DAYS):'';
  // Dates already expired on the server (more than 60 days ago) are not loaded: only dates added now are held to that limit.
  const closed=Array.isArray(settings?.closedDates)?settings.closedDates.filter(item=>isoDay(item?.date)&&item.date>=oldest).map(item=>({date:item.date,reason:typeof item.reason==='string'?item.reason:''})):[];
  return {days:DAY_ORDER.map(day=>dayForm(list.find(entry=>entry?.day===day),day)),closedDates:closed.sort(byDate)};
}

// The body of PATCH /api/settings for the hours: 7 entries (0 = Sunday first) in minutes, null for a closed day or no lunch.
export function hoursPayload(form){
  const days=[...(form?.days||[])].sort((a,b)=>a.day-b.day).map(entry=>{
    if(!entry.open)return {day:entry.day,open:false,opening:null,closing:null,lunchStart:null,lunchEnd:null};
    return {day:entry.day,open:true,opening:parseClock(entry.opening),closing:parseClock(entry.closing),lunchStart:entry.lunch?parseClock(entry.lunchStart):null,lunchEnd:entry.lunch?parseClock(entry.lunchEnd):null};
  });
  return {businessHours:days,closedDates:[...(form?.closedDates||[])].map(item=>({date:item.date,reason:String(item.reason||'').trim()})).sort(byDate)};
}

// Why a date cannot go into the closed-dates list, or '' when it can. `others` are the dates already listed.
export function closedDateProblem(date,reason,others=[],today=''){
  if(!date)return 'Escolha a data.';
  if(!isoDay(date)||date<'2000-01-01'||date>'2100-12-31')return 'Data inválida. Use uma data entre 2000 e 2100.';
  if(String(reason||'').trim().length>MAX_REASON_LENGTH)return `O motivo pode ter até ${MAX_REASON_LENGTH} caracteres.`;
  if(others.some(item=>item.date===date))return `A data ${brDate(date)} já está na lista.`;
  if(isoDay(today)&&date<addDays(today,-EXPIRED_AFTER_DAYS))return 'Datas com mais de 60 dias no passado não são guardadas.';
  return '';
}

// Mirrors the server (server/business-hours.js): {days: {weekday: message}, general, dates, count}. Nothing blocks showing the server's own errors.
export function validateHours(form,{today=''}={}){
  const days={};
  for(const entry of form?.days||[]){
    if(!entry.open)continue;
    const opening=parseClock(entry.opening),closing=parseClock(entry.closing);
    let problem='';
    if(opening===null||opening>1439)problem='Informe a hora de abertura no formato HH:MM (de 00:00 a 23:59).';
    else if(closing===null||closing<1)problem='Informe a hora de fechamento no formato HH:MM (até 24:00).';
    else if(closing<=opening)problem='A abertura deve ser antes do fechamento.';
    else if(closing-opening<MIN_OPEN_MINUTES)problem=`O expediente precisa ter pelo menos ${MIN_OPEN_MINUTES} minutos.`;
    else if(entry.lunch){
      const start=parseClock(entry.lunchStart),end=parseClock(entry.lunchEnd);
      if(start===null||end===null)problem='Informe o início e o fim do almoço no formato HH:MM.';
      else if(end<=start)problem='O fim do almoço deve ser depois do início.';
      else if(start<=opening||end>=closing)problem='O almoço deve ficar dentro do expediente.';
    }
    if(problem)days[entry.day]=problem;
  }
  const general=(form?.days||[]).some(entry=>entry.open)?'':'Mantenha pelo menos um dia de funcionamento aberto.';
  const list=form?.closedDates||[];
  let dates=list.length>MAX_CLOSED_DATES?`Cadastre no máximo ${MAX_CLOSED_DATES} datas fechadas.`:'';
  for(let index=0;index<list.length&&!dates;index++)dates=closedDateProblem(list[index].date,list[index].reason,list.slice(0,index),today);
  return {days,general,dates,count:Object.keys(days).length+(general?1:0)+(dates?1:0)};
}
// The problems as readable lines ("Segunda-feira: A abertura deve ser antes do fechamento."), Monday first.
export function problemLines(problems){
  const lines=DAY_ORDER.filter(day=>problems?.days?.[day]).map(day=>`${WEEKDAYS[day]}: ${problems.days[day]}`);
  if(problems?.general)lines.push(problems.general);
  if(problems?.dates)lines.push(`Feriados e folgas: ${problems.dates}`);
  return lines;
}

export const addClosedDate=(list,date,reason)=>[...list,{date,reason:String(reason||'').trim()}].sort(byDate);
export const removeClosedDate=(list,date)=>list.filter(item=>item.date!==date);

// Copies the hours of the first open day (Monday when it is open) to Monday–Friday ('weekdays') or to every day ('all').
// Returns {days, source}; source is the weekday number copied from, or null when no day is open (nothing changes).
export function copyHours(days,scope){
  const source=days.find(entry=>entry.open);
  if(!source)return {days,source:null};
  const targets=scope==='all'?DAY_ORDER:[1,2,3,4,5];
  return {source:source.day,days:days.map(entry=>targets.includes(entry.day)&&entry.day!==source.day?{...entry,open:true,opening:source.opening,closing:source.closing,lunch:source.lunch,lunchStart:source.lunchStart,lunchEnd:source.lunchEnd}:entry)};
}

// What a day looks like in read-only mode ("08:00–18:00 · almoço 12:00–13:00" or "Fechado"), from the minutes the server sends.
export function dayText(entry){
  if(!entry?.open)return 'Fechado';
  const base=`${formatClock(entry.opening)}–${formatClock(entry.closing)}`;
  return isLunch(entry)?`${base} · almoço ${formatClock(entry.lunchStart)}–${formatClock(entry.lunchEnd)}`:base;
}

const OUTSIDE_REASONS={dia_fechado:'dia fechado',data_fechada:'feriado ou folga',fora_do_expediente:'fora do expediente',almoco:'no horário do almoço'};
// The warning after saving new hours: confirmed appointments that no longer fit. null when none (or when the server sent nothing).
export function affectedNotice(affected,limit=5){
  const total=Number(affected?.total)||0;
  if(total<1)return null;
  const items=(Array.isArray(affected.items)?affected.items:[]).slice(0,limit).map(item=>({code:String(item.code||''),when:`${isoDay(item.day)?weekdayShort(item.day)+' '+brDate(item.day):'—'} às ${formatClock(item.start)||'—'}`,reason:OUTSIDE_REASONS[item.reason]||''}));
  return {total,items,more:Math.max(total-items.length,0),
    message:`${total} ${total===1?'agendamento confirmado ficou':'agendamentos confirmados ficaram'} fora do novo horário — revise na Agenda`};
}
