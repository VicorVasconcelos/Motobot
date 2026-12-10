import {time} from './api.js';

// The workshop edits only these eight fields; the server refuses anything else (400). The form never sends the
// whole settings object: companyPayload() picks exactly these keys.
export const COMPANY_KEYS=['name','phone','address','opening','closing','lunchStart','lunchEnd','workingDays'];
export const WEEKDAYS=['Domingo','Segunda-feira','Terça-feira','Quarta-feira','Quinta-feira','Sexta-feira','Sábado'];
export const WEEKDAYS_SHORT=['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];

// Value of an <input type="time">. 24:00 (closing at midnight, 1440 minutes) does not exist in that input and would
// leave it empty and invalid, so it is shown as 23:59; the stored number only changes if the person edits the field.
export const clock=value=>time(Math.min(Math.max(Number(value)||0,0),1439));

export function companyPayload(source){
  const days=Array.isArray(source?.workingDays)?[...new Set(source.workingDays)].sort((a,b)=>a-b):[];
  const text=key=>String(source?.[key]??'').trim();
  return {name:text('name'),phone:text('phone'),address:text('address'),opening:source?.opening,closing:source?.closing,lunchStart:source?.lunchStart,lunchEnd:source?.lunchEnd,workingDays:days};
}

// Returns the first problem in plain Portuguese, or '' when the form can be sent.
export function validateCompany(form){
  const payload=companyPayload(form);
  if(payload.name.length<2)return 'Informe o nome da empresa (mínimo de 2 letras).';
  if(![payload.opening,payload.closing,payload.lunchStart,payload.lunchEnd].every(Number.isInteger))return 'Confira os horários de funcionamento e do intervalo.';
  if(payload.opening>=payload.closing)return 'A abertura deve ser antes do fechamento.';
  if(payload.lunchEnd<payload.lunchStart)return 'O fim do intervalo não pode ser antes do início.';
  if(!payload.workingDays.length)return 'Marque pelo menos um dia de atendimento.';
  return '';
}

export const hoursSummary=s=>Number.isInteger(s?.opening)&&Number.isInteger(s?.closing)?`${time(s.opening)} às ${time(s.closing)}`:'—';
export const lunchSummary=s=>!Number.isInteger(s?.lunchStart)||!Number.isInteger(s?.lunchEnd)?'—':s.lunchStart>=s.lunchEnd?'Sem intervalo':`${time(s.lunchStart)} às ${time(s.lunchEnd)}`;
export const daysSummary=days=>Array.isArray(days)&&days.length?[...days].sort((a,b)=>a-b).map(n=>WEEKDAYS_SHORT[n]).filter(Boolean).join(', '):'Nenhum dia marcado';
