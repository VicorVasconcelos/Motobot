import {UserFacingError} from './errors.js';

// Weekly opening hours, closed dates and "open now" for the workshop. Everything here is pure: no database and no clock of its own
// (the instant is always an argument), so the API, the assistant and the tests agree. Time zone: America/Sao_Paulo.
//
// Stored model (settings.businessHours): 7 entries, one per weekday (0 = Sunday), each
//   {day, open, opening, closing, lunchStart, lunchEnd}   minutes since midnight; a closed day or no lunch break uses null.
// settings.closedDates: [{date:'AAAA-MM-DD', reason:'Natal'}], at most 60, sorted.
// Without settings.businessHours the schedule is derived from the older global fields (opening, closing, lunchStart, lunchEnd, workingDays).
export const TIME_ZONE='America/Sao_Paulo';
export const MAX_CLOSED_DATES=60,MAX_REASON_LENGTH=60,MIN_OPEN_MINUTES=30;
// Closed dates older than this many days are expired: the view does not return them and an update drops them.
const EXPIRED_AFTER_DAYS=60;
export const WEEKDAY_SHORT=['dom','seg','ter','qua','qui','sex','sáb'];
export const WEEKDAY_NAMES=['domingo','segunda-feira','terça-feira','quarta-feira','quinta-feira','sexta-feira','sábado'];
export const WEEKDAY_PLURAL=['aos domingos','às segundas-feiras','às terças-feiras','às quartas-feiras','às quintas-feiras','às sextas-feiras','aos sábados'];
const WEEKDAY_ARTICLE=['no','na','na','na','na','na','no'];
const MONDAY_FIRST=[1,2,3,4,5,6,0],DAY_KEYS=['day','open','opening','closing','lunchStart','lunchEnd'],CLOSED_KEYS=['date','reason'];
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const cap=text=>text.charAt(0).toUpperCase()+text.slice(1);
const isInt=value=>Number.isInteger(value);

