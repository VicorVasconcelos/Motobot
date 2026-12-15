import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createPlatform} from '../server/platform.js';
import {PAYMENT_METHODS,parseRetail} from '../server/retail-config.js';
import {ensureRetailCatalog} from '../server/retail.js';

// Regras da drogaria (settings.retail) e simulador, sem seed: a empresa nasce pelo caminho normal
// ("Nova empresa", segmento drogaria) e as regras são gravadas pelo Painel mestre, como em produção.
// Tudo roda em diretórios temporários: nada toca dados reais, a VPS ou a rede.
const ROOT=path.resolve(import.meta.dirname,'..');
const PASSWORD='senha-bem-longa-123';
const SLUG='drogaria-teste';
const tmp=prefix=>fs.mkdtempSync(path.join(os.tmpdir(),prefix));
const today=()=>new Date().toLocaleDateString('en-CA',{timeZone:'America/Sao_Paulo'});
// Escrito à mão, de forma independente do servidor: valores em centavos; a taxa é só um EXEMPLO marcado e nunca ativa.
const RETAIL_EXPECTED=()=>({v:1,delivery:{enabled:false,areas:[],fee:{amount:600,currency:'BRL',example:true,label:'Exemplo: R$ 6,00'},minimumOrder:{amount:0}},pickup:{enabled:true},payment:{methods:['pix_on_delivery','cash','card_on_delivery'],online:false},prescription:{policy:'pharmacist_only'}});

