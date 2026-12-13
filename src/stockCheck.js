// Stock check (conferência de estoque): helpers shared by the service catalogue, the service flow list, the bell and
// the master panel. Pure functions, so the rules are covered by unit tests (tests/stock-check.test.js).
import {flowHold,holdClock} from './holds.js';

// Services only wait for the shop floor when they need a part or a compatibility check; the server stores 0/1.
export const requiresStockCheck=service=>service?.requires_stock_check===true||Number(service?.requires_stock_check)===1;

export const STOCK_CHECK_LABEL='Exige conferência de estoque pela equipe';
export const STOCK_CHECK_HINT='Ligue só para serviços com peça ou compatibilidade (ex.: troca de óleo, pneus). Desligado, a Lara agenda direto, sem esperar o atendente.';

// The tag shown on the service list: it says what happens when a customer asks for the service.
export const stockCheckTag=service=>requiresStockCheck(service)?{on:true,text:'Conferência de estoque'}:{on:false,text:'Agenda direto'};

// The master panel's deadline for the human check, in minutes. The server accepts whole numbers from 5 to 1440.
export const STOCK_TIMEOUT_MIN=5,STOCK_TIMEOUT_MAX=1440,STOCK_TIMEOUT_DEFAULT=30;
export const STOCK_TIMEOUT_HINT='Depois deste prazo a equipe é alertada no painel.';
export function validateStockTimeout(value){return validateMinutes(value,'da conferência de estoque',STOCK_TIMEOUT_MIN,STOCK_TIMEOUT_MAX);}

// How long a time stays provisionally reserved for a request waiting for the stock check (master panel, per company): whole minutes from 30 to 1440.
export const STOCK_HOLD_MIN=30,STOCK_HOLD_MAX=1440,STOCK_HOLD_DEFAULT=120;
export const STOCK_HOLD_HINT='Quanto tempo o horário fica reservado enquanto a equipe confere o estoque. Ao vencer, a Lara libera o horário e avisa o cliente.';
export function validateStockHold(value){return validateMinutes(value,'de reserva do horário',STOCK_HOLD_MIN,STOCK_HOLD_MAX);}

// Same rule for both deadlines; `what` completes "O prazo ...". '' means valid.
function validateMinutes(value,what,min,max){
  if(value===''||value===null||value===undefined||(typeof value==='string'&&!value.trim()))return `Informe o prazo ${what} em minutos.`;
  const number=typeof value==='number'?value:Number(String(value).trim().replace(',','.'));
  if(!Number.isFinite(number)||!Number.isInteger(number))return `O prazo ${what} deve ser um número inteiro de minutos.`;
  if(number<min||number>max)return `O prazo ${what} deve ficar entre ${min} e ${max} minutos.`;
  return '';
}

// A flow still waiting for the human check that needs attention: the team was alerted (timed_out_at, after the stock check deadline) or the
// customer was told that the time was given back (hold_notified_at; timeout_informed_at is the older field). `informed` says whether the
// customer was told; `waiting` says the customer answered AGUARDAR after that warning (wait_reply_at).
export const OVERDUE_TEXT='Prazo vencido — cliente já avisado',OVERDUE_PENDING_TEXT='Prazo vencido — equipe alertada';
export function flowTimeout(flow){
  if(!flow||flow.status!=='stock_pending')return null;
  const informedAt=flow.timeout_informed_at||flow.hold_notified_at;
  if(!flow.timed_out_at&&!informedAt)return null;
  const informed=!!informedAt;
  const waiting=informed&&!!flow.wait_reply_at&&Date.parse(flow.wait_reply_at)>=Date.parse(informedAt);
  return {informed,waiting,text:informed?OVERDUE_TEXT:OVERDUE_PENDING_TEXT,detail:waiting?'O cliente pediu para aguardar a equipe.':''};
}

// Overdue flows come first; the order of the others does not change.
export const prioritizeFlows=flows=>[...flows.map((flow,index)=>({flow,index}))].sort((a,b)=>Number(!!flowTimeout(b.flow))-Number(!!flowTimeout(a.flow))||a.index-b.index).map(x=>x.flow);

// The bell item of a flow waiting for the human check: urgent (and named after the deadline) once it is overdue. It carries the request code
// and, while the time is still reserved, the deadline of the reservation.
export function flowNotification(flow,now=Date.now()){
  const late=flowTimeout(flow),held=flowHold(flow,now);
  const who=`${flow.code?flow.code+' · ':''}${flow.service_name} · ${flow.customer}${held?.state==='active'?' · reservado até '+holdClock(flow.hold_until):''}`;
  if(!late)return {key:`review:${flow.id}`,page:'inbox',title:'Conferir estoque (atendente humano)',detail:who,at:flow.updated_at};
  return {key:`timeout:${flow.id}:${late.informed?'informed':'pending'}`,page:'inbox',urgent:true,title:late.text,detail:late.detail?`${who} · ${late.detail}`:who,at:flow.timed_out_at||flow.hold_notified_at||flow.timeout_informed_at};
}

// Bell: urgent items first, then the most recent.
export const sortNotifications=items=>[...items].sort((a,b)=>Number(!!b.urgent)-Number(!!a.urgent)||String(b.at).localeCompare(String(a.at)));
