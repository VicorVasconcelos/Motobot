// Errors whose message was written in Portuguese for the customer (business rules) are UserFacingError and may be shown.
// Every other error (TypeError, SQLite, validation, provider...) is internal: it is logged and audited, never sent to the customer.
export class UserFacingError extends Error{constructor(message,options){super(message,options);this.name='UserFacingError';}}
export const isUserFacing=error=>error instanceof UserFacingError;
export const INTERNAL_ERROR_TEXT='Tive um probleminha para concluir isso agora 🙏 Já avisei a equipe. Se preferir, envie ATENDENTE para falar com uma pessoa.';
const programmingErrors=new Set(['TypeError','ReferenceError','RangeError']);
// Logs and audits an unexpected error with ids only (never the customer's text), opens a review for the team
// and returns the fixed friendly message. It never throws, so it is safe inside any catch block.
export function reportInternalError(store,memory,conversation,error,{stage='bot',text=''}={}){
  const name=String(error?.name||'Error').slice(0,60),code=error?.code?String(error.code).slice(0,60):undefined;
  const at=String(error?.stack||'').split('\n').slice(1).find(line=>/server[\\/]/.test(line))?.trim().slice(0,160);
  const info={conversation:conversation?.id,customer:conversation?.customer_id,stage,name,code,at};
  try{console.error('[assistant_internal_error]',JSON.stringify({...info,detail:programmingErrors.has(name)?String(error.message).slice(0,160):undefined}));}catch{}
  try{store?.audit('system','assistant_internal_error',JSON.stringify(info).slice(0,600));}catch{}
  try{if(conversation?.customer_id)memory?.reportIssue(conversation,{kind:'ai_failure',detail:`Erro interno (${name}${code?' '+code:''}) na etapa ${stage}. O cliente recebeu a mensagem padrão.`,text});}catch{}
  return INTERNAL_ERROR_TEXT;
}
