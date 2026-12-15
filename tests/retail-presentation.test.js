import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createPlatform} from '../server/platform.js';
import {renderPresentation} from '../server/presentation.js';
import {SEGMENT_IDS,SEGMENT_PROFILES,businessSchema,resolveProfile,segmentOptions} from '../server/segments.js';
import {parsePresentation,PRESENTATION_LIMITS} from '../server/presentation-config.js';
import {PRESET_IDS,presetContent,presetList} from '../server/presentation-presets.js';
import {renderRetailPresentation} from '../server/retail-presentation.js';

// Fatia 0 do segmento "drogaria": página pública de apresentação configurável por empresa (settings.presentation), editada só no Painel mestre.
// A oficina não pode mudar um byte: os SHA-256 abaixo são os da oficina medidos no HEAD 3efd669 (os mesmos de tests/lgpd-approved.test.js).
// Tudo roda em diretórios temporários; nada toca dados reais, a VPS ou a rede.
const ROOT=path.resolve(import.meta.dirname,'..');
const PASSWORD='senha-bem-longa-123';
const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const sha=text=>createHash('sha256').update(text).digest('hex');
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
const esc=v=>String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const OFICINA_PAGE={
  full:'1b18e3fd6810d598c426418640b25be9854b832b771a2e6c01b34c8dda5d1be5',
  minimal:'59050968c26375713fbe0a4aea4c8967f5a8b125b670cd3d6e853efe25c4edb0'
};
const OFICINA_INPUT={settings:{name:'Oficina X',phone:'(61) 99999-0000',address:'Rua A, 1',profile:{assistantName:'Duda'}},services:[{name:'Troca de óleo',duration:60,price:8000},{name:'Avaliação',duration:30,price:0}]};
const DROGARIA_SETTINGS=(presentation,extra={})=>({name:'Drogaria Nacional',phone:'5511999990000',profile:{segment:'drogaria',assistantName:'Lara'},business:{segment:'drogaria'},presentation,...extra});
const style=html=>/<style>([\s\S]*?)<\/style>/.exec(html)[1];
const ALLOWED_TAGS=new Set(['html','head','meta','title','style','link','body','a','header','main','section','footer','h1','h2','h3','p','ul','ol','li','img','span','nav','div','strong']);
const tags=html=>[...new Set([...html.matchAll(/<([a-z][a-z0-9]*)/gi)].map(m=>m[1].toLowerCase()))];

