import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';

// settings.presentation (version 1): the public presentation page of a company of the "drogaria" segment. It lives in the company's own
// settings (outside "business"), is edited only in the master panel (server/master-admin.js) and is validated here, strictly, before it is saved.
// The page itself (server/retail-presentation.js) escapes everything again and never trusts what is stored.

const REPO=path.resolve(import.meta.dirname,'..');
const PREFIX='Apresentação pública: ';

export const PRESENTATION_LIMITS=Object.freeze({
  name:60,tagline:120,headline:160,subtitle:400,label:60,itemTitle:80,itemText:300,longTitle:80,longText:700,alt:150,footer:200,whatsappLabel:40,
  url:500,handle:31,steps:3,benefits:8,variants:4,logoMin:16,logoMax:2000,logoBytes:600*1024,totalBytes:16384
});
const L=PRESENTATION_LIMITS;

// Colours that keep the page readable when a stored value is not a valid #RRGGBB (and the palette of the generic model).
export const SAFE_COLORS=Object.freeze({primary:'#0B5D3B',onPrimary:'#FFFFFF',accent:'#BFE3C9',accentOn:'#0B3D26',ink:'#1A1A1A',bg:'#F7FAF5',link:'#0B5D3B',focus:'#1B3FA6'});

// ---------------------------------------------------------------- predicates shared with the page renderer
export const isHex=v=>typeof v==='string'&&/^#[0-9A-F]{6}$/.test(v);
const OPAQUE=/^[^\s\u0000-\u001F\u007F-\u009F<>"'`\\]+$/;
export const isWhatsappUrl=v=>typeof v==='string'&&/^https:\/\/wa\.me\/\d{8,15}(?:\?text=[A-Za-z0-9%._~-]{0,500})?$/.test(v);
export const isInstagramUrl=v=>typeof v==='string'&&/^https:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9._]{1,30}\/?$/.test(v);
export const isHandle=v=>typeof v==='string'&&/^@[A-Za-z0-9._]{1,30}$/.test(v);
export function isHttpsUrl(v){
  if(typeof v!=='string'||v.length>L.url||!OPAQUE.test(v))return false;
  try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password&&u.hostname.includes('.');}catch{return false;}
}
export const isLogoPath=v=>typeof v==='string'&&v.length<=200&&/^\/brand\/[a-z0-9-]+\/[a-z0-9._-]+\.(?:png|webp|svg)$/.test(v)&&!v.includes('..')&&!/\/\./.test(v);

// Plain text: Unicode NFC, line breaks and tabs become a space, control, zero-width and bidi-override characters disappear, spaces collapse.
export const cleanText=v=>typeof v==='string'?v.normalize('NFC').replace(/[\r\n\t\u2028\u2029]+/g,' ').replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g,'').replace(/ {2,}/g,' ').trim():v;

// ---------------------------------------------------------------- contrast (WCAG 2.x)
const channel=n=>{const x=n/255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;};
const luminance=hex=>{const n=parseInt(hex.slice(1),16);return 0.2126*channel(n>>16)+0.7152*channel((n>>8)&255)+0.0722*channel(n&255);};
export const contrastRatio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
const comma=n=>n.toFixed(2).replace('.',',');
const minimum=n=>n===3?'3':'4,5';
// Every pair the page really draws: [foreground, background, minimum, what it is].
const PAIRS=[
  ['ink','bg',4.5,'o texto principal (ink) sobre o fundo (bg)'],
  ['link','bg',4.5,'os links (link) sobre o fundo (bg)'],
  ['onPrimary','primary',4.5,'o texto do botão e da seção de segurança (onPrimary) sobre a cor principal (primary)'],
  ['primary','bg',3,'o botão (primary) contra o fundo (bg)'],
  ['accent','primary',4.5,'o destaque (accent) sobre a cor principal (primary), usado no título da seção de segurança'],
  ['accentOn','accent',4.5,'o texto da oferta (accentOn) sobre o destaque (accent)'],
  ['focus','bg',3,'o anel de foco (focus) sobre o fundo (bg)']
];
export function contrastFailures(colors){
  return PAIRS.flatMap(([fg,bg,min,what])=>{const value=contrastRatio(colors[fg],colors[bg]);return value>=min?[]:[`${what} tem ${comma(value)}:1 de contraste (mínimo ${minimum(min)}:1)`];});
}

