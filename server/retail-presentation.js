import {PRESENTATION_LIMITS as L,SAFE_COLORS,cleanText,contrastFailures,isHandle,isHex,isHttpsUrl,isInstagramUrl,isLogoPath} from './presentation-config.js';

// Public page of a company of the "drogaria" segment, built from settings.presentation (version 1, see presentation-config.js) plus the
// company's own public settings (phone, address, opening hours, retail delivery areas) and the featured products handed in by the caller.
// It is the store's page for its final customer: the commercial offer and the KodeX contact stored in the configuration are NOT rendered
// (they stay required by read() so existing configurations keep validating); KodeX appears only as a discreet footer credit.
// It receives no connection to the data of the company: nothing about customers, conversations, orders or stock can reach it.
// The stored configuration is validated when it is saved, but it is never trusted here: every text is cleaned and escaped, every colour, link and
// image path is checked again, and anything that fails is dropped (colours fall back, as a whole, to a safe readable palette).
// Returns null when the configuration cannot make a page, so the caller keeps serving the page it always served.

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const text=(v,max)=>(typeof v==='string'?cleanText(v):'').slice(0,max).trim();
const whole=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
// "R$ 9,90" with a plain space, always (Intl currency uses a narrow nbsp
// that collapses visually to "R$9,90" in some renderings).
const money=cents=>'R$ '+(Number(cents||0)/100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
const BASE=/^\/w\/[a-z][a-z0-9-]{2,39}$/;

function pairs(list,max){
  return (Array.isArray(list)?list:[]).slice(0,max).map(item=>({title:text(item?.title,L.itemTitle),text:text(item?.text,L.itemText)})).filter(item=>item.title&&item.text);
}
function block(value){
  const title=text(value?.title,L.longTitle),body=text(value?.text,L.longText);
  return title&&body?{title,text:body}:null;
}
function palette(colors){
  const keys=Object.keys(SAFE_COLORS),own={};
  for(const key of keys){const raw=colors?.[key];own[key]=typeof raw==='string'?raw.trim().toUpperCase():'';}
  return keys.every(key=>isHex(own[key]))&&contrastFailures(own).length===0?own:{...SAFE_COLORS};
}
function logoOf(value,name){
  if(!value||typeof value!=='object'||!isLogoPath(value.src)||!whole(value.width,L.logoMin,L.logoMax)||!whole(value.height,L.logoMin,L.logoMax))return null;
  const seen=new Map([[value.src,value.width]]);
  for(const item of Array.isArray(value.variants)?value.variants.slice(0,L.variants):[])if(isLogoPath(item?.src)&&whole(item.width,L.logoMin,L.logoMax))seen.set(item.src,item.width);
  const sources=[...seen].map(([src,width])=>({src,width})).sort((a,b)=>a.width-b.width);
  return {src:value.src,alt:text(value.alt,L.alt)||`Logo da ${name}`,ratio:value.height/value.width,sources};
}
// Configurations saved from the old commercial-proposal preset still sit in
// production tenants. The public page is the store's page for its final
// customer, so proposal/owner wording is replaced with store copy at render
// time instead of being shown; genuine custom copy passes through untouched.
const PROPOSAL=/implanta[çc][ãa]o|demonstra[çc][ãa]o preparada|preparada pela kodex|quantos pedidos[^?]*perde|atendente virtual da sua|objetivo da implanta/i;
const OWNER=/\bpainel\b|estoque m[íi]nimo|hist[óo]rico do cliente|fila da loja/i;
const storeCopy=name=>({
  headline:'Encontre seus produtos e faça seu pedido pelo WhatsApp',
  subtitle:`Consulte o catálogo da ${name} e converse com a Lara para confirmar preço, disponibilidade e a forma de receber seu pedido.`,
  steps:[
    {title:'Peça pelo WhatsApp',text:'Escreva o que você precisa, a qualquer hora, e a Lara responde na hora.'},
    {title:'A Lara confirma produto, preço e estoque',text:'A resposta usa o catálogo da loja e mostra os valores e as unidades disponíveis.'},
    {title:'Escolha entrega ou retirada',text:'Confirme o pedido e receba um código para acompanhar a separação e a entrega ou retirada.'}
  ],
  benefits:[
    {title:'Atendimento imediato',text:'A Lara responde na hora, sem você esperar na fila do telefone.'},
    {title:'Preço e disponibilidade confirmados',text:'Você sabe o valor e se o produto está disponível antes de confirmar.'},
    {title:'Pedido com código de acompanhamento',text:'Cada pedido confirmado recebe um código e você recebe os avisos de situação pelo WhatsApp.'},
    {title:'Entrega ou retirada',text:'Receba em casa, nas áreas atendidas, ou retire na loja.'}
  ],
  footer:`Atendimento digital da ${name}.`
});
function read(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const name=text(raw.brand?.name,L.name),safety=block(raw.safety),offer=block(raw.offer);
  if(!name||!safety||!offer)return null;
  const fallback=storeCopy(name);
  let headline=text(raw.hero?.headline,L.headline),subtitle=text(raw.hero?.subtitle,L.subtitle),steps=pairs(raw.steps,L.steps);
  if(!headline||!subtitle||!steps.length)return null;
  if(PROPOSAL.test(headline))headline=fallback.headline;
  if(PROPOSAL.test(subtitle))subtitle=fallback.subtitle;
  if(steps.some(step=>PROPOSAL.test(step.title+' '+step.text)||/^o cliente\b/i.test(step.title)))steps=fallback.steps;
  let benefits=pairs(raw.benefits,L.benefits).filter(item=>!PROPOSAL.test(item.title+' '+item.text)&&!OWNER.test(item.title+' '+item.text));
  if(benefits.length<2)benefits=fallback.benefits;
  let footer=text(raw.footer?.text,L.footer);
  if(!footer||PROPOSAL.test(footer)||/kodex/i.test(footer))footer=fallback.footer;
  const cta=text(raw.hero?.cta?.label,L.label),client=raw.client||{};
  return {
    name,tagline:text(raw.brand?.tagline,L.tagline),logo:logoOf(raw.brand?.logo,name),colors:palette(raw.brand?.colors),
    robots:raw.robots==='index'?'index':'noindex',headline,subtitle,
    cta:cta&&isHttpsUrl(raw.hero?.cta?.url)?{label:cta,url:raw.hero.cta.url}:null,
    steps,benefits,safety,
    clientInstagram:isHandle(client.instagram)?{handle:client.instagram,url:isInstagramUrl(client.instagramUrl)?client.instagramUrl:null}:null,
    footer
  };
}

const external=(url,label,attrs='')=>`<a ${attrs?attrs+' ':''}href="${esc(url)}" rel="noopener noreferrer">${esc(label)}</a>`;
const linkOrText=(url,label)=>url?external(url,label):esc(label);

function css(c){
  return `:root{--primary:${c.primary};--on-primary:${c.onPrimary};--accent:${c.accent};--accent-on:${c.accentOn};--ink:${c.ink};--bg:${c.bg};--link:${c.link};--focus:${c.focus};color-scheme:light}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink);line-height:1.6;overflow-wrap:anywhere}
img{max-width:100%;height:auto;display:block}
a{color:var(--link);text-decoration:underline;text-underline-offset:3px}
a:focus-visible{outline:3px solid var(--focus);outline-offset:3px}
[tabindex="-1"]:focus{outline:none}
.skip{position:absolute;left:-9999px;top:0}
.skip:focus{left:12px;top:12px;z-index:10;background:var(--primary);color:var(--on-primary);padding:12px 16px;border-radius:8px}
.wrap{max-width:960px;margin:0 auto;padding:0 20px}
.top{border-bottom:6px solid var(--accent)}
.top .wrap{display:flex;align-items:center;gap:12px;padding-top:12px;padding-bottom:12px;flex-wrap:wrap}
.top img{width:56px;height:auto;flex:none}
.brand{font-weight:700;font-size:1.2rem}
.top-cta{margin-left:auto;min-height:44px;padding:8px 18px}
.cta-fixed{display:none}
.hero{padding:32px 0 40px}
.hero img{width:min(160px,100%);height:auto;margin:0 0 16px}
.eyebrow{margin:0 0 8px;font-weight:700;letter-spacing:.02em}
h1{font-size:clamp(1.6rem,6.5vw,2.5rem);line-height:1.2;margin:0 0 16px}
h2{font-size:clamp(1.3rem,4.5vw,1.7rem);line-height:1.25;margin:0 0 16px}
h3{font-size:1.1rem;line-height:1.3;margin:0 0 4px}
p{margin:0 0 12px}
.lead{font-size:1.1rem;margin:0 0 24px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:12px 24px;border:2px solid var(--primary);border-radius:12px;background:var(--primary);color:var(--on-primary);font-weight:700;text-decoration:none;text-align:center;transition:box-shadow .15s}
.btn:hover{box-shadow:0 0 0 3px var(--ink)}
section{padding:28px 0}
.cards{list-style:none;margin:0;padding:0;display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(min(220px,100%),1fr))}
.cards li{border:2px solid var(--accent);border-radius:16px;padding:16px}
.cards .price{font-size:1.25rem}
.info{list-style:none;margin:0;padding:0;display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr))}
.info li{border-left:6px solid var(--accent);padding:4px 0 4px 16px}
.info h3{color:var(--link)}
.steps{margin:0;padding-left:28px;display:grid;gap:16px}
.steps li,.benefits li{margin:0 0 16px;padding-left:4px}
.steps li::marker,.benefits li::marker{color:var(--link);font-weight:700}
.benefits{margin:0;padding-left:24px;display:grid;gap:8px 32px}
.on-primary{background:var(--primary);color:var(--on-primary)}
.on-primary h2{color:var(--accent)}
.on-primary a:focus-visible{outline-color:var(--accent)}
.on-accent{background:var(--accent);color:var(--accent-on)}
.links{list-style:none;margin:0;padding:0;display:grid;gap:4px}
.links a{display:inline-flex;align-items:center;min-height:44px;font-weight:600}
footer{border-top:6px solid var(--accent);margin-top:16px;padding:24px 0}
footer p{margin:0 0 8px}
footer nav ul{display:flex;flex-wrap:wrap;gap:4px 16px;list-style:none;margin:12px 0 0;padding:0}
footer nav a{display:inline-flex;align-items:center;min-height:44px}
.tech{font-size:.85rem}
@media (max-width:639px){.cta-fixed{display:flex;position:fixed;left:16px;right:16px;bottom:16px;z-index:5;box-shadow:0 4px 16px var(--ink)}footer{padding-bottom:96px}}
@media (min-width:640px){.hero img{width:min(200px,100%)}.hero{padding:48px 0 56px}.wrap{padding:0 32px}.steps{grid-template-columns:repeat(3,1fr)}.benefits{grid-template-columns:repeat(2,1fr)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`;
}

// Store information shown only when configured: address, opening hours, delivery areas and the store's own phone.
// Everything coming from settings is treated as untrusted here, exactly like the presentation configuration.
const DAY_NAMES=['domingo','segunda-feira','terça-feira','quarta-feira','quinta-feira','sexta-feira','sábado'];
const clock=minute=>`${String(Math.floor(minute/60)%24).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;
function hoursLabel(settings){
  const {opening,closing,workingDays}=settings||{};
  if(!whole(opening,0,1439)||!whole(closing,1,1440)||closing<=opening||!Array.isArray(workingDays))return '';
  const days=[1,2,3,4,5,6,0].filter(day=>workingDays.includes(day));
  if(!days.length)return '';
  const contiguous=days.every((day,i)=>i===0||[1,2,3,4,5,6,0].indexOf(day)===[1,2,3,4,5,6,0].indexOf(days[i-1])+1);
  const names=days.map(day=>DAY_NAMES[day]);
  const label=contiguous&&days.length>=3?`${names[0]} a ${names.at(-1)}`:names.join(', ').replace(/, ([^,]*)$/,' e $1');
  return `${label[0].toUpperCase()+label.slice(1)}, das ${clock(opening)} às ${clock(closing)}`;
}
function deliveryLabel(settings){
  const delivery=settings?.retail?.delivery;
  if(!delivery||delivery.enabled!==true)return '';
  const areas=(Array.isArray(delivery.areas)?delivery.areas:[]).slice(0,20).map(area=>text(typeof area==='string'?area:area?.name,80)).filter(Boolean);
  const fee=delivery.fee&&delivery.fee.example!==true&&Number.isInteger(delivery.fee.amount)&&delivery.fee.amount>0?` Entrega por ${money(delivery.fee.amount)}.`:'';
  return (areas.length?`Entregamos em ${areas.join(', ')}.`:'Entrega disponível: confirme pelo WhatsApp se atendemos o seu endereço.')+fee;
}
function phoneLabel(digits){
  const local=digits.length>11&&digits.startsWith('55')?digits.slice(2):digits;
  if(local.length===11)return `(${local.slice(0,2)}) ${local[2]}-${local.slice(3,7)}-${local.slice(7)}`;
  if(local.length===10)return `(${local.slice(0,2)}) ${local.slice(2,6)}-${local.slice(6)}`;
  return '';
}

export function renderRetailPresentation({settings,products=[],legalLinks=[],base=''}={}){
  const page=read(settings?.presentation);
  if(!page)return null;
  const prefix=BASE.test(base)?base:'',url=src=>esc(prefix+src);
  const sized=(logo,width)=>`width="${width}" height="${Math.max(1,Math.round(width*logo.ratio))}"`;
  let headerLogo='',heroLogo='';
  if(page.logo){
    const {logo}=page,small=logo.sources.find(s=>s.width>=112)||logo.sources.at(-1);
    headerLogo=`<img src="${url(small.src)}" alt="" ${sized(logo,56)}>`;
    const set=logo.sources.length>1?` srcset="${logo.sources.map(s=>`${url(s.src)} ${s.width}w`).join(', ')}" sizes="(max-width:639px) 160px, 200px"`:'';
    heroLogo=`<img src="${url(logo.src)}"${set} alt="${esc(logo.alt)}" ${sized(logo,200)}>`;
  }
  const items=list=>list.map(item=>`<li><h3>${esc(item.title)}</h3><p>${esc(item.text)}</p></li>`).join('');
  const legal=(Array.isArray(legalLinks)?legalLinks:[]).filter(link=>typeof link?.href==='string'&&/^\/[\w\/-]{1,60}$/.test(link.href)&&text(link.label,80));
  const legalNav=legal.length?`<nav aria-label="Documentos legais"><ul>${legal.map(link=>`<li><a href="${esc(link.href)}">${esc(text(link.label,80))}</a></li>`).join('')}</ul></nav>`:'';
  const digits=String(settings?.phone||'').replace(/\D/g,'');
  const phone=digits.length>=10?(digits.length<=11?'55'+digits:digits):'';
  const ctaUrl=phone?`https://wa.me/${phone}?text=${encodeURIComponent('Olá! Quero fazer um pedido.')}`:'';
  const catalog=(Array.isArray(products)?products:[]).filter(p=>p&&p.active!==0&&text(p.name,120)).slice(0,12);
  const catalogSection=catalog.length?`<section aria-labelledby="catalogo"><div class="wrap"><h2 id="catalogo">Produtos</h2><ul class="cards">${catalog.map(p=>`<li><h3>${esc(text(p.name,120))}</h3><p><strong class="price">${money(p.price)}</strong>${Number.isFinite(Number(p.stock))?` · ${Number(p.stock)} disponíveis`:''}</p>${text(p.category,60)?`<p>${esc(text(p.category,60))}</p>`:''}</li>`).join('')}</ul></div></section>`:'';
  const info=[
    text(settings?.address,300)?{title:'Endereço',text:text(settings.address,300)}:null,
    hoursLabel(settings)?{title:'Horário de funcionamento',text:hoursLabel(settings)}:null,
    deliveryLabel(settings)?{title:'Entrega',text:deliveryLabel(settings)}:null,
    phoneLabel(digits)?{title:'WhatsApp',text:phoneLabel(digits)}:null
  ].filter(Boolean);
  const infoSection=info.length?`<section aria-labelledby="loja"><div class="wrap"><h2 id="loja">A loja</h2><ul class="info">${info.map(item=>`<li><h3>${esc(item.title)}</h3><p>${esc(item.text)}</p></li>`).join('')}</ul></div></section>`:'';
  const footerLinks=page.clientInstagram?`<li>${linkOrText(page.clientInstagram.url,page.clientInstagram.handle)}</li>`:'';
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light">${page.robots==='noindex'?'<meta name="robots" content="noindex,nofollow">':''}<title>${esc(page.name)} — ${esc(page.tagline||'Atendimento pelo WhatsApp')}</title><meta name="description" content="${esc(page.subtitle.slice(0,160))}"><style>
${css(page.colors)}
</style></head><body><a class="skip" href="#conteudo">Ir para o conteúdo</a>
<header class="top"><div class="wrap">${headerLogo}<span class="brand">${esc(page.name)}</span>${ctaUrl?external(ctaUrl,'Peça pelo WhatsApp','class="btn top-cta"'):''}</div></header>
<main id="conteudo" tabindex="-1">
<section class="hero" aria-labelledby="titulo"><div class="wrap">${heroLogo}${page.tagline?`<p class="eyebrow">${esc(page.tagline)}</p>`:''}<h1 id="titulo">${esc(page.headline)}</h1><p class="lead">${esc(page.subtitle)}</p>${ctaUrl?external(ctaUrl,'Peça pelo WhatsApp','class="btn"'):''}</div></section>
${infoSection}
${catalogSection}
<section aria-labelledby="como"><div class="wrap"><h2 id="como">Como pedir</h2><ol class="steps">${items(page.steps)}</ol></div></section>
${page.benefits.length?`<section aria-labelledby="beneficios"><div class="wrap"><h2 id="beneficios">Por que pedir pelo WhatsApp</h2><ul class="benefits">${items(page.benefits)}</ul></div></section>`:''}
<section class="on-primary" aria-labelledby="seguranca"><div class="wrap"><h2 id="seguranca">${esc(page.safety.title)}</h2><p>${esc(page.safety.text)}</p></div></section>
</main>
<footer><div class="wrap"><p><strong>${esc(page.name)}</strong></p>${page.footer?`<p>${esc(page.footer)}</p>`:''}${footerLinks?`<ul class="links">${footerLinks}</ul>`:''}<p class="tech">Tecnologia KodeX</p>${legalNav}</div></footer>${ctaUrl?external(ctaUrl,'Peça pelo WhatsApp','class="btn cta-fixed"'):''}</body></html>`;
}
