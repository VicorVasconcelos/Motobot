import {renderRetailPresentation} from './retail-presentation.js';
// Public presentation page for one workshop, generated only from its own settings
// and active services (no customers, orders or conversations are ever read here).
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=cents=>(cents/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
export function whatsappLink(phone,text){
  let digits=String(phone||'').replace(/\D/g,'');
  if(digits.length<10)return null;
  if(digits.length<=11)digits='55'+digits;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
export function renderPresentation({settings,services,products=[],legalLinks=[],base=''}){
  // Drogaria segment with a published settings.presentation: the retail page. Any other case (including a drogaria without it) falls through to the page below, untouched.
  const retail=settings?.profile?.segment==='drogaria'&&settings.presentation?renderRetailPresentation({settings,products,legalLinks,base}):null;if(retail)return retail;
  const legalFooter=legalLinks.length?`<footer class="legal"><nav aria-label="Documentos legais"><ul>${legalLinks.map(link=>`<li><a href="${esc(link.href)}">${esc(link.label)}</a></li>`).join('')}</ul></nav></footer>`:'';
  const legalCss=legalLinks.length?'.legal ul{display:flex;flex-wrap:wrap;gap:6px 16px;justify-content:center}.legal ul li{display:block;padding:0;border:0}.legal a{color:#9BA3AE}':'';
  const name=settings.name||'Oficina',assistant=settings.profile?.assistantName||'Lara';
  const link=whatsappLink(settings.phone,`Olá! Vi a apresentação da ${name} e quero agendar um serviço.`);
  const cards=services.map(s=>`<li><span>${esc(s.name)}</span><small>${esc(s.duration)} min</small><b>${s.price>0?money(s.price):'Sob consulta'}</b></li>`).join('');
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(name)} — Agende pelo WhatsApp</title><meta name="description" content="Serviços e agendamento da ${esc(name)} pelo WhatsApp."><style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#1E2226;color:#F2F4F7;line-height:1.5}
main{max-width:720px;margin:0 auto;padding:28px 18px 48px}header{text-align:center;padding:24px 0}
h1{font-size:clamp(1.6rem,6vw,2.3rem);margin:12px 0 6px}p{color:#9BA3AE;margin:0 0 12px}
.cta{display:inline-block;background:#76D600;color:#121518;font-weight:700;text-decoration:none;padding:14px 26px;border-radius:12px;box-shadow:0 0 14px rgba(118,214,0,.25)}
section{background:#262B30;border:1px solid #343A40;border-radius:12px;padding:18px;margin-top:18px}h2{font-size:1.1rem;margin:0 0 10px}
ul{list-style:none;margin:0;padding:0}ul li{display:grid;grid-template-columns:1fr auto auto;gap:12px;padding:10px 0;border-top:1px solid #32373D}ul li:first-child{border-top:0}ul li small{color:#9BA3AE}
ol{margin:0;padding-left:20px;color:#9BA3AE}footer{text-align:center;color:#9BA3AE;font-size:.85rem;margin-top:28px}a:focus-visible{outline:3px solid #76D600;outline-offset:3px}[tabindex="-1"]:focus{outline:none}
.skip{position:absolute;left:-9999px;top:0}.skip:focus{left:12px;top:12px;z-index:10;background:#262B30;color:#F2F4F7;padding:10px 14px;border:2px solid #76D600;border-radius:8px}${legalCss}
</style></head><body><a class="skip" href="#conteudo">Ir para o conteúdo</a><main id="conteudo" tabindex="-1">
<header><img src="/logo-kodex.png" alt="" width="72" height="66"><h1>${esc(name)}</h1><p>Agende seu serviço pelo WhatsApp, a qualquer hora, com a ${esc(assistant)}.</p>${link?`<a class="cta" href="${esc(link)}" rel="noopener">Chamar no WhatsApp</a>`:''}</header>
${cards?`<section><h2>Serviços</h2><ul>${cards}</ul></section>`:''}
<section><h2>Como funciona</h2><ol><li>Você chama no WhatsApp.</li><li>A ${esc(assistant)} entende o que você precisa e mostra os horários livres.</li><li>Você confirma e recebe o lembrete do agendamento.</li></ol></section>
${settings.address?`<section><h2>Onde estamos</h2><p>${esc(settings.address)}</p></section>`:''}
<footer>Atendimento com tecnologia KodeX Software House</footer>${legalFooter}</main></body></html>`;
}
