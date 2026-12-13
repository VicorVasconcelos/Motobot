// Provisional holds (virtual 2 h reservation of a time for a request that waits for the stock check): pure helpers shared by the Agenda,
// the Operação summary, the service flow list and the bell, so the rules are covered by unit tests (tests/holds.test.js).
// A hold is NOT an appointment: it is never counted with the confirmed ones, never edited or cancelled from the Agenda and never goes to Google Calendar.
import {can,ordersPageAvailable} from './permissions.js';

export const HOLD_WAITING_TEXT='Aguardando conferência de estoque';
export const HOLD_RELEASED_TEXT='Horário liberado (prazo encerrado)';
export const HOLD_CONVERTED_TEXT='Confirmado automaticamente';
export const HOLD_ENDED_TEXT='Reserva do horário encerrada';

const ZONE='America/Sao_Paulo';
const clockFormat=new Intl.DateTimeFormat('pt-BR',{timeZone:ZONE,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const dayFormat=new Intl.DateTimeFormat('en-CA',{timeZone:ZONE,year:'numeric',month:'2-digit',day:'2-digit'});
const pad=value=>String(value).padStart(2,'0');
const stampOf=iso=>Date.parse(iso);

// Minutes after midnight -> "HH:MM".
export const minuteClock=value=>`${pad(Math.floor(value/60))}:${pad(value%60)}`;
// "YYYY-MM-DD" -> "DD/MM".
export const dayMonth=day=>typeof day==='string'&&day.length>=10?`${day.slice(8,10)}/${day.slice(5,7)}`:'';
// An ISO instant -> "HH:MM" in the shop's time zone ('' when it is not a valid instant).
export const holdClock=iso=>Number.isFinite(stampOf(iso))?clockFormat.format(stampOf(iso)):'';
// The deadline of the hold: just the clock on the current day, with the date when it falls on another day.
export function holdDeadline(until,today=''){
  const clock=holdClock(until);
  if(!clock)return '';
  const day=dayFormat.format(stampOf(until));
  return !today||day===today?clock:`${dayMonth(day)} ${clock}`;
}
export const holdBadgeText=(hold,today='')=>`Provisório · reservado até ${holdDeadline(hold?.until,today)}`;
export const provisionalCount=count=>`${count} ${count===1?'provisório':'provisórios'}`;

// Only a hold whose deadline has not passed counts: the panel refreshes every few seconds and the clock decides in between.
export const isLiveHold=(hold,now)=>hold?.status==='provisional'&&stampOf(hold.until)>now;
const byTimeline=(a,b)=>String(a.day).localeCompare(String(b.day))||a.start-b.start||String(a.id).localeCompare(String(b.id));
// The holds shown for a period: live ones inside [from, to], optionally of one appointment type (the server sends the type NAME), in timeline order.
export const provisionalHolds=(rows,{now,from,to,resourceName=''}={})=>(rows||[]).filter(hold=>isLiveHold(hold,now)&&hold.day>=from&&hold.day<=to&&(!resourceName||hold.resource===resourceName)).sort(byTimeline);
// Appointments and holds on one timeline (list view and type columns). Each entry says what it is.
export const timelineOf=(appointments,holds)=>[...appointments.map(row=>({kind:'appointment',row})),...holds.map(row=>({kind:'hold',row}))].sort((a,b)=>byTimeline(a.row,b.row)||(a.kind===b.kind?0:a.kind==='appointment'?-1:1));

// What the service flow list says about the time of a request. null when the request never reserved a time.
export function flowHold(flow,now){
  if(!flow||!flow.hold_day||!flow.hold_state)return null;
  const slot=`${dayMonth(flow.hold_day)} ${minuteClock(flow.hold_start)} até ${minuteClock(flow.hold_end)}`,state=flow.hold_state;
  const waiting=flow.status==='stock_pending';
  if(state==='active'&&waiting&&flow.hold_active!==false&&stampOf(flow.hold_until)>now)return {state:'active',text:`Horário reservado: ${slot}`,detail:`Reserva provisória até ${holdClock(flow.hold_until)}`};
  if(state==='expired'||(state==='active'&&waiting))return {state:'expired',text:HOLD_RELEASED_TEXT,detail:`Era ${slot}`};
  if(state==='converted')return {state:'converted',text:HOLD_CONVERTED_TEXT,detail:`Horário ${slot}`};
  if(state==='released')return {state:'released',text:HOLD_ENDED_TEXT,detail:`Era ${slot}`};
  return null;
}

// The screen that lists the service flows for this person ('' when none): Atendimento for the front desk, Serviços otherwise.
export function flowPageFor({user,modules,profile}={}){
  if(!user)return '';
  const has=module=>!Array.isArray(modules)||modules.includes(module);
  if(can(user,'frontDesk')&&has('inbox')&&profile?.navigation?.inbox!==false)return 'inbox';
  if(ordersPageAvailable({modules,profile}))return 'orders';
  return '';
}
// The shortcut from a hold to its request: only when the person receives the flow list (the server decides that) and has a screen for it.
export function holdFlowLink({hold,flows,user,modules,profile}){
  const flow=(flows||[]).find(item=>item.id===hold?.id),page=flowPageFor({user,modules,profile});
  return flow&&page?{page,flowId:flow.id}:null;
}