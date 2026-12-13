import {createHash} from 'node:crypto';
import {z} from 'zod';
import {kodexContact} from './contact.js';
import {isValidEmail} from './auth.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export const signupSchema=z.object({
  company:z.string().trim().min(2,'Informe o nome da oficina.').max(120),
  name:z.string().trim().min(2,'Informe seu nome.').max(200),
  email:z.string().trim().toLowerCase().max(254).refine(isValidEmail,'Informe um e-mail válido.'),
  password:z.string().min(12,'A senha precisa ter pelo menos 12 caracteres.').max(256),
  website:z.string().max(0).optional()
});

// Which field an error message is about, from the messages of signupSchema and of the sign-up route. Anything else (rate limit, origin, outage) is not about a field.
export function errorField(message){
  const text=String(message||'');
  if(/nome da oficina/i.test(text))return 'company';
  if(/seu nome/i.test(text))return 'name';
  if(/e-mail/i.test(text))return 'email';
  if(/senha/i.test(text))return 'password';
  if(/termos|aceite/i.test(text))return 'acceptTerms';
  return '';
}

export function slugify(name){
  const base=String(name).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,32);
  return /^[a-z]/.test(base)&&base.length>=3?base:('oficina-'+base).replace(/-$/,'').slice(0,32);
}

export function trialEnd(today,days){
  const d=new Date(today+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);
}

// The welcome e-mail is fixed text: nothing typed in the signup form (company, name) is ever copied
// into it, so the open form cannot be used to send arbitrary content from the KodeX sender.
export function welcomeText({url,planName,trialDays,phone}){
  return `Olá!\n\nSua conta no MotoBot foi criada no plano ${planName}${trialDays>0?' com '+trialDays+' dias de teste gratuito':''}.\nAcesse: ${url}\n\nPrecisa de algo personalizado? Fale com a KodeX: ${phone}\n\nSe você não criou esta conta, ignore esta mensagem.`;
}

// The only script of this page: it applies the saved theme and wires the single theme button.
// Its hash is the only script the Content-Security-Policy accepts.
const THEME_SCRIPT=`(function(){var k='motobot-theme',r=document.documentElement,t='dark';try{if(localStorage.getItem(k)==='light')t='light';}catch(e){}r.setAttribute('data-theme',t);document.addEventListener('DOMContentLoaded',function(){var b=document.getElementById('theme-toggle');if(!b)return;function paint(){var light=r.getAttribute('data-theme')==='light';b.textContent=light?'\\u263E':'\\u2600';var l=light?'Apagar a luz (tema escuro)':'Acender a luz (tema claro)';b.setAttribute('aria-label',l);b.title=l;}paint();b.addEventListener('click',function(){var n=r.getAttribute('data-theme')==='light'?'dark':'light';r.setAttribute('data-theme',n);try{localStorage.setItem(k,n);}catch(e){}paint();});});})();`;
const THEME_HASH=createHash('sha256').update(THEME_SCRIPT).digest('base64');

