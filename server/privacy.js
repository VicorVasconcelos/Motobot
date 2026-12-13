import {randomBytes} from 'node:crypto';
import {hashToken} from './auth.js';
import {id,now} from './db.js';
import {workshopPhone} from './contact.js';
import {createConsentLog,consentMeta} from './lgpd.js';

export const TERMS_VERSION='2026-12-01';
const CONSENT_TTL_MS=24*60*60*1000;
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const normalizedBasePath=value=>value==='/'?'':`/${String(value||'').replace(/^\/+|\/+$/g,'')}`;

function document(title,content){
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title><style>
    :root{font-family:Arial,sans-serif;color:#17221e;background:#f4f6f4}*{box-sizing:border-box}body{margin:0;padding:24px}.card{max-width:680px;margin:6vh auto;background:#fff;border:1px solid #dfe5e1;border-radius:16px;padding:clamp(22px,5vw,40px);box-shadow:0 12px 40px #173a2510}h1{font-size:1.55rem;margin:0 0 16px}h2{font-size:1.05rem;margin:25px 0 8px}p,li{line-height:1.6;color:#45534b}a{color:#176b45}button{border:0;border-radius:8px;padding:13px 18px;font-size:1rem;font-weight:700;cursor:pointer}.primary{background:#176b45;color:white}.secondary{background:#edf1ee;color:#26372e}.actions{display:flex;gap:12px;flex-wrap:wrap;margin-top:22px}.notice{border-left:4px solid #258257;background:#f0f7f2;padding:14px 16px}.muted{font-size:.9rem;color:#68756e}
  </style></head><body><main class="card">${content}</main></body></html>`;
}

export function createPrivacy(store,{basePath='/',publicUrl=process.env.PUBLIC_URL,lgpd}={}){
  const {one,run}=store,base=normalizedBasePath(basePath),log=lgpd||createConsentLog(store);
  // LGPD tools (flag LGPD_TOOLS): every decision about the WhatsApp term is also written to the append-only consent log, with the exact text
  // that is shown (its SHA-256 and a copy), the channel and, for the web link, the truncated network. With the flag off this does nothing.
  function recordDecision(customerId,granted,scopes,{channel='whatsapp',ip,ua,via}={}){
    if(!log.enabled())return;
    const text=consentText(store.settings()),meta=consentMeta({ip,ua,via});
    for(const scope of scopes)log.record({scope,subjectType:'customer',subjectId:customerId,textVersion:TERMS_VERSION,text,channel,granted,meta});
  }
  function accepted(customerId){
    const row=one('SELECT status,terms_version FROM customer_consents WHERE customer_id=?',customerId);
    return row?.status==='accepted'&&row.terms_version===TERMS_VERSION;
  }
  function invitation(customerId){
    if(!publicUrl)throw Error('Configure PUBLIC_URL antes de solicitar o aceite do termo.');
    const root=new URL(publicUrl);
    if(process.env.NODE_ENV==='production'&&root.protocol!=='https:')throw Error('PUBLIC_URL precisa usar HTTPS em produção.');
    const current=one('SELECT * FROM customer_consents WHERE customer_id=?',customerId);
    if(accepted(customerId))return null;
    let token;
    if(current?.status==='pending'&&current.terms_version===TERMS_VERSION&&current.expires_at>now()&&current.token_cipher){
      token=store.decrypt(current.token_cipher);
    }else{
      token=randomBytes(32).toString('base64url');
      run(`INSERT INTO customer_consents(customer_id,status,terms_version,token_hash,token_cipher,expires_at,offered_at,accepted_at,memory_enabled,updated_at)
        VALUES(?,?,?,?,?,?,?,NULL,1,?)
        ON CONFLICT(customer_id) DO UPDATE SET status='pending',terms_version=excluded.terms_version,token_hash=excluded.token_hash,token_cipher=excluded.token_cipher,expires_at=excluded.expires_at,offered_at=excluded.offered_at,accepted_at=NULL,memory_enabled=1,updated_at=excluded.updated_at`,
      customerId,'pending',TERMS_VERSION,hashToken(token),store.encrypt(token),new Date(Date.now()+CONSENT_TTL_MS).toISOString(),now(),now());
    }
    return new URL(`${base}/consent/${encodeURIComponent(token)}`,root.origin).toString();
  }
  function pending(token){
    if(typeof token!=='string'||! /^[A-Za-z0-9_-]{40,50}$/.test(token))return null;
    return one("SELECT * FROM customer_consents WHERE token_hash=? AND status='pending' AND terms_version=? AND expires_at>?",hashToken(token),TERMS_VERSION,now())||null;
  }
  function accept(token,context={}){
    const row=pending(token);if(!row)throw Error('Este link expirou ou já foi utilizado. Envie uma nova mensagem à oficina para solicitar outro.');
    store.transaction(()=>{
      const changed=run("UPDATE customer_consents SET status='accepted',token_hash=NULL,token_cipher=NULL,expires_at=NULL,accepted_at=?,memory_enabled=1,updated_at=? WHERE customer_id=? AND status='pending'",now(),now(),row.customer_id);
      if(!changed.changes)throw Error('Este link expirou ou já foi utilizado. Envie uma nova mensagem à oficina para solicitar outro.');
      store.audit('customer:'+row.customer_id,'privacy_consent_accepted',TERMS_VERSION);
      recordDecision(row.customer_id,true,['atendimento','memoria'],{channel:'web',...context});
    });
    return row.customer_id;
  }
  function acceptPending(customerId){
    const row=one("SELECT token_cipher FROM customer_consents WHERE customer_id=? AND status='pending' AND terms_version=? AND expires_at>?",customerId,TERMS_VERSION,now());
    if(!row?.token_cipher)return null;
    return accept(store.decrypt(row.token_cipher),{channel:'whatsapp',via:'resposta 1'});
  }
  function declinePending(customerId){
    const row=one("SELECT token_cipher FROM customer_consents WHERE customer_id=? AND status='pending' AND terms_version=? AND expires_at>?",customerId,TERMS_VERSION,now());
    if(!row?.token_cipher)return null;
    return decline(store.decrypt(row.token_cipher),{channel:'whatsapp',via:'resposta 2'});
  }
  function decline(token,context={}){
    const row=pending(token);if(!row)throw Error('Este link expirou ou já foi utilizado. Envie uma nova mensagem à oficina para solicitar outro.');
    store.transaction(()=>{
      const changed=run("UPDATE customer_consents SET status='declined',token_hash=NULL,token_cipher=NULL,expires_at=NULL,updated_at=? WHERE customer_id=? AND status='pending'",now(),row.customer_id);
      if(!changed.changes)throw Error('Este link expirou ou já foi utilizado. Envie uma nova mensagem à oficina para solicitar outro.');
      store.audit('customer:'+row.customer_id,'privacy_consent_declined',TERMS_VERSION);
      recordDecision(row.customer_id,false,['atendimento'],{channel:'web',...context});
    });
    return row.customer_id;
  }
  function revoke(customerId,context={}){
    const row=one('SELECT status FROM customer_consents WHERE customer_id=?',customerId);
    if(!row)return false;
    store.transaction(()=>{
      run("UPDATE customer_consents SET status='revoked',token_hash=NULL,token_cipher=NULL,expires_at=NULL,memory_enabled=0,updated_at=? WHERE customer_id=?",now(),customerId);
      run('DELETE FROM customer_memories WHERE customer_id=?',customerId);
      run('DELETE FROM knowledge_candidates WHERE customer_id=?',customerId);
      run("DELETE FROM learning_reviews WHERE customer_id=? AND status='pending'",customerId);
      store.audit('customer:'+customerId,'privacy_consent_revoked',TERMS_VERSION);
      recordDecision(customerId,false,['atendimento','memoria'],{channel:'whatsapp',...context});
    });
    return true;
  }
  function consentPath(token,suffix=''){return `${base}/consent/${encodeURIComponent(token)}${suffix}`||'/';}
  function unavailablePage(){
    return document('Link indisponível','<h1>Link indisponível</h1><p>Este link expirou, já foi utilizado ou não é válido. Envie uma mensagem à oficina para receber um novo.</p>');
  }
  function resultPage(kind,settings){
    if(kind==='accepted')return document('Autorização registrada','<h1>Autorização registrada</h1><p>Obrigado. Volte ao WhatsApp e envie sua mensagem para iniciar o atendimento da oficina.</p>');
    const shown=workshopPhone(settings),phone=shown.replace(/\D/g,'');
    const contact=phone?`<p>Se quiser atendimento com a equipe, ligue para <a href="tel:${escapeHtml(phone)}">${escapeHtml(shown)}</a>.</p>`:'<p>Se preferir atendimento com a equipe, use o telefone comercial informado pela oficina.</p>';
    return document('Solicitação encerrada',`<h1>Solicitação encerrada</h1><p>Sem o aceite, o atendimento automatizado e a memória da Lara não serão iniciados.</p>${contact}`);
  }
  function renderConsent(token,settings){
    if(!pending(token))return unavailablePage();
    const name=escapeHtml(settings.name||'oficina'),terms=consentPath(token,'/terms');
    return document(`Termo de atendimento · ${name}`,`<p class="muted">${name} · Atendimento pelo WhatsApp</p><h1>Antes de começar, leia sobre seus dados</h1><div class="notice"><p>Para atender você, a oficina registra as mensagens e informações necessárias ao serviço. Com seu aceite, a Lara também poderá guardar fatos úteis e preferências para personalizar atendimentos futuros.</p><p>Somente sugestões gerais sem identificação poderão ser revisadas pela equipe e, se aprovadas, usadas como contexto para outros clientes <strong>desta mesma oficina</strong>. O histórico bruto não será compartilhado entre clientes nem usado pelo MotoBot para treinar modelos.</p><p>Quando a IA estiver ativada, mensagens e dados relevantes poderão ser enviados ao provedor de IA configurado para gerar respostas.</p></div><p><a href="${escapeHtml(terms)}">Ler o termo completo</a></p><p class="muted">Você pode consultar ou apagar sua memória enviando “VER MEMÓRIA” ou “APAGAR MEMÓRIA”. Para retirar a autorização e pausar o bot, envie “REVOGAR AUTORIZAÇÃO”.</p><div class="actions"><form method="post" action="${escapeHtml(consentPath(token,'/accept'))}"><button class="primary" type="submit">Aceitar e continuar</button></form><form method="post" action="${escapeHtml(consentPath(token,'/decline'))}"><button class="secondary" type="submit">Não aceito</button></form></div>`);
  }
  function renderTerms(token,settings){
    if(!pending(token))return unavailablePage();
    return document(`Termo completo · ${escapeHtml(settings.name||'Oficina')}`,termsContent(settings,consentPath(token)));
  }
  function termsContent(settings,backHref){
    const name=escapeHtml(settings.name||'Oficina'),phone=escapeHtml(workshopPhone(settings)||'canal oficial da oficina');
    return `<p class="muted">${name}</p><h1>Termo de atendimento e uso de memória</h1>
      <p>Este termo explica como ${name} utiliza as informações relacionadas ao atendimento pelo WhatsApp. O aceite é necessário para iniciar o atendimento automatizado da Lara.</p>
      <h2>1. Informações utilizadas</h2><p>A oficina pode registrar mensagens, dados de contato, informações fornecidas sobre sua moto, preferências de atendimento e histórico necessário para prestar e acompanhar os serviços. A mensagem que iniciou este pedido de aceite não é incluída no histórico do atendimento antes da sua autorização. O número do WhatsApp é mantido para associar o aceite e permitir o retorno pelo canal solicitado.</p>
      <h2>2. Memória individual</h2><p>Após o aceite, a Lara pode registrar fatos úteis e preferências que você informou explicitamente, para considerar em conversas futuras com esta oficina. Isso é memória recuperada do banco da oficina, não treinamento ou ajuste do modelo. Não devem ser guardados dados sensíveis, inferências, senhas, dados de pagamento ou informações que não sejam úteis ao atendimento.</p>
      <h2>3. Conhecimento geral da oficina</h2><p>A Lara pode sugerir aprendizados gerais sem nome, telefone, placa, identificadores ou transcrição da conversa. A sugestão fica pendente e só será usada após revisão e aprovação da equipe. O conhecimento aprovado fica disponível somente para atendimentos da mesma oficina; não é compartilhado com outras oficinas. Um conhecimento já aprovado e desidentificado pode permanecer mesmo se você apagar sua memória individual.</p>
      <h2>4. Provedor de IA</h2><p>Quando a IA estiver habilitada, a mensagem e os dados de contexto estritamente necessários podem ser enviados ao provedor configurado pela oficina para produzir a resposta. O provedor e suas práticas de retenção e tratamento são regidos pelos termos e configurações do próprio serviço. O MotoBot não executa treinamento do modelo com o seu histórico.</p>
      <h2>5. Controle da memória</h2><p>Envie “VER MEMÓRIA” para consultar os fatos guardados sobre você; “APAGAR MEMÓRIA” para removê-los; ou “REVOGAR AUTORIZAÇÃO” para interromper o atendimento automatizado e remover a memória individual e sugestões gerais ainda pendentes. Mensagens e registros operacionais já necessários ao atendimento podem permanecer no histórico da oficina. Você também pode solicitar ajuda à equipe pelo contato ${phone}.</p>
      <h2>6. Escolha</h2><p>Você pode recusar o aceite. Nesse caso, a Lara não inicia o atendimento automatizado; a página informa como contatar a equipe. O aceite não autoriza o envio de promoções, que continua dependendo de uma escolha separada.</p>
      <p class="muted">Versão ${TERMS_VERSION}. Este texto é uma explicação operacional do MotoBot e deve ser revisado pela oficina com orientação jurídica adequada antes do uso em produção.</p>
      <p><a href="${escapeHtml(backHref)}">Voltar ao resumo e escolher</a></p>`;
  }
  // The term as plain text (no markup, no one-time link): what the consent log stores as the copy of the text the customer accepted.
  function consentText(settings){
    const html=termsContent(settings,'').replace(/<p><a href="[^"]*">Voltar ao resumo e escolher<\/a><\/p>/,'');
    return html.replace(/<\/(?:p|h1|h2|li|div)>/g,'\n').replace(/<[^>]+>/g,'').replace(/&(?:amp|lt|gt|quot|#39);/g,entity=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"}[entity])).replace(/[ \t]+/g,' ').replace(/ ?\n ?/g,'\n').replace(/\n{2,}/g,'\n').trim();
  }
  return {accepted,invitation,pending,accept,acceptPending,decline,declinePending,revoke,renderConsent,renderTerms,unavailablePage,resultPage};
}
