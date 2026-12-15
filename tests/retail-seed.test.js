import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createPlatform} from '../server/platform.js';
import {renderPresentation} from '../server/presentation.js';
import {parsePresentation} from '../server/presentation-config.js';
import {presetContent} from '../server/presentation-presets.js';
import {PAYMENT_METHODS,parseRetail} from '../server/retail-config.js';
import {drogariaNacionalState,seedDrogariaNacional} from '../server/retail-seed.js';
import {auditDetail,auditLabel} from '../src/auditLabels.js';

// Seed da Drogaria Nacional: o PRIMEIRO cliente do mecanismo novo (Fatia 0). A empresa nasce pelo mesmo caminho da "Nova empresa", com
// settings.presentation (modelo 'drogaria-nacional') e settings.retail (regras operacionais, entrega DESLIGADA). Tudo roda em diretórios
// temporários: nada toca dados reais, a VPS ou a rede. Os hashes da oficina são os mesmos de tests/retail-presentation.test.js (HEAD 3efd669).
const ROOT=path.resolve(import.meta.dirname,'..');
const PASSWORD='senha-bem-longa-123';
const SLUG='drogaria-nacional';
const PAGE=`/w/${SLUG}/apresentacao`;
const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const sha=text=>createHash('sha256').update(text).digest('hex');
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
const OFICINA_PAGE={full:'1b18e3fd6810d598c426418640b25be9854b832b771a2e6c01b34c8dda5d1be5',minimal:'59050968c26375713fbe0a4aea4c8967f5a8b125b670cd3d6e853efe25c4edb0'};
const OFICINA_INPUT={settings:{name:'Oficina X',phone:'(61) 99999-0000',address:'Rua A, 1',profile:{assistantName:'Duda'}},services:[{name:'Troca de óleo',duration:60,price:8000},{name:'Avaliação',duration:30,price:0}]};
// Escrito à mão, de forma independente do servidor: é o que o dono pediu (valores em centavos; a taxa é só um EXEMPLO marcado e nunca ativa).
const RETAIL_EXPECTED=()=>({v:1,delivery:{enabled:false,areas:[],fee:{amount:600,currency:'BRL',example:true,label:'Exemplo: R$ 6,00'},minimumOrder:{amount:0}},pickup:{enabled:true},payment:{methods:['pix_on_delivery','cash','card_on_delivery'],online:false},prescription:{policy:'pharmacist_only'}});
const WITHOUT_WHATSAPP=['inbox','agenda','stock','ai','export'];