// ---------------------------------------------------------------------------------------------------------------------
// Contraste calculado aqui, de forma independente do servidor (fórmula WCAG 2.x), sobre o CSS que a página realmente entrega.
// ---------------------------------------------------------------------------------------------------------------------
const channel=v=>{const x=v/255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;};
const luminance=hex=>{const n=parseInt(hex.slice(1),16);return 0.2126*channel(n>>16)+0.7152*channel((n>>8)&255)+0.0722*channel(n&255);};
const ratio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
const vars=css=>Object.fromEntries([...(/:root\{([^}]*)\}/.exec(css)?.[1]||'').matchAll(/(--[\w-]+):\s*([^;]+)/g)].map(m=>[m[1],m[2].trim()]));
const resolveColor=(value,v)=>{const m=/var\((--[\w-]+)\)/.exec(value);return m?v[m[1]]:value.match(/#[0-9a-f]{6}\b/i)?.[0];};
function rule(css,selector,property){
  const escaped=selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const block=new RegExp('(?:^|[}\\s;])'+escaped+'\\{([^}]*)\\}','m').exec(css)?.[1];
  assert.ok(block,'regra não encontrada: '+selector);
  const value=new RegExp('(?:^|;)\\s*'+property+':\\s*([^;]+)').exec(block)?.[1];
  assert.ok(value,`propriedade ${property} não encontrada em ${selector}`);
  return value.trim();
}

// ---------------------------------------------------------------------------------------------------------------------
// Mundo HTTP: plataforma real em diretório temporário, Painel mestre autenticado, estáticos servidos de public/.
// ---------------------------------------------------------------------------------------------------------------------
async function boot(t){
  const dir=tmp('motobot-retail-'),platform=createPlatform(dir,{noAutoStart:true,env:{},dist:path.join(ROOT,'public')}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const api=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
  const anonymous=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  const plan=platform.plans.create({name:'Plano drogaria',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  const company=(name,slug,segment)=>platform.provision({name,slug,joined_on:today(),plan_id:plan.id,trial_ends_on:null,...(segment?{segment}:{})});
  return {platform,base,api,anonymous,company,plan,masterId:platform.masterStore.one('SELECT id FROM users').id};
}
const body=async(response,status=200)=>{const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;};
const errorOf=async(response,status=400)=>{const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data.error;};
async function tenantSession(world,company,email,role){
  await body(await world.api(`/workshops/${company.id}/users`,'POST',{name:'Pessoa '+role,email,password:PASSWORD,role}));
  const login=await fetch(`${world.base}/w/${company.slug}/api/login`,{method:'POST',headers:{'Content-Type':'application/json',Origin:world.base},body:JSON.stringify({email,password:PASSWORD})});
  assert.equal(login.status,200);
  return login.headers.get('set-cookie').split(';')[0];
}
const page=(world,company,suffix='/apresentacao')=>fetch(`${world.base}/w/${company.slug}${suffix}`);

// ---------------------------------------------------------------------------------------------------------------------
// 1. Segmento
// ---------------------------------------------------------------------------------------------------------------------
test('segmento: "drogaria" entra no catálogo e a oficina continua idêntica byte a byte (perfil, padrão, recusas e queda segura)',()=>{
  assert.deepEqual(SEGMENT_IDS,['oficina','drogaria']);
  assert.deepEqual(segmentOptions().map(o=>o.id),['oficina','drogaria']);
  assert.equal(segmentOptions().find(o=>o.id==='drogaria').label,'Drogaria');
  // Medidos no HEAD 3efd669 antes da mudança.
  assert.equal(sha(JSON.stringify(SEGMENT_PROFILES.oficina)),'47ffea15951b3e37a6fa12eec9728629af7d7d5b876e6409ea21d0a8031f5ac1');
  assert.equal(sha(JSON.stringify(resolveProfile({}))),'7bc30afc2d247c457d185811bb942c1611880457bc639e9d049ce056782f9d40');
  assert.equal(resolveProfile({segment:'oficina'}).segment,'oficina');
  assert.equal(resolveProfile({segment:'inexistente'}).segment,'oficina','chave desconhecida cai em oficina');
  assert.equal(resolveProfile(null).segment,'oficina');
  for(const refused of ['salao','padaria','Drogaria','DROGARIA',' drogaria',''])assert.throws(()=>businessSchema.parse({segment:refused}),refused);
  assert.equal(businessSchema.parse({segment:'drogaria'}).segment,'drogaria');
});

test('segmento: a drogaria tem vocabulário, módulos e campos próprios; a oficina mantém seus padrões',()=>{
  const drogaria=resolveProfile({segment:'drogaria'}),oficina=resolveProfile({segment:'oficina'});
  assert.equal(drogaria.segment,'drogaria');assert.equal(drogaria.label,'Drogaria');assert.equal(oficina.label,'Oficina de veículos');
  assert.equal(drogaria.assistantName,'Lara');
  assert.equal(drogaria.vocab.customers,'Clientes');assert.equal(drogaria.vocab.orders,'Produtos');assert.equal(drogaria.vocab.stock,'Estoque de produtos');
  assert.equal(drogaria.navigation.assets,false);assert.equal(drogaria.navigation.maintenance,false);assert.equal(drogaria.navigation.quotes,false);
  assert.equal(drogaria.navigation.campaigns,false,'campanhas é placeholder: fora do menu da drogaria');assert.equal(drogaria.navigation.insights,false,'oportunidades é placeholder: fora do menu da drogaria');
  assert.equal(oficina.navigation.campaigns,true);assert.equal(oficina.navigation.insights,true);
  assert.deepEqual(drogaria.customerFields.map(field=>field.key),['name','phone']);
  assert.deepEqual(oficina.vocab,SEGMENT_PROFILES.oficina.vocab);assert.deepEqual(oficina.navigation,SEGMENT_PROFILES.oficina.navigation);assert.deepEqual(oficina.customerFields,SEGMENT_PROFILES.oficina.customerFields);
});

test('"Nova empresa" aceita o segmento drogaria e grava nos dois lugares; segmento desconhecido continua recusado',async t=>{
  const world=await boot(t);
  const created=await body(await world.api('/workshops','POST',{name:'Drogaria Nacional',slug:'drogaria-nacional',joined_on:today(),plan_id:world.plan.id,segment:'drogaria'}));
  assert.equal(created.segment,'drogaria');
  assert.equal(world.platform.masterStore.one('SELECT segment FROM workshops WHERE id=?',created.id).segment,'drogaria');
  assert.equal(world.platform.getRuntime(created.id).store.settings().business.segment,'drogaria');
  assert.equal(world.platform.getRuntime(created.id).store.publicSettings().profile.segment,'drogaria');
  assert.equal((await world.api('/workshops','POST',{name:'Salão Bela',slug:'salao-bela',joined_on:today(),plan_id:world.plan.id,segment:'salao'})).status,400);
  const oficina=world.company('Oficina Padrão','oficina-padrao');
  assert.equal(oficina.segment,'oficina');assert.equal(world.platform.getRuntime(oficina.id).store.settings().business.segment,'oficina');
  assert.ok(!('presentation' in world.platform.getRuntime(oficina.id).store.settings()),'a oficina não ganha a chave presentation');
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. Esquema estrito de settings.presentation (v:1)
// ---------------------------------------------------------------------------------------------------------------------
const good=()=>presetContent('drogaria-nacional');
const mutate=fn=>{const value=good();fn(value);return value;};
const humanTexts=c=>[c.brand.name,c.brand.tagline,c.hero.headline,c.hero.subtitle,c.hero.cta.label,...c.steps.flatMap(s=>[s.title,s.text]),...c.benefits.flatMap(b=>[b.title,b.text]),c.safety.title,c.safety.text,c.offer.title,c.offer.text,c.contact.whatsappLabel,c.contact.instagram,c.client?.instagram,c.footer.text].filter(Boolean).join(' | ');

test('esquema: os dois modelos são válidos, v:1 e o resultado normalizado é igual ao modelo',()=>{
  for(const id of PRESET_IDS){const content=presetContent(id,{name:'Drogaria Exemplo'});assert.equal(content.v,1);assert.deepEqual(parsePresentation(content),content,id);}
});

test('esquema: estrito em todos os níveis (chave desconhecida, versão errada, tipos e quantidades)',()=>{
  const refused=[
    ['chave na raiz',v=>{v.extra=1;}],['chave em brand',v=>{v.brand.extra=1;}],['chave em colors',v=>{v.brand.colors.muted='#444444';}],['chave em logo',v=>{v.brand.logo.extra=1;}],
    ['chave em hero',v=>{v.hero.extra=1;}],['chave em cta',v=>{v.hero.cta.extra=1;}],['chave em step',v=>{v.steps[0].extra=1;}],['chave em contact',v=>{v.contact.extra=1;}],
    ['versão 2',v=>{v.v=2;}],['sem versão',v=>{delete v.v;}],['versão como texto',v=>{v.v='1';}],
    ['2 passos',v=>{v.steps.pop();}],['4 passos',v=>{v.steps.push({title:'x',text:'y'});}],['9 benefícios',v=>{v.benefits=Array.from({length:9},(_,i)=>({title:'B'+i,text:'t'}));}],
    ['sem hero',v=>{delete v.hero;}],['sem segurança',v=>{delete v.safety;}],['sem oferta',v=>{delete v.offer;}],['sem rodapé',v=>{delete v.footer;}],
    ['hero como texto',v=>{v.hero='oi';}],['passos como objeto',v=>{v.steps={};}],['nome vazio',v=>{v.brand.name='   ';}],['robots inválido',v=>{v.robots='talvez';}],
    ['título de passo vazio',v=>{v.steps[1].title='';}],['número no lugar de texto',v=>{v.hero.headline=7;}]
  ];
  for(const [name,fn] of refused)assert.throws(()=>parsePresentation(mutate(fn)),name);
  for(const input of [null,undefined,[],'texto',42,{}])assert.throws(()=>parsePresentation(input),JSON.stringify(input));
  assert.throws(()=>parsePresentation(mutate(v=>{v.benefits=[];})),/benef/i,'o modelo exige ao menos um benefício');
  assert.equal(parsePresentation(mutate(v=>{v.benefits=Array.from({length:8},(_,i)=>({title:'B'+i,text:'t'}));})).benefits.length,8);
});

test('esquema: limites de tamanho, controles removidos e nenhuma marcação HTML',()=>{
  const L=PRESENTATION_LIMITS;
  assert.ok(L.headline>=100&&L.subtitle>=200&&L.name>=20);
  assert.throws(()=>parsePresentation(mutate(v=>{v.hero.headline='a'.repeat(L.headline+1);})),/longo|máximo|até/i);
  assert.equal(parsePresentation(mutate(v=>{v.hero.headline='a'.repeat(L.headline);})).hero.headline.length,L.headline);
  assert.throws(()=>parsePresentation(mutate(v=>{v.safety.text='a'.repeat(L.longText+1);})));
  assert.throws(()=>parsePresentation(mutate(v=>{v.brand.name='a'.repeat(L.name+1);})));
  // Controles, quebras de linha, zero-width e inversão de texto (bidi) saem do texto salvo.
  const cleaned=parsePresentation(mutate(v=>{v.hero.headline='  Quantos\u0000 pedidos\r\n\u200B você\u202E perde?\u0007  ';}));
  assert.equal(cleaned.hero.headline,'Quantos pedidos você perde?');
  assert.throws(()=>parsePresentation(mutate(v=>{v.hero.headline='\u0000\u0007 \u200B';})),'só controles equivale a vazio');
  for(const payload of ['<script>alert(1)</script>','Olá <b>mundo</b>','a > b','<img src=x onerror=alert(1)>','x < y'])
    assert.throws(()=>parsePresentation(mutate(v=>{v.benefits[0].text=payload;})),/HTML|marca|<|>/,payload);
  // Aspas, & e acentos são texto comum e são aceitos (a página escapa).
  const accepted='Preço & estoque: "na hora" — l\'essentiel ✓';
  assert.equal(parsePresentation(mutate(v=>{v.benefits[0].text=accepted;})).benefits[0].text,accepted);
  assert.throws(()=>parsePresentation(mutate(v=>{v.footer.text='x'.repeat(5000);})));
  const huge=mutate(v=>{v.benefits=Array.from({length:8},(_,i)=>({title:'T'.repeat(L.itemTitle),text:'x'.repeat(L.itemText)}));v.safety.text='y'.repeat(L.longText);v.offer.text='z'.repeat(L.longText);});
  assert.ok(JSON.stringify(parsePresentation(huge)).length<=L.totalBytes,'o conjunto cabe no limite total');
});

test('esquema: URLs só https, hosts permitidos e nada de javascript:, data:, http:, credenciais ou espaços',()=>{
  const bad=['javascript:alert(1)','JaVaScRiPt:alert(1)','data:text/html,<b>','http://wa.me/5561982775972','//wa.me/5561982775972','https://wa.me.evil.com/5561982775972','https://evil.com/wa.me/5561982775972','https://user:senha@wa.me/5561982775972','https://wa.me/abc','https://wa.me/5561982775972 x','https://wa.me/5561982775972\n','ftp://wa.me/1','https://wa.me/'];
  for(const url of bad)assert.throws(()=>parsePresentation(mutate(v=>{v.contact.whatsappUrl=url;})),/whatsapp|wa\.me|https|endere/i,'whatsappUrl '+JSON.stringify(url));
  for(const url of ['https://wa.me/5561982775972','https://wa.me/5561982775972?text=Ol%C3%A1%21'])assert.equal(parsePresentation(mutate(v=>{v.contact.whatsappUrl=url;})).contact.whatsappUrl,url);
  const badInstagram=['https://instagram.com.evil.com/x/','https://evil.com/instagram.com/x/','http://www.instagram.com/x/','javascript:alert(1)','https://www.instagram.com/','https://www.instagram.com/a b/','https://www.instagram.com/x/?next=//evil'];
  for(const url of badInstagram){
    assert.throws(()=>parsePresentation(mutate(v=>{v.contact.instagramUrl=url;})),/instagram|https/i,'instagramUrl '+url);
    assert.throws(()=>parsePresentation(mutate(v=>{v.client.instagramUrl=url;})),/instagram|https/i,'client '+url);
  }
  for(const url of ['https://instagram.com/kodexsoftwarehouse','https://www.instagram.com/kodexsoftwarehouse/'])assert.ok(parsePresentation(mutate(v=>{v.contact.instagramUrl=url;})));
  for(const handle of ['kodex','@','@a b','@<x>','@'+'a'.repeat(31),'@kodex/','@ko dex'])assert.throws(()=>parsePresentation(mutate(v=>{v.contact.instagram=handle;})),/instagram|@/i,'handle '+handle);
  for(const url of ['http://exemplo.com.br/x','javascript:void(0)','data:text/html;base64,AAAA','https://','https://u:p@exemplo.com/','exemplo.com','//exemplo.com','https://exemplo.com/a b','https://exemplo.com/'+'a'.repeat(600)])
    assert.throws(()=>parsePresentation(mutate(v=>{v.hero.cta.url=url;})),/https|endere|link|url/i,'cta '+JSON.stringify(url).slice(0,60));
  assert.equal(parsePresentation(mutate(v=>{v.hero.cta.url='https://exemplo.com.br/contato?a=1&b=2';})).hero.cta.url,'https://exemplo.com.br/contato?a=1&b=2');
});

test('esquema: cores só #RRGGBB (nada de CSS embutido) e normalizadas em maiúsculas',()=>{
  for(const color of ['red','#FFF','#12345','#1234567','FCC705','rgb(0,0,0)','url(x)','#FCC705;}</style><script>','#GGGGGG','var(--x)','',null,12])
    assert.throws(()=>parsePresentation(mutate(v=>{v.brand.colors.primary=color;})),/cor|#RRGGBB|hex/i,'cor '+JSON.stringify(color));
  assert.equal(parsePresentation(mutate(v=>{v.brand.colors.accent='#fcc705';})).brand.colors.accent,'#FCC705');
  assert.throws(()=>parsePresentation(mutate(v=>{delete v.brand.colors.focus;})));
});

test('esquema: logotipo só /brand/<pasta>/<arquivo>.(png|webp|svg), arquivo existente, sem caminho relativo',()=>{
  const bad=['/brand/../server/db.js','/brand/x/../../server/db.js','/brand/drogaria-nacional/../../package.json','/brand/drogaria-nacional/logo-drogaria-nacional-256.png/..','http://exemplo.com/brand/a/b.png','https://exemplo.com/brand/a/b.png','//exemplo.com/brand/a/b.png','/brand/drogaria-nacional/LOGO.PNG','/brand/Drogaria/logo.png','/brand/drogaria-nacional/logo.gif','/brand/drogaria-nacional/logo.js','/brand/logo.png','/logo-kodex.png','brand/drogaria-nacional/logo-drogaria-nacional-256.png','/brand/drogaria-nacional/..png','/brand/drogaria-nacional/%2e%2e/x.png','/brand/drogaria-nacional/a\\b.png','data:image/png;base64,AAAA','javascript:alert(1)','/brand/drogaria-nacional/logo-drogaria-nacional-256.png?x=1','/brand/drogaria-nacional/nao-existe.png',''];
  for(const src of bad)assert.throws(()=>parsePresentation(mutate(v=>{v.brand.logo.src=src;})),/logo|arquivo|caminho/i,'src '+src);
  const variantCases=[[{src:'/brand/../x.png',width:128}],[{src:'/brand/drogaria-nacional/nao-existe.png',width:128}],[{src:'/brand/drogaria-nacional/logo-drogaria-nacional-128.png',width:0}],Array.from({length:5},()=>({src:'/brand/drogaria-nacional/logo-drogaria-nacional-128.png',width:128}))];
  for(const variants of variantCases)assert.throws(()=>parsePresentation(mutate(v=>{v.brand.logo.variants=variants;})),/logo|variante|arquivo|caminho|largura|m[áa]ximo/i,JSON.stringify(variants).slice(0,70));
  for(const [width,height] of [[0,256],[256,0],[-1,5],[256.5,256],[5000,5000],['256',256]])assert.throws(()=>parsePresentation(mutate(v=>{v.brand.logo.width=width;v.brand.logo.height=height;})),/logo|largura|altura|tamanho/i,`${width}x${height}`);
  assert.throws(()=>parsePresentation(mutate(v=>{v.brand.logo.alt='';})),/alt|descri/i);
  // Um logotipo de outro diretório de estáticos (roots) é aceito quando o arquivo existe lá, e só se for mesmo uma imagem do tipo declarado.
  const roots=tmp('motobot-logo-root-');fs.mkdirSync(path.join(roots,'brand','outra'),{recursive:true});
  fs.copyFileSync(path.join(ROOT,'public','brand','drogaria-nacional','logo-drogaria-nacional-128.png'),path.join(roots,'brand','outra','marca.png'));
  try{
    const input=mutate(v=>{v.brand.logo={src:'/brand/outra/marca.png',alt:'Marca',width:128,height:128};});
    assert.throws(()=>parsePresentation(input),/logo|arquivo/i,'fora das raízes padrão o arquivo não existe');
    assert.equal(parsePresentation(input,{roots:[roots]}).brand.logo.src,'/brand/outra/marca.png');
    fs.writeFileSync(path.join(roots,'brand','outra','falso.png'),'<?php echo 1;');
    assert.throws(()=>parsePresentation(mutate(v=>{v.brand.logo={src:'/brand/outra/falso.png',alt:'Marca',width:128,height:128};}),{roots:[roots]}),/PNG|imagem|logo/i);
  }finally{fs.rmSync(roots,{recursive:true,force:true});}
  // O logotipo é opcional (modelo genérico, sem marca do cliente).
  assert.equal(parsePresentation(mutate(v=>{delete v.brand.logo;})).brand.logo,undefined);
});

test('esquema: paleta ilegível é recusada ao salvar, com mensagem clara em português',()=>{
  const palette=changes=>mutate(v=>{Object.assign(v.brand.colors,changes);});
  const cases=[
    [{ink:'#F7FAF5'},/texto|ink/i,'texto principal igual ao fundo'],[{ink:'#9A9A9A'},/texto|ink/i,'texto cinza claro'],
    [{onPrimary:'#094606'},/botão|onPrimary|primary/i,'texto do botão igual ao botão'],
    [{accentOn:'#FCC705'},/accentOn|accent/i,'texto sobre o amarelo igual ao amarelo'],[{accentOn:'#FFFFFF'},/accentOn|accent/i,'branco sobre amarelo (1,58:1)'],
    [{link:'#FCC705'},/link/i,'link amarelo sobre fundo claro'],[{link:'#F7FAF5'},/link/i,'link invisível'],
    [{focus:'#FCC705'},/foco|focus/i,'anel de foco amarelo sobre fundo claro (1,5:1)'],[{focus:'#F7FAF5'},/foco|focus/i,'anel de foco invisível'],
    [{primary:'#F7FAF5'},/primary|botão/i,'botão da cor do fundo'],[{primary:'#E6F0E1',onPrimary:'#1A1A1A'},/primary|botão|fundo/i,'botão quase igual ao fundo (<3:1)'],
    [{accent:'#094606'},/accent|amarelo|destaque/i,'destaque igual ao verde da seção de segurança'],[{bg:'#094606'},/ink|texto|fundo/i,'fundo escuro com texto escuro']
  ];
  for(const [changes,pattern,label] of cases){
    let message='';try{parsePresentation(palette(changes));}catch(e){message=e.message;}
    assert.ok(message,'deveria recusar: '+label);
    assert.match(message,pattern,label+' → '+message);
    assert.match(message,/contraste/i,label+' → '+message);
    assert.match(message,/\d,\d{1,2}:1/,'a mensagem traz a razão medida em português (vírgula decimal): '+message);
    assert.match(message,/m[ií]nimo (4,5|3):1/i,label+' → '+message);
  }
  // Amarelo sobre o verde escuro é o par da própria marca (7,04:1) e passa.
  assert.ok(parsePresentation(palette({onPrimary:'#FCC705'})));
  assert.ok(parsePresentation(good()));assert.ok(parsePresentation(presetContent('drogaria',{name:'X'})));
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. Modelos (presets)
// ---------------------------------------------------------------------------------------------------------------------
test('modelos: lista com os dois ids e conteúdo exato pedido pelo dono para drogaria-nacional',()=>{
  assert.deepEqual([...PRESET_IDS],['drogaria-nacional','drogaria']);
  assert.deepEqual(presetList().map(p=>p.id),['drogaria-nacional','drogaria']);
  for(const p of presetList()){assert.ok(p.label&&p.description,p.id);assert.deepEqual(Object.keys(p).sort(),['description','id','label'],'a lista não vaza o conteúdo');}
  const c=good();
  assert.equal(c.brand.name,'Drogaria Nacional');
  assert.equal(c.hero.headline,'Encontre seus produtos e faça seu pedido pelo WhatsApp');
  assert.match(c.hero.subtitle,/Consulte o catálogo da Drogaria Nacional/);
  assert.match(c.hero.subtitle,/preço, disponibilidade/);assert.match(c.hero.subtitle,/forma de receber/);
  assert.equal(c.hero.cta.label,'Peça pelo WhatsApp');assert.equal(c.hero.cta.url,'https://wa.me/5561982775972');
  assert.equal(c.contact.whatsappLabel,'WhatsApp (61) 9-8277-5972');assert.equal(c.contact.whatsappUrl,'https://wa.me/5561982775972');
  assert.equal(c.contact.instagram,'@kodexsoftwarehouse');assert.equal(c.contact.instagramUrl,'https://www.instagram.com/kodexsoftwarehouse/');
  assert.equal(c.client.instagram,'@drogarianacionaldf');assert.equal(c.client.instagramUrl,'https://www.instagram.com/drogarianacionaldf/');
  assert.deepEqual(c.steps.map(s=>s.title),['Peça pelo WhatsApp','A Lara confirma produto, preço e estoque','Escolha entrega ou retirada']);
  assert.match(c.steps[2].text,/código para acompanhar/);
  assert.equal(c.benefits.length,5);
  const benefits=c.benefits.map(b=>b.title+' '+b.text).join(' ').toLowerCase();
  for(const topic of ['imediato','preço e disponibilidade','código de acompanhamento','entrega ou retirada','equipe da loja'])assert.ok(benefits.includes(topic),'benefício: '+topic);
  assert.doesNotMatch(benefits,/painel|estoque mínimo|histórico|fila da loja|implanta/,'benefícios são para o cliente final, não para o dono');
  assert.equal(c.safety.title,'Atendimento da equipe');
  assert.match(c.safety.text,/uma pessoa da Drogaria Nacional pode continuar a conversa/);
  assert.equal(c.offer.title,'Faça seu pedido');assert.match(c.offer.text,/peça pelo WhatsApp da Drogaria Nacional/);
  assert.equal(c.robots,'noindex','noindex até o dono da drogaria autorizar o uso público da marca');
  assert.deepEqual(c.brand.colors,{primary:'#094606',onPrimary:'#FFFFFF',accent:'#FCC705',accentOn:'#1A1A1A',ink:'#1A1A1A',bg:'#F7FAF5',link:'#094606',focus:'#092B7A'});
  assert.match(c.footer.text,/Atendimento digital da Drogaria Nacional/);
});

test('modelos: nada além do que existe — sem integração, pagamento, números ou promessas inventadas; o que depende da Fatia 1 é "objetivo da implantação"',()=>{
  for(const id of PRESET_IDS){
    const texts=humanTexts(presetContent(id,{name:'Drogaria Exemplo'}));
    assert.doesNotMatch(texts,/pagamento online|integra[çc]|\bpix\b|cart[ãa]o de cr[ée]dito|boleto|avalia[çc]|depoiment|\d+\s?%|estrelas|clientes atendidos|\d+ (?:mil|clientes|pedidos|drogarias)/i,id);
    assert.doesNotMatch(texts,/<|>|javascript:/i);
  }
  const digits=[...humanTexts(good()).matchAll(/\d+/g)].map(m=>m[0]);
  assert.deepEqual([...new Set(digits)].sort(),['61','8277','9','5972'].sort(),'não promete métricas, desconto ou pagamento que não existem');
  const nacional=good();
  assert.match(nacional.steps[1].text+' '+nacional.hero.subtitle,/catálogo|estoque/i);
  assert.match(nacional.benefits.find(b=>/código de acompanhamento/i.test(b.title)).text,/código|avisos/i);
});

test('modelos: o genérico não leva marca nem Instagram do cliente e usa o nome da empresa; os conteúdos são cópias independentes',()=>{
  const generic=presetContent('drogaria',{name:'Drogaria Pinheiros'});
  assert.equal(generic.brand.name,'Drogaria Pinheiros');assert.equal(generic.brand.logo,undefined);assert.equal(generic.client,undefined);
  assert.doesNotMatch(JSON.stringify(generic),/Nacional|drogarianacionaldf|FCC705|094606/i);
  assert.equal(generic.contact.whatsappUrl,'https://wa.me/5561982775972','o contato é da KodeX');
  assert.equal(presetContent('drogaria').brand.name.length>=2,true,'sem nome, usa um nome neutro válido');
  assert.throws(()=>presetContent('padaria'),/modelo|preset/i);assert.throws(()=>presetContent('../x'));assert.throws(()=>presetContent(undefined));
  const a=presetContent('drogaria-nacional');a.hero.headline='mudou';a.steps.pop();
  assert.equal(presetContent('drogaria-nacional').hero.headline,'Encontre seus produtos e faça seu pedido pelo WhatsApp');assert.equal(presetContent('drogaria-nacional').steps.length,3);
  assert.throws(()=>parsePresentation(presetContent('drogaria',{name:'<script>x</script>'})),/HTML|<|>/,'um nome de empresa com marcação não vira página');
});

test('logotipos: os 4 PNG (420, 512, 256, 128) existem em public/brand/drogaria-nacional, são quadrados, com transparência e cabem em até 300 KB',()=>{
  const signature=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  for(const size of [420,512,256,128]){
    const file=path.join(ROOT,'public','brand','drogaria-nacional',`logo-drogaria-nacional-${size}.png`),data=fs.readFileSync(file);
    assert.deepEqual(data.subarray(0,8),signature,size+' é PNG');
    assert.equal(data.readUInt32BE(16),size);assert.equal(data.readUInt32BE(20),size,'círculo 1:1, sem distorção');
    assert.equal(data[25],6,size+' é RGBA (cantos transparentes)');
    assert.ok(data.length<=300*1024,`${size} tem ${data.length} bytes`);
  }
  const docker=fs.readFileSync(path.join(ROOT,'Dockerfile'),'utf8');
  assert.match(docker,/^COPY public \.\/public$/m,'a imagem copia public/ para o build');
  assert.match(docker,/^COPY --from=build --chown=node:node \/app\/dist \.\/dist$/m,'e o runtime leva o dist gerado');
  const nacional=good();assert.match(nacional.brand.logo.alt,/Drogaria Nacional/);assert.equal(nacional.brand.logo.width,nacional.brand.logo.height);
  for(const v of nacional.brand.logo.variants)assert.ok(fs.existsSync(path.join(ROOT,'public',v.src)),v.src);
  assert.deepEqual(nacional.brand.logo.variants.map(v=>v.width),[128,256,420]);
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. Página (renderRetailPresentation e o desvio de uma linha em renderPresentation)
// ---------------------------------------------------------------------------------------------------------------------
const NACIONAL=()=>DROGARIA_SETTINGS(good());
const render=(settings=NACIONAL(),extra={})=>renderRetailPresentation({settings,...extra});

test('página: mostra nome em texto, logo, headline, CTA, passos, benefícios, segurança e rodapé da drogaria, sem oferta nem contato da KodeX',()=>{
  const c=good(),html=render(DROGARIA_SETTINGS(c,{retail:{delivery:{enabled:true}}}));
  assert.match(html,/^<!doctype html><html lang="pt-BR">/);
  assert.match(html,/<title>[^<]*Drogaria Nacional[^<]*<\/title>/);assert.match(html,/<meta name="description" content="[^"]{20,}"/);
  assert.match(html,/<meta name="viewport" content="width=device-width,initial-scale=1">/);
  assert.match(html,/<meta name="color-scheme" content="light">/);
  assert.match(html,/<meta name="robots" content="noindex,nofollow">/);
  assert.equal((html.match(/<h1[\s>]/g)||[]).length,1);assert.equal((html.match(/<main[\s>]/g)||[]).length,1);
  assert.match(html,/<h1[^>]*>Encontre seus produtos e faça seu pedido pelo WhatsApp<\/h1>/);
  assert.match(html,/<header[\s>]/);assert.match(html,/<footer[\s>]/);assert.match(html,/<a class="skip" href="#conteudo">/);assert.match(html,/<main id="conteudo" tabindex="-1">/);
  assert.match(html,/<header[\s\S]*?Drogaria Nacional[\s\S]*?<\/header>/,'o nome em texto fica no cabeçalho, ao lado da logo');
  assert.match(html,/<ol[^>]*>(?:\s*<li>[\s\S]*?<\/li>){3}\s*<\/ol>/,'3 passos em lista ordenada');
  for(const s of c.steps){assert.ok(html.includes(esc(s.title)),s.title);assert.ok(html.includes(esc(s.text)),s.text);}
  for(const b of c.benefits){assert.ok(html.includes(esc(b.title)),b.title);assert.ok(html.includes(esc(b.text)),b.text);}
  assert.equal((html.match(/<ul class="benefits">(?:\s*<li>[\s\S]*?<\/li>)+\s*<\/ul>/g)||[]).length,1,'benefícios em lista');
  assert.ok(html.includes(esc(c.safety.title))&&html.includes(esc(c.safety.text)));
  assert.ok(!html.includes(esc(c.offer.title))&&!html.includes(esc(c.offer.text)),'a oferta comercial da configuração não vai para a página do cliente final');
  assert.doesNotMatch(html,/Contato da KodeX|2 meses grátis|kodexsoftwarehouse/);assert.ok(html.includes('Tecnologia KodeX'),'crédito discreto no rodapé');
  assert.match(html,/<h2[^>]*>Como pedir<\/h2>/);
  assert.ok(html.includes('<a class="btn" href="https://wa.me/5511999990000?text=Ol%C3%A1!%20Quero%20fazer%20um%20pedido." rel="noopener noreferrer">Peça pelo WhatsApp</a>'),'CTA usa o telefone comercial configurado, nunca o contato KodeX');
  assert.ok(html.includes('href="https://www.instagram.com/drogarianacionaldf/"')&&html.includes('@drogarianacionaldf'),'Instagram do cliente no rodapé');
  assert.ok(!html.includes('WhatsApp (61) 9-8277-5972'),'o WhatsApp da KodeX não aparece na página da loja');
  assert.ok(html.includes('Atendimento digital da Drogaria Nacional'));
  const external=[...html.matchAll(/<a [^>]*href="https:[^>]*>/g)].map(m=>m[0]);
  assert.ok(external.length>=4);
  for(const anchor of external)assert.match(anchor,/rel="noopener noreferrer"/,anchor);
});

test('página: logo com alt, width/height explícitos 1:1, 128 px no cabeçalho e srcset 128/256/420 no hero; caminho do tenant',()=>{
  const html=render(NACIONAL(),{base:'/w/drogaria-nacional'});
  const imgs=[...html.matchAll(/<img\b([^>]*)>/g)].map(m=>Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(a=>[a[1],a[2]])));
  assert.equal(imgs.length,2,'logo no cabeçalho e no hero');
  const [header,hero]=imgs;
  assert.equal(header.src,'/w/drogaria-nacional/brand/drogaria-nacional/logo-drogaria-nacional-128.png');
  assert.equal(header.alt,'','a logo do cabeçalho é decorativa: o nome vem em texto ao lado');
  assert.ok(header.width&&header.height&&header.width===header.height&&Number(header.width)>=48&&Number(header.width)<=72);
  assert.equal(hero.src,'/w/drogaria-nacional/brand/drogaria-nacional/logo-drogaria-nacional-256.png');
  assert.match(hero.alt,/Logo da Drogaria Nacional/);
  assert.ok(hero.width===hero.height&&Number(hero.width)>=160&&Number(hero.width)<=210);
  const srcset=hero.srcset.split(',').map(x=>x.trim().split(/\s+/));
  assert.deepEqual(srcset.map(x=>x[1]),['128w','256w','420w']);assert.ok(srcset.every(x=>x[0].startsWith('/w/drogaria-nacional/brand/drogaria-nacional/')));
  assert.match(hero.sizes,/\d+px/);
  assert.equal(hero.loading,undefined,'a logo do hero não é preguiçosa (primeira dobra)');
  // Sem base (raiz) o caminho é o do arquivo; uma base fora do padrão /w/<slug> é ignorada (nada vira URL externa).
  assert.ok(render(NACIONAL(),{base:''}).includes('src="/brand/drogaria-nacional/logo-drogaria-nacional-128.png"'));
  for(const base of ['//evil.com','https://evil.com','/w/..%2f','/w/A','javascript:x','/x/y'])assert.ok(render(NACIONAL(),{base}).includes('src="/brand/drogaria-nacional/logo-drogaria-nacional-128.png"'),base);
  // Sem logo (modelo genérico) não há <img> e o nome continua em texto.
  const generic=render(DROGARIA_SETTINGS(presetContent('drogaria',{name:'Drogaria Pinheiros'})));
  assert.ok(!/<img\b/.test(generic));assert.match(generic,/<header[\s\S]*?Drogaria Pinheiros[\s\S]*?<\/header>/);
});

test('página: sem formulário, sem script, sem coleta de dado pessoal, sem depoimentos e sem vocabulário de oficina',()=>{
  for(const id of PRESET_IDS){
    const html=render(DROGARIA_SETTINGS(presetContent(id,{name:'Drogaria Exemplo'})));
    assert.doesNotMatch(html,/<(script|form|input|textarea|select|button|iframe|object|embed|base)\b/i,id);
    for(const link of html.match(/<link\b[^>]*>/g)||[])assert.match(link,/^<link rel="preload" as="image" href="\/(?:w\/[a-z0-9-]+\/)?brand\//,id+': link só preload da logo, mesma origem: '+link);
    assert.doesNotMatch(html,/\son[a-z]+=|javascript:|data:/i,id);
    assert.doesNotMatch(html,/depoiment|avalia[çc]ões|estrelas|★/i,id);
    assert.doesNotMatch(html,/moto|oficina|agend|placa|mec[âa]nic|bancada|[óo]leo|ve[ií]culo/i,id+': vocabulário de oficina na página da drogaria');
    assert.doesNotMatch(html,/Ol[áa]! Vi a apresenta/i);
    assert.deepEqual(tags(html).filter(x=>!ALLOWED_TAGS.has(x)),[],id);
  }
});

test('página: mudar a configuração muda a página (nome, headline, cores, CTA, passos, robots, logo)',()=>{
  const before=render();
  const changed=good();
  changed.brand.name='Drogaria Central';changed.hero.headline='Responda mais rápido no WhatsApp?';changed.hero.subtitle=changed.hero.subtitle.replaceAll('Drogaria Nacional','Drogaria Central');changed.safety.text=changed.safety.text.replaceAll('Drogaria Nacional','Drogaria Central');changed.offer.text=changed.offer.text.replaceAll('Drogaria Nacional','Drogaria Central');changed.footer.text=changed.footer.text.replaceAll('Drogaria Nacional','Drogaria Central');changed.hero.cta={label:'Chamar a KodeX',url:'https://exemplo.com.br/contato'};changed.brand.colors.primary='#0B3D91';changed.brand.colors.accentOn='#000000';changed.steps[0]={title:'Primeiro passo novo',text:'Texto novo.'};changed.robots='index';delete changed.brand.logo;
  const after=render(DROGARIA_SETTINGS(changed,{phone:'5511988887777'}));
  assert.notEqual(before,after);
  assert.ok(after.includes('Drogaria Central')&&!after.includes('Drogaria Nacional'));
  assert.ok(after.includes('Responda mais rápido no WhatsApp?')&&!after.includes('Quantos pedidos'));
  assert.ok(after.includes('href="https://wa.me/5511988887777?text=Ol%C3%A1!%20Quero%20fazer%20um%20pedido."')&&after.includes('Peça pelo WhatsApp'));
  assert.match(vars(style(after))['--primary'],/#0B3D91/i);assert.match(vars(style(before))['--primary'],/#094606/i);
  assert.ok(after.includes('Primeiro passo novo')&&!after.includes('<h3>Peça pelo WhatsApp</h3>'));
  assert.doesNotMatch(after,/name="robots"/,'robots:"index" não envia noindex');assert.match(before,/name="robots" content="noindex,nofollow"/);
  assert.ok(!/<img\b/.test(after));
  assert.equal(render(),before,'mesma configuração, mesma página (determinística)');
});

test('página: sem telefone comercial não inventa um destino de WhatsApp nem promete o canal',()=>{
  const html=render(DROGARIA_SETTINGS(good(),{phone:'',opening:480,closing:1080,workingDays:[1,2,3,4,5,6],retail:{delivery:{enabled:false}}}));
  assert.doesNotMatch(html,/<a class="btn" href="https:\/\/wa\.me\//);
  assert.doesNotMatch(html,/<a class="btn"[^>]*>Peça pelo WhatsApp/);
  assert.doesNotMatch(html,/WhatsApp|a qualquer hora|Receba em casa|Entrega ou retirada|Escolha entrega/,'sem número e sem entrega, nenhum texto promete os dois');
  assert.match(html,/Conheça os produtos da Drogaria Nacional/);
  assert.match(html,/Segunda-feira a sábado, das 08:00 às 18:00/,'o horário real aparece');
  assert.match(html,/Retire na loja/,'a retirada, que existe, continua');
});

test('página: links legais seguem o mesmo mecanismo da oficina (flag desligada = nada; ligada = rodapé com a lista)',()=>{
  assert.doesNotMatch(render(NACIONAL(),{legalLinks:[]}),/Documentos legais|href="\/privacidade"/);
  assert.equal(render(NACIONAL(),{legalLinks:[]}),render(NACIONAL()));
  const html=render(NACIONAL(),{legalLinks:[{href:'/privacidade',label:'Política de Privacidade'},{href:'/termos',label:'Termos de Uso'}]});
  assert.match(html,/<nav aria-label="Documentos legais"><ul>(?:<li><a href="\/(?:privacidade|termos)">[^<]+<\/a><\/li>){2}<\/ul><\/nav>/);
  assert.ok(html.indexOf('Documentos legais')>html.indexOf('<footer'));
});

test('página: XSS — todo campo é escapado, URLs e logo perigosos somem e cores com CSS embutido caem na paleta segura',()=>{
  const payloads=['<script>alert(1)</script>','"><img src=x onerror=alert(1)>','\' onfocus=\'alert(1)','</style><script>alert(2)</script>','&lt;b&gt; & &amp;','<svg/onload=alert(3)>'];
  let n=0;const next=()=>payloads[n++%payloads.length];
  const evil=good();
  const fill=o=>{for(const k of Object.keys(o)){if(typeof o[k]==='string'&&!/^(?:https:|#|\/brand\/|noindex|index)/.test(o[k])&&k!=='instagram')o[k]=next();else if(o[k]&&typeof o[k]==='object')fill(o[k]);}};
  fill(evil);
  evil.contact.instagram='@x"><script>';evil.client.instagram='@y"><script>';
  const html=render(DROGARIA_SETTINGS(evil));
  assert.ok(html,'a página sai mesmo com texto estranho');
  assert.doesNotMatch(html,/<script/i);assert.doesNotMatch(html,/<img[^>]*onerror/i);assert.doesNotMatch(html,/<svg/i);assert.doesNotMatch(html,/<\/style><script/i);
  assert.doesNotMatch(html,/"\s*onfocus=|'\s*onfocus=/i,'nenhum atributo novo é criado');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'),'o texto aparece escapado');assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&amp;lt;b&amp;gt; &amp; &amp;amp;'),'entidades não são interpretadas duas vezes');
  assert.equal((html.match(/<style>/g)||[]).length,1);assert.equal((html.match(/<\/style>/g)||[]).length,1);
  assert.deepEqual(tags(html).filter(x=>!ALLOWED_TAGS.has(x)),[]);
  // URLs, logo e cores adulterados direto no banco (sem passar pelo esquema).
  const rough=good();
  rough.hero.cta.url='javascript:alert(1)';rough.contact.whatsappUrl='data:text/html,<script>alert(1)</script>';rough.contact.instagramUrl='http://evil.example/x';rough.client.instagramUrl='//evil.example/y';
  rough.brand.logo.src='javascript:alert(1)';rough.brand.logo.variants=[{src:'https://evil.example/a.png',width:128},{src:'/brand/../../etc/passwd.png',width:256}];
  rough.brand.colors={primary:'#094606;}</style><script>alert(1)</script>',onPrimary:'red',accent:'url(javascript:alert(1))',accentOn:'#12',ink:'expression(alert(1))',bg:'#GGGGGG',link:'var(--x)',focus:'#FFF'};
  const unsafe=render(DROGARIA_SETTINGS(rough));
  assert.ok(unsafe);
  assert.doesNotMatch(unsafe,/javascript:|data:text|evil\.example|\/etc\/passwd|<script|url\(|expression\(/i);
  const v=vars(style(unsafe));
  for(const key of ['--primary','--on-primary','--accent','--accent-on','--ink','--bg','--link','--focus'])assert.match(v[key],/^#[0-9A-F]{6}$/,key);
  assert.ok(ratio(v['--ink'],v['--bg'])>=4.5&&ratio(v['--on-primary'],v['--primary'])>=4.5,'a paleta segura continua legível');
  assert.ok(!/<img\b/.test(unsafe),'logo inválido não vira <img>');
});

test('página: configuração incompleta ou inválida não renderiza (devolve null) e nunca lança',()=>{
  for(const broken of [null,undefined,{},[],'x',{v:1},{v:1,brand:{}},{...good(),hero:null},{...good(),steps:'x'},{...good(),brand:{...good().brand,name:7}}])
    assert.equal(renderRetailPresentation({settings:DROGARIA_SETTINGS(broken)}),null,JSON.stringify(broken)?.slice(0,60));
  assert.equal(renderRetailPresentation({settings:{}}),null);assert.equal(renderRetailPresentation({}),null);
  const partial=good();delete partial.client;delete partial.contact.instagramUrl;partial.benefits=[];
  assert.ok(renderRetailPresentation({settings:DROGARIA_SETTINGS(partial)}),'blocos opcionais ausentes não derrubam a página');
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. Acessibilidade e contraste da página renderizada (independente do servidor)
// ---------------------------------------------------------------------------------------------------------------------
test('contraste: os pares realmente usados no CSS da página têm 4,5:1 (texto) e 3:1 (componentes) nos dois modelos',()=>{
  for(const id of PRESET_IDS){
    const css=style(render(DROGARIA_SETTINGS(presetContent(id,{name:'Drogaria Exemplo'})))),v=vars(css),at=(selector,property)=>resolveColor(rule(css,selector,property),v);
    const pairs=[
      ['texto do corpo sobre o fundo',at('body','color'),at('body','background'),4.5],
      ['links sobre o fundo',at('a','color'),at('body','background'),4.5],
      ['botão: texto sobre o verde',at('.btn','color'),at('.btn','background'),4.5],
      ['botão contra o fundo da página (componente)',at('.btn','background'),at('body','background'),3],
      ['seção de segurança: texto',at('.on-primary','color'),at('.on-primary','background'),4.5],
      ['seção de segurança: título de destaque',at('.on-primary h2','color'),at('.on-primary','background'),4.5],
      ['oferta: texto sobre o destaque',at('.on-accent','color'),at('.on-accent','background'),4.5],
      ['anel de foco sobre o fundo',at('a:focus-visible','outline'),at('body','background'),3],
      ['anel de foco dentro da seção de segurança',at('.on-primary a:focus-visible','outline-color'),at('.on-primary','background'),3],
      ['skip link: texto',at('.skip:focus','color'),at('.skip:focus','background'),4.5]
    ];
    for(const [label,fg,bg,min] of pairs){assert.ok(fg&&bg,`${id}: ${label}: cor não resolvida`);assert.ok(ratio(fg,bg)>=min,`${id}: ${label}: ${fg} sobre ${bg} = ${ratio(fg,bg).toFixed(2)}:1 (mínimo ${min}:1)`);}
  }
  // Os valores do desenho (medidos da logo) continuam valendo.
  assert.ok(Math.abs(ratio('#094606','#FFFFFF')-11.11)<0.02);assert.ok(Math.abs(ratio('#FCC705','#094606')-7.04)<0.02);assert.ok(Math.abs(ratio('#FCC705','#FFFFFF')-1.58)<0.02);
  // O teste tem dentes: as combinações que o servidor recusa também reprovam aqui.
  assert.ok(ratio('#FCC705','#F7FAF5')<3,'o amarelo sozinho sobre o fundo claro não serve de texto nem de componente');
  assert.ok(ratio('#094606','#092B7A')<3,'verde e azul não se distinguem um do outro');
});

test('CSS: tema claro fixo, foco visível, links sublinhados, alvos ≥44 px, movimento reduzido, mobile-first sem estouro horizontal e cores só por variáveis',()=>{
  const html=render(),css=style(html),withoutMedia=css.replace(/@media[^{]*\{/g,'');
  assert.doesNotMatch(css,/prefers-color-scheme/);assert.match(css,/color-scheme:light/);
  assert.match(css,/a:focus-visible\{[^}]*outline:3px solid var\(--focus\)/);assert.match(css,/\.on-primary a:focus-visible\{[^}]*outline-color:var\(--accent\)/);
  assert.doesNotMatch(css.replace(/\[tabindex="-1"\]:focus\{outline:none\}/,''),/outline:\s*(?:none|0)\b/);
  assert.match(rule(css,'a','text-decoration'),/underline/);
  for(const selector of ['.btn','.links a'])assert.ok(parseInt(/(\d+)px/.exec(rule(css,selector,'min-height'))[1],10)>=44,selector+' tem alvo de pelo menos 44 px');
  assert.match(css,/@media \(prefers-reduced-motion:\s*reduce\)\{[^}]*(?:transition|animation)/);
  assert.match(css,/\*\{box-sizing:border-box\}/);assert.match(css,/img\{[^}]*max-width:100%[^}]*height:auto/);assert.match(css,/overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(css,/[^-]width:\s*\d{3,}px/,'nenhuma largura fixa em px (só max-width ou min())');
  assert.doesNotMatch(withoutMedia,/min-width:\s*(?:3[3-9]\d|[4-9]\d\d|\d{4,})px/,'nada força largura mínima acima de 320 px');
  assert.match(css,/@media \(min-width:\s*\d+(?:px|em)\)/,'regras de tela larga vêm depois (mobile-first)');
  assert.doesNotMatch(css.replace(/:root\{[^}]*\}/,''),/#[0-9a-f]{3,6}\b/i,'nenhuma cor fixa fora das variáveis da configuração');
  assert.doesNotMatch(css.replace(/:root\{[^}]*\}/,''),/(?<![-\w])(?:white|black|red|blue|green|yellow)(?![-\w])/i);
  assert.match(css,/font-family:\s*system-ui/);assert.doesNotMatch(css,/@import|url\(/i,'nenhum recurso externo no CSS');
});

// ---------------------------------------------------------------------------------------------------------------------
// 6. O desvio em renderPresentation e o isolamento entre oficina e drogaria
// ---------------------------------------------------------------------------------------------------------------------
test('oficina byte a byte: a página de /apresentacao da oficina é idêntica (SHA-256 do HEAD) com e sem as chaves novas',()=>{
  assert.equal(sha(renderPresentation(OFICINA_INPUT)),OFICINA_PAGE.full);
  assert.equal(sha(renderPresentation({settings:{},services:[]})),OFICINA_PAGE.minimal);
  assert.equal(sha(renderPresentation({...OFICINA_INPUT,base:'/w/oficina-x'})),OFICINA_PAGE.full,'o parâmetro novo não altera a oficina');
  // Mesmo que alguém grave settings.presentation num tenant de oficina, a página não muda um byte e nada da drogaria aparece.
  const withConfig=renderPresentation({...OFICINA_INPUT,settings:{...OFICINA_INPUT.settings,presentation:good(),profile:{assistantName:'Duda',segment:'oficina'},business:{segment:'oficina'}}});
  assert.equal(sha(withConfig),OFICINA_PAGE.full);
  assert.doesNotMatch(withConfig,/Drogaria|drogaria|FCC705|094606|wa\.me\/5561982775972/);
  assert.match(withConfig,/Agende seu serviço pelo WhatsApp/);
});

test('drogaria SEM configuração cai na página atual de oficina (regressão zero); COM configuração vira a página nova',()=>{
  const settings={...OFICINA_INPUT.settings,profile:{assistantName:'Lara',segment:'drogaria'},business:{segment:'drogaria'}};
  const fallback=renderPresentation({...OFICINA_INPUT,settings});
  assert.equal(fallback,renderPresentation({...OFICINA_INPUT,settings:{...OFICINA_INPUT.settings,profile:{assistantName:'Lara'}}}),'sem presentation o caminho é exatamente o atual');
  for(const absent of [null,undefined,false,0,''])assert.equal(renderPresentation({...OFICINA_INPUT,settings:{...settings,presentation:absent}}),fallback,String(absent));
  const retail=renderPresentation({...OFICINA_INPUT,settings:{...settings,presentation:good()},base:'/w/x'});
  assert.equal(retail,renderRetailPresentation({settings:{...settings,presentation:good()},base:'/w/x'}));
  assert.doesNotMatch(retail,/Agende seu serviço|Chamar no WhatsApp|Troca de óleo/,'nada de oficina na página da drogaria');
  assert.ok(retail.includes('Rua A, 1'),'o endereço configurado da loja aparece na página (item 16)');
  // Configuração corrompida: nunca derruba a página, volta ao caminho atual.
  assert.equal(renderPresentation({...OFICINA_INPUT,settings:{...settings,presentation:{v:1}}}),fallback);
});

test('o módulo da página não toca o banco: nenhuma importação de dados e nenhuma consulta SQL',()=>{
  const source=fs.readFileSync(path.join(ROOT,'server','retail-presentation.js'),'utf8');
  assert.doesNotMatch(source,/\bSELECT\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b|node:sqlite|from '\.\/(?:db|core|app|platform|bot|growth|memory|privacy|lgpd)\.js'|store\.|\.prepare\(|process\.env|fetch\(/i);
  assert.doesNotMatch(source,/from '\.\/presentation\.js'/,'sem importação circular com o desvio');
});

// ---------------------------------------------------------------------------------------------------------------------
// 7. Painel mestre: configuração, modelo, permissões e auditoria
// ---------------------------------------------------------------------------------------------------------------------
test('mestre: GET da configuração devolve segmento, configuração atual e a lista de modelos (sem conteúdo); oficina sem chave nova',async t=>{
  const world=await boot(t),drogaria=world.company('Drogaria Nacional','drogaria-nacional','drogaria'),oficina=world.company('Oficina Alfa','oficina-alfa');
  const before=await body(await world.api(`/workshops/${drogaria.id}/presentation`));
  assert.equal(before.segment,'drogaria');assert.equal(before.available,true);assert.equal(before.presentation,null);assert.equal(before.published,false);
  assert.deepEqual(before.presets.map(p=>p.id),['drogaria-nacional','drogaria']);assert.ok(before.presets.every(p=>p.label&&p.description&&!('brand' in p)));
  assert.equal(before.url,'/w/drogaria-nacional/apresentacao');assert.ok(before.limits.headline>0);
  const other=await body(await world.api(`/workshops/${oficina.id}/presentation`));
  assert.equal(other.segment,'oficina');assert.equal(other.available,false);assert.equal(other.presentation,null);
  assert.ok(!('presentation' in await body(await world.api(`/workshops/${oficina.id}/settings`))),'o GET de configurações da oficina não ganhou chave');
  assert.equal((await world.anonymous(`/workshops/${drogaria.id}/presentation`)).status,401);
  assert.equal((await world.api('/workshops/nao-existe/presentation')).status,400);
});

test('mestre: aplicar o modelo grava settings.presentation, publica a página e audita nos dois históricos',async t=>{
  const world=await boot(t),company=world.company('Drogaria Nacional','drogaria-nacional','drogaria'),runtime=world.platform.getRuntime(company.id);
  const applied=await body(await world.api(`/workshops/${company.id}/presentation/preset`,'POST',{preset:'drogaria-nacional'}));
  assert.deepEqual(runtime.store.settings().presentation,good());
  assert.equal(applied.published,true);assert.deepEqual(applied.presentation,good());
  assert.equal((await body(await world.api(`/workshops/${company.id}/presentation`))).presentation.brand.name,'Drogaria Nacional');
  assert.deepEqual((await body(await world.api(`/workshops/${company.id}/settings`))).presentation,good(),'o GET de configurações também devolve a apresentação');
  const entry=runtime.store.all("SELECT actor,entity FROM audit WHERE action='presentation_preset_applied'");
  assert.equal(entry.length,1);assert.equal(entry[0].actor,world.masterId);assert.equal(entry[0].entity,'drogaria-nacional');
  assert.equal(world.platform.masterStore.all("SELECT entity FROM audit WHERE action='presentation_preset_applied'")[0].entity,company.id+':drogaria-nacional');
  // O segmento e o restante da empresa não mudam.
  assert.equal(runtime.store.settings().business.segment,'drogaria');assert.equal(runtime.store.settings().name,'Drogaria Nacional');
  // Modelo genérico usa o nome da empresa e não leva a marca do cliente.
  const second=world.company('Drogaria Pinheiros','drogaria-pinheiros','drogaria');
  const generic=await body(await world.api(`/workshops/${second.id}/presentation/preset`,'POST',{preset:'drogaria'}));
  assert.equal(generic.presentation.brand.name,'Drogaria Pinheiros');assert.equal(generic.presentation.client,undefined);
  const html=await (await page(world,second)).text();assert.ok(html.includes('Drogaria Pinheiros')&&!html.includes('Nacional'));
  // Recusas: modelo desconhecido, corpo inválido, empresa que não é drogaria, sem sessão.
  for(const payload of [{preset:'padaria'},{preset:''},{},{preset:['drogaria']},{preset:'drogaria',extra:1},null,'drogaria'])assert.equal((await world.api(`/workshops/${company.id}/presentation/preset`,'POST',payload)).status,400,JSON.stringify(payload));
  const oficina=world.company('Oficina Alfa','oficina-alfa');
  assert.match(await errorOf(await world.api(`/workshops/${oficina.id}/presentation/preset`,'POST',{preset:'drogaria-nacional'})),/segmento.*Drogaria/i);
  assert.ok(!('presentation' in world.platform.getRuntime(oficina.id).store.settings()));
  assert.equal((await world.anonymous(`/workshops/${company.id}/presentation/preset`,'POST',{preset:'drogaria'})).status,401);
});

test('mestre: PATCH /settings salva presentation (estrito), recusa paleta ruim com mensagem clara, e null despublica',async t=>{
  const world=await boot(t),company=world.company('Drogaria Nacional','drogaria-nacional','drogaria'),runtime=world.platform.getRuntime(company.id),url=`/workshops/${company.id}/settings`;
  const edited=good();edited.hero.headline='Nova chamada para a drogaria';edited.brand.colors.primary='#0B3D91';
  const saved=await body(await world.api(url,'PATCH',{presentation:edited}));
  assert.deepEqual(runtime.store.settings().presentation,edited);assert.equal(saved.presentation.hero.headline,'Nova chamada para a drogaria');
  assert.ok((await (await page(world,company)).text()).includes('Nova chamada para a drogaria'));
  const entry=runtime.store.all("SELECT actor,entity FROM audit WHERE action='presentation_saved'").at(-1);
  assert.equal(entry.actor,world.masterId);assert.doesNotMatch(entry.entity,/Nova chamada|Drogaria/,'a trilha não guarda o texto');
  assert.equal(runtime.store.all("SELECT 1 FROM audit WHERE action='settings_saved'").length,0,'só a apresentação mudou: sem "Configurações salvas" genérico');
  // Recusas: nada muda.
  const refusals=[
    [mutate(v=>{v.brand.colors.ink='#FFFFFF';v.brand.colors.bg='#FFFFFF';}),/contraste.*texto|texto.*contraste/i],
    [mutate(v=>{v.brand.colors.onPrimary='#094606';}),/contraste/i],
    [mutate(v=>{v.extra=1;}),/extra|n[ãa]o permitid|desconhecid/i],
    [mutate(v=>{v.hero.headline='<script>alert(1)</script>';}),/HTML|<|>/],
    [mutate(v=>{v.hero.cta.url='javascript:alert(1)';}),/https|endere|link/i],
    [mutate(v=>{v.brand.logo.src='/brand/../server/db.js';}),/logo|caminho/i],
    [mutate(v=>{v.brand.logo.src='/brand/drogaria-nacional/nao-existe.png';}),/logo|arquivo/i],
    ['texto',/presenta|inv[áa]lid|objeto/i],[[],/presenta|inv[áa]lid|objeto/i],[7,/presenta|inv[áa]lid/i]
  ];
  for(const [payload,pattern] of refusals){const message=await errorOf(await world.api(url,'PATCH',{presentation:payload}));assert.match(message,pattern,message);assert.ok(message.length<400,'mensagem curta');assert.doesNotMatch(message,/Users|node_modules|ENOENT/);}
  assert.deepEqual(runtime.store.settings().presentation,edited,'as recusas não mudaram nada');
  // Despublicar: null volta ao caminho atual (página de oficina), e é auditado com rótulo próprio.
  await body(await world.api(url,'PATCH',{presentation:null}));
  assert.ok(!runtime.store.settings().presentation);
  const html=await (await page(world,company)).text();assert.match(html,/Agende seu serviço/);assert.doesNotMatch(html,/Nova chamada/);
  assert.equal(runtime.store.all("SELECT 1 FROM audit WHERE action='presentation_unpublished'").length,1);
  // Junto com outros campos: o registro genérico continua listando os campos não relacionados.
  await body(await world.api(url,'PATCH',{presentation:edited,followupDays:6}));
  assert.equal(runtime.store.all("SELECT entity FROM audit WHERE action='settings_saved' ORDER BY rowid").at(-1).entity,'followupDays');
  assert.equal(runtime.store.settings().followupDays,6);
});

test('mestre: a apresentação só existe para o segmento drogaria (também quando o segmento muda na mesma requisição)',async t=>{
  const world=await boot(t),oficina=world.company('Oficina Alfa','oficina-alfa'),runtime=world.platform.getRuntime(oficina.id),url=`/workshops/${oficina.id}/settings`;
  assert.match(await errorOf(await world.api(url,'PATCH',{presentation:good()})),/segmento.*Drogaria/i);
  assert.ok(!('presentation' in runtime.store.settings()));
  await body(await world.api(url,'PATCH',{business:{segment:'drogaria'},presentation:good()}));
  assert.equal(runtime.store.settings().business.segment,'drogaria');assert.deepEqual(runtime.store.settings().presentation,good());
  assert.equal(world.platform.masterStore.one('SELECT segment FROM workshops WHERE id=?',oficina.id).segment,'drogaria','a coluna do mestre acompanha');
  // Voltar para oficina: a configuração fica guardada mas inerte (a página volta a ser a da oficina).
  await body(await world.api(url,'PATCH',{business:{segment:'oficina'}}));
  assert.deepEqual(runtime.store.settings().presentation,good());
  const html=await (await page(world,oficina)).text();assert.match(html,/Agende seu serviço/);assert.doesNotMatch(html,/Drogaria|drogaria/);
});

test('permissões: gerente e atendente da empresa NÃO editam a apresentação (mesma resposta de hoje); só o mestre',async t=>{
  const world=await boot(t),company=world.company('Drogaria Nacional','drogaria-nacional','drogaria'),runtime=world.platform.getRuntime(company.id);
  await body(await world.api(`/workshops/${company.id}/presentation/preset`,'POST',{preset:'drogaria-nacional'}));
  const manager=await tenantSession(world,company,'gerente@drogaria.test','manager'),attendant=await tenantSession(world,company,'atendente@drogaria.test','attendant');
  const before=runtime.store.settings();
  const tenantPatch=(cookie,payload)=>fetch(`${world.base}/w/${company.slug}/api/settings`,{method:'PATCH',headers:{'Content-Type':'application/json',Origin:world.base,Cookie:cookie},body:JSON.stringify(payload)});
  for(const payload of [{presentation:{...good(),hero:{...good().hero,headline:'Invadida'}}},{presentation:null},{presentation:good(),name:'Outra'},{business:{segment:'oficina'}}])
    assert.equal(await errorOf(await tenantPatch(manager,payload)),'Esta configuração é feita no Painel mestre.',JSON.stringify(payload).slice(0,50));
  assert.equal((await tenantPatch(attendant,{presentation:good()})).status,403);
  assert.deepEqual(runtime.store.settings(),before,'nada mudou');
  // Quem não é o mestre não alcança as rotas do mestre (cookie da empresa não vale no /master).
  for(const cookie of [manager,attendant]){
    const response=await fetch(`${world.base}/master/api/workshops/${company.id}/presentation/preset`,{method:'POST',headers:{'Content-Type':'application/json',Origin:world.base,Cookie:cookie},body:JSON.stringify({preset:'drogaria'})});
    assert.ok([401,403].includes(response.status),String(response.status));
  }
  assert.deepEqual(runtime.store.settings(),before,'o modelo não foi aplicado');
  // O gerente e o atendente não recebem a configuração no estado do painel da empresa (a lista branca de campos continua valendo).
  for(const cookie of [manager,attendant]){const state=await body(await fetch(`${world.base}/w/${company.slug}/api/state`,{headers:{Cookie:cookie}}));assert.ok(!('presentation' in state.settings),'o painel da empresa não carrega a apresentação');}
});

// ---------------------------------------------------------------------------------------------------------------------
// 8. Página pública pelo servidor real: rota do tenant, cabeçalhos, logo servida, isolamento
// ---------------------------------------------------------------------------------------------------------------------
test('HTTP: /w/<slug>/apresentacao serve a página da drogaria com CSP, nosniff, sem cache e sem cookie; a logo sai como image/png',async t=>{
  const world=await boot(t),company=world.company('Drogaria Nacional','drogaria-nacional','drogaria');
  world.platform.getRuntime(company.id).store.saveSettings({phone:'5511999990000'});
  const fallback=await (await page(world,company)).text();
  assert.match(fallback,/Agende seu serviço pelo WhatsApp/,'sem configuração: a página atual (regressão zero)');
  await body(await world.api(`/workshops/${company.id}/presentation/preset`,'POST',{preset:'drogaria-nacional'}));
  const response=await page(world,company),html=await response.text();
  assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/^text\/html/);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.equal(response.headers.get('set-cookie'),null);
  const csp=response.headers.get('content-security-policy');assert.match(csp,/img-src 'self' data:/);assert.match(csp,/script-src 'self'/);assert.match(csp,/frame-ancestors 'none'/);assert.match(csp,/default-src 'self'/);
  assert.ok(html.includes('Drogaria Nacional')&&html.includes('Encontre seus produtos')&&html.includes('Peça pelo WhatsApp'));assert.doesNotMatch(html,/Agende seu serviço|Chamar no WhatsApp|moto|oficina/i);
  assert.equal(html,renderRetailPresentation({settings:DROGARIA_SETTINGS(good(),{phone:'5511999990000',opening:480,closing:1080,workingDays:[1,2,3,4,5,6]}),base:'/w/drogaria-nacional'}),'a rota usa o caminho do tenant (/w/<slug>) nas imagens');
  for(const size of [128,256,420]){
    const url=`${world.base}/w/drogaria-nacional/brand/drogaria-nacional/logo-drogaria-nacional-${size}.png`,logo=await fetch(url);
    assert.equal(logo.status,200,url);assert.equal(logo.headers.get('content-type'),'image/png');assert.equal(logo.headers.get('x-content-type-options'),'nosniff');
    assert.ok(html.includes(`/w/drogaria-nacional/brand/drogaria-nacional/logo-drogaria-nacional-${size}.png`));
    assert.deepEqual(Buffer.from(await logo.arrayBuffer()),fs.readFileSync(path.join(ROOT,'public','brand','drogaria-nacional',`logo-drogaria-nacional-${size}.png`)),'bytes idênticos ao arquivo, sem recolorir');
  }
  // Caminhos fora da pasta de estáticos não vazam código nem dados.
  for(const bad of ['/w/drogaria-nacional/brand/..%2f..%2fserver%2fdb.js','/w/drogaria-nacional/brand/%2e%2e/%2e%2e/server/db.js','/w/drogaria-nacional/../server/db.js','/w/drogaria-nacional/brand/drogaria-nacional/..%5c..%5cpackage.json']){
    const r=await fetch(world.base+bad);assert.doesNotMatch(await r.text(),/createStore|"name":\s*"motobot-oficina"|node:sqlite/,bad);
  }
  // Empresa suspensa não publica a página (o mesmo bloqueio de acesso de sempre).
  world.platform.masterStore.run("UPDATE workshops SET status='suspended' WHERE id=?",company.id);
  assert.equal((await page(world,company)).status,403);
});

test('HTTP: isolamento — a oficina nunca mostra texto ou cor da drogaria e a drogaria nunca mostra a oficina',async t=>{
  const world=await boot(t),oficina=world.company('Oficina Alfa','oficina-alfa'),drogaria=world.company('Drogaria Nacional','drogaria-nacional','drogaria');
  await body(await world.api(`/workshops/${drogaria.id}/presentation/preset`,'POST',{preset:'drogaria-nacional'}));
  const o=await (await page(world,oficina)).text(),d=await (await page(world,drogaria)).text();
  assert.match(o,/Oficina Alfa/);assert.match(o,/Agende seu serviço pelo WhatsApp/);
  assert.doesNotMatch(o,/Drogaria|drogaria|FCC705|094606|092B7A|5561982775972|kodexsoftwarehouse|drogarianacionaldf|brand\/drogaria/i);
  assert.doesNotMatch(d,/Oficina Alfa|Agende seu serviço|Troca de óleo|#76D600|#1E2226|logo-kodex/i);
  // O legado (raiz /apresentacao) segue como sempre, mesmo com a drogaria publicada.
  const root=await (await fetch(world.base+'/apresentacao')).text();assert.doesNotMatch(root,/Drogaria|drogaria/);
  // Gravar a configuração direto num tenant de oficina (sem passar pelo mestre) continua sem efeito na página.
  world.platform.getRuntime(oficina.id).store.saveSettings({presentation:good()});
  assert.equal(await (await page(world,oficina)).text(),o);
});

test('HTTP: a página pública não consulta clientes, conversas, pedidos, estoque nem usuários e não vaza nada do tenant além da configuração',async t=>{
  const world=await boot(t),company=world.company('Drogaria Nacional','drogaria-nacional','drogaria'),store=world.platform.getRuntime(company.id).store;
  await body(await world.api(`/workshops/${company.id}/presentation/preset`,'POST',{preset:'drogaria-nacional'}));
  store.saveSettings({phone:'(61) 91234-5678',address:'Quadra Secreta 99',welcome:'Boas-vindas internas SEGREDO-BOAS-VINDAS'});
  store.run('INSERT INTO customers(id,name,phone,created_at) VALUES(?,?,?,?)',randomUUID(),'SEGREDO-CLIENTE Maria','5561987654321',new Date().toISOString());
  store.run('INSERT INTO parts(id,name,sku,compatibility,stock,price,minimum) VALUES(?,?,?,?,?,?,?)',randomUUID(),'SEGREDO-PRODUTO','SKU1','',5,1234,1);
  const sql=[],original=store.db.prepare.bind(store.db);store.db.prepare=text=>{sql.push(String(text));return original(text);};
  let html;try{html=await (await page(world,company)).text();}finally{store.db.prepare=original;}
  assert.ok(html.includes('Drogaria Nacional'));
  assert.ok(sql.length>0,'a página leu as configurações');
  for(const statement of sql)assert.doesNotMatch(statement,/\b(?:customers|customer_profiles|messages|conversations|orders|appointments|parts|quotes|reservations|vehicles|jobs|users|sessions|media|consents|customer_memories|audit)\b/i,statement);
  for(const secret of ['SEGREDO','5561987654321','91234-5678','Boas-vindas internas','master@kodex.test'])assert.ok(!html.includes(secret),secret);
  assert.ok(html.includes('Quadra Secreta 99'),'o endereço da loja é informação pública da página (item 16), não vazamento');
});

test('HTTP: a página não tem formulário e não aceita envio (POST não existe)',async t=>{
  const world=await boot(t),company=world.company('Drogaria Nacional','drogaria-nacional','drogaria');
  await body(await world.api(`/workshops/${company.id}/presentation/preset`,'POST',{preset:'drogaria-nacional'}));
  const post=await fetch(`${world.base}/w/${company.slug}/apresentacao`,{method:'POST',headers:{'Content-Type':'application/json',Origin:world.base},body:'{}'});
  assert.notEqual(post.status,200);
  assert.doesNotMatch(await (await page(world,company)).text(),/<form|<input|method="post"/i);
});

test('a CSP não foi relaxada: img-src continua \'self\' data: e a página não carrega script, estilo ou imagem externos',()=>{
  const headers=fs.readFileSync(path.join(ROOT,'server','security-headers.js'),'utf8');
  assert.match(headers,/imgSrc:\["'self'",'data:'\]/);assert.match(headers,/scriptSrc:\["'self'"\]/);
  assert.doesNotMatch(render(),/src="https?:|href="https?:[^"]*\.(?:css|js)|@import/i);
});

// Item 16 do prompt de 14/12/2026: página utilizável da drogaria (CTA no topo e fixo no mobile, endereço, horários,
// entrega e produtos em cards), sem proposta comercial da KodeX para o cliente final.
test('página da loja: CTA de WhatsApp no topo e fixo no mobile, endereço, horários, entrega e produtos com preço',()=>{
  const config=good();config.offer={title:'2 meses grátis',text:'Proposta comercial da KodeX.'};
  const settings=DROGARIA_SETTINGS(config,{address:'QNM 01, Conjunto A, Ceilândia Norte',opening:420,closing:1320,workingDays:[1,2,3,4,5,6],retail:{delivery:{enabled:true,areas:[{name:'Ceilândia Norte',fee:600},{name:'Ceilândia Sul',fee:700}],fee:{amount:600,example:false}}}});
  const html=render(settings,{products:[{name:'Dipirona 500 mg',price:990,stock:20,active:1,category:'Medicamentos'},{name:'Produto inativo',price:100,stock:5,active:0}]});
  const header=/<header[\s\S]*?<\/header>/.exec(html)[0];
  assert.match(header,/<a class="btn top-cta" href="https:\/\/wa\.me\/5511999990000\?text=[^"]*" rel="noopener noreferrer">Peça pelo WhatsApp<\/a>/,'CTA no topo');
  assert.match(html,/<a class="btn cta-fixed" href="https:\/\/wa\.me\/5511999990000\?text=/,'CTA fixo');
  assert.match(style(html),/@media \(max-width:639px\)\{[^}]*\.cta-fixed\{display:flex;position:fixed/,'fixo só no mobile');
  assert.ok(html.includes('QNM 01, Conjunto A, Ceilândia Norte'),'endereço configurado');
  assert.ok(html.includes('Segunda-feira a sábado, das 07:00 às 22:00'),'horários formatados');
  assert.ok(html.includes('Entregamos em Ceilândia Norte, Ceilândia Sul.'),'área de entrega configurada');
  assert.ok(html.includes('Escolha entrega ou retirada')&&html.includes('Receba em casa, nas áreas atendidas, ou retire na loja.'),'com entrega ativada, a promessa de entrega aparece');
  assert.doesNotMatch(html,/a qualquer hora/,'seg–sáb 07:00–22:00 não é "a qualquer hora"');
  assert.match(html,/<ul class="cards"><li><h3>Dipirona 500 mg<\/h3><p><strong class="price">R\$\s9,90<\/strong> · 20 disponíveis<\/p><p>Medicamentos<\/p><\/li><\/ul>/,'produto em card com preço');
  assert.ok(!html.includes('Produto inativo'));
  assert.doesNotMatch(html,/Contato da KodeX|2 meses grátis|Proposta comercial da KodeX|kodexsoftwarehouse/);
  assert.match(html,/<footer>[\s\S]*Drogaria Nacional[\s\S]*@drogarianacionaldf[\s\S]*Tecnologia KodeX[\s\S]*<\/footer>/,'rodapé da drogaria com crédito discreto');
  assert.match(html,/<meta name="robots" content="noindex,nofollow">/);
  // Sem endereço/horários/entrega configurados, nada disso é inventado.
  const bare=render(DROGARIA_SETTINGS(good(),{phone:''}));
  assert.doesNotMatch(bare,/Endereço|Horário de funcionamento|Entregamos em|A loja/);
  const disabled=render(DROGARIA_SETTINGS(good(),{retail:{delivery:{enabled:false,areas:[{name:'Ceilândia Norte',fee:600}]}}}));
  assert.doesNotMatch(disabled,/Entregamos em|Receba em casa|Entrega ou retirada|Escolha entrega/,'entrega desligada não promete área nem entrega');
  assert.match(disabled,/Retire na loja/,'com entrega desligada, o passo vira retirada');
});
