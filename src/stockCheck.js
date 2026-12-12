// Stock check (conferência de estoque): helpers shared by the service catalogue, the service flow list, the bell and
// the master panel. Pure functions, so the rules are covered by unit tests (tests/stock-check.test.js).

// Services only wait for the shop floor when they need a part or a compatibility check; the server stores 0/1.
export const requiresStockCheck=service=>service?.requires_stock_check===true||Number(service?.requires_stock_check)===1;

export const STOCK_CHECK_LABEL='Exige conferência de estoque pela equipe';
export const STOCK_CHECK_HINT='Ligue só para serviços com peça ou compatibilidade (ex.: troca de óleo, pneus). Desligado, a Lara agenda direto, sem esperar o atendente.';

// The tag shown on the service list: it says what happens when a customer asks for the service.
export const stockCheckTag=service=>requiresStockCheck(service)?{on:true,text:'Conferência de estoque'}:{on:false,text:'Agenda direto'};

// The master panel's deadline for the human check, in minutes. The server accepts whole numbers from 5 to 1440.
export const STOCK_TIMEOUT_MIN=5,STOCK_TIMEOUT_MAX=1440,STOCK_TIMEOUT_DEFAULT=30;
export const STOCK_TIMEOUT_HINT='Depois deste prazo a Lara avisa o cliente e oferece cancelar, remarcar ou falar com a equipe.';
export function validateStockTimeout(value){
  if(value===''||value===null||value===undefined||(typeof value==='string'&&!value.trim()))return 'Informe o prazo da conferência de estoque em minutos.';
  const number=typeof value==='number'?value:Number(String(value).trim().replace(',','.'));
  if(!Number.isFinite(number)||!Number.isInteger(number))return 'O prazo da conferência de estoque deve ser um número inteiro de minutos.';
  if(number<STOCK_TIMEOUT_MIN||number>STOCK_TIMEOUT_MAX)return `O prazo da conferência de estoque deve ficar entre ${STOCK_TIMEOUT_MIN} e ${STOCK_TIMEOUT_MAX} minutos.`;
  return '';
}

// A flow still waiting for the human check whose deadline passed. `informed` says whether Lara already told the customer
// (timeout_informed_at); `waiting` says the customer answered AGUARDAR after that warning (wait_reply_at).
export const OVERDUE_TEXT='Prazo vencido — cliente já avisado',OVERDUE_PENDING_TEXT='Prazo vencido — cliente ainda não avisado';
export function flowTimeout(flow){
  if(!flow||flow.status!=='stock_pending'||!flow.timed_out_at)return null;
  const informed=!!flow.timeout_informed_at;
  const waiting=informed&&!!flow.wait_reply_at&&Date.parse(flow.wait_reply_at)>=Date.parse(flow.timeout_informed_at);
  return {informed,waiting,text:informed?OVERDUE_TEXT:OVERDUE_PENDING_TEXT,detail:waiting?'O cliente pediu para aguardar a equipe.':''};
}

// Overdue flows come first; the order of the others does not change.
export const prioritizeFlows=flows=>[...flows.map((flow,index)=>({flow,index}))].sort((a,b)=>Number(!!flowTimeout(b.flow))-Number(!!flowTimeout(a.flow))||a.index-b.index).map(x=>x.flow);

// The bell item of a flow waiting for the human check: urgent (and named after the deadline) once it is overdue.
export function flowNotification(flow){
  const late=flowTimeout(flow),who=`${flow.service_name} · ${flow.customer}`;
  if(!late)return {key:`review:${flow.id}`,page:'inbox',title:'Conferir estoque (atendente humano)',detail:who,at:flow.updated_at};
  return {key:`timeout:${flow.id}:${late.informed?'informed':'pending'}`,page:'inbox',urgent:true,title:late.text,detail:late.detail?`${who} · ${late.detail}`:who,at:flow.timed_out_at};
}

// Bell: urgent items first, then the most recent.
export const sortNotifications=items=>[...items].sort((a,b)=>Number(!!b.urgent)-Number(!!a.urgent)||String(b.at).localeCompare(String(a.at)));
