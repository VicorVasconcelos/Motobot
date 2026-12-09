import {z} from 'zod';
import {kodexContact} from './contact.js';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export const signupSchema=z.object({
  company:z.string().trim().min(2,'Informe o nome da oficina.').max(120),
  name:z.string().trim().min(2,'Informe seu nome.').max(200),
  email:z.string().trim().toLowerCase().max(254).regex(/^\S+@\S+\.\S+$/,'Informe um e-mail válido.'),
  password:z.string().min(12,'A senha precisa ter pelo menos 12 caracteres.').max(256),
  website:z.string().max(0).optional()
});

export function slugify(name){
  const base=String(name).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,32);
  return /^[a-z]/.test(base)&&base.length>=3?base:('oficina-'+base).replace(/-$/,'').slice(0,32);
}

export function trialEnd(today,days){
  const d=new Date(today+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);
}

export const signupHeaders={'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'};

export function renderSignup({error='',values={},trialDays=7,env=process.env}={}){
  const c=kodexContact(env);
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Criar conta — MotoBot</title><style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#1E2226;color:#F2F4F7;line-height:1.5}
main{max-width:460px;margin:0 auto;padding:28px 18px 40px}header{text-align:center;margin-bottom:18px}h1{font-size:1.6rem;margin:10px 0 4px}p{color:#9BA3AE;margin:0 0 12px}
form{background:#262B30;border:1px solid #343A40;border-radius:12px;padding:18px}label{display:block;font-weight:600;margin:12px 0 4px}
input{width:100%;padding:12px;border-radius:10px;border:1px solid #383E45;background:#1B1F23;color:#F2F4F7;font:inherit}input:focus{outline:2px solid #76D600;border-color:#76D600}
small{color:#9BA3AE;display:block;margin-top:4px}button{width:100%;margin-top:18px;padding:14px;border:0;border-radius:12px;background:#76D600;color:#121518;font:inherit;font-weight:700;cursor:pointer;box-shadow:0 0 14px rgba(118,214,0,.25)}
.err{background:rgba(255,90,90,.12);border:1px solid rgba(255,90,90,.5);border-radius:10px;padding:10px 12px;color:#F2F4F7;margin-bottom:6px}
.hp{position:absolute;left:-9999px;height:0;overflow:hidden}.contact{text-align:center;margin-top:22px;font-size:.92rem}a{color:#76D600}
</style></head><body><main>
<header><img src="/logo-kodex.png" alt="" width="72" height="66"><h1>Crie sua conta no MotoBot</h1><p>${esc(trialDays)} dias de teste gratuito, sem cartão. Atendimento, agenda e histórico de cada moto no mesmo lugar.</p></header>
<form method="post" action="/cadastro" autocomplete="on">${error?`<div class="err" role="alert">${esc(error)}</div>`:''}
<label for="company">Nome da oficina</label><input id="company" name="company" value="${esc(values.company)}" required maxlength="120" autocomplete="organization">
<label for="name">Seu nome</label><input id="name" name="name" value="${esc(values.name)}" required maxlength="200" autocomplete="name">
<label for="email">E-mail</label><input id="email" name="email" type="email" value="${esc(values.email)}" required maxlength="254" autocomplete="username">
<label for="password">Senha</label><input id="password" name="password" type="password" required minlength="12" maxlength="256" autocomplete="new-password"><small>Use pelo menos 12 caracteres.</small>
<div class="hp" aria-hidden="true"><label for="website">Não preencha</label><input id="website" name="website" tabindex="-1" autocomplete="off"></div>
<button type="submit">Criar minha conta</button></form>
<p class="contact">Precisa de algo personalizado para o seu negócio? Fale com a KodeX:<br><a href="${esc(c.whatsapp)}" rel="noopener">${esc(c.phone)}</a> · <a href="${esc(c.instagram)}" rel="noopener">@kodexsoftwarehouse</a></p>
</main></body></html>`;
}
