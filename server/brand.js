import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';

// settings.brand: the tenant's own brand (name, tagline, logo and colours) that themes the panel.
// It lives in the company's own settings (outside "business"), is edited only in the master panel
// (server/master-admin.js) and is validated here, strictly, before it is saved. Absent (or null)
// means "no brand": the panel falls back to the default KodeX theme.

const REPO=path.resolve(import.meta.dirname,'..');
const PREFIX='Marca da empresa: ';

export const BRAND_LIMITS=Object.freeze({
  name:60,tagline:120,alt:150,variants:4,logoMin:16,logoMax:2000,logoBytes:600*1024,totalBytes:8192
});
const L=BRAND_LIMITS;

// Colours that keep the panel readable when a stored value is not a valid #RRGGBB.
export const SAFE_COLORS=Object.freeze({primary:'#0B5D3B',onPrimary:'#FFFFFF',accent:'#BFE3C9',accentOn:'#0B3D26',ink:'#1A1A1A',bg:'#F7FAF5',link:'#0B5D3B',focus:'#1B3FA6'});

// ---------------------------------------------------------------- predicates
export const isHex=v=>typeof v==='string'&&/^#[0-9A-F]{6}$/.test(v);
export const isLogoPath=v=>typeof v==='string'&&v.length<=200&&/^\/brand\/[a-z0-9-]+\/[a-z0-9._-]+\.(?:png|webp|svg)$/.test(v)&&!v.includes('..')&&!/\/\./.test(v);

// Plain text: Unicode NFC, line breaks and tabs become a space, control, zero-width and bidi-override characters disappear, spaces collapse.
export const cleanText=v=>typeof v==='string'?v.normalize('NFC').replace(/[\r\n\t\u2028\u2029]+/g,' ').replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g,'').replace(/ {2,}/g,' ').trim():v;

// ---------------------------------------------------------------- contrast (WCAG 2.x)
const channel=n=>{const x=n/255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;};
const luminance=hex=>{const n=parseInt(hex.slice(1),16);return 0.2126*channel(n>>16)+0.7152*channel((n>>8)&255)+0.0722*channel(n&255);};
export const contrastRatio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
const comma=n=>n.toFixed(2).replace('.',',');
const minimum=n=>n===3?'3':'4,5';
// Every pair the themed panel really draws: [foreground, background, minimum, what it is].
const PAIRS=[
  ['ink','bg',4.5,'o texto principal (ink) sobre o fundo (bg)'],
  ['link','bg',4.5,'os links (link) sobre o fundo (bg)'],
  ['onPrimary','primary',4.5,'o texto sobre a cor principal (onPrimary sobre primary)'],
  ['primary','bg',3,'a cor principal (primary) contra o fundo (bg)'],
  ['accent','primary',4.5,'o destaque (accent) sobre a cor principal (primary)'],
  ['accentOn','accent',4.5,'o texto sobre o destaque (accentOn sobre accent)'],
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

const schema=z.object({
  name:text(L.name),tagline:text(L.tagline,{optional:true}),
  logo:z.object({src:logoPath,alt:text(L.alt),width:size,height:size,variants:z.array(z.object({src:logoPath,width:size}).strict()).max(L.variants,`¤informe no máximo ${L.variants} variantes`).optional()}).strict().optional(),
  colors:z.object({primary:color,onPrimary:color,accent:color,accentOn:color,ink:color,bg:color,link:color,focus:color}).strict()
}).strict();

const LABELS={
  '':'Marca',name:'Nome da marca',tagline:'Frase da marca',logo:'Logotipo','logo.src':'Caminho do logotipo','logo.alt':'Descrição do logotipo (alt)',
  'logo.width':'Largura do logotipo (width)','logo.height':'Altura do logotipo (height)','logo.variants':'Variantes do logotipo','logo.variants.src':'Caminho da variante do logotipo','logo.variants.width':'Largura da variante do logotipo',
  colors:'Cores'
};
function describe(issue){
  const parts=(issue.path||[]).map(String),key=parts.filter(p=>!/^\d+$/.test(p)).join('.');
  const where=parts.map(p=>/^\d+$/.test(p)?` ${Number(p)+1}`:'').join('');
  const label=key.startsWith('colors.')?`Cor "${key.slice(7)}"`:(LABELS[key]||'Campo "'+key.replace(/[^\w.]/g,'').slice(0,60)+'"')+where;
  const head=key?`${label}: `:'';
  const message=String(issue.message||'');
  if(message.startsWith('§'))return message.slice(1);
  if(message.startsWith('¤'))return PREFIX+`${head}${message.slice(1)}.`;
  switch(issue.code){
    case 'unrecognized_keys':return PREFIX+`${head}campo não permitido (${(issue.keys||[]).map(k=>String(k).replace(/[^\w.-]/g,'').slice(0,30)).join(', ')}).`;
    case 'invalid_type':return PREFIX+(key.startsWith('colors.')?`${head}use uma cor no formato #RRGGBB.`:issue.input===undefined?`${head}campo obrigatório.`:`${head}valor em formato inválido.`);
    case 'too_small':case 'too_big':return PREFIX+`${head}quantidade ou tamanho fora do permitido.`;
    default:return PREFIX+`${head}valor não aceito.`;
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

// Validates and normalises the brand; throws an Error whose message is plain Portuguese and safe to show in the master panel.
export function parseBrand(input,{roots=defaultRoots()}={}){
  const parsed=schema.safeParse(input);
  if(!parsed.success)throw Error(describe(parsed.error.issues[0]));
  const data=parsed.data,failures=contrastFailures(data.colors);
  if(failures.length)throw Error(`${PREFIX}paleta recusada por falta de contraste: ${failures.slice(0,2).join('; ')}. Escolha cores mais distantes.`);
  if(data.logo){assertLogoFile(data.logo.src,roots);for(const variant of data.logo.variants||[])assertLogoFile(variant.src,roots);}
  if(JSON.stringify(data).length>L.totalBytes)throw Error(`${PREFIX}conteúdo grande demais (máximo ${L.totalBytes} caracteres no total).`);
  return data;
}

// ---------------------------------------------------------------- settings migration
// The one place that still knows the old layout: settings.presentation.brand (the brand used to live
// inside the removed public-page configuration) is promoted to settings.brand, and the keys of the
// removed WhatsApp demo mode (demoWhatsApp/demoCustomerId) are dropped. Pure: never mutates the
// input and never writes; db.js applies it on every read, so the next save persists the clean shape.
export function migrateSettings(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return value;
  const next={...value},legacy=next.presentation;
  if(!next.brand&&legacy&&typeof legacy==='object'&&!Array.isArray(legacy)&&legacy.brand&&typeof legacy.brand==='object'&&!Array.isArray(legacy.brand)){
    try{next.brand=structuredClone(legacy.brand);}catch{next.brand=legacy.brand;}
  }
  delete next.presentation;delete next.demoWhatsApp;delete next.demoCustomerId;
  return next;
}
