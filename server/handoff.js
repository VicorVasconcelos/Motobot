import {id,now} from './db.js';
// Encaminhamento para humano: marca quando e por quê, uma vez por episódio.
// Se a conversa já está com a equipe, não sobrescreve (dedupe do popup);
// devolver ao bot limpa o episódio, então um novo encaminhamento dispara de
// novo. O estado da conversa (pedido em andamento) é preservado: ao devolver
// ao bot, a Lara retoma de onde parou.
export const HANDOFF_REASONS={atendente:'Pediu um atendente',sintoma:'Sintoma — encaminhar ao farmacêutico',filial:'Verificar produto na filial',cancelamento:'Cancelamento de pedido confirmado',privacidade:'Privacidade — autorização retirada'};
export function markHandoff(store,conversationId,reason='atendente'){
  const r=store.run("UPDATE conversations SET human=1,handoff_at=?,handoff_reason=?,handoff_episode=? WHERE id=? AND human=0",now(),HANDOFF_REASONS[reason]?reason:'atendente',id(),conversationId);
  return r.changes>0;
}
export function clearHandoff(store,conversationId){
  store.run('UPDATE conversations SET handoff_at=NULL,handoff_reason=NULL,handoff_episode=NULL WHERE id=?',conversationId);
}
