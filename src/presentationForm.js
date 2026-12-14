// Pure helpers of the master panel's "Apresentação pública" editor (src/MasterPresentation.jsx): saved configuration (version 1) <-> form state,
// validation and contrast. No React, no network: tests/presentation-form.test.js runs them in Node and compares them with the server
// (server/presentation-config.js), which stays the authority: whatever passes here is checked again there before it is saved.

export const LIMITS=Object.freeze({
  name:60,tagline:120,headline:160,subtitle:400,label:60,itemTitle:80,itemText:300,longTitle:80,longText:700,alt:150,footer:200,whatsappLabel:40,
  url:500,handle:31,steps:3,benefits:8,variants:4,logoMin:16,logoMax:2000,logoBytes:600*1024,totalBytes:16384
});
const L=LIMITS;

// ---------------------------------------------------------------- colours and contrast (WCAG 2.x, same formula and same pairs as the server)
export const COLOR_KEYS=Object.freeze(['primary','onPrimary','accent','accentOn','ink','bg','link','focus']);
export const COLOR_LABELS=Object.freeze({
  primary:'Cor principal',onPrimary:'Texto sobre a cor principal',accent:'Cor de destaque',accentOn:'Texto sobre o destaque',
  ink:'Texto principal',bg:'Fundo da página',link:'Links',focus:'Anel de foco do teclado'
});
export const COLOR_HELP=Object.freeze({
  primary:'Botão e seção de segurança.',onPrimary:'Texto do botão e da seção de segurança.',accent:'Faixa e título da seção de segurança.',accentOn:'Texto da oferta, sobre o destaque.',
  ink:'Cor dos textos.',bg:'Fundo geral da página.',link:'Links dentro do texto.',focus:'Contorno ao navegar pelo teclado.'
});

// What a person types is tidied before it is checked: spaces trimmed, upper case, and the "#" is added when missing.
export const normalizeHex=value=>{
  if(typeof value!=='string')return '';
  const text=value.trim().toUpperCase();
  return /^[0-9A-F]{6}$/.test(text)?'#'+text:text;
};
export const isHex=value=>typeof value==='string'&&/^#[0-9A-F]{6}$/.test(value);

const channel=n=>{const x=n/255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;};
const luminance=hex=>{const n=parseInt(hex.slice(1),16);return 0.2126*channel(n>>16)+0.7152*channel((n>>8)&255)+0.0722*channel(n&255);};
export const contrastRatio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
export const formatRatio=value=>value.toFixed(2).replace('.',',');
const formatMinimum=min=>min===3?'3':'4,5';

// The pairs the public page really draws: [foreground, background, minimum, plain name].
const PAIRS=[
  ['ink','bg',4.5,'Texto principal sobre o fundo'],
  ['link','bg',4.5,'Links sobre o fundo'],
  ['onPrimary','primary',4.5,'Texto do botão e da segurança sobre a cor principal'],
  ['primary','bg',3,'Botão (cor principal) contra o fundo'],
  ['accent','primary',4.5,'Destaque sobre a cor principal (título da segurança)'],
  ['accentOn','accent',4.5,'Texto da oferta sobre o destaque'],
  ['focus','bg',3,'Anel de foco contra o fundo']
];
// One entry per pair, in the order above. state: "pass" | "fail" | "invalid" (a colour that is not #RRGGBB yet, so there is nothing to measure).
export function contrastChecks(colors){
  const source=colors||{};
  return PAIRS.map(([fg,bg,min,label])=>{
    const a=normalizeHex(source[fg]),b=normalizeHex(source[bg]),base={id:fg+'-'+bg,fg,bg,min,label,foreground:a,background:b};
    if(!isHex(a)||!isHex(b))return {...base,state:'invalid',ratio:null,message:`${label}: informe as duas cores no formato #RRGGBB para medir o contraste.`};
    const ratio=contrastRatio(a,b),state=ratio>=min?'pass':'fail';
    return {...base,state,ratio,message:`${label}: ${formatRatio(ratio)}:1 (mínimo ${formatMinimum(min)}:1)`};
  });
}
export const contrastFailures=colors=>contrastChecks(colors).filter(check=>check.state==='fail');

// ---------------------------------------------------------------- text and links (same rules as the server)
// Plain text: Unicode NFC, line breaks and tabs become a space, control, zero-width and bidi-override characters disappear, spaces collapse.
export const cleanText=value=>typeof value==='string'?value.normalize('NFC').replace(/[\r\n\t\u2028\u2029]+/g,' ').replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g,'').replace(/ {2,}/g,' ').trim():'';
const OPAQUE=/^[^\s\u0000-\u001F\u007F-\u009F<>"'`\\]+$/;
export const isWhatsappUrl=v=>typeof v==='string'&&/^https:\/\/wa\.me\/\d{8,15}(?:\?text=[A-Za-z0-9%._~-]{0,500})?$/.test(v);
export const isInstagramUrl=v=>typeof v==='string'&&/^https:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9._]{1,30}\/?$/.test(v);
export const isHandle=v=>typeof v==='string'&&/^@[A-Za-z0-9._]{1,30}$/.test(v);
export function isHttpsUrl(value){
  if(typeof value!=='string'||value.length>L.url||!OPAQUE.test(value))return false;
  try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&url.hostname.includes('.');}catch{return false;}
}

