import {localClock} from './core.js';
import {parsePresentation} from './presentation-config.js';
import {presetContent} from './presentation-presets.js';
import {parseRetail} from './retail-config.js';
import {renderRetailPresentation} from './retail-presentation.js';
import {ensureRetailCatalog} from './retail.js';

// Seed of the first client of the drogaria mechanism: "Drogaria Nacional", ready to review (Fatia 0).
// Nothing here is a new mechanism: the company is created by the very function of the master form "Nova empresa" (platform.provision: same validation,
// segment written in both places), the page content is the preset 'drogaria-nacional' (presentation-presets.js) validated by parsePresentation, and the
// operational rules are settings.retail validated by parseRetail. It never runs by itself: the master panel route (POST /master/api/demo/drogaria-nacional)
// or the CLI (server/retail-seed-cli.js) call it, and only when the owner asks.
// It is idempotent: an existing company is never overwritten, except by an explicit reapply:true. It creates no user (the company's first access
// uses the activation code of the master panel), no customer, no product and no order.

export const DEMO_SLUG='drogaria-nacional';
export const DEMO_NAME='Drogaria Nacional';
export const DEMO_PRESET='drogaria-nacional';
export const DEMO_URL=`/w/${DEMO_SLUG}/apresentacao`;
export const DEMO_WELCOME='Olá! Sou a Lara, atendente virtual da Drogaria Nacional. Como posso ajudar com seu pedido?';
// A catalog plan of its own: no WhatsApp module, no monthly fee, no setup fee and no trial end, so the public page never expires on its own
// (the shared plans, like the open-signup trial, are not touched). It is created through the normal catalog path (plans.create).
export const DEMO_PLAN_NAME='Demonstração sem WhatsApp';
export const DEMO_PLAN_MODULES=Object.freeze(['inbox','agenda','stock','ai','export']);

// The operational rules of the demonstration. Delivery by area is OFF; the R$ 6,00 fee is only a marked example (example:true, label "Exemplo: ...").
export const drogariaNacionalRetail=()=>({
  v:1,
  delivery:{enabled:false,areas:[],fee:{amount:600,currency:'BRL',example:true,label:'Exemplo: R$ 6,00'},minimumOrder:{amount:0}},
  pickup:{enabled:true},
  payment:{methods:['pix_on_delivery','cash','card_on_delivery'],online:false},
  prescription:{policy:'pharmacist_only'}
});

const NOT_DROGARIA=`Já existe uma empresa com o endereço ${DEMO_SLUG} que não é do segmento Drogaria. O seed não altera essa empresa: renomeie o endereço dela ou escolha outro caminho.`;

function describeCompany(platform,company){
  const plan=company.plan_id?platform.plans.get(company.plan_id):null;
  return {id:company.id,name:company.name,segment:company.segment,plan:plan?plan.name:company.plan_name||'',planId:company.plan_id||null,modules:JSON.parse(company.modules_json),status:company.status,slug:company.slug};
}
function stateOf(platform,company){
  const settings=platform.getRuntime(company.id).store.publicSettings();
  return {
    exists:true,slug:DEMO_SLUG,url:DEMO_URL,
    published:settings.profile.segment==='drogaria'&&renderRetailPresentation({settings})!==null,
    noindex:(settings.presentation?.robots??'noindex')!=='index',
    company:describeCompany(platform,company),retail:settings.retail||null,access:platform.accessBlock(company)||null
  };
}

// The state the panel shows: whether the company exists, whether its page is published (segment drogaria and a valid settings.presentation), the address and the indexing.
export function drogariaNacionalState({platform}){
  const company=platform.masterStore.one('SELECT * FROM workshops WHERE slug=?',DEMO_SLUG);
  if(!company)return {exists:false,slug:DEMO_SLUG,url:DEMO_URL,published:false,noindex:true,company:null,retail:null,access:null};
  return stateOf(platform,company);
}