export const signupHeaders={'Content-Security-Policy':`default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${THEME_HASH}'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'};

export function renderSignup({error='',values={},trialDays=7,env=process.env,terms,legalLinks=[]}={}){
  const c=kodexContact(env);
  // The field an error belongs to (null for the generic ones: rate limit, origin, unavailable). It gets aria-invalid, points to the message
  // (aria-describedby) and takes the focus, so the error is announced with the field, not only as a banner at the top.
  const badField=errorField(error);
  const attrs=(name,hint='')=>{const ids=[badField===name?'signup-error':'',hint].filter(Boolean).join(' ');return (badField===name?' aria-invalid="true" autofocus':'')+(ids?` aria-describedby="${ids}"`:'');};
  // Legal links (flag LGPD_PUBLIC_PAGES, only for approved pages): nothing is added to the page while there are none.
  const legalFooter=legalLinks.length?`<footer class="legal"><nav aria-label="Documentos legais"><ul>${legalLinks.map(link=>`<li><a href="${esc(link.href)}">${esc(link.label)}</a></li>`).join('')}</ul></nav></footer>`:'';
  const legalCss=legalLinks.length?'.legal{margin-top:18px;text-align:center}.legal ul{display:flex;flex-wrap:wrap;gap:6px 16px;justify-content:center;list-style:none;margin:0;padding:0;font-size:.92rem}':'';
  return `<!doctype html><html lang="pt-BR" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Criar conta — MotoBot</title><script>${THEME_SCRIPT}</script><style>
:root{--bg:#1E2226;--panel:#262B30;--line:#343A40;--input:#1B1F23;--input-line:#78818C;--text:#F2F4F7;--text-2:#9BA3AE;--lime:#76D600;--on-lime:#121518;--glow:0 0 14px rgba(118,214,0,.25);--bad:#FF7A7A;color-scheme:dark}
:root[data-theme="light"]{--bg:#F3F5F7;--panel:#FFFFFF;--line:#DDE2E8;--input:#FFFFFF;--input-line:#6B7682;--text:#14181C;--text-2:#47525D;--lime:#346F00;--on-lime:#FFFFFF;--glow:none;--bad:#B42323;color-scheme:light}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:var(--bg);color:var(--text);line-height:1.5}
main{max-width:460px;margin:0 auto;padding:28px 18px 40px;position:relative}header{text-align:center;margin-bottom:18px}h1{font-size:1.6rem;margin:10px 0 4px}p{color:var(--text-2);margin:0 0 12px}
form{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px}label{display:block;font-weight:600;margin:12px 0 4px}
input{width:100%;padding:12px;border-radius:10px;border:1px solid var(--input-line);background:var(--input);color:var(--text);font:inherit}input:focus{outline:2px solid var(--lime);border-color:var(--lime)}a:focus-visible,button:focus-visible{outline:3px solid var(--lime);outline-offset:2px}[tabindex="-1"]:focus{outline:none}
.skip{position:absolute;left:-9999px;top:0}.skip:focus{left:12px;top:12px;z-index:10;background:var(--panel);color:var(--text);padding:10px 14px;border:2px solid var(--lime);border-radius:8px}
.accept{display:flex;gap:10px;align-items:flex-start;font-weight:400;min-height:44px}.accept input{width:24px;height:24px;margin:1px 0 0;padding:0;flex:none;accent-color:var(--lime)}
input[aria-invalid="true"]{border-color:var(--bad);border-width:2px}
small{color:var(--text-2);display:block;margin-top:4px}button.cta{width:100%;margin-top:18px;padding:14px;border:0;border-radius:12px;background:var(--lime);color:var(--on-lime);font:inherit;font-weight:700;cursor:pointer;box-shadow:var(--glow)}
#theme-toggle{position:absolute;top:22px;right:18px;width:40px;height:40px;border-radius:10px;border:1px solid var(--line);background:var(--panel);color:var(--text);font-size:18px;cursor:pointer}
.err{background:rgba(255,90,90,.12);border:1px solid rgba(255,90,90,.5);border-radius:10px;padding:10px 12px;color:var(--text);margin-bottom:6px}
.hp{position:absolute;left:-9999px;height:0;overflow:hidden}.contact{text-align:center;margin-top:22px;font-size:.92rem}a{color:var(--lime)}${legalCss}
</style></head><body><a class="skip" href="#cadastro">Ir para o formulário de cadastro</a><main>
<button type="button" id="theme-toggle" aria-label="Acender a luz (tema claro)" title="Acender a luz (tema claro)">&#9728;</button>
<header><img src="/logo-kodex.png" alt="" width="72" height="66"><h1>Crie sua conta no MotoBot</h1><p>${esc(trialDays)} dias de teste gratuito, sem cartão. Atendimento, agenda e histórico de cada moto no mesmo lugar.</p></header>
<form id="cadastro" tabindex="-1" method="post" action="/cadastro" autocomplete="on">${error?`<div class="err" id="signup-error" role="alert">${esc(error)}</div>`:''}
<label for="company">Nome da oficina</label><input id="company" name="company" value="${esc(values.company)}" required maxlength="120" autocomplete="organization"${attrs('company')}>
<label for="name">Seu nome</label><input id="name" name="name" value="${esc(values.name)}" required maxlength="200" autocomplete="name"${attrs('name')}>
<label for="email">E-mail</label><input id="email" name="email" type="email" value="${esc(values.email)}" required maxlength="254" autocomplete="username"${attrs('email')}>
<label for="password">Senha</label><input id="password" name="password" type="password" required minlength="12" maxlength="256" autocomplete="new-password"${attrs('password','password-hint')}><small id="password-hint">Use pelo menos 12 caracteres.</small>${terms?`
<label for="acceptTerms" class="accept"><input id="acceptTerms" name="acceptTerms" type="checkbox" value="true" required${attrs('acceptTerms')}><span>${esc(terms.label)}</span></label><input type="hidden" name="termsVersion" value="${esc(terms.version)}">`:''}
<div class="hp" aria-hidden="true"><label for="website">Não preencha</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
<button type="submit" class="cta">Criar minha conta</button></form>
<p class="contact">Precisa de algo personalizado para o seu negócio? Fale com a KodeX:<br><a href="${esc(c.whatsapp)}" rel="noopener">${esc(c.phone)}</a> · <a href="${esc(c.instagram)}" rel="noopener">@kodexsoftwarehouse</a></p>${legalFooter}
</main></body></html>`;
}