async function boot(t){
  const dir=tmp('motobot-retail-rules-'),platform=createPlatform(dir,{noAutoStart:true,env:{},dist:path.join(ROOT,'public')}),server=createServer(platform.app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await platform.close();fs.rmSync(dir,{recursive:true,force:true});});
  const headers={'Content-Type':'application/json',Origin:base};
  await fetch(base+'/master/api/setup',{method:'POST',headers,body:JSON.stringify({token:platform.masterStore.setupToken(),name:'Equipe KodeX',email:'master@kodex.test',password:PASSWORD})});
  const login=await fetch(base+'/master/api/login',{method:'POST',headers,body:JSON.stringify({email:'master@kodex.test',password:PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const api=(url,method='GET',body)=>fetch(base+'/master/api'+url,{method,headers:{...headers,Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
  const plan=platform.plans.create({name:'Plano drogaria',monthly:0,setup_fee:0,trial_days:0,modules:['inbox','agenda','stock','ai','export'],limits:{users:null,bots:null}});
  const company=platform.provision({name:'Drogaria Teste',slug:SLUG,joined_on:today(),plan_id:plan.id,segment:'drogaria',trial_ends_on:null});
  const store=platform.getRuntime(company.id).store;
  ensureRetailCatalog(store);
  return {dir,platform,base,api,company,store};
}
const body=async(response,status=200)=>{const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;};
const errorOf=async(response,status=400)=>{const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data.error;};
async function tenantSession(world,email,role){
  await body(await world.api(`/workshops/${world.company.id}/users`,'POST',{name:'Pessoa '+role,email,password:PASSWORD,role}));
  const login=await fetch(`${world.base}/w/${SLUG}/api/login`,{method:'POST',headers:{'Content-Type':'application/json',Origin:world.base},body:JSON.stringify({email,password:PASSWORD})});
  assert.equal(login.status,200);
  return login.headers.get('set-cookie').split(';')[0];
}
const tenantApi=(world,cookie,url,method='GET',payload)=>fetch(`${world.base}/w/${SLUG}${url}`,{method,headers:{'Content-Type':'application/json',Origin:world.base,Cookie:cookie},body:payload===undefined?undefined:JSON.stringify(payload)});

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

// ---------------------------------------------------------------------------------------------------------------------
// 2. Simulador ponta a ponta (clientes demo is_demo, como sempre)
// ---------------------------------------------------------------------------------------------------------------------
test('simulador ponta a ponta: dois produtos com erro de digitação, retirada, entrega, código e aviso de status',async t=>{
  const world=await boot(t);
  await body(await world.api(`/workshops/${world.company.id}/settings`,'PATCH',{retail:RETAIL_EXPECTED()}));
  const manager=await tenantSession(world,'gerente@drogaria.test','manager');
  await body(await tenantApi(world,manager,'/api/retail-settings','PATCH',{deliveryEnabled:true,deliveryFeeAmount:500,deliveryAreas:['Toda a cidade'],pickupEnabled:true}));
  const {customer_id}=await body(await tenantApi(world,manager,'/api/demo','POST',{}));
  assert.equal(world.store.one('SELECT is_demo FROM customers WHERE id=?',customer_id).is_demo,1,'o simulador usa cliente demo');
  const send=async text=>{const result=await body(await tenantApi(world,manager,'/api/simulator','POST',{customer_id,text}));return result.conversation_id;};
  let conversationId=await send('quero dipirina e protetor solar');
  await send('retirada');await send('confirmar');
  let messages=(await body(await tenantApi(world,manager,`/api/conversations/${conversationId}/messages`))).messages;
  assert.ok(messages.some(m=>/Dipirona/.test(m.body)));assert.ok(messages.some(m=>/Protetor solar/.test(m.body)));
  assert.ok(messages.some(m=>/Pedido confirmado! Código DR-/.test(m.body)));
  const pickup=world.store.one("SELECT * FROM retail_orders WHERE fulfillment='pickup'");assert.ok(pickup);assert.equal(world.store.all('SELECT id FROM retail_order_items WHERE order_id=?',pickup.id).length,2);
  await body(await tenantApi(world,manager,`/api/retail-orders/${pickup.id}`,'PATCH',{status:'separating'}));
  messages=(await body(await tenantApi(world,manager,`/api/conversations/${conversationId}/messages`))).messages;
  assert.ok(messages.some(m=>m.body.includes(`Atualização do pedido ${pickup.code}: Em separação.`)));
  await send('quero vitamina');await send('entrega');await send('Rua Um, 123, Centro');await send('confirmo');
  messages=(await body(await tenantApi(world,manager,`/api/conversations/${conversationId}/messages`))).messages;
  assert.ok(messages.some(m=>/taxa configurada de R\$\s?5,00/.test(m.body)));
  assert.ok(messages.some(m=>/Pedido confirmado! Código DR-/.test(m.body)));
  const delivery=world.store.one("SELECT * FROM retail_orders WHERE fulfillment='delivery'");assert.ok(delivery);assert.equal(delivery.address,'Rua Um, 123, Centro');assert.equal(delivery.delivery_fee,500);
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. settings.retail: só o mestre edita; a empresa não vê
// ---------------------------------------------------------------------------------------------------------------------
test('settings.retail: o mestre lê e edita com o esquema estrito; valores inválidos voltam 400 em português e nada é gravado',async t=>{
  const world=await boot(t),id=world.company.id;
  await body(await world.api(`/workshops/${id}/settings`,'PATCH',{retail:RETAIL_EXPECTED()}));
  const settings=await body(await world.api(`/workshops/${id}/settings`));
  assert.deepEqual(settings.retail,RETAIL_EXPECTED());
  const next=RETAIL_EXPECTED();next.delivery.minimumOrder.amount=3000;next.payment.methods=['pix_on_delivery','cash'];
  const saved=await body(await world.api(`/workshops/${id}/settings`,'PATCH',{retail:next}));
  assert.deepEqual(saved.retail,next);assert.deepEqual(world.store.settings().retail,next);
  assert.ok(world.store.all('SELECT action,entity FROM audit').some(e=>e.action==='settings_saved'&&e.entity==='retail'),'edição auditada');
  const withMutation=fn=>{const v=RETAIL_EXPECTED();fn(v);return v;};
  const bads=[
    [{...RETAIL_EXPECTED(),extra:true},/campo não permitido/i],[{...RETAIL_EXPECTED(),v:2},/v:1/],
    [withMutation(v=>{v.delivery.enabled=true;}),/exemplo|área/i],[withMutation(v=>{v.delivery.fee.amount='6';}),/inteiro|centavos/i],
    [withMutation(v=>{v.payment.methods=['cheque'];}),/forma de pagamento/i],[withMutation(v=>{v.payment.online=true;}),/online/i],[withMutation(v=>{v.prescription.policy='livre';}),/receita/i],
    ['texto',/Regras da drogaria/],[[],/Regras da drogaria/],[42,/Regras da drogaria/]
  ];
  for(const [input,expected] of bads){const message=await errorOf(await world.api(`/workshops/${id}/settings`,'PATCH',{retail:input}));assert.match(message,expected,JSON.stringify(input));assert.match(message,/^Regras da drogaria: /);}
  assert.deepEqual(world.store.settings().retail,next,'recusas não gravam nada');
  // null remove: sem regras = comportamento atual.
  await body(await world.api(`/workshops/${id}/settings`,'PATCH',{retail:null}));
  assert.equal(world.store.settings().retail,null);
  assert.equal((await body(await world.api(`/workshops/${id}/settings`))).retail,null);
});

test('settings.retail: gerente e atendente não editam (o Painel da empresa responde que é do mestre) e /api/state nunca devolve retail',async t=>{
  const world=await boot(t);
  await body(await world.api(`/workshops/${world.company.id}/settings`,'PATCH',{retail:RETAIL_EXPECTED()}));
  const manager=await tenantSession(world,'gerente@drogaria.test','manager'),attendant=await tenantSession(world,'atendente@drogaria.test','attendant');
  assert.equal((await tenantApi(world,manager,'/api/settings','PATCH',{phone:'5561991234567'})).status,200,'o gerente cadastra o WhatsApp comercial da loja');
  assert.equal(world.store.settings().phone,'5561991234567');
  assert.equal((await tenantApi(world,attendant,'/api/settings','PATCH',{phone:'5561990000000'})).status,403,'atendente não altera o número comercial');
  const before=JSON.stringify(world.store.settings().retail);
  const attempt=RETAIL_EXPECTED();attempt.delivery.minimumOrder.amount=9999;
  assert.equal(await errorOf(await tenantApi(world,manager,'/api/settings','PATCH',{retail:attempt})),'Esta configuração é feita no Painel mestre.');
  const attendantStatus=(await tenantApi(world,attendant,'/api/settings','PATCH',{retail:attempt})).status;
  assert.ok(attendantStatus===400||attendantStatus===403,'atendente recusado: '+attendantStatus);
  assert.equal(JSON.stringify(world.store.settings().retail),before,'nada mudou');
  // Lista branca: o estado do gerente e do atendente não traz retail.
  for(const cookie of [manager,attendant]){
    const state=await body(await tenantApi(world,cookie,'/api/state'));
    assert.equal(state.settings.retail,undefined);assert.ok(!JSON.stringify(state).includes('pix_on_delivery'),'nenhuma regra de retail no estado');assert.ok(!JSON.stringify(state).includes('Exemplo: R$ 6,00'));
  }
  // O perfil de equipe KodeX vê o estado "amplo" (...full): ali retail também é retirado.
  const savedEnv=process.env.KODEX_ADMIN_EMAILS;process.env.KODEX_ADMIN_EMAILS='master@kodex.test,equipe@kodex.test';t.after(()=>{if(savedEnv===undefined)delete process.env.KODEX_ADMIN_EMAILS;else process.env.KODEX_ADMIN_EMAILS=savedEnv;});
  const admin=await tenantSession(world,'equipe@kodex.test','admin');
  const wide=(await body(await tenantApi(world,admin,'/api/state'))).settings;
  assert.ok('welcome' in wide,'visão ampla da equipe KodeX');assert.equal(wide.retail,undefined);assert.ok(!JSON.stringify(wide).includes('pix_on_delivery'));
  const exported=await body(await tenantApi(world,manager,'/api/export'));
  assert.equal(exported.settings.retail,undefined);
});