// ---------------------------------------------------------------- saved configuration <-> form
const trim=value=>typeof value==='string'?value.trim():'';
const pairOf=item=>({title:cleanText(item?.title),text:cleanText(item?.text)});

// The form keeps the shape of the saved object (so the editor reads like the page) with every text as a string. The only extra is
// `id` on each benefit: the stable key of its row in the list (it never leaves the browser: formToPresentation drops it).
export function presentationToForm(saved){
  const p=saved||{},brand=p.brand||{},hero=p.hero||{},contact=p.contact||{},colors=brand.colors||{};
  const pair=item=>({title:item?.title??'',text:item?.text??''});
  return {
    v:1,robots:p.robots==='index'?'index':'noindex',
    brand:{name:brand.name??'',tagline:brand.tagline??'',...(brand.logo?{logo:{...brand.logo}}:{}),colors:Object.fromEntries(COLOR_KEYS.map(key=>[key,colors[key]??'']))},
    hero:{headline:hero.headline??'',subtitle:hero.subtitle??'',cta:{label:hero.cta?.label??'',url:hero.cta?.url??''}},
    steps:Array.from({length:L.steps},(_,i)=>pair((p.steps||[])[i])),
    benefits:(p.benefits||[]).map((item,i)=>({id:'b'+(i+1),...pair(item)})),
    safety:pair(p.safety),offer:pair(p.offer),
    contact:{whatsappLabel:contact.whatsappLabel??'',whatsappUrl:contact.whatsappUrl??'',instagram:contact.instagram??'',instagramUrl:contact.instagramUrl??''},
    ...(p.client?{client:{instagram:p.client.instagram??'',instagramUrl:p.client.instagramUrl??''}}:{}),
    footer:{text:p.footer?.text??''}
  };
}

// The object the server stores (version 1), tidied exactly as the server tidies it: this is what is sent and what "changed" compares.
export function formToPresentation(form){
  const f=form||{},brand=f.brand||{},hero=f.hero||{},contact=f.contact||{},tagline=cleanText(brand.tagline);
  return {
    v:1,robots:f.robots==='index'?'index':'noindex',
    brand:{
      name:cleanText(brand.name),...(tagline?{tagline}:{}),
      ...(brand.logo?{logo:{...brand.logo,alt:cleanText(brand.logo.alt)}}:{}),
      colors:Object.fromEntries(COLOR_KEYS.map(key=>[key,normalizeHex(brand.colors?.[key])]))
    },
    hero:{headline:cleanText(hero.headline),subtitle:cleanText(hero.subtitle),cta:{label:cleanText(hero.cta?.label),url:trim(hero.cta?.url)}},
    steps:(f.steps||[]).map(pairOf),benefits:(f.benefits||[]).map(pairOf),
    safety:pairOf(f.safety),offer:pairOf(f.offer),
    contact:{whatsappLabel:cleanText(contact.whatsappLabel),whatsappUrl:trim(contact.whatsappUrl),instagram:trim(contact.instagram),instagramUrl:trim(contact.instagramUrl)},
    ...(f.client?{client:{instagram:trim(f.client.instagram),instagramUrl:trim(f.client.instagramUrl)}}:{}),
    footer:{text:cleanText(f.footer?.text)}
  };
}

// Compared after both sides go through the same tidying, so a harmless difference (lower-case hex, extra spaces) is not a change.
export const presentationChanged=(saved,form)=>JSON.stringify(formToPresentation(presentationToForm(saved)))!==JSON.stringify(formToPresentation(form));

// ---------------------------------------------------------------- immutable edits
const UNSAFE=new Set(['__proto__','prototype','constructor']);
export const getIn=(target,path)=>String(path).split('.').reduce((value,key)=>(value==null?undefined:value[key]),target);
// setIn(form,'hero.cta.url',v) / setIn(form,'steps.1.title',v): a copy with that one value replaced.
export function setIn(target,path,value){
  const [head,...rest]=String(path).split('.');
  if(UNSAFE.has(head))throw Error('Caminho inválido.');
  const list=Array.isArray(target),copy=list?[...target]:{...target},key=list?Number(head):head;
  copy[key]=rest.length?setIn(target?.[key],rest.join('.'),value):value;
  return copy;
}
export function addBenefit(form){
  if(form.benefits.length>=L.benefits)return form;
  const next=Math.max(0,...form.benefits.map(item=>Number(String(item.id).replace(/\D/g,''))||0))+1;
  return {...form,benefits:[...form.benefits,{id:'b'+next,title:'',text:''}]};
}
export const removeBenefit=(form,id)=>form.benefits.length<=1?form:{...form,benefits:form.benefits.filter(item=>item.id!==id)};

