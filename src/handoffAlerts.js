// Popup de conversa encaminhada para a equipe, derivado dos dados que o painel
// já carrega a cada 12s (sem websocket novo). Um episódio = conversa + handoff_episode
// (identidade própria no servidor, não o horário: handoff_at mudar não revive alerta
// dispensado). Dispensar/abrir grava a chave neste navegador e não reaparece em
// nenhuma tela nem no reload; devolver ao bot limpa o episódio, então um novo
// encaminhamento gera episódio novo e alerta de novo.
export const HANDOFF_LABELS={atendente:'Pediu um atendente',sintoma:'Sintoma — encaminhar ao farmacêutico',filial:'Verificar produto na filial',cancelamento:'Cancelamento de pedido confirmado',privacidade:'Privacidade — autorização retirada'};
export const SOUND_REPEAT_MS=30000,SOUND_MAX_REPEATS=10,MAX_VISIBLE=3;
export const alertKey=c=>`handoff:${c.id}:${c.handoff_episode||c.handoff_at}`;
const isDemo=c=>!!c.is_demo||c.channel==='demo'||c.channel==='whatsapp_demo';
// Demo só alerta quando o filtro está em Demonstração/Tudo (teste no simulador);
// na operação real, conversa demo nunca interrompe a equipe.
export function handoffAlerts(data,{mode='real',seen=new Set()}={}){
  if(!['admin','manager','attendant'].includes(data?.user?.role))return [];
  return (data.conversations||[])
    .filter(c=>c.human&&c.handoff_at&&(!isDemo(c)||mode!=='real'))
    .map(c=>({key:alertKey(c),conversationId:c.id,customer:c.customer,reason:HANDOFF_LABELS[c.handoff_reason]||HANDOFF_LABELS.atendente,at:c.handoff_at,demo:isDemo(c),channel:c.channel}))
    .filter(a=>!seen.has(a.key))
    .sort((a,b)=>String(a.at).localeCompare(String(b.at)));
}
// Notificação do sistema só com a aba oculta/minimizada (não duplica o popup);
// som nos dois casos, se ativado pelo usuário.
export const shouldSystemNotify=({hidden,permission})=>!!hidden&&permission==='granted';
export const systemTag=alert=>`handoff-${alert.conversationId}`;
// Repetição do som: a cada 30s, no máximo 10 vezes por episódio não atendido.
export const shouldRepeatSound=({enabled,pending,repeats})=>!!enabled&&pending>0&&repeats<SOUND_MAX_REPEATS;
// Estado da ativação de alertas a partir da permissão REAL do navegador.
// 'default' = nunca perguntou: só o clique do usuário pode abrir o prompt
// (navegador exige gesto; pedir no carregamento é bloqueado/ignorado).
// 'denied' = bloqueada: requestPermission não reabre prompt, só nas
// configurações do site. A UI relê Notification.permission ao focar/voltar
// para a aba, então liberar manualmente faz o aviso sumir sem reload.
export const shouldRequestPermission=permission=>permission==='default';
export function alertUiState({permission,sound}){
  if(permission==='granted'&&sound)return {state:'activated',canRequest:false,blocked:false};
  if(permission==='denied')return {state:'blocked',canRequest:false,blocked:true};
  if(permission==='unsupported')return {state:'unsupported',canRequest:false,blocked:false};
  if(permission==='granted')return {state:'sound-off',canRequest:false,blocked:false};
  return {state:'not-activated',canRequest:true,blocked:false};
}