async function boot(t){
  const dir=tmp('motobot-retail-seed-'),platform=createPlatform(dir,{noAutoStart:true,env:{},dist:path.join(ROOT,'public')}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const api=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
  const anonymous=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  return {dir,platform,base,api,anonymous,headers,masterId:platform.masterStore.one('SELECT id FROM users').id};
}
const body=async(response,status=200)=>{const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;};
const errorOf=async(response,status=400)=>{const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data.error;};
const seed=(world,options={})=>seedDrogariaNacional({platform:world.platform,actor:world.masterId,...options});
const row=world=>world.platform.masterStore.one('SELECT * FROM workshops WHERE slug=?',SLUG);
const storeOf=world=>world.platform.getRuntime(row(world).id).store;
const page=(world,suffix=PAGE)=>fetch(world.base+suffix);
async function tenantSession(world,company,email,role){
  await body(await world.api(`/workshops/${company.id}/users`,'POST',{name:'Pessoa '+role,email,password:PASSWORD,role}));
  const login=await fetch(`${world.base}/w/${company.slug}/api/login`,{method:'POST',headers:{'Content-Type':'application/json',Origin:world.base},body:JSON.stringify({email,password:PASSWORD})});
  assert.equal(login.status,200);
  return login.headers.get('set-cookie').split(';')[0];
}
const tenantApi=(world,slug,cookie,url,method='GET',payload)=>fetch(`${world.base}/w/${slug}${url}`,{method,headers:{'Content-Type':'application/json',Origin:world.base,Cookie:cookie},body:payload===undefined?undefined:JSON.stringify(payload)});
const tableCount=(store,name)=>store.one("SELECT name FROM sqlite_master WHERE type='table' AND name=?",name)?store.one(`SELECT COUNT(*) n FROM ${name}`).n:null;

// Leitura do HTML entregue: só o que a pessoa vê (ou lê com leitor de tela), sem CSS nem marcação.
const style=html=>/<style>([\s\S]*?)<\/style>/.exec(html)[1];
const decode=v=>v.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'");
const visible=html=>decode(html.replace(/<style>[\s\S]*?<\/style>/g,' ').replace(/<[^>]+>/g,' ')).replace(/\s+/g,' ').trim();
const readable=html=>[visible(html),...[...html.matchAll(/\balt="([^"]*)"/g)].map(m=>decode(m[1])),decode(/<meta name="description" content="([^"]*)"/.exec(html)?.[1]||'')].join(' | ');
const tags=html=>[...new Set([...html.matchAll(/<([a-z][a-z0-9]*)/gi)].map(m=>m[1].toLowerCase()))];
// Contraste calculado aqui (WCAG 2.x), de forma independente do servidor.
const channel=v=>{const x=v/255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;};
const luminance=hex=>{const n=parseInt(hex.slice(1),16);return 0.2126*channel(n>>16)+0.7152*channel((n>>8)&255)+0.0722*channel(n&255);};
const ratio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
const vars=css=>Object.fromEntries([...(/:root\{([^}]*)\}/.exec(css)?.[1]||'').matchAll(/(--[\w-]+):\s*([^;]+)/g)].map(m=>[m[1],m[2].trim()]));
const resolve=(value,v)=>{const m=/var\((--[\w-]+)\)/.exec(value);return m?v[m[1]]:value.match(/#[0-9a-f]{6}\b/i)?.[0];};
const rulesOf=css=>[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m=>({selector:m[1].trim(),declarations:Object.fromEntries(m[2].split(';').map(d=>d.trim()).filter(Boolean).map(d=>[d.slice(0,d.indexOf(':')).trim(),d.slice(d.indexOf(':')+1).trim()]))}));
const declared=(css,selector,property)=>{const found=rulesOf(css).find(r=>r.selector===selector&&r.declarations[property]);assert.ok(found,`regra não encontrada: ${selector} { ${property} }`);return found.declarations[property];};
const png=file=>{const data=fs.readFileSync(file);assert.equal(data.subarray(1,4).toString('latin1'),'PNG');return {width:data.readUInt32BE(16),height:data.readUInt32BE(20),data};};
// Todo campo preenchido: nenhum texto vazio, nulo, lista vazia (exceto as permitidas por desenho) ou número inválido.
function emptyPaths(value,at='',allowed=[]){
  if(value===null||value===undefined)return [at];
  if(typeof value==='string')return value.trim()===''?[at]:[];
  if(typeof value==='number')return Number.isFinite(value)?[]:[at];
  if(typeof value==='boolean')return [];
  if(Array.isArray(value))return value.length===0?(allowed.includes(at)?[]:[at]):value.flatMap((v,i)=>emptyPaths(v,`${at}[${i}]`,allowed));
  const keys=Object.keys(value);
  return keys.length===0?[at]:keys.flatMap(k=>emptyPaths(value[k],at?`${at}.${k}`:k,allowed));
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. Esquema settings.retail (v1, estrito)
// ---------------------------------------------------------------------------------------------------------------------
test('retail: o formato pedido é aceito como está; a taxa de R$ 6,00 é um EXEMPLO marcado e a entrega por área fica desligada',()=>{
  const parsed=parseRetail(RETAIL_EXPECTED());
  assert.deepEqual(parsed,RETAIL_EXPECTED());
  assert.equal(parsed.delivery.enabled,false);
  assert.equal(parsed.delivery.fee.example,true);
  assert.equal(parsed.delivery.fee.amount,600);
  assert.equal(parsed.delivery.fee.label,'Exemplo: R$ 6,00');
  assert.deepEqual(parsed.delivery.areas,[]);
  assert.equal(parsed.payment.online,false);
  assert.deepEqual([...PAYMENT_METHODS],['pix_on_delivery','cash','card_on_delivery']);
  // Texto com espaços e quebras é normalizado; a entrada não é alterada.
  const input=RETAIL_EXPECTED();input.delivery.fee.label='  Exemplo:   R$ 6,00\n';
  assert.equal(parseRetail(input).delivery.fee.label,'Exemplo: R$ 6,00');
  assert.equal(input.delivery.fee.label,'  Exemplo:   R$ 6,00\n');
});

test('retail: esquema estrito — chave desconhecida, versão errada, tipos errados e valores fora do permitido são recusados em português',()=>{
  const mutate=fn=>{const v=RETAIL_EXPECTED();fn(v);return v;};
  const cases=[
    [mutate(v=>{v.extra=1;}),/campo não permitido/i],[mutate(v=>{v.delivery.extra=1;}),/campo não permitido/i],[mutate(v=>{v.payment.pix='x';}),/campo não permitido/i],
    [mutate(v=>{v.v=2;}),/v:1/],[mutate(v=>{delete v.v;}),/v:1|obrigat/i],
    [mutate(v=>{delete v.delivery;}),/obrigat/i],[mutate(v=>{delete v.pickup;}),/obrigat/i],[mutate(v=>{delete v.payment;}),/obrigat/i],[mutate(v=>{delete v.prescription;}),/obrigat/i],
    [mutate(v=>{v.delivery.enabled='false';}),/true ou false/i],[mutate(v=>{v.pickup.enabled=1;}),/true ou false/i],
    [mutate(v=>{v.delivery.fee.amount=-1;}),/centavos|inteiro|valor/i],[mutate(v=>{v.delivery.fee.amount=6.5;}),/inteiro/i],[mutate(v=>{v.delivery.fee.amount='600';}),/centavos|inteiro/i],[mutate(v=>{v.delivery.fee.amount=Number.NaN;}),/centavos|inteiro|formato/i],[mutate(v=>{v.delivery.fee.amount=1e12;}),/valor|máximo/i],
    [mutate(v=>{v.delivery.minimumOrder.amount=-5;}),/centavos|inteiro|valor/i],[mutate(v=>{v.delivery.fee.currency='USD';}),/BRL/],
    [mutate(v=>{v.delivery.fee.example='sim';}),/true ou false/i],[mutate(v=>{v.delivery.fee.label='';}),/preencha/i],[mutate(v=>{v.delivery.fee.label='<b>Exemplo</b>';}),/HTML|marcação/i],[mutate(v=>{v.delivery.fee.label='Exemplo '+'x'.repeat(80);}),/longo demais/i],
    [mutate(v=>{v.delivery.areas=[{name:'',fee:500}];}),/preencha/i],[mutate(v=>{v.delivery.areas=[{name:'Asa Sul',fee:-1}];}),/centavos|inteiro|valor/i],[mutate(v=>{v.delivery.areas=[{name:'Asa Sul',fee:500,extra:1}];}),/campo não permitido/i],
    [mutate(v=>{v.delivery.areas=[{name:'Asa Sul',fee:500},{name:'asa sul',fee:600}];}),/repetid/i],[mutate(v=>{v.delivery.areas=Array.from({length:51},(_,i)=>({name:'Área '+i,fee:100}));}),/no máximo/i],[mutate(v=>{v.delivery.areas='Asa Sul';}),/formato|lista/i],
    [mutate(v=>{v.payment.methods=[];}),/pelo menos|ao menos|forma de pagamento/i],[mutate(v=>{v.payment.methods=['bitcoin'];}),/forma de pagamento|não aceit/i],[mutate(v=>{v.payment.methods=['cash','cash'];}),/repetid/i],[mutate(v=>{v.payment.methods='cash';}),/formato|lista|forma de pagamento/i],
    [mutate(v=>{v.payment.online=true;}),/online/i],[mutate(v=>{v.prescription.policy='livre';}),/receita/i],[mutate(v=>{v.prescription.policy='';}),/receita/i]
  ];
  for(const [input,expected] of cases){
    let message='';try{parseRetail(input);}catch(e){message=e.message;}
    assert.match(message,/^Regras da drogaria: /,JSON.stringify(input)+' -> '+message);
    assert.match(message,expected,JSON.stringify(input)+' -> '+message);
    assert.doesNotMatch(message,/\bundefined\b|ZodError|\[object|invalid_type|Invalid input/i,message);
  }
  for(const bad of [null,undefined,[],'texto',42,true])assert.throws(()=>parseRetail(bad),/Regras da drogaria: /,String(bad));
});

test('retail: a taxa de exemplo nunca é ativa — marcada como exemplo, o rótulo diz "Exemplo" e a entrega não pode ser ligada com ela',()=>{
  const mutate=fn=>{const v=RETAIL_EXPECTED();fn(v);return v;};
  assert.throws(()=>parseRetail(mutate(v=>{v.delivery.fee.label='R$ 6,00';})),/Regras da drogaria: .*Exemplo/i,'exemplo sem o rótulo "Exemplo"');
  assert.throws(()=>parseRetail(mutate(v=>{v.delivery.enabled=true;v.delivery.areas=[{name:'Asa Sul',fee:600}];})),/exemplo/i,'entrega ligada com taxa de exemplo');
  assert.throws(()=>parseRetail(mutate(v=>{v.delivery.enabled=true;v.delivery.fee.example=false;v.delivery.fee.label='R$ 6,00';})),/área/i,'entrega ligada sem nenhuma área');
  const real=mutate(v=>{v.delivery.enabled=true;v.delivery.fee={amount:700,currency:'BRL',example:false,label:'R$ 7,00'};v.delivery.areas=[{name:'Asa Sul',fee:700},{name:'Asa Norte',fee:900}];v.delivery.minimumOrder.amount=3000;});
  const parsed=parseRetail(real);
  assert.equal(parsed.delivery.enabled,true);assert.equal(parsed.delivery.fee.example,false);assert.deepEqual(parsed.delivery.areas.map(a=>a.name),['Asa Sul','Asa Norte']);
  // Retirada desligada e só dinheiro também são configuráveis dentro do enum.
  const other=mutate(v=>{v.pickup.enabled=false;v.payment.methods=['cash'];});
  assert.deepEqual(parseRetail(other).payment.methods,['cash']);
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. O seed (função pura sobre a plataforma)
// ---------------------------------------------------------------------------------------------------------------------
test('seed: cria a empresa pelo MESMO caminho da "Nova empresa" (mesma função, segmento nos dois lugares), sem WhatsApp, ativa e sem expirar',async t=>{
  const world=await boot(t);
  const calls=[];
  const spy={...world.platform,provision:input=>{calls.push(input);return world.platform.provision(input);}};
  const result=seedDrogariaNacional({platform:spy,actor:world.masterId});
  assert.equal(calls.length,1,'provision (a função da Nova empresa) foi chamada exatamente uma vez');
  assert.deepEqual({name:calls[0].name,slug:calls[0].slug,segment:calls[0].segment,status:calls[0].status,trial_ends_on:calls[0].trial_ends_on},{name:'Drogaria Nacional',slug:SLUG,segment:'drogaria',status:'active',trial_ends_on:null});
  assert.equal(result.created,true);assert.equal(result.slug,SLUG);assert.equal(result.url,PAGE);assert.equal(result.noindex,true);assert.equal(result.published,true);
  assert.deepEqual(Object.keys(result.company).filter(k=>['id','name','segment','plan','status'].includes(k)).sort(),['id','name','plan','segment','status']);
  assert.equal(result.company.name,'Drogaria Nacional');assert.equal(result.company.segment,'drogaria');assert.equal(result.company.status,'active');
  const stored=row(world);
  assert.equal(stored.name,'Drogaria Nacional');assert.equal(stored.segment,'drogaria','segmento na lista do mestre');
  assert.equal(storeOf(world).settings().business.segment,'drogaria','segmento nas configurações da empresa');
  assert.equal(storeOf(world).publicSettings().profile.segment,'drogaria');
  assert.equal(stored.status,'active');assert.equal(stored.trial_ends_on,null,'sem fim de teste: a demonstração não expira sozinha');assert.equal(stored.plan_exempt,0);assert.equal(stored.monthly,0);assert.equal(stored.setup_fee,0);
  const plan=world.platform.plans.get(stored.plan_id);
  assert.ok(plan&&plan.active);assert.equal(plan.public_signup,false,'não é o plano do cadastro aberto');assert.equal(plan.trial_days,0);
  assert.deepEqual(plan.modules,WITHOUT_WHATSAPP);assert.ok(!plan.modules.includes('whatsapp'),'plano sem o módulo WhatsApp');assert.ok(!plan.modules.some(module=>['workshop','maintenance','campaigns','insights'].includes(module)),'a drogaria não recebe módulos e ferramentas de oficina/comercial');assert.ok(!JSON.parse(stored.modules_json).includes('whatsapp'));
  assert.equal(world.platform.masterStore.all('SELECT id FROM platform_charges WHERE workshop_id=?',stored.id).length,0,'nenhuma cobrança lançada');
  assert.equal(world.platform.masterStore.all('SELECT id FROM workshops WHERE slug=?',SLUG).length,1);
});

test('seed: o resultado é idêntico ao de cadastrar a empresa pelo formulário da "Nova empresa" com o mesmo plano',async t=>{
  const world=await boot(t);
  seed(world);
  const seeded=row(world);
  const viaForm=await body(await world.api('/workshops','POST',{name:'Drogaria Formulário',slug:'drogaria-formulario',joined_on:today(),plan_id:seeded.plan_id,segment:'drogaria'}));
  const formRow=world.platform.masterStore.one('SELECT * FROM workshops WHERE id=?',viaForm.id);
  for(const key of ['segment','status','plan_id','plan_name','monthly','setup_fee','modules_json','trial_ends_on','plan_exempt'])assert.equal(seeded[key],formRow[key],key);
  assert.equal(world.platform.getRuntime(viaForm.id).store.settings().business.segment,storeOf(world).settings().business.segment);
  // A mesma validação: endereço repetido é recusado por provision, e o seed nunca duplica.
  assert.throws(()=>world.platform.provision({name:'Outra',slug:SLUG,joined_on:today(),plan_id:seeded.plan_id,segment:'drogaria',trial_ends_on:null}),/endereço/i);
});

test('seed: aplica o modelo "drogaria-nacional" em settings.presentation e as regras em settings.retail (fora de business e de presentation)',async t=>{
  const world=await boot(t);
  const result=seed(world),settings=storeOf(world).settings();
  assert.deepEqual(settings.presentation,parsePresentation(presetContent('drogaria-nacional',{name:'Drogaria Nacional'})));
  assert.deepEqual(settings.retail,RETAIL_EXPECTED());
  assert.equal(settings.welcome,'Olá! Sou a Lara, atendente virtual da Drogaria Nacional. Como posso ajudar com seu pedido?');
  assert.deepEqual(result.retail,RETAIL_EXPECTED());
  assert.equal(settings.presentation.retail,undefined);assert.equal(settings.business.retail,undefined);assert.equal(settings.business.presentation,undefined);assert.deepEqual(Object.keys(settings.business),['segment']);
  const p=settings.presentation;
  assert.equal(p.brand.name,'Drogaria Nacional');assert.equal(p.robots,'noindex');
  assert.deepEqual({primary:p.brand.colors.primary,accent:p.brand.colors.accent,focus:p.brand.colors.focus,onPrimary:p.brand.colors.onPrimary},{primary:'#094606',accent:'#FCC705',focus:'#092B7A',onPrimary:'#FFFFFF'});
  assert.equal(p.hero.cta.url,'https://wa.me/5561982775972');assert.equal(p.contact.whatsappLabel,'WhatsApp (61) 9-8277-5972');
  assert.match(p.brand.logo.src,/^\/brand\/drogaria-nacional\/logo-drogaria-nacional-\d+\.png$/);
  assert.equal(p.offer.title,'Faça seu pedido');
});

test('seed: nenhum campo obrigatório fica vazio (presentation e retail), cada campo do esquema está preenchido',async t=>{
  const world=await boot(t);
  seed(world);
  const settings=storeOf(world).settings();
  assert.deepEqual(emptyPaths(settings.presentation,'presentation'),[]);
  assert.deepEqual(emptyPaths(settings.retail,'retail',['retail.delivery.areas']),[],'única lista vazia permitida: delivery.areas, porque a entrega está desligada');
  // Tudo o que o esquema pede, mais os opcionais que a demonstração usa, está presente.
  assert.deepEqual(Object.keys(settings.presentation).sort(),['benefits','brand','client','contact','footer','hero','offer','robots','safety','steps','v']);
  assert.deepEqual(Object.keys(settings.presentation.brand).sort(),['colors','logo','name','tagline']);
  assert.deepEqual(Object.keys(settings.presentation.brand.colors).sort(),['accent','accentOn','bg','focus','ink','link','onPrimary','primary']);
  assert.equal(settings.presentation.steps.length,3);assert.ok(settings.presentation.benefits.length>=1);
  assert.deepEqual(Object.keys(settings.retail).sort(),['delivery','payment','pickup','prescription','v']);
  assert.deepEqual(Object.keys(settings.retail.delivery).sort(),['areas','enabled','fee','minimumOrder']);
  assert.ok(settings.name&&settings.name.trim());
});

test('seed: catálogo inicial editável sem criar cliente, pedido, conversa nem usuário',async t=>{
  const world=await boot(t);
  const mastersBefore=world.platform.masterStore.one('SELECT COUNT(*) n FROM users').n;
  seed(world);
  const store=storeOf(world);
  for(const table of ['users','sessions','customers','parts','reservations','quotes','orders','appointments','conversations','messages','jobs'])assert.equal(tableCount(store,table),0,`${table} deve existir e estar vazia`);
  assert.equal(tableCount(store,'products'),6,'seis produtos iniciais editáveis');
  for(const table of ['vehicles','consents','lgpd_requests'])assert.ok([null,0].includes(tableCount(store,table)),`${table} deve estar vazia`);
  assert.equal(world.platform.masterStore.one('SELECT COUNT(*) n FROM users').n,mastersBefore,'nenhum usuário do mestre criado');
  assert.equal(tableCount(store,'retail_orders'),0,'nenhum pedido inicial');
  const settings=store.settings();
  assert.ok(!Object.keys(settings).some(k=>/^retention/.test(k)),'LGPD_TOOLS continua desligada: nenhuma chave de retenção');
  assert.equal(settings.demoWhatsApp,false);
});

test('seed: reutiliza o plano de demonstração, não toca nos planos existentes e recusa um plano com WhatsApp, inativo ou com adesão',async t=>{
  const world=await boot(t);
  const before=world.platform.plans.list();
  seed(world);
  const afterFirst=world.platform.plans.list();
  assert.equal(afterFirst.length,before.length+1,'um plano novo, pelo caminho existente do catálogo');
  for(const p of before)assert.deepEqual(afterFirst.find(x=>x.id===p.id),p,'planos existentes intactos (inclusive o do cadastro aberto)');
  const planId=row(world).plan_id,plansAfterSeed=world.platform.plans.list().length;
  seed(world);
  assert.equal(world.platform.plans.list().length,plansAfterSeed);assert.equal(row(world).plan_id,planId);
  // Plano de mesmo nome já existente (antes do seed): é reaproveitado se for adequado.
  const other=await boot(t);
  const existing=other.platform.plans.create({name:'Demonstração sem WhatsApp',monthly:0,setup_fee:0,trial_days:0,modules:['inbox','stock']});
  const count=other.platform.plans.list().length;
  seed(other);
  assert.equal(other.platform.plans.list().length,count);assert.equal(row(other).plan_id,existing.id);
  for(const [label,input] of [['com WhatsApp',{modules:['inbox','whatsapp']}],['com adesão',{setup_fee:5000}],['inativo',{active:false}]]){
    const bad=await boot(t);
    bad.platform.plans.create({name:'Demonstração sem WhatsApp',monthly:0,setup_fee:0,trial_days:0,modules:['inbox'],...input});
    assert.throws(()=>seed(bad),/plano.*Demonstração sem WhatsApp/i,label);
    assert.equal(row(bad),undefined,label+': nada criado');
  }
});

test('seed: é idempotente — a segunda execução diz "já existe", devolve o estado e não escreve nada (nem na auditoria)',async t=>{
  const world=await boot(t);
  const first=seed(world);
  const store=storeOf(world),snapshot=JSON.stringify(store.settings()),companyBefore=JSON.stringify(row(world));
  const auditBefore=store.one('SELECT COUNT(*) n FROM audit').n,masterAuditBefore=world.platform.masterStore.one('SELECT COUNT(*) n FROM audit').n;
  const second=seed(world);
  assert.equal(first.created,true);assert.equal(second.created,false);assert.equal(second.slug,SLUG);assert.equal(second.url,PAGE);assert.equal(second.published,true);assert.equal(second.noindex,true);
  assert.equal(second.company.id,first.company.id);assert.match(second.message,/já existe/i);assert.deepEqual(second.applied,[]);
  assert.equal(JSON.stringify(store.settings()),snapshot,'configuração idêntica');assert.equal(JSON.stringify(row(world)),companyBefore);
  assert.equal(store.one('SELECT COUNT(*) n FROM audit').n,auditBefore);assert.equal(world.platform.masterStore.one('SELECT COUNT(*) n FROM audit').n,masterAuditBefore);
  assert.equal(world.platform.masterStore.all('SELECT id FROM workshops WHERE slug=?',SLUG).length,1);
  assert.deepEqual(seed(world,{reapply:false}).applied,[]);
});

test('seed: não sobrescreve o que o mestre editou; só reapply:true reaplica o modelo e as regras, e isso é auditado',async t=>{
  const world=await boot(t);
  seed(world);
  const id=row(world).id,current=storeOf(world).settings();
  const edited={...current.presentation,hero:{...current.presentation.hero,headline:'Título editado pelo mestre para a reunião'}};
  const retailEdited=RETAIL_EXPECTED();retailEdited.delivery.minimumOrder.amount=2500;
  await body(await world.api(`/workshops/${id}/settings`,'PATCH',{presentation:edited,retail:retailEdited}));
  const store=storeOf(world);
  assert.equal(store.settings().presentation.hero.headline,'Título editado pelo mestre para a reunião');
  const kept=seed(world);
  assert.equal(kept.created,false);assert.deepEqual(kept.applied,[]);
  assert.equal(store.settings().presentation.hero.headline,'Título editado pelo mestre para a reunião','o seed não sobrescreve');assert.equal(store.settings().retail.delivery.minimumOrder.amount,2500);
  assert.equal(kept.retail.delivery.minimumOrder.amount,2500,'o estado devolvido é o editado');
  const again=seed(world,{reapply:true});
  assert.equal(again.created,false);assert.deepEqual([...again.applied].sort(),['presentation','retail','welcome']);assert.match(again.message,/reaplic/i);
  assert.deepEqual(store.settings().presentation,parsePresentation(presetContent('drogaria-nacional',{name:'Drogaria Nacional'})));assert.deepEqual(store.settings().retail,RETAIL_EXPECTED());
  // Auditoria nas duas trilhas, só com códigos que o painel já sabe nomear.
  const reapplied=store.all("SELECT actor,action,entity FROM audit WHERE entity LIKE 'reapply:%'");
  assert.equal(reapplied.length,1);assert.equal(reapplied[0].action,'presentation_preset_applied');assert.equal(reapplied[0].actor,world.masterId);assert.equal(reapplied[0].entity,'reapply:drogaria-nacional');
  assert.equal(world.platform.masterStore.all('SELECT action,entity FROM audit WHERE entity=?',`${id}:reapply:drogaria-nacional`).length,1,'também na trilha do mestre');
  assert.ok(store.all('SELECT action,entity FROM audit').filter(e=>e.action==='settings_saved'&&e.entity==='retail').length>=2,'regras reaplicadas ficam registradas');
  assert.equal(auditLabel('presentation_preset_applied'),'Modelo de apresentação aplicado');
  assert.equal(auditDetail('presentation_preset_applied','reapply:drogaria-nacional'),'Modelo: Drogaria Nacional (com a marca do cliente)');
});

test('seed: criação e primeira aplicação são auditadas com códigos já traduzidos no painel, nas duas trilhas, com o ator',async t=>{
  const world=await boot(t);
  const result=seed(world),id=result.company.id,store=storeOf(world);
  const master=world.platform.masterStore.all('SELECT actor,action,entity FROM audit');
  assert.ok(master.some(e=>e.action==='workshop_created'&&e.entity===id&&e.actor===world.masterId),'empresa criada');
  assert.ok(master.some(e=>e.action==='plan_created'&&e.actor===world.masterId),'plano de demonstração criado');
  assert.ok(master.some(e=>e.action==='presentation_preset_applied'&&e.entity===`${id}:drogaria-nacional`),'modelo aplicado (mestre)');
  assert.ok(master.some(e=>e.action==='settings_saved'&&e.entity===`${id}:retail`),'regras gravadas (mestre)');
  const company=store.all('SELECT actor,action,entity FROM audit');
  assert.ok(company.some(e=>e.action==='presentation_preset_applied'&&e.entity==='drogaria-nacional'&&e.actor===world.masterId));assert.ok(company.some(e=>e.action==='settings_saved'&&e.entity==='retail'));
  for(const e of [...master,...company])assert.notEqual(auditLabel(e.action),'Evento do sistema',e.action+' precisa de rótulo em português');
  assert.equal(auditDetail('presentation_preset_applied','drogaria-nacional'),'Modelo: Drogaria Nacional (com a marca do cliente)');
  assert.ok(!JSON.stringify([...master,...company]).match(/senha|password|token|aiKey/i),'a auditoria não carrega segredos');
});

test('seed: empresa já existente — completa só o que falta, nunca sobrescreve, e recusa um endereço que pertence a outro segmento',async t=>{
  const world=await boot(t);
  const plan=world.platform.plans.create({name:'Plano qualquer',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  // Empresa criada à mão (sem apresentação e sem regras): o seed preenche o que está ausente.
  const company=world.platform.provision({name:'Drogaria Nacional',slug:SLUG,joined_on:today(),plan_id:plan.id,segment:'drogaria',trial_ends_on:null});
  const filled=seed(world);
  assert.equal(filled.created,false);assert.deepEqual([...filled.applied].sort(),['presentation','retail']);assert.equal(filled.company.id,company.id);assert.equal(row(world).plan_id,plan.id,'o plano da empresa existente não é trocado');
  // Só a apresentação foi editada e as regras foram removidas: o seed devolve as regras e mantém a apresentação editada.
  const edited={...storeOf(world).settings().presentation,footer:{text:'Rodapé editado.'}};
  await body(await world.api(`/workshops/${company.id}/settings`,'PATCH',{presentation:edited,retail:null}));
  assert.equal(storeOf(world).settings().retail,null);
  const partial=seed(world);
  assert.deepEqual(partial.applied,['retail']);assert.equal(storeOf(world).settings().presentation.footer.text,'Rodapé editado.');assert.deepEqual(storeOf(world).settings().retail,RETAIL_EXPECTED());
  // Endereço ocupado por uma oficina: recusado, nada é alterado.
  const other=await boot(t);
  const op=other.platform.plans.create({name:'Plano oficina',monthly:100,setup_fee:0,trial_days:0,modules:['inbox']});
  other.platform.provision({name:'Oficina que tomou o endereço',slug:SLUG,joined_on:today(),plan_id:op.id,trial_ends_on:null});
  const snapshot=JSON.stringify(storeOf(other).settings());
  assert.throws(()=>seed(other),/não é do segmento Drogaria/i);assert.throws(()=>seed(other,{reapply:true}),/não é do segmento Drogaria/i);
  assert.equal(JSON.stringify(storeOf(other).settings()),snapshot);assert.equal(row(other).name,'Oficina que tomou o endereço');
});

test('seed: o argumento reapply só aceita true/false',async t=>{
  const world=await boot(t);
  for(const bad of ['true',1,0,null,{},[]])assert.throws(()=>seed(world,{reapply:bad}),/reapply/,String(bad));
  assert.equal(row(world),undefined,'nada foi criado');
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. A página pública, vinda do seed
// ---------------------------------------------------------------------------------------------------------------------
test('página: abre sem login com catálogo inicial e CTA para o WhatsApp próprio da loja',async t=>{
  const world=await boot(t);
  seed(world);
  storeOf(world).saveSettings({phone:'61982775972'});
  const response=await page(world);
  assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/text\/html/);assert.match(response.headers.get('cache-control')||'',/no-store/);
  const html=await response.text(),css=style(html),text=readable(html);
  // Nome.
  assert.match(html,/<title>Drogaria Nacional — Atendimento pelo WhatsApp<\/title>/);assert.match(html,/<span class="brand">Drogaria Nacional<\/span>/);assert.match(html,/<h1 id="titulo">Encontre seus produtos e faça seu pedido pelo WhatsApp<\/h1>/);
  assert.ok(visible(html).includes('Drogaria Nacional'));
  // Logo: caminho /brand/drogaria-nacional/ (sob o prefixo da empresa), arquivo existente, PNG quadrado com as dimensões declaradas.
  const srcs=[...html.matchAll(/<img [^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]);
  assert.ok(srcs.length>=2,'logo no topo e na chamada principal');
  for(const src of srcs){
    assert.match(src,/^\/w\/drogaria-nacional\/brand\/drogaria-nacional\/logo-drogaria-nacional-\d+\.png$/);
    const file=path.join(ROOT,'public',src.replace('/w/'+SLUG,'')),image=png(file);
    assert.ok(fs.existsSync(file),src);assert.equal(image.width,image.height);assert.ok(image.width>=128);
  }
  const widths=[...html.matchAll(/(\/w\/drogaria-nacional\/brand\/drogaria-nacional\/logo-drogaria-nacional-(\d+)\.png) (\d+)w/g)];
  assert.deepEqual(widths.map(m=>m[3]),['128','256','420','128','256','420'],'preload e hero com o mesmo srcset');
  for(const [, src, size, declaredWidth] of widths){assert.equal(png(path.join(ROOT,'public',src.replace('/w/'+SLUG,''))).width,Number(size));assert.equal(size,declaredWidth);}
  assert.match(html,/alt="Logo da Drogaria Nacional: círculo amarelo com o nome em verde"/);assert.match(html,/<img [^>]*alt=""/,'o logo do topo é decorativo (o nome já está ao lado)');
  const served=await fetch(world.base+srcs[0]);assert.equal(served.status,200);assert.match(served.headers.get('content-type'),/image\/png/);assert.deepEqual(Buffer.from(await served.arrayBuffer()),fs.readFileSync(path.join(ROOT,'public',srcs[0].replace('/w/'+SLUG,''))));
  // Cores no CSS entregue.
  const v=vars(css);
  assert.equal(v['--primary'],'#094606');assert.equal(v['--accent'],'#FCC705');assert.equal(v['--focus'],'#092B7A');assert.equal(v['--on-primary'],'#FFFFFF');
  for(const color of ['#FCC705','#094606','#092B7A'])assert.ok(css.includes(color),color);
  // Botão primário: verde com texto branco; o amarelo nunca é cor de texto sobre fundo claro.
  assert.equal(resolve(declared(css,'.btn','background'),v),'#094606');assert.equal(resolve(declared(css,'.btn','color'),v),'#FFFFFF');
  assert.ok(ratio('#FFFFFF','#094606')>=4.5,'texto branco sobre verde: '+ratio('#FFFFFF','#094606').toFixed(2));
  const accentText=rulesOf(css).filter(r=>(r.declarations.color||'').includes('var(--accent)')).map(r=>r.selector);
  assert.deepEqual(accentText,['.on-primary h2'],'amarelo como texto só sobre o verde');
  const accentBackground=rulesOf(css).filter(r=>Object.entries(r.declarations).some(([k,val])=>/^background/.test(k)&&val.includes('var(--accent)'))).map(r=>r.selector);
  assert.deepEqual(accentBackground,['.on-accent'],'amarelo como fundo só na faixa da oferta, com texto escuro');
  assert.equal(resolve(declared(css,'.on-accent','color'),v),'#1A1A1A');assert.ok(ratio('#1A1A1A','#FCC705')>=4.5);assert.ok(ratio('#FCC705','#094606')>=4.5,'amarelo sobre verde: '+ratio('#FCC705','#094606').toFixed(2));
  assert.ok(ratio('#092B7A',v['--bg'])>=3,'anel de foco azul sobre o fundo');
  // CTA só WhatsApp.
  assert.match(html,/<a class="btn" href="https:\/\/wa\.me\/5561982775972\?text=/);assert.match(html,/>Peça pelo WhatsApp<\/a>/);assert.ok(text.includes('Produtos'));assert.ok(text.includes('Fralda descartável tamanho M'));assert.ok(text.includes('(61) 9-8277-5972'));
  const links=[...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map(m=>m[1]);
  for(const href of links)assert.ok(/^https:\/\/wa\.me\/5561982775972(?:\?text=.*)?$|^https:\/\/www\.instagram\.com\/(kodexsoftwarehouse|drogarianacionaldf)\/$|^#conteudo$|^\/[\w\/-]+$/.test(href),'link inesperado: '+href);
  assert.ok(!links.some(h=>/^(mailto|tel):/.test(h)),'sem e-mail nem telefone clicável: o único canal é o WhatsApp');
  // Celular e desktop: viewport, imagens fluidas, contêiner centrado e ajuste a partir de 640 px.
  assert.match(html,/<meta name="viewport" content="width=device-width,initial-scale=1">/);assert.match(css,/img\{max-width:100%;height:auto/);assert.match(css,/\.wrap\{max-width:960px;margin:0 auto/);assert.match(css,/@media \(min-width:640px\)/);assert.match(html,/sizes="\(max-width:639px\) 160px, 200px"/);
  assert.match(declared(css,'.btn','min-height'),/^48px$/,'alvo de toque confortável no celular');
});

test('página: sem formulário nem conteúdo de oficina; produtos e preços vêm do catálogo',async t=>{
  const world=await boot(t);
  seed(world);
  const html=await (await page(world)).text(),text=readable(html);
  for(const forbidden of ['form','input','textarea','select','button','script','iframe','object','embed','video','audio'])assert.ok(!tags(html).includes(forbidden),'<'+forbidden+'> não pode existir');
  for(const link of html.match(/<link\b[^>]*>/g)||[])assert.match(link,/^<link rel="preload" as="image" href="\/(?:w\/[a-z0-9-]+\/)?brand\//,'link só preload da logo, mesma origem: '+link);
  assert.doesNotMatch(html,/\son[a-z]+=|javascript:|<script|style="/i,'sem manipuladores de evento nem estilo em linha');
  assert.doesNotMatch(html,/moto|oficina|agend/i,'vocabulário de oficina na página');
  assert.match(text,/Produtos Dipirona 500 mg R\$ 9,90 · 20 disponíveis/,'preço e estoque conferidos pelo catálogo');
  const inventedClaim=/depoiment|avalia[cç]|estrela|★|⭐|nota \d|clientes? satisfeit|milhares|mais de|taxa|frete|entrega gr[aá]tis|entrega paga|cashback|desconto|Exemplo/i;
  assert.doesNotMatch(text,inventedClaim,'sem prova social, desconto ou taxa inventados: '+(inventedClaim.exec(text)?.[0]||''));
  assert.match(html,/<meta name="robots" content="noindex,nofollow">/,'oculta para buscadores');
  assert.doesNotMatch(html,/rel="canonical"|property="og:|application\/ld\+json|sitemap/i,'nada que convide a indexação');
  assert.doesNotMatch(html,/master@kodex|motobot_|token|senha/i);
});

test('página: a configuração do seed passa nos contrastes de todos os pares que a página desenha',async t=>{
  const world=await boot(t);
  seed(world);
  const c=storeOf(world).settings().presentation.brand.colors;
  const pairs=[['ink','bg',4.5],['link','bg',4.5],['onPrimary','primary',4.5],['primary','bg',3],['accent','primary',4.5],['accentOn','accent',4.5],['focus','bg',3]];
  for(const [fg,bg,minimum] of pairs)assert.ok(ratio(c[fg],c[bg])>=minimum,`${fg} sobre ${bg}: ${ratio(c[fg],c[bg]).toFixed(2)} < ${minimum}`);
});

test('página: não é bloqueada com o plano escolhido — 90 dias depois ainda abre; um teste vencido ou a suspensão (comportamento existente) a bloqueariam',async t=>{
  const world=await boot(t);
  seed(world);
  const id=row(world).id;
  assert.equal((await page(world)).status,200);
  // Controle: o bloqueio existente continua valendo para quem expira ou é suspenso (o seed não muda isso).
  world.platform.update(id,{trial_ends_on:'2000-01-01'});assert.equal((await page(world)).status,403,'teste vencido bloqueia');
  world.platform.update(id,{trial_ends_on:null});assert.equal((await page(world)).status,200);
  world.platform.update(id,{status:'suspended'});assert.equal((await page(world)).status,403,'suspensa bloqueia');
  world.platform.update(id,{status:'active'});
  assert.equal(world.platform.masterStore.one('SELECT trial_ends_on FROM workshops WHERE id=?',id).trial_ends_on,null);
  const listing=await body(await world.api('/state'));
  const listed=listing.workshops.find(w=>w.slug===SLUG);
  assert.equal(listed.access,null,'sem bloqueio de acesso');assert.equal(listed.lifecycle,'active');assert.equal(listed.status,'active');
  // +90 dias no relógio: a demonstração continua aberta (sem fim de teste, não há data para vencer).
  t.mock.timers.enable({apis:['Date'],now:Date.now()+90*86400000});
  assert.ok(today()>row(world).joined_on,'o relógio avançou');
  assert.equal(world.platform.accessBlock(row(world)),'');
  assert.equal((await page(world)).status,200,'+90 dias: a página continua aberta');
  t.mock.timers.reset();
});

test('página: a empresa de oficina não vê nada disso — mesma página de sempre, sem retail e sem marca da drogaria',async t=>{
  const world=await boot(t);
  seed(world);
  const plan=world.platform.plans.create({name:'Plano oficina',monthly:100,setup_fee:0,trial_days:0,modules:['inbox','agenda']});
  const oficina=world.platform.provision({name:'Oficina Teste',slug:'oficina-teste',joined_on:today(),plan_id:plan.id,trial_ends_on:null});
  assert.equal(oficina.segment,'oficina');
  const html=await (await page(world,'/w/oficina-teste/apresentacao')).text();
  assert.doesNotMatch(html,/Drogaria|drogaria|FCC705|094606|092B7A|wa\.me\/5561982775972|\/brand\//);assert.match(html,/Agende/);assert.match(html,/Oficina Teste/);
  const settings=await body(await world.api(`/workshops/${oficina.id}/settings`));
  assert.equal(settings.retail,undefined);assert.equal(settings.presentation,undefined);
  const refused=await errorOf(await world.api(`/workshops/${oficina.id}/settings`,'PATCH',{retail:RETAIL_EXPECTED()}));
  assert.match(refused,/Drogaria/);assert.equal(world.platform.getRuntime(oficina.id).store.settings().retail,undefined,'nada gravado');
  // Mesmo com settings.retail gravado à força num tenant de oficina, a página da oficina não muda um byte.
  assert.equal(sha(renderPresentation(OFICINA_INPUT)),OFICINA_PAGE.full);assert.equal(sha(renderPresentation({settings:{},services:[]})),OFICINA_PAGE.minimal);
  const forced={...OFICINA_INPUT,settings:{...OFICINA_INPUT.settings,retail:RETAIL_EXPECTED(),presentation:storeOf(world).settings().presentation,profile:{assistantName:'Duda',segment:'oficina'},business:{segment:'oficina'}}};
  assert.equal(sha(renderPresentation(forced)),OFICINA_PAGE.full);
  // O endereço da apresentação de uma empresa que não existe continua 404.
  assert.equal((await page(world,'/w/nao-existe/apresentacao')).status,404);
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. Rotas do Painel mestre
// ---------------------------------------------------------------------------------------------------------------------
test('rota GET /master/api/demo/drogaria-nacional: estado antes e depois, só para o mestre',async t=>{
  const world=await boot(t);
  const before=await body(await world.api('/demo/drogaria-nacional'));
  assert.deepEqual(before,{exists:false,slug:SLUG,url:PAGE,published:false,noindex:true,company:null,retail:null,access:null});
  assert.deepEqual(drogariaNacionalState({platform:world.platform}),before);
  assert.equal((await world.anonymous('/demo/drogaria-nacional')).status,401);
  await body(await world.api('/demo/drogaria-nacional','POST',{}));
  const after=await body(await world.api('/demo/drogaria-nacional'));
  assert.equal(after.exists,true);assert.equal(after.published,true);assert.equal(after.url,PAGE);assert.equal(after.noindex,true);assert.equal(after.access,null);
  assert.deepEqual(after.retail,RETAIL_EXPECTED());assert.equal(after.company.name,'Drogaria Nacional');
  // Apresentação removida: existe, mas deixa de estar publicada.
  await body(await world.api(`/workshops/${after.company.id}/settings`,'PATCH',{presentation:null}));
  const unpublished=await body(await world.api('/demo/drogaria-nacional'));
  assert.equal(unpublished.exists,true);assert.equal(unpublished.published,false);
  world.platform.update(after.company.id,{status:'suspended'});
  assert.match((await body(await world.api('/demo/drogaria-nacional'))).access,/suspenso/i);
});

test('rota POST /master/api/demo/drogaria-nacional: contrato da resposta, idempotência, reapply, corpo inválido e só mestre',async t=>{
  const world=await boot(t);
  assert.equal((await world.anonymous('/demo/drogaria-nacional','POST',{})).status,401);
  assert.equal(row(world),undefined,'sem sessão do mestre nada acontece');
  const created=await body(await world.api('/demo/drogaria-nacional','POST',{}));
  assert.equal(created.created,true);assert.equal(created.slug,SLUG);assert.equal(created.url,PAGE);assert.equal(created.published,true);assert.equal(created.noindex,true);
  assert.deepEqual(Object.keys(created.company).filter(k=>['id','name','segment','plan','status'].includes(k)).sort(),['id','name','plan','segment','status']);
  assert.equal(created.company.name,'Drogaria Nacional');assert.equal(created.company.segment,'drogaria');assert.equal(created.company.status,'active');assert.equal(typeof created.company.plan,'string');assert.match(created.company.plan,/Demonstração/);
  assert.deepEqual(created.retail,RETAIL_EXPECTED());assert.ok(!JSON.stringify(created).match(/token|password|senha|aiKey|setupToken/i));
  const again=await body(await world.api('/demo/drogaria-nacional','POST'));
  assert.equal(again.created,false);assert.match(again.message,/já existe/i);assert.equal(again.company.id,created.company.id);assert.equal(again.published,true);
  const reapplied=await body(await world.api('/demo/drogaria-nacional','POST',{reapply:true}));
  assert.equal(reapplied.created,false);assert.match(reapplied.message,/reaplic/i);assert.deepEqual([...reapplied.applied].sort(),['presentation','retail','welcome']);
  assert.equal((await world.api('/demo/drogaria-nacional','POST',{reapply:false})).status,200);
  for(const bad of [{reapply:'true'},{reapply:1},{reapply:null},{outra:true},{reapply:true,x:1},[]]){
    const message=await errorOf(await world.api('/demo/drogaria-nacional','POST',bad));
    assert.match(message,/reapply/i,JSON.stringify(bad));assert.doesNotMatch(message,/ZodError|undefined|\[object/);
  }
  assert.equal(world.platform.masterStore.all('SELECT id FROM workshops WHERE slug=?',SLUG).length,1);
  // Uma pessoa da empresa (sessão do tenant) não alcança a rota: nem pelo caminho da empresa nem com o cookie dela no mestre.
  const company={id:created.company.id,slug:SLUG};
  const cookie=await tenantSession(world,company,'gerente@drogaria.test','manager');
  assert.equal((await tenantApi(world,SLUG,cookie,'/api/demo/drogaria-nacional','POST',{reapply:true})).status,404);
  assert.equal((await fetch(world.base+'/master/api/demo/drogaria-nacional',{method:'POST',headers:{...world.headers,Cookie:cookie},body:'{}'})).status,401);
  assert.equal((await fetch(world.base+'/w/'+SLUG+'/master/api/demo/drogaria-nacional',{method:'POST',headers:{...world.headers,Cookie:cookie},body:'{}'})).status,404);
});

test('rota POST: limitada como as outras rotas sensíveis do mestre (30 em 10 minutos por usuário)',async t=>{
  const world=await boot(t);
  const statuses=[];
  for(let i=0;i<32;i++)statuses.push((await world.api('/demo/drogaria-nacional','POST',{})).status);
  assert.deepEqual(statuses.slice(0,30),Array(30).fill(200));
  assert.deepEqual(statuses.slice(30),[429,429]);
  const limited=await world.api('/demo/drogaria-nacional','POST',{});
  assert.match((await limited.json()).error,/Aguarde/);
  assert.equal(world.platform.masterStore.all('SELECT id FROM workshops WHERE slug=?',SLUG).length,1);
});

test('primeiro acesso: o seed não cria usuário; quem entra no painel da empresa usa o código de ativação do mestre e define a própria senha',async t=>{
  const world=await boot(t);
  const {company}=await body(await world.api('/demo/drogaria-nacional','POST',{}));
  const session=await body(await fetch(`${world.base}/w/${SLUG}/api/session`));
  assert.equal(session.user,null);assert.equal(session.setupNeeded,true,'a empresa aguarda o primeiro acesso');
  assert.equal(session.tenant.name,'Drogaria Nacional');assert.equal(session.tenant.profile.segment,'drogaria');assert.equal(session.tenant.brand.logo.src,'/brand/drogaria-nacional/logo-drogaria-nacional-256.png');
  assert.deepEqual(session.tenant.brand.colors,{primary:'#094606',onPrimary:'#FFFFFF',accent:'#FCC705',accentOn:'#1A1A1A',ink:'#1A1A1A',bg:'#F7FAF5',link:'#094606',focus:'#092B7A'});
  const activation=await body(await world.api(`/workshops/${company.id}/activation`));
  assert.match(activation.token,/^[A-Za-z0-9_-]{16,}$/);assert.equal(activation.url,`/w/${SLUG}/`);
  assert.equal((await fetch(`${world.base}/w/${SLUG}/api/setup`,{method:'POST',headers:world.headers,body:JSON.stringify({token:'codigo-errado-123456',name:'Dono',email:'dono@drogaria.test',password:PASSWORD})})).status,400,'código errado é recusado');
  const setup=await fetch(`${world.base}/w/${SLUG}/api/setup`,{method:'POST',headers:world.headers,body:JSON.stringify({token:activation.token,name:'Dono da Drogaria',email:'dono@drogaria.test',password:PASSWORD})});
  assert.equal(setup.status,200,await setup.clone().text());
  const manager=storeOf(world).one('SELECT role,email FROM users');assert.equal(manager.role,'manager');
  const mechanic=await world.api(`/workshops/${company.id}/users`,'POST',{name:'Pessoa Mecânica',email:'mecanica@drogaria.test',password:PASSWORD,role:'mechanic'});
  assert.equal(mechanic.status,400);assert.match((await mechanic.json()).error,/Mecânico.*Drogaria/);
  const login=await fetch(`${world.base}/w/${SLUG}/api/login`,{method:'POST',headers:{'Content-Type':'application/json',Origin:world.base},body:JSON.stringify({email:'dono@drogaria.test',password:PASSWORD})});
  assert.equal(login.status,200);const managerCookie=login.headers.get('set-cookie').split(';')[0];
  const state=await body(await fetch(`${world.base}/w/${SLUG}/api/state`,{headers:{Cookie:managerCookie}}));
  assert.equal(state.settings.brand.logo.src,session.tenant.brand.logo.src);assert.equal(state.settings.brand.colors.primary,'#094606');
  assert.ok(!state.modules.some(module=>['workshop','maintenance'].includes(module)),'o estado operacional não habilita módulos de oficina');
  assert.equal((await tenantApi(world,SLUG,managerCookie,'/api/quotes')).status,403,'a rota de orçamentos também é bloqueada no servidor');
  const demoResponse=await tenantApi(world,SLUG,managerCookie,'/api/demo','POST',{});
  assert.equal(demoResponse.status,200,'o simulador da drogaria prepara os cenários próprios');
  assert.equal(storeOf(world).all('SELECT id FROM customers WHERE is_demo=1').length,3,'três cenários do simulador da drogaria, iguais ao oficial');
  assert.equal(storeOf(world).all('SELECT id FROM vehicles').length,0,'nenhum veículo do modelo da oficina');
  assert.equal(await errorOf(await world.api(`/workshops/${company.id}/activation`)),'A oficina já tem administrador.');
  assert.equal((await fetch(`${world.base}/w/${SLUG}/api/setup`,{method:'POST',headers:world.headers,body:JSON.stringify({token:activation.token,name:'Outra',email:'outra@drogaria.test',password:PASSWORD})})).status,400,'o primeiro acesso só acontece uma vez');
  // A demonstração (página pública) funciona antes e depois, sem depender de nenhum usuário.
  assert.equal((await page(world)).status,200);
});

test('acesso assistido: identidade, empresa, motivo e expiração são auditados; link expirado deixa de autenticar',async t=>{
  const world=await boot(t),{company}=seed(world);
  const issued=await body(await world.api(`/workshops/${company.id}/support-access`,'POST',{reason:'Implantar catálogo e revisar atendimento',minutes:15}));
  assert.equal(issued.company,company.name);assert.equal(issued.reason,'Implantar catálogo e revisar atendimento');assert.match(issued.url,/\?support=[a-f0-9]{64}$/);
  const access=await fetch(world.base+issued.url.split('?')[0]+'api/support/accept',{method:'POST',headers:world.headers,body:JSON.stringify({token:new URL(issued.url,world.base).searchParams.get('support')})});
  assert.equal(access.status,200);const cookie=access.headers.get('set-cookie').split(';')[0];
  const session=await body(await fetch(`${world.base}/w/${SLUG}/api/session`,{headers:{Cookie:cookie}}));assert.equal(session.user.support,true);assert.equal(session.user.supportReason,issued.reason);assert.equal(session.user.name.includes('KodeX'),true);
  assert.equal(world.platform.masterStore.one("SELECT COUNT(*) n FROM audit WHERE action='support_access_created'").n,1);
  const store=storeOf(world);assert.equal(store.one("SELECT COUNT(*) n FROM audit WHERE action='support_session_started'").n,1);
  store.run('UPDATE support_sessions SET expires_at=? WHERE id=?',new Date(Date.now()-1000).toISOString(),issued.id);
  const expired=await body(await fetch(`${world.base}/w/${SLUG}/api/session`,{headers:{Cookie:cookie}}));assert.equal(expired.user,null);
});

test('simulador ponta a ponta: dois produtos com erro de digitação, retirada, entrega, código e aviso de status',async t=>{
  const world=await boot(t),{company}=seed(world),manager=await tenantSession(world,company,'gerente@drogaria.test','manager');
  await body(await tenantApi(world,SLUG,manager,'/api/retail-settings','PATCH',{deliveryEnabled:true,deliveryFeeAmount:500,deliveryAreas:['Toda a cidade'],pickupEnabled:true}));
  const {customer_id}=await body(await tenantApi(world,SLUG,manager,'/api/demo','POST',{}));
  const send=async text=>{const result=await body(await tenantApi(world,SLUG,manager,'/api/simulator','POST',{customer_id,text}));return result.conversation_id;};
  let conversationId=await send('quero dipirina e protetor solar');
  await send('retirada');await send('confirmar');
  let messages=(await body(await tenantApi(world,SLUG,manager,`/api/conversations/${conversationId}/messages`))).messages;
  assert.ok(messages.some(m=>/Dipirona/.test(m.body)));assert.ok(messages.some(m=>/Protetor solar/.test(m.body)));
  assert.ok(messages.some(m=>/Pedido confirmado! Código DR-/.test(m.body)));
  const pickup=storeOf(world).one("SELECT * FROM retail_orders WHERE fulfillment='pickup'");assert.ok(pickup);assert.equal(storeOf(world).all('SELECT id FROM retail_order_items WHERE order_id=?',pickup.id).length,2);
  await body(await tenantApi(world,SLUG,manager,`/api/retail-orders/${pickup.id}`,'PATCH',{status:'separating'}));
  messages=(await body(await tenantApi(world,SLUG,manager,`/api/conversations/${conversationId}/messages`))).messages;
  assert.ok(messages.some(m=>m.body.includes(`Atualização do pedido ${pickup.code}: Em separação.`)));
  await send('quero vitamina');await send('entrega');await send('Rua Um, 123, Centro');await send('confirmo');
  messages=(await body(await tenantApi(world,SLUG,manager,`/api/conversations/${conversationId}/messages`))).messages;
  assert.ok(messages.some(m=>/taxa configurada de R\$\s?5,00/.test(m.body)));
  assert.ok(messages.some(m=>/Pedido confirmado! Código DR-/.test(m.body)));
  const delivery=storeOf(world).one("SELECT * FROM retail_orders WHERE fulfillment='delivery'");assert.ok(delivery);assert.equal(delivery.address,'Rua Um, 123, Centro');assert.equal(delivery.delivery_fee,500);
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. settings.retail: só o mestre edita; a empresa não vê
// ---------------------------------------------------------------------------------------------------------------------
test('settings.retail: o mestre lê e edita com o esquema estrito; valores inválidos voltam 400 em português e nada é gravado',async t=>{
  const world=await boot(t);
  const {company}=await body(await world.api('/demo/drogaria-nacional','POST',{}));
  const settings=await body(await world.api(`/workshops/${company.id}/settings`));
  assert.deepEqual(settings.retail,RETAIL_EXPECTED());
  const next=RETAIL_EXPECTED();next.delivery.minimumOrder.amount=3000;next.payment.methods=['pix_on_delivery','cash'];
  const saved=await body(await world.api(`/workshops/${company.id}/settings`,'PATCH',{retail:next}));
  assert.deepEqual(saved.retail,next);assert.deepEqual(storeOf(world).settings().retail,next);
  assert.ok(storeOf(world).all('SELECT action,entity FROM audit').some(e=>e.action==='settings_saved'&&e.entity==='retail'),'edição auditada');
  const withMutation=fn=>{const v=RETAIL_EXPECTED();fn(v);return v;};
  const bads=[
    [{...RETAIL_EXPECTED(),extra:true},/campo não permitido/i],[{...RETAIL_EXPECTED(),v:2},/v:1/],
    [withMutation(v=>{v.delivery.enabled=true;}),/exemplo|área/i],[withMutation(v=>{v.delivery.fee.amount='6';}),/inteiro|centavos/i],
    [withMutation(v=>{v.payment.methods=['cheque'];}),/forma de pagamento/i],[withMutation(v=>{v.payment.online=true;}),/online/i],[withMutation(v=>{v.prescription.policy='livre';}),/receita/i],
    ['texto',/Regras da drogaria/],[[],/Regras da drogaria/],[42,/Regras da drogaria/]
  ];
  for(const [input,expected] of bads){const message=await errorOf(await world.api(`/workshops/${company.id}/settings`,'PATCH',{retail:input}));assert.match(message,expected,JSON.stringify(input));assert.match(message,/^Regras da drogaria: /);}
  assert.deepEqual(storeOf(world).settings().retail,next,'recusas não gravam nada');
  // null remove: sem regras = comportamento atual (a página pública não muda, o estado diz que não há regras).
  const pageBefore=await (await page(world)).text();
  await body(await world.api(`/workshops/${company.id}/settings`,'PATCH',{retail:null}));
  assert.equal(storeOf(world).settings().retail,null);assert.equal(await (await page(world)).text(),pageBefore,'a página pública não depende de settings.retail');
  assert.equal((await body(await world.api('/demo/drogaria-nacional'))).retail,null);
});

test('settings.retail: gerente e atendente não editam (o Painel da empresa responde que é do mestre) e /api/state nunca devolve retail',async t=>{
  const world=await boot(t);
  const {company}=await body(await world.api('/demo/drogaria-nacional','POST',{}));
  const target={id:company.id,slug:SLUG};
  const manager=await tenantSession(world,target,'gerente@drogaria.test','manager'),attendant=await tenantSession(world,target,'atendente@drogaria.test','attendant');
  assert.equal((await tenantApi(world,SLUG,manager,'/api/settings','PATCH',{phone:'5561991234567'})).status,200,'o gerente cadastra o WhatsApp comercial da loja');
  assert.equal(storeOf(world).settings().phone,'5561991234567');
  assert.match(await (await page(world)).text(),/href="https:\/\/wa\.me\/5561991234567\?text=/,'o botão público passa a direcionar ao número da Drogaria');
  assert.equal((await tenantApi(world,SLUG,attendant,'/api/settings','PATCH',{phone:'5561990000000'})).status,403,'atendente não altera o número comercial');
  const before=JSON.stringify(storeOf(world).settings().retail);
  const attempt=RETAIL_EXPECTED();attempt.delivery.minimumOrder.amount=9999;
  assert.equal(await errorOf(await tenantApi(world,SLUG,manager,'/api/settings','PATCH',{retail:attempt})),'Esta configuração é feita no Painel mestre.');
  const attendantStatus=(await tenantApi(world,SLUG,attendant,'/api/settings','PATCH',{retail:attempt})).status;
  assert.ok(attendantStatus===400||attendantStatus===403,'atendente recusado: '+attendantStatus);
  assert.equal(JSON.stringify(storeOf(world).settings().retail),before,'nada mudou');
  // Lista branca: o estado do gerente e do atendente não traz retail (nem presentation).
  for(const cookie of [manager,attendant]){
    const state=await body(await tenantApi(world,SLUG,cookie,'/api/state'));
    assert.equal(state.settings.retail,undefined);assert.equal(state.settings.presentation,undefined);assert.ok(!JSON.stringify(state).includes('pix_on_delivery'),'nenhuma regra de retail no estado');assert.ok(!JSON.stringify(state).includes('Exemplo: R$ 6,00'));
  }
  // O perfil de equipe KodeX vê o estado "amplo" (...full): ali retail também é retirado.
  const savedEnv=process.env.KODEX_ADMIN_EMAILS;process.env.KODEX_ADMIN_EMAILS='master@kodex.test,equipe@kodex.test';t.after(()=>{if(savedEnv===undefined)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=savedEnv;});
  const admin=await tenantSession(world,target,'equipe@kodex.test','admin');
  const wide=(await body(await tenantApi(world,SLUG,admin,'/api/state'))).settings;
  assert.ok('welcome' in wide,'visão ampla da equipe KodeX');assert.equal(wide.retail,undefined);assert.ok(!JSON.stringify(wide).includes('pix_on_delivery'));
  const exported=await body(await tenantApi(world,SLUG,manager,'/api/export'));
  assert.equal(exported.settings.retail,undefined);
});

// ---------------------------------------------------------------------------------------------------------------------
// 6. CLI opcional (docker exec)
// ---------------------------------------------------------------------------------------------------------------------
test('CLI: node server/retail-seed-cli.js usa o mesmo módulo no DATA_DIR informado; é idempotente e --reapply reaplica',async t=>{
  const dir=tmp('motobot-retail-cli-');
  let platform;
  t.after(async()=>{await platform?.close();fs.rmSync(dir,{recursive:true,force:true});});
  const env={...process.env,DATA_DIR:dir};delete env.NODE_ENV;delete env.KODEX_ADMIN_EMAILS;
  const run=(...args)=>spawnSync(process.execPath,[path.join(ROOT,'server','retail-seed-cli.js'),...args],{cwd:dir,env,encoding:'utf8',timeout:120000});
  const first=run();
  assert.equal(first.status,0,first.stderr+first.stdout);
  assert.match(first.stdout,/Drogaria Nacional/);assert.match(first.stdout,/criada/i);assert.match(first.stdout,/\/w\/drogaria-nacional\/apresentacao/);assert.match(first.stdout,/noindex/);assert.match(first.stdout,/Publicada: sim/);
  assert.ok(first.stdout.includes(dir),'mostra o diretório de dados usado');
  assert.doesNotMatch(first.stdout+first.stderr,/token|senha|password/i,'nunca imprime segredos');
  const second=run();
  assert.equal(second.status,0,second.stderr+second.stdout);assert.match(second.stdout,/já existe/i);assert.doesNotMatch(second.stdout,/criada e preenchida/i);
  const third=run('--reapply');
  assert.equal(third.status,0,third.stderr+third.stdout);assert.match(third.stdout,/reaplic/i);
  const bad=run('--apagar-tudo');
  assert.equal(bad.status,1);assert.match(bad.stderr,/Opção desconhecida/i);assert.match(bad.stderr,/--reapply/);
  assert.equal(fs.existsSync(path.join(dir,'data')),false,'o diretório "data" do diretório atual não é tocado quando DATA_DIR é informado');
  platform=createPlatform(dir,{noAutoStart:true,env:{}});
  const stored=platform.masterStore.all('SELECT * FROM workshops WHERE slug=?',SLUG);
  assert.equal(stored.length,1);assert.equal(stored[0].segment,'drogaria');assert.equal(stored[0].status,'active');assert.equal(stored[0].trial_ends_on,null);
  const store=platform.getRuntime(stored[0].id).store;
  assert.deepEqual(store.settings().retail,RETAIL_EXPECTED());assert.equal(store.settings().presentation.brand.name,'Drogaria Nacional');assert.equal(store.one('SELECT COUNT(*) n FROM users').n,0);
  assert.ok(platform.masterStore.one('SELECT COUNT(*) n FROM audit WHERE actor=?','system').n>=2,'ator "system" na auditoria');
  assert.equal(typeof drogariaNacionalState({platform}).company.plan,'string');
});
