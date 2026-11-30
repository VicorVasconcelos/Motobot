export const APP_BASE=typeof window==='undefined'?'':/^\/master(?:\/|$)/.test(window.location.pathname)?'/master':(window.location.pathname.match(/^\/w\/[a-z][a-z0-9-]{2,39}(?=\/|$)/)?.[0]||'');
export const API_BASE=APP_BASE+'/api';
export async function api(path,body,method=body===undefined?'GET':'POST'){
  const response=await fetch(API_BASE+path,{method,credentials:'same-origin',headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json().catch(()=>({error:'O servidor não respondeu. Tente novamente.'}));if(!response.ok)throw Error(data.error||'Não foi possível concluir.');return data;
}
export const brl=value=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(value||0)/100);
export const time=value=>`${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
export const date=value=>value?.split('-').reverse().join('/')||'—';
export const stamp=value=>value?new Date(value).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'—';
export const labels={analysis:'Em análise',draft:'Rascunho',sent:'Enviado',approved:'Aprovado',rejected:'Recusado',confirmed:'Confirmado',cancelled:'Cancelado',completed:'Concluído',no_show:'Não compareceu',waiting:'Aguardando',in_progress:'Em execução',waiting_parts:'Aguardando peças',testing:'Teste final',ready:'Pronta para retirada',delivered:'Entregue',active:'Ativa',expired:'Expirada',pending:'Pendente',failed:'Falhou',sending:'Enviando',disconnected:'Desconectado',starting:'Iniciando navegador',qr:'Aguardando leitura do QR',authenticating:'Autenticando',error:'Falha na conexão'};

export const dayOf=value=>value?new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value)):'';