// ---------------------------------------------------------------- schema
// Custom messages: "§text" is shown as is; "¤text" is shown after the field name.
const text=(max,{optional=false}={})=>{
  const base=z.preprocess(cleanText,z.string().min(1,'¤preencha este campo').max(max,`¤texto longo demais (máximo ${max} caracteres)`).refine(v=>!/[<>]/.test(v),'¤não pode conter marcação HTML (os sinais < e >)'));
  return optional?base.optional():base;
};
const color=z.preprocess(v=>typeof v==='string'?v.trim().toUpperCase():v,z.string().regex(/^#[0-9A-F]{6}$/,'¤use uma cor no formato #RRGGBB'));
const size=z.number('¤use um número inteiro').int('¤use um número inteiro').min(L.logoMin,`¤use um número inteiro de ${L.logoMin} a ${L.logoMax}`).max(L.logoMax,`¤use um número inteiro de ${L.logoMin} a ${L.logoMax}`);
const logoPath=z.string('¤caminho inválido').refine(isLogoPath,'¤caminho inválido: use /brand/<pasta>/<arquivo>.png (minúsculas, sem ..)');
const pair=z.object({title:text(L.itemTitle),text:text(L.itemText)}).strict();
const schema=z.object({
  v:z.literal(1,'§Apresentação pública: use v:1 (versão 1 do formato).'),
  robots:z.enum(['noindex','index'],'¤use noindex ou index').default('noindex'),
  brand:z.object({
    name:text(L.name),tagline:text(L.tagline,{optional:true}),
    logo:z.object({src:logoPath,alt:text(L.alt),width:size,height:size,variants:z.array(z.object({src:logoPath,width:size}).strict()).max(L.variants,`¤informe no máximo ${L.variants} variantes`).optional()}).strict().optional(),
    colors:z.object({primary:color,onPrimary:color,accent:color,accentOn:color,ink:color,bg:color,link:color,focus:color}).strict()
  }).strict(),
  hero:z.object({headline:text(L.headline),subtitle:text(L.subtitle),cta:z.object({label:text(L.label),url:z.string('¤use um link https').refine(isHttpsUrl,'¤use um link https válido (sem espaços, sem usuário e senha)')}).strict()}).strict(),
  steps:z.array(pair).length(L.steps,'§Apresentação pública: Como funciona: informe exatamente 3 passos.'),
  benefits:z.array(pair).min(1,'§Apresentação pública: Benefícios: informe de 1 a 8 itens.').max(L.benefits,'§Apresentação pública: Benefícios: informe de 1 a 8 itens.'),
  safety:z.object({title:text(L.longTitle),text:text(L.longText)}).strict(),
  offer:z.object({title:text(L.longTitle),text:text(L.longText)}).strict(),
  contact:z.object({
    whatsappLabel:text(L.whatsappLabel),
    whatsappUrl:z.string('¤use um link https://wa.me/<número>').refine(isWhatsappUrl,'¤use um link https://wa.me/<número com DDI e DDD>'),
    instagram:z.string('¤use o formato @usuario').refine(isHandle,'¤use o formato @usuario (letras, números, ponto e sublinhado)'),
    instagramUrl:z.string('¤use um link do Instagram').refine(isInstagramUrl,'¤use um link https://www.instagram.com/<usuário>/')
  }).strict(),
  client:z.object({
    instagram:z.string('¤use o formato @usuario').refine(isHandle,'¤use o formato @usuario (letras, números, ponto e sublinhado)'),
    instagramUrl:z.string('¤use um link do Instagram').refine(isInstagramUrl,'¤use um link https://www.instagram.com/<usuário>/')
  }).strict().optional(),
  footer:z.object({text:text(L.footer)}).strict()
}).strict();

const LABELS={
  '':'Apresentação',v:'Versão',robots:'Indexação (robots)',brand:'Marca','brand.name':'Nome da marca','brand.tagline':'Frase da marca','brand.logo':'Logotipo','brand.logo.src':'Caminho do logotipo','brand.logo.alt':'Descrição do logotipo (alt)',
  'brand.logo.width':'Largura do logotipo (width)','brand.logo.height':'Altura do logotipo (height)','brand.logo.variants':'Variantes do logotipo','brand.logo.variants.src':'Caminho da variante do logotipo','brand.logo.variants.width':'Largura da variante do logotipo',
  'brand.colors':'Cores','hero':'Chamada principal','hero.headline':'Chamada principal (título)','hero.subtitle':'Chamada principal (subtítulo)','hero.cta':'Botão principal','hero.cta.label':'Texto do botão principal','hero.cta.url':'Link do botão principal',
  steps:'Como funciona','steps.title':'Título do passo','steps.text':'Texto do passo',benefits:'Benefícios','benefits.title':'Título do benefício','benefits.text':'Texto do benefício',
  safety:'Segurança e responsabilidade','safety.title':'Título da segurança','safety.text':'Texto da segurança',offer:'Oferta','offer.title':'Título da oferta','offer.text':'Texto da oferta',
  contact:'Contato','contact.whatsappLabel':'Rótulo do WhatsApp','contact.whatsappUrl':'Link do WhatsApp','contact.instagram':'Instagram da KodeX','contact.instagramUrl':'Link do Instagram da KodeX',
  client:'Cliente','client.instagram':'Instagram do cliente','client.instagramUrl':'Link do Instagram do cliente',footer:'Rodapé','footer.text':'Texto do rodapé'
};
function describe(issue){
  const parts=(issue.path||[]).map(String),key=parts.filter(p=>!/^\d+$/.test(p)).join('.');
  const where=parts.map((p,i)=>/^\d+$/.test(p)?` ${Number(p)+1}`:'').join('');
  const label=key.startsWith('brand.colors.')?`Cor "${key.slice(13)}"`:(LABELS[key]||'Campo "'+key.replace(/[^\w.]/g,'').slice(0,60)+'"')+where;
  const message=String(issue.message||'');
  if(message.startsWith('§'))return message.slice(1);
  if(message.startsWith('¤'))return PREFIX+`${label}: ${message.slice(1)}.`;
  switch(issue.code){
    case 'unrecognized_keys':return PREFIX+`${label}: campo não permitido (${(issue.keys||[]).map(k=>String(k).replace(/[^\w.-]/g,'').slice(0,30)).join(', ')}).`;
    case 'invalid_type':return PREFIX+(key.startsWith('brand.colors.')?`${label}: use uma cor no formato #RRGGBB.`:issue.input===undefined?`${label}: campo obrigatório.`:`${label}: valor em formato inválido.`);
    case 'too_small':case 'too_big':return PREFIX+`${label}: quantidade ou tamanho fora do permitido.`;
    default:return PREFIX+`${label}: valor não aceito.`;
  }
}

// ---------------------------------------------------------------- logo files
export const defaultRoots=()=>[path.resolve('dist'),path.join(REPO,'public'),path.join(REPO,'dist')];
function startsLike(file,extension){
  const fd=fs.openSync(file,'r');
  try{
    const head=Buffer.alloc(600),n=fs.readSync(fd,head,0,600,0),bytes=head.subarray(0,n);
    if(extension==='png')return bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
    if(extension==='webp')return bytes.length>=12&&bytes.subarray(0,4).toString('latin1')==='RIFF'&&bytes.subarray(8,12).toString('latin1')==='WEBP';
    return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(bytes.toString('utf8'));
  }finally{fs.closeSync(fd);}
}
function assertLogoFile(src,roots){
  const extension=src.slice(src.lastIndexOf('.')+1);
  for(const root of roots){
    try{
      const base=fs.realpathSync(root),file=fs.realpathSync(path.join(base,'.'+src));
      if(!file.startsWith(base+path.sep)||!fs.statSync(file).isFile())continue;
      if(fs.statSync(file).size>L.logoBytes)throw Error(`${PREFIX}Logotipo: o arquivo ${src} é maior que ${Math.round(L.logoBytes/1024)} KB.`);
      if(!startsLike(file,extension))throw Error(`${PREFIX}Logotipo: o arquivo ${src} não é uma imagem ${extension.toUpperCase()} válida.`);
      return;
    }catch(e){if(String(e.message).startsWith(PREFIX))throw e;}
  }
  throw Error(`${PREFIX}Logotipo: o arquivo ${src} não foi encontrado em public/ nem em dist/. Publique a imagem junto com o sistema antes de usá-la.`);
}

// Validates and normalises the whole configuration; throws an Error whose message is plain Portuguese and safe to show in the master panel.
export function parsePresentation(input,{roots=defaultRoots()}={}){
  const parsed=schema.safeParse(input);
  if(!parsed.success)throw Error(describe(parsed.error.issues[0]));
  const data=parsed.data,failures=contrastFailures(data.brand.colors);
  if(failures.length)throw Error(`${PREFIX}paleta recusada por falta de contraste: ${failures.slice(0,2).join('; ')}. Escolha cores mais distantes.`);
  if(data.brand.logo){assertLogoFile(data.brand.logo.src,roots);for(const variant of data.brand.logo.variants||[])assertLogoFile(variant.src,roots);}
  if(JSON.stringify(data).length>L.totalBytes)throw Error(`${PREFIX}conteúdo grande demais (máximo ${L.totalBytes} caracteres no total).`);
  return data;
}
