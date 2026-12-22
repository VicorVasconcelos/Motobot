import {randomBytes} from 'node:crypto';
import {hashToken} from './auth.js';
import {id,now} from './db.js';
import {workshopPhone} from './contact.js';
import {createConsentLog,consentMeta} from './lgpd.js';
import {resolveProfile} from './segments.js';
import {AI_NOTICE_SHORT} from './ai-notice.js';

// M11: the text of the term now says what the code really does (human review of commercial learning, AI provider configured by KodeX, AI assistant,
// controller x operator, rights and channels). Decision recorded for the owner: customers who accepted the previous version are NOT asked again,
// because the new text is more restrictive and more transparent (nothing new is collected or shared). Questions for the owner: force a new acceptance? (just
// remove the previous version from ACCEPTED_TERMS_VERSIONS).
export const TERMS_VERSION='2026-12-13';
const ACCEPTED_TERMS_VERSIONS=new Set(['2026-12-01',TERMS_VERSION]);
// Privacy contact shown in the term, on the refusal page and in the revocation message. Read from PRIVACY_CONTACT_EMAIL; when empty (or not an e-mail)
// the sentence is omitted: no address is ever invented.
export const privacyContact=(env=process.env)=>{const value=String(env?.PRIVACY_CONTACT_EMAIL||'').trim();return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(value)?value:'';};
export const PRIVACY_CONTACT=privacyContact();
const CONSENT_TTL_MS=24*60*60*1000;
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const normalizedBasePath=value=>value==='/'?'':`/${String(value||'').replace(/^\/+|\/+$/g,'')}`;

