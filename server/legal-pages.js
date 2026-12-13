import fs from 'node:fs';
import path from 'node:path';
import rateLimit from 'express-rate-limit';
import {createSecurityHeaders} from './security-headers.js';
import {privacyContact} from './privacy.js';

// Public legal pages (privacy policy, terms of use, cookies) behind the LGPD_PUBLIC_PAGES flag, OFF by default.
// The legal text is NOT in the code or in the image: it is read from approved markdown files in LEGAL_PAGES_DIR (privacidade.md, termos.md,
// cookies.md). A missing, empty, oversized or non-file path is a 404: nothing that is not an approved file is ever published. The markdown is reduced to
// headings, paragraphs, lists, bold/italic and http(s) links; everything else (raw HTML, scripts, images, other link types) never reaches the page.
// Placeholders [RAZAO_SOCIAL] [CNPJ] [ENCARREGADO] [CANAL_PRIVACIDADE] come from LEGAL_COMPANY_NAME, LEGAL_CNPJ, LEGAL_DPO_NAME, PRIVACY_CONTACT_EMAIL.

export const legalPagesEnabled=(env=process.env)=>['1','true'].includes(String(env?.LGPD_PUBLIC_PAGES??'').trim().toLowerCase());

const PAGES=[
  {href:'/privacidade',file:'privacidade.md',label:'Política de Privacidade'},
  {href:'/termos',file:'termos.md',label:'Termos de Uso'},
  {href:'/cookies',file:'cookies.md',label:'Política de Cookies'}
];
const MAX_BYTES=256*1024;
const PLACEHOLDERS={RAZAO_SOCIAL:'LEGAL_COMPANY_NAME',CNPJ:'LEGAL_CNPJ',ENCARREGADO:'LEGAL_DPO_NAME',CANAL_PRIVACIDADE:'PRIVACY_CONTACT_EMAIL'};
const clean=value=>String(value??'').trim();
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

export function legalValues(env=process.env){
  return {RAZAO_SOCIAL:clean(env?.LEGAL_COMPANY_NAME),CNPJ:clean(env?.LEGAL_CNPJ),ENCARREGADO:clean(env?.LEGAL_DPO_NAME),CANAL_PRIVACIDADE:privacyContact(env)};
}

// The approved text of a page, or null: no folder, no file, not a regular file inside the folder (a link pointing elsewhere), empty or too large.
function readPage(env,page){
  const base=clean(env?.LEGAL_PAGES_DIR);
  if(!base)return null;
  try{
    const dir=fs.realpathSync(path.resolve(base)),real=fs.realpathSync(path.join(dir,page.file));
    if(path.dirname(real)!==dir)return null;
    const stat=fs.statSync(real);
    if(!stat.isFile()||stat.size===0||stat.size>MAX_BYTES)return null;
    const text=fs.readFileSync(real,'utf8');
    return text.trim()?text:null;
  }catch{return null;}
}
// The links the footers of /cadastro and /apresentacao show: none with the flag off, otherwise only the pages that have an approved file.
export function legalFooterLinks(env=process.env){
  if(!legalPagesEnabled(env))return [];
  return PAGES.filter(page=>readPage(env,page)).map(({href,label})=>({href,label}));
}

// ---------------------------------------------------------------- markdown (a small, safe subset)
const SENT_OPEN='\uE000',SENT_CLOSE='\uE001';
const LINK=/(!?)\[([^\]\n]{1,300})\]\(((?:[^()\n]|\([^()\n]*\)){0,2000})\)/g;
const emphasis=text=>text
  .replace(/\*\*([^*\n]+?)\*\*/g,'<strong>$1</strong>')
  .replace(/(?<![*\w])\*([^*\s][^*]*?)\*(?![*\w])/g,'<em>$1</em>')
  .replace(/(?<![\w_])_([^_\s][^_]*?)_(?![\w_])/g,'<em>$1</em>');
