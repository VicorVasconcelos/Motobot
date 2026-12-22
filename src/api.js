export const APP_BASE=typeof window==='undefined'?'':/^\/master(?:\/|$)/.test(window.location.pathname)?'/master':(window.location.pathname.match(/^\/w\/[a-z][a-z0-9-]{2,39}(?=\/|$)/)?.[0]||'');
export const API_BASE=APP_BASE+'/api';
// The server's own message wins (it already says what to do, e.g. the 429 "Aguarde alguns minutos"). Without one, a 429
// still gets a readable sentence instead of a generic failure.
export const failureMessage=(status,data)=>typeof data?.error==='string'&&data.error?data.error:status===429?'Muitas solicitações em pouco tempo. Aguarde alguns minutos e tente novamente.':'Não foi possível concluir.';
// Every request has a deadline: under heavy load a fetch without one can
// hang for minutes and freeze a polling screen on stale state (production
// 22/12/2026, WhatsApp sync). Polling callers pass a short timeout and
// retry with backoff; the default stays generous for AI/import actions.
export async function api(path,body,method=body===undefined?'GET':'POST',timeoutMs=60000){
  let response;
  try{response=await fetch(API_BASE+path,{method,credentials:'same-origin',signal:AbortSignal.timeout(timeoutMs),headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});}
  catch{throw Error('Não foi possível falar com o servidor agora. Verifique a conexão e tente novamente.');}
  const data=await response.json().catch(()=>({error:response.status===429?undefined:'O servidor não respondeu. Tente novamente.'}));if(!response.ok)throw Error(failureMessage(response.status,data));return data;
}
// Name from a Content-Disposition header (filename*=UTF-8''… or filename="…"); the fallback when there is none.
export function fileNameFrom(header,fallback){
  const text=typeof header==='string'?header:'',encoded=/filename\*=UTF-8''([^;]+)/i.exec(text),plain=/filename="?([^";]+)"?/i.exec(text);
  let name='';
  try{name=encoded?decodeURIComponent(encoded[1].trim()):plain?plain[1].trim():'';}catch{name='';}
  name=name.replace(/[\\/:*?"<>|\u0000-\u001F]/g,'_');
  return name||fallback;
}
// Downloads a file the server sends for a logged-in user. Unlike a bare <a download>, a refusal (403, 429, 5xx) is
// read from the JSON the server answers with and thrown as an Error, instead of the browser saving the error as a file.
export async function downloadFile(path,fallbackName){
  let response;
  try{response=await fetch(API_BASE+path,{credentials:'same-origin'});}
  catch{throw Error('Não foi possível falar com o servidor agora. Verifique a conexão e tente novamente.');}
  if(!response.ok){
    const data=await response.json().catch(()=>null);
    throw Error(failureMessage(response.status,data));
  }
  const blob=await response.blob(),url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=fileNameFrom(response.headers.get('Content-Disposition'),fallbackName);link.rel='noopener';
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
}
export const brl=value=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(Number(value||0)/100);
export const time=value=>`${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
export const date=value=>value?.split('-').reverse().join('/')||'—';
export const stamp=value=>value?new Date(value).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'}):'—';
export const labels={analysis:'Em análise',draft:'Rascunho',sent:'Enviado',approved:'Aprovado',rejected:'Recusado',confirmed:'Confirmado',cancelled:'Cancelado',completed:'Concluído',no_show:'Não compareceu',waiting:'Aguardando',in_progress:'Em execução',waiting_parts:'Aguardando peças',testing:'Teste final',ready:'Pronta para retirada',delivered:'Entregue',active:'Ativa',expired:'Expirada',pending:'Pendente',failed:'Falhou',sending:'Enviando',disconnected:'Desconectado',starting:'Iniciando navegador',qr:'Aguardando leitura do QR',authenticating:'Autenticando',syncing:'Sincronizando conversas',awaiting_activation:'Aguardando ativação',paused:'Atendimento pausado',error:'Falha na conexão'};

export const dayOf=value=>value?new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value)):'';