export const timeLabel=minute=>`${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;
export function isDay(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T12:00:00Z');
  return !Number.isNaN(date.valueOf())&&date.toISOString().slice(0,10)===value;
}
export const weekdayOf=day=>new Date(day+'T12:00:00Z').getUTCDay();
export function addDays(day,amount){const date=new Date(day+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+amount);return date.toISOString().slice(0,10);}
export const dayDiff=(from,to)=>Math.round((Date.parse(to+'T12:00:00Z')-Date.parse(from+'T12:00:00Z'))/86400000);
export const brDate=day=>day.split('-').reverse().join('/');
export const shortDate=day=>brDate(day).slice(0,5);

const isDate=value=>Object.prototype.toString.call(value)==='[object Date]';
// The local day and minute of an instant (a Date, an ISO string, a number) or of an already local {day, minute}.
export function clockOf(value=new Date()){
  if(value&&typeof value==='object'&&!isDate(value)){
    if(isDay(value.day)&&isInt(value.minute)&&value.minute>=0&&value.minute<=1439)return {day:value.day,minute:value.minute};
    throw new TypeError('Instante inválido.');
  }
  const date=isDate(value)?value:new Date(value);
  if(Number.isNaN(date.valueOf()))throw new TypeError('Instante inválido.');
  const parts=Object.fromEntries(formatter.formatToParts(date).map(part=>[part.type,part.value]));
  return {day:`${parts.year}-${parts.month}-${parts.day}`,minute:Number(parts.hour)*60+Number(parts.minute)};
}

const closedEntry=day=>({day,open:false,opening:null,closing:null,lunchStart:null,lunchEnd:null});
const openEntry=(day,opening,closing,lunch)=>({day,open:true,opening,closing,lunchStart:lunch?lunch[0]:null,lunchEnd:lunch?lunch[1]:null});
const hasLunch=entry=>!!entry&&entry.open!==false&&isInt(entry.lunchStart)&&isInt(entry.lunchEnd)&&entry.lunchEnd>entry.lunchStart;

// The week derived from the global fields of older settings. Lenient on purpose: whatever was stored keeps working.
export function deriveDays(settings={}){
  const opening=isInt(settings.opening)&&settings.opening>=0&&settings.opening<1440?settings.opening:480;
  const closing=isInt(settings.closing)&&settings.closing>opening&&settings.closing<=1440?settings.closing:(1080>opening?1080:1440);
  const lunch=isInt(settings.lunchStart)&&isInt(settings.lunchEnd)&&settings.lunchStart>=0&&settings.lunchEnd>settings.lunchStart&&settings.lunchEnd<=1440?[settings.lunchStart,settings.lunchEnd]:null;
  const working=Array.isArray(settings.workingDays)?settings.workingDays.filter(day=>isInt(day)&&day>=0&&day<=6):[1,2,3,4,5,6];
  return [0,1,2,3,4,5,6].map(day=>working.includes(day)?openEntry(day,opening,closing,lunch):closedEntry(day));
}

// Strict validation of the per-weekday schedule. Returns the 7 normalized entries (sorted by weekday) or throws a UserFacingError in Portuguese.
export function validateDays(input){
  let list=input;
  if(list&&typeof list==='object'&&!Array.isArray(list))list=Object.entries(list).map(([key,value])=>value&&typeof value==='object'&&!Array.isArray(value)?{day:Number(key),...value}:value);
  if(!Array.isArray(list)||list.length!==7)throw new UserFacingError('Informe o horário dos 7 dias da semana.');
  const seen=new Set(),days=[];
  for(const raw of list){
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new UserFacingError('Horário por dia inválido.');
    const extra=Object.keys(raw).find(key=>!DAY_KEYS.includes(key));
    if(extra)throw new UserFacingError(`Campo não permitido no horário do dia: ${extra.slice(0,30)}.`);
    const day=raw.day;
    if(!isInt(day)||day<0||day>6)throw new UserFacingError('Dia da semana inválido: use 0 (domingo) até 6 (sábado).');
    const name=cap(WEEKDAY_NAMES[day]);
    if(seen.has(day))throw new UserFacingError(`${name} aparece mais de uma vez.`);
    seen.add(day);
    if(typeof raw.open!=='boolean')throw new UserFacingError(`${name}: informe se a oficina abre ou não nesse dia.`);
    if(!raw.open){days.push(closedEntry(day));continue;}
    const {opening,closing,lunchStart,lunchEnd}=raw;
    if(!isInt(opening)||opening<0||opening>1439)throw new UserFacingError(`${name}: horário de abertura inválido.`);
    if(!isInt(closing)||closing<1||closing>1440)throw new UserFacingError(`${name}: horário de fechamento inválido.`);
    if(closing<=opening)throw new UserFacingError(`${name}: a abertura deve ser antes do fechamento.`);
    if(closing-opening<MIN_OPEN_MINUTES)throw new UserFacingError(`${name}: o expediente precisa ter pelo menos ${MIN_OPEN_MINUTES} minutos.`);
    const none=value=>value===null||value===undefined;
    let lunch=null;
    if(!(none(lunchStart)&&none(lunchEnd))&&lunchStart!==lunchEnd){
      if(!isInt(lunchStart)||!isInt(lunchEnd)||lunchStart<0||lunchEnd>1440)throw new UserFacingError(`${name}: horário de almoço inválido.`);
      if(lunchEnd<lunchStart)throw new UserFacingError(`${name}: o fim do almoço deve ser depois do início.`);
      if(lunchStart<=opening||lunchEnd>=closing)throw new UserFacingError(`${name}: o almoço deve ficar dentro do expediente.`);
      lunch=[lunchStart,lunchEnd];
    }
    days.push(openEntry(day,opening,closing,lunch));
  }
  if(!days.some(entry=>entry.open))throw new UserFacingError('Mantenha pelo menos um dia de funcionamento aberto.');
  return days.sort((a,b)=>a.day-b.day);
}

const cleanReason=value=>String(value).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g,' ').replace(/\s+/g,' ').trim();
// Strict validation of the closed dates (holidays, days off). Returns them sorted, or throws a UserFacingError in Portuguese.
export function validateClosedDates(input){
  if(input===undefined||input===null)return [];
  if(!Array.isArray(input))throw new UserFacingError('A lista de datas fechadas é inválida.');
  if(input.length>MAX_CLOSED_DATES)throw new UserFacingError(`Cadastre no máximo ${MAX_CLOSED_DATES} datas fechadas.`);
  const seen=new Set(),list=[];
  for(const item of input){
    if(!item||typeof item!=='object'||Array.isArray(item))throw new UserFacingError('Data fechada inválida.');
    const extra=Object.keys(item).find(key=>!CLOSED_KEYS.includes(key));
    if(extra)throw new UserFacingError(`Campo não permitido na data fechada: ${extra.slice(0,30)}.`);
    if(!isDay(item.date)||item.date<'2000-01-01'||item.date>'2100-12-31')throw new UserFacingError(`Data fechada inválida: ${String(item.date).slice(0,20)}. Use o formato AAAA-MM-DD.`);
    if(seen.has(item.date))throw new UserFacingError(`A data ${brDate(item.date)} aparece mais de uma vez.`);
    seen.add(item.date);
    if(item.reason!==undefined&&item.reason!==null&&typeof item.reason!=='string')throw new UserFacingError('O motivo da data fechada deve ser um texto.');
    const reason=cleanReason(item.reason??'');
    if(reason.length>MAX_REASON_LENGTH)throw new UserFacingError(`O motivo de ${brDate(item.date)} pode ter até ${MAX_REASON_LENGTH} caracteres.`);
    list.push({date:item.date,reason});
  }
  return list.sort((a,b)=>a.date.localeCompare(b.date));
}
// Reading side: whatever is stored, never throws; invalid items are dropped.
function lenientClosedDates(value){
  if(!Array.isArray(value))return [];
  const seen=new Set(),list=[];
  for(const item of value){
    if(!item||typeof item!=='object'||!isDay(item.date)||seen.has(item.date))continue;
    seen.add(item.date);list.push({date:item.date,reason:typeof item.reason==='string'?cleanReason(item.reason).slice(0,MAX_REASON_LENGTH):''});
  }
  return list.sort((a,b)=>a.date.localeCompare(b.date)).slice(0,MAX_CLOSED_DATES);
}

// Strict validation of a whole update: {businessHours, closedDates}.
export const validateSchedule=input=>({businessHours:validateDays(input?.businessHours),closedDates:validateClosedDates(input?.closedDates)});

// The effective schedule of the settings (or of an already built schedule): the stored per-weekday hours when valid, otherwise the global fields.
export function scheduleOf(source){
  if(source?.kind==='schedule')return source;
  let days=null;
  if(source?.businessHours!=null){try{days=validateDays(source.businessHours);}catch{days=null;}}
  return {kind:'schedule',custom:!!days,businessHours:days||deriveDays(source||{}),closedDates:lenientClosedDates(source?.closedDates)};
}

// The global fields kept coherent with a per-weekday schedule, so the Painel mestre and anything older keep reading valid values.
export function deriveGlobals(days){
  const open=days.filter(entry=>entry.open),counts=new Map();
  for(const entry of open)if(hasLunch(entry)){const key=`${entry.lunchStart}-${entry.lunchEnd}`;counts.set(key,(counts.get(key)||0)+1);}
  let best=null;for(const [key,count] of counts)if(!best||count>best.count)best={key,count};
  const [lunchStart,lunchEnd]=best?best.key.split('-').map(Number):[720,720];
  return {opening:open.length?Math.min(...open.map(entry=>entry.opening)):480,closing:open.length?Math.max(...open.map(entry=>entry.closing)):1080,lunchStart,lunchEnd,workingDays:open.map(entry=>entry.day).sort((a,b)=>a-b)};
}

// Hours of one calendar day (AAAA-MM-DD): the weekday hours, unless the date is closed (holiday or day off).
export function hoursForDate(source,day){
  if(!isDay(day))throw new UserFacingError('Informe uma data válida.');
  const schedule=scheduleOf(source),weekday=weekdayOf(day),closed=schedule.closedDates.find(item=>item.date===day),entry=schedule.businessHours[weekday];
  const none={date:day,weekday,open:false,opening:null,closing:null,lunchStart:null,lunchEnd:null};
  if(closed)return {...none,reason:'data_fechada',closedReason:closed.reason};
  if(!entry.open)return {...none,reason:'dia_fechado'};
  return {date:day,weekday,open:true,reason:'aberto',opening:entry.opening,closing:entry.closing,lunchStart:entry.lunchStart,lunchEnd:entry.lunchEnd};
}

// The open stretches of a day (two when there is a lunch break).
export function segmentsOf(hours){
  if(!hours?.open)return [];
  if(!hasLunch(hours))return [[hours.opening,hours.closing]];
  const segments=[];
  if(hours.lunchStart>hours.opening)segments.push([hours.opening,Math.min(hours.lunchStart,hours.closing)]);
  if(hours.lunchEnd<hours.closing)segments.push([Math.max(hours.lunchEnd,hours.opening),hours.closing]);
  return segments;
}
export const hoursPhrase=hours=>`das ${timeLabel(hours.opening)} às ${timeLabel(hours.closing)}${hasLunch(hours)?` (almoço ${timeLabel(hours.lunchStart)}–${timeLabel(hours.lunchEnd)})`:''}`;

// The next time the workshop opens after the given day, looking at most ~400 days ahead (null when it never opens).
export function nextOpenAfter(source,day){
  const schedule=scheduleOf(source);
  for(let ahead=1;ahead<=400;ahead++){
    const date=addDays(day,ahead),hours=hoursForDate(schedule,date);
    if(hours.open)return {date,time:timeLabel(hours.opening),weekday:hours.weekday,daysAhead:ahead};
  }
  return null;
}

// Is the workshop open at this instant? reason: 'aberto' | 'fora_do_expediente' | 'almoco' | 'dia_fechado' | 'data_fechada'.
// nextOpen is the next moment it opens (null while open); closesAt is the closing time of the day (null while closed).
export function statusAt(source,at=new Date()){
  const schedule=scheduleOf(source),{day,minute}=clockOf(at),today=hoursForDate(schedule,day),base={date:day,minute,today};
  if(!today.open)return {...base,open:false,reason:today.reason,closesAt:null,nextOpen:nextOpenAfter(schedule,day)};
  const segments=segmentsOf(today),current=segments.find(([from,to])=>minute>=from&&minute<to);
  if(current)return {...base,open:true,reason:'aberto',closesAt:timeLabel(today.closing),segmentEndsAt:timeLabel(current[1]),nextOpen:null};
  const upcoming=segments.find(([from])=>from>minute);
  if(upcoming){
    const lunch=hasLunch(today)&&minute>=today.lunchStart&&minute<today.lunchEnd;
    return {...base,open:false,reason:lunch?'almoco':'fora_do_expediente',closesAt:null,nextOpen:{date:day,time:timeLabel(upcoming[0]),weekday:today.weekday,daysAhead:0}};
  }
  return {...base,open:false,reason:'fora_do_expediente',closesAt:null,nextOpen:nextOpenAfter(schedule,day)};
}

// The last moment the workshop was open before this instant ({day, minute}), or null. It marks where the current closed period began.
export function closedSince(source,at=new Date()){
  const schedule=scheduleOf(source),{day,minute}=clockOf(at);
  for(let back=0;back<=70;back++){
    const date=addDays(day,-back),ends=segmentsOf(hoursForDate(schedule,date)).map(segment=>segment[1]).filter(end=>back>0||end<=minute);
    if(ends.length)return {day:date,minute:Math.max(...ends)};
  }
  return null;
}

const signature=entry=>entry.open?`${entry.opening}-${entry.closing}-${hasLunch(entry)?entry.lunchStart+'-'+entry.lunchEnd:''}`:'fechado';
const dayRange=days=>{const names=days.map(entry=>WEEKDAY_SHORT[entry.day]);return names.length===1?names[0]:names.length===2?`${names[0]} e ${names[1]}`:`${names[0]} a ${names.at(-1)}`;};
const hoursRange=entry=>`${timeLabel(entry.opening)}–${timeLabel(entry.closing)}${hasLunch(entry)?` (almoço ${timeLabel(entry.lunchStart)}–${timeLabel(entry.lunchEnd)})`:''}`;
// "Seg a sex, 08:00–18:00 (almoço 12:00–13:00); sáb 08:00–12:00; dom fechado" (weeks start on Monday).
export function describe(source){
  const {businessHours}=scheduleOf(source),groups=[];
  for(const entry of MONDAY_FIRST.map(index=>businessHours[index])){
    const last=groups.at(-1);
    if(last&&last.signature===signature(entry))last.days.push(entry);else groups.push({signature:signature(entry),days:[entry]});
  }
  if(groups.length===1)return groups[0].days[0].open?`Todos os dias, ${hoursRange(groups[0].days[0])}`:'Fechado todos os dias';
  const text=groups.map(({days})=>days[0].open?`${dayRange(days)}${days.length>1?',':''} ${hoursRange(days[0])}`:`${dayRange(days)} fechado`).join('; ');
  return cap(text);
}

// Closed dates from a day on (inclusive), soonest first.
export const upcomingClosedDates=(source,fromDay,limit=MAX_CLOSED_DATES)=>scheduleOf(source).closedDates.filter(item=>item.date>=fromDay).slice(0,limit);
// "25/12 (Natal), 01/01" (the year appears only when it differs from the current one).
export function describeClosedDates(source,{from=clockOf().day,limit=8}={}){
  return upcomingClosedDates(source,from,limit).map(item=>`${item.date.slice(0,4)===from.slice(0,4)?shortDate(item.date):brDate(item.date)}${item.reason?` (${item.reason})`:''}`).join(', ');
}

// "hoje às 13:00", "amanhã às 08:00", "na segunda-feira (14/12) às 08:00".
export function whenLabel(point,fromDay){
  const diff=dayDiff(fromDay,point.date);
  const day=diff===0?'hoje':diff===1?'amanhã':`${WEEKDAY_ARTICLE[weekdayOf(point.date)]} ${WEEKDAY_NAMES[weekdayOf(point.date)]} (${shortDate(point.date)})`;
  return `${day} às ${point.time}`;
}
export function statusText(status){
  if(status.open)return `Aberto agora · fecha às ${status.closesAt}`;
  if(status.reason==='almoco')return `Fechado para o almoço · volta às ${status.nextOpen.time}`;
  const lead=status.reason==='data_fechada'?'Fechado hoje (feriado/folga)':'Fechado agora';
  return status.nextOpen?`${lead} · abre ${whenLabel(status.nextOpen,status.date)}`:lead;
}

// What the screens read: the effective week, the closed dates, a summary and the server-computed "open now".
export function hoursView(settings,at=new Date()){
  const schedule=scheduleOf(settings),status=statusAt(schedule,at),oldest=addDays(clockOf(at).day,-EXPIRED_AFTER_DAYS);
  return {
    businessHours:schedule.businessHours,closedDates:schedule.closedDates.filter(item=>item.date>=oldest),hoursText:describe(schedule),
    openStatus:{open:status.open,reason:status.reason,text:statusText(status),closesAt:status.closesAt,date:status.date,time:timeLabel(status.minute),
      today:status.today.open?{open:true,opening:status.today.opening,closing:status.today.closing,lunchStart:status.today.lunchStart,lunchEnd:status.today.lunchEnd}:{open:false,reason:status.today.reason},
      nextOpen:status.nextOpen?{date:status.nextOpen.date,time:status.nextOpen.time,label:whenLabel(status.nextOpen,status.date)}:null}
  };
}

const sameSet=(a,b)=>JSON.stringify([...new Set(a||[])].sort())===JSON.stringify([...new Set(b||[])].sort());
// Translates an update of the hours fields into what must be saved. `current` are the stored settings, `patch` the request body.
//  - businessHours (per weekday): validated; the global fields are rewritten from it so they stay coherent.
//  - only global fields that really changed (older screens): the week becomes uniform again (businessHours = null).
//  - closedDates: validated; dates more than 60 days in the past are dropped.
export function hoursPatch(current,patch,at=new Date()){
  const out={},has=key=>Object.hasOwn(patch,key);
  if(has('businessHours')){
    const days=validateDays(patch.businessHours);
    Object.assign(out,deriveGlobals(days),{businessHours:days});
  }else if(['opening','closing','lunchStart','lunchEnd'].some(key=>has(key)&&patch[key]!==current[key])||(has('workingDays')&&!sameSet(patch.workingDays,current.workingDays)))out.businessHours=null;
  if(has('closedDates')){const oldest=addDays(clockOf(at).day,-EXPIRED_AFTER_DAYS);out.closedDates=validateClosedDates(patch.closedDates).filter(item=>item.date>=oldest);}
  return out;
}

// Confirmed appointments that no longer fit the hours (closed day, outside the expediente or inside the lunch break).
export function appointmentConflicts(source,rows,limit=50){
  const schedule=scheduleOf(source),items=[];
  for(const row of rows){
    const hours=hoursForDate(schedule,row.day);let reason='';
    if(!hours.open)reason=hours.reason;
    else if(row.start<hours.opening||row.end>hours.closing)reason='fora_do_expediente';
    else if(hasLunch(hours)&&row.start<hours.lunchEnd&&row.end>hours.lunchStart)reason='almoco';
    if(reason)items.push({code:row.code,day:row.day,start:row.start,reason});
  }
  return {total:items.length,items:items.slice(0,limit)};
}