// Only absolute http(s) addresses without quotes, brackets or spaces become links.
function safeUrl(value){
  const url=value.trim();
  if(!url||url.length>2000||/[\s"'<>`\\\uE000\uE001]/.test(url))return '';
  try{const parsed=new URL(url);return parsed.protocol==='http:'||parsed.protocol==='https:'?parsed.href:'';}catch{return '';}
}
function inline(raw){
  const text=raw.length>20000?raw.slice(0,20000):raw;
  let out='',last=0;
  for(const match of text.matchAll(LINK)){
    out+=emphasis(esc(text.slice(last,match.index)));
    const href=match[1]?'':safeUrl(match[3]);
    out+=href?`<a href="${esc(href)}" rel="noopener noreferrer nofollow">${emphasis(esc(match[2]))}</a>`:emphasis(esc(match[2]));
    last=match.index+match[0].length;
  }
  return out+emphasis(esc(text.slice(last)));
}
const plain=raw=>raw.replace(LINK,(whole,bang,label)=>label).replace(/\*+/g,'').trim();

export function renderMarkdown(source,values={}){
  let text=typeof source==='string'?source:'';
  text=text.replace(/^\uFEFF/,'').replace(/[\uE000\uE001]/g,'').replace(/<!--[\s\S]*?-->/g,'');
  text=text.replace(/\[(RAZAO_SOCIAL|CNPJ|ENCARREGADO|CANAL_PRIVACIDADE)\]/g,(whole,key)=>values[key]?SENT_OPEN+key+SENT_CLOSE:whole);
  const out=[];let paragraph=[],list=null,fence=false,title='';
  const flushParagraph=()=>{const joined=paragraph.join(' ').trim();if(joined)out.push(`<p>${inline(joined)}</p>`);paragraph=[];};
  const flushList=()=>{if(list){out.push(`<${list.type}>${list.items.map(item=>`<li>${inline(item.join(' '))}</li>`).join('')}</${list.type}>`);list=null;}};
  const addItem=(type,content)=>{flushParagraph();if(list&&list.type!==type)flushList();if(!list)list={type,items:[]};list.items.push([content.trim()]);};
  for(const line of text.split(/\r\n|\r|\n/)){
    if(/^\s{0,3}(?:```|~~~)/.test(line)){flushParagraph();flushList();fence=!fence;continue;}
    if(fence){if(line.trim()){flushList();out.push(`<p>${inline(line.trim())}</p>`);}continue;}
    if(!line.trim()){flushParagraph();flushList();continue;}
    let match;
    if((match=/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line))){flushParagraph();flushList();out.push(`<h${match[1].length}>${inline(match[2])}</h${match[1].length}>`);if(!title)title=plain(match[2]);continue;}
    if(/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)){flushParagraph();flushList();continue;}
    if((match=/^\s{0,3}[-*+]\s+(.*)$/.exec(line))){addItem('ul',match[1]);continue;}
    if((match=/^\s{0,3}\d{1,3}[.)]\s+(.*)$/.exec(line))){addItem('ol',match[1]);continue;}
    if(list&&/^\s{2,}\S/.test(line)){list.items.at(-1).push(line.trim());continue;}
    flushList();
    paragraph.push(line.replace(/^\s*>\s?/,'').trim());
  }
  flushParagraph();flushList();
  const fill=value=>value.replace(/\uE000(\w+)\uE001/g,(whole,key)=>esc(values[key]));
  return {title:fill(esc(title)),html:fill(out.join(''))};
}

// ---------------------------------------------------------------- the page
const STYLE=`:root{color-scheme:light dark;--bg:#FFFFFF;--text:#14181C;--muted:#47525D;--line:#C9D1D9;--link:#0B5CAD}
@media (prefers-color-scheme:dark){:root{--bg:#1E2226;--text:#F2F4F7;--muted:#B4BCC6;--line:#3A4148;--link:#8EC5FF}}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--text);line-height:1.65;font-size:1.0625rem}
.skip{position:absolute;left:-9999px;top:0}.skip:focus{left:12px;top:12px;z-index:10;background:var(--bg);color:var(--text);padding:10px 14px;border:2px solid var(--link);border-radius:8px}
header.top,main,footer{max-width:46rem;margin:0 auto;padding:16px 20px}header.top{border-bottom:1px solid var(--line)}
.brand{margin:0 0 8px;font-weight:700;color:var(--muted)}nav ul{display:flex;flex-wrap:wrap;gap:6px 18px;list-style:none;margin:0;padding:0}
a{color:var(--link);text-decoration:underline;text-underline-offset:2px}a:focus-visible{outline:3px solid var(--link);outline-offset:2px;border-radius:2px}
h1{font-size:1.75rem;line-height:1.25;margin:1.2rem 0 1rem}h2{font-size:1.3rem;margin:2rem 0 .6rem}h3{font-size:1.1rem;margin:1.5rem 0 .5rem}
p,li{margin:.6rem 0}ul,ol{padding-left:1.4rem}footer{border-top:1px solid var(--line);color:var(--muted);font-size:.95rem}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`;

function pageHtml({title,body,current,links,siteName}){
  const nav=links.map(link=>`<li><a href="${link.href}"${link.href===current.href?' aria-current="page"':''}>${esc(link.label)}</a></li>`).join('');
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${title||esc(current.label)}</title><style>${STYLE}</style></head><body><a class="skip" href="#conteudo">Ir para o conteúdo</a><header class="top"><p class="brand">${esc(siteName)}</p><nav aria-label="Documentos legais"><ul>${nav}</ul></nav></header><main id="conteudo"><article>${body}</article></main><footer><p>${esc(current.label)}</p></footer></body></html>`;
}

export function registerLegalPages(app,{env=process.env,logger=console}={}){
  const hrefs=PAGES.map(page=>page.href);
  if(!legalPagesEnabled(env)){
    // Off: these addresses do not exist (404), as if the feature were not there.
    app.get(hrefs,(req,res)=>res.status(404).type('text/plain').send('Página não encontrada.'));
    return;
  }
  const values=legalValues(env),missing=[...(clean(env?.LEGAL_PAGES_DIR)?[]:['LEGAL_PAGES_DIR']),...Object.entries(PLACEHOLDERS).filter(([key])=>!values[key]).map(([,name])=>name)];
  // Only the log says what is missing (never the page, never the values), once per start.
  if(missing.length)logger.warn(`LGPD_PUBLIC_PAGES ligada, mas faltam variáveis para as páginas legais: ${missing.join(', ')}.`);
  const limiter=rateLimit({validate:{creationStack:false},windowMs:60*1000,limit:120,standardHeaders:'draft-8',legacyHeaders:false,message:'Muitas tentativas. Aguarde um instante.'}),security=createSecurityHeaders();
  for(const page of PAGES)app.get(page.href,limiter,security,(req,res)=>{
    const source=readPage(env,page);
    if(!source)return res.status(404).type('text/plain').send('Página não encontrada.');
    const {title,html}=renderMarkdown(source,legalValues(env));
    res.set('Cache-Control','no-cache').type('html').send(pageHtml({title,body:html,current:page,links:PAGES.filter(item=>readPage(env,item)),siteName:clean(env?.LEGAL_COMPANY_NAME)||'MotoBot'}));
  });
}