// ---------------------------------------------------------------- validation (what the server checks, in the same words)
const requireText=(errors,path,value,max)=>{
  if(!value)errors[path]='preencha este campo';
  else if(value.length>max)errors[path]=`texto longo demais (máximo ${max} caracteres)`;
  else if(/[<>]/.test(value))errors[path]='não pode conter marcação HTML (os sinais < e >)';
};
const HANDLE_TEXT='use o formato @usuario (letras, números, ponto e sublinhado)',INSTAGRAM_TEXT='use um link https://www.instagram.com/<usuário>/';

export const FIELD_LABELS=Object.freeze({
  robots:'Indexação',total:'Tamanho total','brand.name':'Nome da marca','brand.tagline':'Frase da marca','brand.logo.alt':'Descrição do logotipo',
  'hero.headline':'Chamada principal (título)','hero.subtitle':'Chamada principal (subtítulo)','hero.cta.label':'Texto do botão principal','hero.cta.url':'Link do botão principal',
  'safety.title':'Segurança: título','safety.text':'Segurança: texto','offer.title':'Oferta: título','offer.text':'Oferta: texto',
  'contact.whatsappLabel':'Texto do WhatsApp','contact.whatsappUrl':'Link do WhatsApp','contact.instagram':'Instagram da KodeX','contact.instagramUrl':'Link do Instagram da KodeX',
  'client.instagram':'Instagram do cliente','client.instagramUrl':'Link do Instagram do cliente','footer.text':'Texto do rodapé',benefits:'Benefícios'
});
export function fieldLabel(path){
  const [group,index,leaf]=String(path).split('.');
  if(group==='brand'&&index==='colors')return 'Cor: '+(COLOR_LABELS[leaf]||leaf);
  if(group==='steps'||group==='benefits')return `${group==='steps'?'Passo':'Benefício'} ${Number(index)+1}: ${leaf==='title'?'título':'texto'}`;
  return FIELD_LABELS[path]||path;
}

// `p` is what formToPresentation returns. Result: {errors:{<path>:message}, count}. Contrast is reported apart (contrastFailures).
export function validatePresentation(p){
  const errors={},brand=p.brand||{},hero=p.hero||{},contact=p.contact||{};
  requireText(errors,'brand.name',brand.name,L.name);
  if(brand.tagline)requireText(errors,'brand.tagline',brand.tagline,L.tagline);
  if(brand.logo)requireText(errors,'brand.logo.alt',brand.logo.alt,L.alt);
  for(const key of COLOR_KEYS)if(!isHex(brand.colors?.[key]))errors['brand.colors.'+key]='use uma cor no formato #RRGGBB';
  requireText(errors,'hero.headline',hero.headline,L.headline);
  requireText(errors,'hero.subtitle',hero.subtitle,L.subtitle);
  requireText(errors,'hero.cta.label',hero.cta?.label,L.label);
  if(!isHttpsUrl(hero.cta?.url))errors['hero.cta.url']='use um link https válido (sem espaços, sem usuário e senha)';
  if((p.steps||[]).length!==L.steps)errors.steps='Como funciona: informe exatamente 3 passos.';
  (p.steps||[]).forEach((item,i)=>{requireText(errors,`steps.${i}.title`,item.title,L.itemTitle);requireText(errors,`steps.${i}.text`,item.text,L.itemText);});
  const count=(p.benefits||[]).length;
  if(count<1||count>L.benefits)errors.benefits='Benefícios: informe de 1 a 8 itens.';
  (p.benefits||[]).forEach((item,i)=>{requireText(errors,`benefits.${i}.title`,item.title,L.itemTitle);requireText(errors,`benefits.${i}.text`,item.text,L.itemText);});
  requireText(errors,'safety.title',p.safety?.title,L.longTitle);requireText(errors,'safety.text',p.safety?.text,L.longText);
  requireText(errors,'offer.title',p.offer?.title,L.longTitle);requireText(errors,'offer.text',p.offer?.text,L.longText);
  requireText(errors,'contact.whatsappLabel',contact.whatsappLabel,L.whatsappLabel);
  if(!isWhatsappUrl(contact.whatsappUrl))errors['contact.whatsappUrl']='use um link https://wa.me/<número com DDI e DDD>';
  if(!isHandle(contact.instagram))errors['contact.instagram']=HANDLE_TEXT;
  if(!isInstagramUrl(contact.instagramUrl))errors['contact.instagramUrl']=INSTAGRAM_TEXT;
  if(p.client){
    if(!isHandle(p.client.instagram))errors['client.instagram']=HANDLE_TEXT;
    if(!isInstagramUrl(p.client.instagramUrl))errors['client.instagramUrl']=INSTAGRAM_TEXT;
  }
  requireText(errors,'footer.text',p.footer?.text,L.footer);
  if(!Object.keys(errors).length&&JSON.stringify(p).length>L.totalBytes)errors.total=`conteúdo grande demais (máximo ${L.totalBytes} caracteres no total)`;
  return {errors,count:Object.keys(errors).length};
}
export const problemLines=errors=>Object.entries(errors).map(([path,message])=>/^[A-ZÀ-Ú]/.test(message)?message:`${fieldLabel(path)}: ${message}`);
// Id of the control of a field, so the first problem can receive the focus.
export const fieldId=path=>'pres-'+String(path).replace(/[^A-Za-z0-9]+/g,'-');