function document(title,content){
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title><style>
    :root{font-family:Arial,sans-serif;color:#17221e;background:#f4f6f4}*{box-sizing:border-box}body{margin:0;padding:24px}.card{max-width:680px;margin:6vh auto;background:#fff;border:1px solid #dfe5e1;border-radius:16px;padding:clamp(22px,5vw,40px);box-shadow:0 12px 40px #173a2510}h1{font-size:1.55rem;margin:0 0 16px}h2{font-size:1.05rem;margin:25px 0 8px}p,li{line-height:1.6;color:#45534b}a{color:#176b45}a:focus-visible,button:focus-visible{outline:3px solid #176b45;outline-offset:3px}[tabindex="-1"]:focus{outline:none}.skip{position:absolute;left:-9999px;top:0}.skip:focus{left:12px;top:12px;z-index:10;background:#fff;color:#17221e;padding:10px 14px;border:2px solid #176b45;border-radius:8px}button{border:0;border-radius:8px;padding:13px 18px;font-size:1rem;font-weight:700;cursor:pointer}.primary{background:#176b45;color:white}.secondary{background:#edf1ee;color:#26372e;border:2px solid #5B6B62;padding:11px 16px}.actions{display:flex;gap:12px;flex-wrap:wrap;margin-top:22px}.notice{border-left:4px solid #258257;background:#f0f7f2;padding:14px 16px}.muted{font-size:.9rem;color:#68756e}
  </style></head><body><a class="skip" href="#conteudo">Ir para o conteúdo</a><main class="card" id="conteudo" tabindex="-1">${content}</main></body></html>`;
}

export function createPrivacy(store,{basePath='/',publicUrl=process.env.PUBLIC_URL,lgpd,createCustomer,privacyContactEmail}={}){
  const {one,run}=store,base=normalizedBasePath(basePath),log=lgpd||createConsentLog(store);
  const contactEmail=()=>privacyContactEmail===undefined?privacyContact():privacyContact({PRIVACY_CONTACT_EMAIL:privacyContactEmail});
  const assistantOf=settings=>resolveProfile(settings?.business).assistantName;
  const mailNote=()=>{const email=contactEmail();return email?`<p>Dúvidas sobre privacidade: <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>.</p>`:'';};
  // M8 — nothing is stored about a number before its consent. The link sent to a new number is a SEALED token (AES-256-GCM with a key derived from the
  // master key) that carries the number and a 48 h expiry: it needs no row, so it survives a restart. A refusal keeps only a keyed hash (HMAC, the
  // number never in clear) with a 30-day expiry, so the same person is not invited at every message.
  const SEALED_PREFIX='s1_',SEALED_PURPOSE='consent-link',NUMBER_PURPOSE='consent-number',SEALED_TTL_MS=48*60*60*1000,SUPPRESSION_MS=30*24*60*60*1000;
  const numberKey=number=>store.hmac(NUMBER_PURPOSE,number);
  function suppressed(number){
    run('DELETE FROM consent_suppressions WHERE until<=?',now());
    return !!one('SELECT 1 n FROM consent_suppressions WHERE hmac=? AND until>?',numberKey(number),now());
  }
  function suppress(number){
    run('INSERT INTO consent_suppressions(hmac,until) VALUES(?,?) ON CONFLICT(hmac) DO UPDATE SET until=excluded.until',numberKey(number),new Date(Date.now()+SUPPRESSION_MS).toISOString());
  }
  // The payload of a sealed link, or null when it is foreign, altered, expired, of another term version, already used (the person exists) or refused.
  function openSealed(token){
    if(typeof token!=='string'||!token.startsWith(SEALED_PREFIX))return null;
    const payload=store.unseal(SEALED_PURPOSE,token.slice(SEALED_PREFIX.length));
    if(!payload||typeof payload.n!=='string'||!/^\d{10,15}$/.test(payload.n)||!Number.isFinite(payload.e)||payload.e<=Date.now()||payload.v!==TERMS_VERSION)return null;
    if(one('SELECT 1 n FROM customers WHERE phone=?',payload.n)||suppressed(payload.n))return null;
    return {sealed:true,phone:payload.n,chat:typeof payload.c==='string'?payload.c:''};
  }
  function rootOrigin(){
    if(!publicUrl)throw Error('Configure PUBLIC_URL antes de solicitar o aceite do termo.');
    const root=new URL(publicUrl);
    if(process.env.NODE_ENV==='production'&&root.protocol!=='https:')throw Error('PUBLIC_URL precisa usar HTTPS em produção.');
    return root.origin;
  }
  // The link for a number that has no record yet. Nothing is written.
  function sealedInvitation(number,chat=''){
    const origin=rootOrigin(),token=SEALED_PREFIX+store.seal(SEALED_PURPOSE,{n:String(number),c:String(chat),e:Date.now()+SEALED_TTL_MS,v:TERMS_VERSION});
    return new URL(`${base}/consent/${encodeURIComponent(token)}`,origin).toString();
  }
  // The customer, the consent and the audit line are created together, only now that the person accepted.
  function acceptNumber(number,context={}){
    const expired='Este link expirou ou já foi utilizado. Envie uma nova mensagem à oficina para solicitar outro.';
    return store.transaction(()=>{
      if(!/^\d{10,15}$/.test(String(number))||one('SELECT 1 n FROM customers WHERE phone=?',number)||suppressed(number))throw Error(expired);
      const customer=createCustomer?createCustomer({name:number,phone:number}):(()=>{const row={id:id(),name:number,phone:number,created_at:now()};run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,?,?)',row.id,row.name,row.phone,'',0,row.created_at);return row;})();
      run('INSERT INTO customer_consents(customer_id,status,terms_version,token_hash,token_cipher,expires_at,offered_at,accepted_at,memory_enabled,updated_at) VALUES(?,?,?,NULL,NULL,NULL,?,?,1,?)',customer.id,'accepted',TERMS_VERSION,now(),now(),now());
      store.audit('customer:'+customer.id,'privacy_consent_accepted',TERMS_VERSION);
      recordDecision(customer.id,true,['atendimento','memoria'],context);
      return customer.id;
    });
  }
  // A refusal creates no customer: only the keyed hash and its expiry are kept.
  function declineNumber(number){
    store.transaction(()=>{suppress(number);store.audit('customer:'+numberKey(number).slice(0,12),'privacy_consent_declined',TERMS_VERSION);});
  }
  // LGPD tools (flag LGPD_TOOLS): every decision about the WhatsApp term is also written to the append-only consent log, with the exact text
  // that is shown (its SHA-256 and a copy), the channel and, for the web link, the truncated network. With the flag off this does nothing.
  function recordDecision(customerId,granted,scopes,{channel='whatsapp',ip,ua,via}={}){
    if(!log.enabled())return;
    const text=consentText(store.settings()),meta=consentMeta({ip,ua,via});
    for(const scope of scopes)log.record({scope,subjectType:'customer',subjectId:customerId,textVersion:TERMS_VERSION,text,channel,granted,meta});
  }
  function accepted(customerId){
    const row=one('SELECT status,terms_version FROM customer_consents WHERE customer_id=?',customerId);
    return row?.status==='accepted'&&ACCEPTED_TERMS_VERSIONS.has(row.terms_version);
  }
  function invitation(customerId){
    const origin=rootOrigin();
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
    return new URL(`${base}/consent/${encodeURIComponent(token)}`,origin).toString();
  }
  function pending(token){
    if(typeof token==='string'&&token.startsWith(SEALED_PREFIX))return openSealed(token);
    if(typeof token!=='string'||! /^[A-Za-z0-9_-]{40,50}$/.test(token))return null;
    return one("SELECT * FROM customer_consents WHERE token_hash=? AND status='pending' AND terms_version=? AND expires_at>?",hashToken(token),TERMS_VERSION,now())||null;
  }
  function accept(token,context={}){
    const sealed=openSealed(token);
    if(sealed)return acceptNumber(sealed.phone,{channel:'web',...context});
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
    const sealed=openSealed(token);
    if(sealed){declineNumber(sealed.phone);return null;}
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
    return document('Solicitação encerrada',`<h1>Solicitação encerrada</h1><p>Sem o aceite, o atendimento automatizado e a memória da ${escapeHtml(assistantOf(settings))} não serão iniciados.</p>${contact}${mailNote()}`);
  }
  function renderConsent(token,settings){
    if(!pending(token))return unavailablePage();
    const name=escapeHtml(settings.name||'oficina'),terms=consentPath(token,'/terms');
    return document(`Termo de atendimento · ${name}`,`<p class="muted">${name} · Atendimento pelo WhatsApp</p><h1>Antes de começar, leia sobre seus dados</h1><div class="notice"><p>Para atender você, a oficina registra as mensagens e informações necessárias ao serviço. Com seu aceite, a Lara também poderá guardar fatos úteis e preferências para personalizar atendimentos futuros.</p><p>Somente sugestões gerais sem identificação poderão ser revisadas pela equipe e, se aprovadas, usadas como contexto para outros clientes <strong>desta mesma oficina</strong>. Tudo o que envolva preço, prazo, garantia, horário, forma de pagamento ou regra da oficina só vira conhecimento depois de revisão e aprovação de uma pessoa da equipe; preferências simples de atendimento, sem identificação, podem ser aprovadas automaticamente. O histórico bruto não será compartilhado entre clientes nem usado pelo MotoBot para treinar modelos.</p><p>A ${escapeHtml(assistantOf(settings))} é uma ${AI_NOTICE_SHORT}, não uma pessoa; para falar com a equipe, envie ATENDENTE. A IA é fornecida por um provedor contratado e configurado pela KodeX (operadora do sistema), e não pela oficina; as mensagens e os dados relevantes são enviados a esse provedor para gerar respostas, conforme contrato com o provedor.</p></div><p><a href="${escapeHtml(terms)}">Ler o termo completo</a></p><p class="muted">Você pode consultar ou apagar sua memória enviando “VER MEMÓRIA” ou “APAGAR MEMÓRIA”. Para retirar a autorização e pausar o bot, envie “REVOGAR AUTORIZAÇÃO”.</p>${mailNote()}<div class="actions"><form method="post" action="${escapeHtml(consentPath(token,'/accept'))}"><button class="primary" type="submit">Aceitar e continuar</button></form><form method="post" action="${escapeHtml(consentPath(token,'/decline'))}"><button class="secondary" type="submit">Não aceito</button></form></div>`);
  }
  function renderTerms(token,settings){
    if(!pending(token))return unavailablePage();
    return document(`Termo completo · ${escapeHtml(settings.name||'Oficina')}`,termsContent(settings,consentPath(token)));
  }
  function termsContent(settings,backHref){
    const name=escapeHtml(settings.name||'Oficina'),phone=escapeHtml(workshopPhone(settings)||'canal oficial da oficina'),assistant=escapeHtml(assistantOf(settings)),email=contactEmail();
    // [Owner to confirm: the contract with the AI provider (data protection terms, no use of the data to train models). Until confirmed, the text only says
    // "conforme contrato com o provedor" and does not promise anything the contract may not state.]
    return `<p class="muted">${name}</p><h1>Termo de atendimento e uso de memória</h1>
      <p>Este termo explica como ${name} utiliza as informações relacionadas ao atendimento pelo WhatsApp. O aceite é necessário para iniciar o atendimento automatizado da ${assistant}.</p>
      <p>${name} é a controladora dos seus dados neste atendimento: ela decide para que eles são usados. A KodeX Software House (KodeX), que fornece e opera o sistema MotoBot, é a operadora: trata os dados em nome da oficina e segundo as instruções dela.</p>
      <p>A ${assistant} é uma ${AI_NOTICE_SHORT}, não uma pessoa. Ela não decide sozinha serviços que dependem de peças, preço ou início de execução: uma pessoa da equipe confere esses passos. Para falar com uma pessoa a qualquer momento, envie ATENDENTE.</p>
      <h2>1. Informações utilizadas</h2><p>A oficina pode registrar mensagens, dados de contato, informações fornecidas sobre sua moto, preferências de atendimento e histórico necessário para prestar e acompanhar os serviços. A mensagem que iniciou este pedido de aceite não é incluída no histórico do atendimento antes da sua autorização. O número do WhatsApp é mantido para associar o aceite e permitir o retorno pelo canal solicitado.</p>
      <h2>2. Memória individual</h2><p>Após o aceite, a Lara pode registrar fatos úteis e preferências que você informou explicitamente, para considerar em conversas futuras com esta oficina. Isso é memória recuperada do banco da oficina, não treinamento ou ajuste do modelo. Não devem ser guardados dados sensíveis, inferências, senhas, dados de pagamento ou informações que não sejam úteis ao atendimento.</p>
      <h2>3. Conhecimento geral da oficina</h2><p>A ${assistant} pode sugerir aprendizados gerais sem nome, telefone, placa, identificadores ou transcrição da conversa. Tudo o que envolva preço, valor, desconto, promoção, prazo, garantia, horário de funcionamento, serviço oferecido, forma de pagamento, política ou regra da oficina, ou qualquer afirmação sobre a oficina (memória comercial), só vira conhecimento depois de revisão e aprovação de uma pessoa da equipe e nunca é usado antes dessa aprovação. Em caso de dúvida a sugestão também fica pendente; preferências simples de atendimento, como estilo de comunicação, sem identificação, podem ser aprovadas automaticamente. O conhecimento aprovado fica disponível somente para atendimentos da mesma oficina; não é compartilhado com outras oficinas. Um conhecimento já aprovado e desidentificado pode permanecer mesmo se você apagar sua memória individual.</p>
      <h2>4. Provedor de IA</h2><p>A inteligência artificial é fornecida por um provedor contratado e configurado pela KodeX, operadora do sistema, e não pela oficina. Quando a IA está habilitada, a mensagem e os dados de contexto estritamente necessários são enviados a esse provedor para produzir a resposta; ele atua como operador (suboperador) de dados, com tratamento limitado à finalidade do atendimento, conforme contrato com o provedor. O MotoBot não executa treinamento de modelo com o seu histórico.</p>
      <h2>5. Controle da memória</h2><p>Envie “VER MEMÓRIA” para consultar os fatos guardados sobre você; “APAGAR MEMÓRIA” para removê-los; ou “REVOGAR AUTORIZAÇÃO” para interromper o atendimento automatizado e remover a memória individual e sugestões gerais ainda pendentes.       Mensagens e registros operacionais já necessários ao atendimento podem permanecer no histórico da oficina. Você também pode falar com uma pessoa da equipe enviando ATENDENTE ou pelo contato ${phone}.${email?` Para assuntos de privacidade, escreva para ${escapeHtml(email)}.`:''}</p>
            <h2>6. Escolha</h2><p>Você pode recusar o aceite. Nesse caso, a ${assistant} não inicia o atendimento automatizado; a página informa como contatar a equipe. O aceite não autoriza o envio de promoções, que continua dependendo de uma escolha separada.</p>
      <p class="muted">Versão ${TERMS_VERSION}. Este texto é uma explicação operacional do MotoBot e deve ser revisado pela oficina com orientação jurídica adequada antes do uso em produção.</p>
      <p><a href="${escapeHtml(backHref)}">Voltar ao resumo e escolher</a></p>`;
  }
  // The term as plain text (no markup, no one-time link): what the consent log stores as the copy of the text the customer accepted.
  function consentText(settings){
    const html=termsContent(settings,'').replace(/<p><a href="[^"]*">Voltar ao resumo e escolher<\/a><\/p>/,'');
    return html.replace(/<\/(?:p|h1|h2|li|div)>/g,'\n').replace(/<[^>]+>/g,'').replace(/&(?:amp|lt|gt|quot|#39);/g,entity=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"}[entity])).replace(/[ \t]+/g,' ').replace(/ ?\n ?/g,'\n').replace(/\n{2,}/g,'\n').trim();
  }
  return {accepted,invitation,pending,accept,acceptPending,decline,declinePending,revoke,renderConsent,renderTerms,unavailablePage,resultPage,numberKey,suppressed,sealedInvitation,acceptNumber,declineNumber,contactEmail};
}