function demoPlan(platform,actor){
  const found=platform.plans.list().find(p=>p.name.toLowerCase()===DEMO_PLAN_NAME.toLowerCase());
  if(found){
    if(!found.active||found.modules.includes('whatsapp')||found.monthly!==0||found.setup_fee!==0)throw Error(`O plano "${DEMO_PLAN_NAME}" do catálogo não serve para a demonstração: ele precisa estar ativo, sem o módulo WhatsApp, sem mensalidade e sem adesão. Ajuste esse plano no Painel mestre (ou renomeie-o) e tente de novo.`);
    return found;
  }
  const plan=platform.plans.create({name:DEMO_PLAN_NAME,monthly:0,setup_fee:0,trial_days:0,modules:[...DEMO_PLAN_MODULES],limits:{users:null,bots:null},active:true,public_signup:false});
  platform.masterStore.audit(actor,'plan_created',plan.id);
  return plan;
}

// {platform}: the object returned by createPlatform (masterStore, getRuntime, provision, plans, accessBlock). actor: id written in the audit trails.
// Returns the state of the company plus {created, applied, message}. Throws an Error in Portuguese when it cannot proceed; in that case nothing is written.
export function seedDrogariaNacional({platform,actor='system',reapply=false}={}){
  if(typeof reapply!=='boolean')throw Error('O argumento reapply deve ser true ou false.');
  const {masterStore}=platform;
  // Everything is validated before anything is written.
  const presentation=parsePresentation(presetContent(DEMO_PRESET,{name:DEMO_NAME})),retail=parseRetail(drogariaNacionalRetail());
  let company=masterStore.one('SELECT * FROM workshops WHERE slug=?',DEMO_SLUG);
  const created=!company,applied=[];
  if(company){
    if(company.segment!=='drogaria'||platform.getRuntime(company.id).store.publicSettings().profile.segment!=='drogaria')throw Error(NOT_DROGARIA);
  }else{
    const plan=demoPlan(platform,actor);
    // The same function as the master form "Nova empresa" (POST /master/api/workshops): same validation, segment written in both places.
    const made=platform.provision({name:DEMO_NAME,slug:DEMO_SLUG,joined_on:localClock().day,status:'active',segment:'drogaria',plan_id:plan.id,trial_ends_on:null});
    masterStore.audit(actor,'workshop_created',made.id);
    company=masterStore.one('SELECT * FROM workshops WHERE id=?',made.id);
    applied.push('company');
  }
  const store=platform.getRuntime(company.id).store,current=store.settings(),patch={};
  ensureRetailCatalog(store);
  if(reapply||!current.presentation){patch.presentation=presentation;applied.push('presentation');}
  if(reapply||!current.retail){patch.retail=retail;applied.push('retail');}
  if(created||reapply){patch.welcome=DEMO_WELCOME;applied.push('welcome');}
  if(Object.keys(patch).length){
    store.saveSettings(patch);
    const record=(action,entity)=>{store.audit(actor,action,entity);masterStore.audit(actor,action,company.id+':'+entity);};
    if(patch.presentation)record('presentation_preset_applied',reapply&&!created?'reapply:'+DEMO_PRESET:DEMO_PRESET);
    if(patch.retail)record('settings_saved','retail');
    if(patch.welcome)record('settings_saved','welcome');
  }
  const state=stateOf(platform,company),changed=applied.filter(x=>x!=='company');
  let message;
  if(created)message=`${DEMO_NAME} criada e preenchida (segmento Drogaria, plano "${state.company.plan}"). Revise a página em ${DEMO_URL}. O acesso ao painel da empresa é pelo código de ativação do Painel mestre.`;
  else if(reapply)message='Modelo, regras e mensagem de boas-vindas reaplicados: a configuração anterior foi substituída e a ação foi auditada.';
  else if(changed.length)message=`A ${DEMO_NAME} já existia: foram preenchidos só os campos ausentes (${changed.join(', ')}). Nada do que já estava configurado foi sobrescrito.`;
  else message=`A ${DEMO_NAME} já existe: nada foi sobrescrito. Para reaplicar o modelo e as regras (isso substitui a configuração atual), envie reapply:true.`;
  return {created,applied,message,...state};
}
