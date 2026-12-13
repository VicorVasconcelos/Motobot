import {z} from 'zod';
import {id,now} from './db.js';

// Hard ceiling of bots per company, whatever the plan says (a plan without a bot limit is capped here).
export const MAX_BOTS_PER_WORKSHOP=50;
// The open (self-service) signup gives at most this many trial days. A longer trial (e.g. the 2 months of the commercial proposal) is an assisted
// commercial condition granted by the KodeX team in the master panel, on a plan that is not the open signup plan or with the company's trial end date.
export const SELF_SERVICE_TRIAL_MAX_DAYS=7;
export const SELF_SERVICE_TRIAL_MESSAGE=`O cadastro aberto (self-service) tem no máximo ${SELF_SERVICE_TRIAL_MAX_DAYS} dias de teste. Períodos maiores são uma condição comercial assistida (2 meses), concedida pela equipe KodeX: use um plano sem cadastro aberto e informe o fim do teste ao cadastrar ou editar a empresa.`;

// Tells the master panel WHICH field of a plan (or other master form) is wrong, in Portuguese. It uses only fixed labels and
// the numeric bounds of the schema, so nothing typed by the user is echoed back and no internal detail leaks.
const FIELD_LABELS={name:'Nome',monthly:'Mensalidade',setup_fee:'Taxa de adesão',trial_days:'Dias de teste',modules:'Módulos',limits:'Limites','limits.users':'Limite de usuários','limits.bots':'Limite de bots por empresa',active:'Ativo',public_signup:'Cadastro aberto'};
export function validationMessage(error){
  const issues=Array.isArray(error?.issues)?error.issues:[];
  if(!issues.length)return 'Confira os campos e valores informados.';
  const first=issues[0],path=(first.path||[]).filter(part=>typeof part==='string'&&/^[A-Za-z0-9_]{1,40}$/.test(part)).join('.');
  const label=FIELD_LABELS[path]||(path?`Campo "${path}"`:'Valor informado'),origin=first.origin||first.type;
  const bound=Number.isFinite(Number(first.maximum))?Number(first.maximum):Number(first.minimum);
  let reason='valor inválido';
  if(first.code==='too_big'&&Number.isFinite(bound))reason=origin==='string'?`use no máximo ${bound} caracteres`:origin==='array'?`escolha no máximo ${bound} itens`:`o valor máximo é ${bound}`;
  else if(first.code==='too_small'&&Number.isFinite(bound))reason=origin==='string'?`use pelo menos ${bound} caracteres`:origin==='array'?`escolha pelo menos ${bound} ${bound===1?'item':'itens'}`:`o valor mínimo é ${bound}`;
  else if(first.code==='invalid_type')reason='formato inválido (confira se é um número inteiro ou o tipo esperado)';
  return `${label}: ${reason}.${issues.length>1?` Há mais ${issues.length-1} ${issues.length===2?'campo':'campos'} para corrigir.`:''}`;
}

// Plan catalog: created and edited only from the master panel. A company holds exactly one
// plan from this catalog; the plan defines price, trial, modules and limits.
export function createPlans({masterStore,modules:MODULES,env=process.env}){
  const {one,all,run}=masterStore;
  const planSchema=z.object({
    name:z.string().trim().min(2).max(60),
    monthly:z.number().int().min(0).max(100000000),
    setup_fee:z.number().int().min(0).max(100000000),
    trial_days:z.number().int().min(0).max(365),
    modules:z.array(z.enum(MODULES)).min(1).max(MODULES.length),
    limits:z.object({users:z.number().int().min(1).max(10000).nullable().default(null),bots:z.number().int().min(1).max(MAX_BOTS_PER_WORKSHOP).nullable().default(null)}).default({users:null,bots:null}),
    active:z.boolean().default(true),
    public_signup:z.boolean().default(false)
  });

  // The CHECKs below exist only in databases created by this version: CREATE TABLE IF NOT EXISTS never alters an older table,
  // so the zod schema above is the validation that always applies (and the one the tests exercise on an old table).
  masterStore.db.exec(`CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE COLLATE NOCASE,monthly INTEGER NOT NULL CHECK(monthly>=0),setup_fee INTEGER NOT NULL CHECK(setup_fee>=0),trial_days INTEGER NOT NULL CHECK(trial_days>=0),modules_json TEXT NOT NULL CHECK(json_valid(modules_json)),limits_json TEXT NOT NULL CHECK(json_valid(limits_json)),active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),public_signup INTEGER NOT NULL DEFAULT 0 CHECK(public_signup IN(0,1)),created_at TEXT NOT NULL,updated_at TEXT NOT NULL);`);
  // Only one plan may be the open signup plan. A table that predates the index and holds two keeps the most recently edited one.
  masterStore.transaction(()=>masterStore.db.exec(`UPDATE plans SET public_signup=0 WHERE public_signup=1 AND id<>(SELECT id FROM plans WHERE public_signup=1 ORDER BY updated_at DESC,id DESC LIMIT 1);CREATE UNIQUE INDEX IF NOT EXISTS plans_public_signup ON plans(public_signup) WHERE public_signup=1;`));
  // The open signup creates companies on its own, so the plan it hands out cannot be inactive.
  const check=p=>{if(p.public_signup&&!p.active)throw Error('O plano do cadastro aberto precisa estar ativo. Desmarque o cadastro aberto para desativar este plano.');if(p.public_signup&&p.trial_days>SELF_SERVICE_TRIAL_MAX_DAYS)throw Error(SELF_SERVICE_TRIAL_MESSAGE);return p;};

  const view=r=>r&&{id:r.id,name:r.name,monthly:r.monthly,setup_fee:r.setup_fee,trial_days:r.trial_days,modules:JSON.parse(r.modules_json),limits:JSON.parse(r.limits_json),active:!!r.active,public_signup:!!r.public_signup,created_at:r.created_at,updated_at:r.updated_at};
  const list=()=>all('SELECT * FROM plans ORDER BY active DESC,monthly,name').map(view);
  const get=planId=>view(one('SELECT * FROM plans WHERE id=?',planId));
  const required=planId=>{const p=get(planId);if(!p)throw Error('Plano não encontrado no catálogo.');return p;};

  function create(input){
    const p=check(planSchema.parse(input));
    if(new Set(p.modules).size!==p.modules.length)throw Error('Módulo duplicado.');
    if(one('SELECT id FROM plans WHERE name=?',p.name))throw Error('Já existe um plano com esse nome.');
    const key=id(),stamp=now();
    masterStore.transaction(()=>{
      if(p.public_signup)run('UPDATE plans SET public_signup=0');
      run('INSERT INTO plans(id,name,monthly,setup_fee,trial_days,modules_json,limits_json,active,public_signup,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',key,p.name,p.monthly,p.setup_fee,p.trial_days,JSON.stringify(p.modules),JSON.stringify(p.limits),p.active?1:0,p.public_signup?1:0,stamp,stamp);
    });
    return get(key);
  }

  function update(planId,input){
    // A plan saved before the ceiling existed may hold limits.bots>MAX_BOTS_PER_WORKSHOP: it already acted as the ceiling (see bots.create),
    // so it is clamped here and editing only the name or the price never fails on an old value the form did not touch.
    const stored=required(planId),oldBots=stored.limits?.bots,current={...stored,limits:{...stored.limits,bots:Number.isFinite(oldBots)&&oldBots>MAX_BOTS_PER_WORKSHOP?MAX_BOTS_PER_WORKSHOP:oldBots}},p=check(planSchema.parse({...current,...input}));
    if(new Set(p.modules).size!==p.modules.length)throw Error('Módulo duplicado.');
    if(one('SELECT id FROM plans WHERE name=? AND id<>?',p.name,planId))throw Error('Já existe um plano com esse nome.');
    masterStore.transaction(()=>{
      if(p.public_signup)run('UPDATE plans SET public_signup=0 WHERE id<>?',planId);
      run('UPDATE plans SET name=?,monthly=?,setup_fee=?,trial_days=?,modules_json=?,limits_json=?,active=?,public_signup=?,updated_at=? WHERE id=?',p.name,p.monthly,p.setup_fee,p.trial_days,JSON.stringify(p.modules),JSON.stringify(p.limits),p.active?1:0,p.public_signup?1:0,now(),planId);
    });
    return get(planId);
  }

  // The open signup already offered a free trial before the catalog existed: formalise it as a
  // plan once, when the catalog is empty, so the public signup keeps working. KodeX can edit it.
  function seedSignupPlan(){
    if(one('SELECT id FROM plans LIMIT 1'))return;
    const days=Math.max(1,Math.min(SELF_SERVICE_TRIAL_MAX_DAYS,Number(env.SIGNUP_TRIAL_DAYS)||7));
    const chosen=env.SIGNUP_MODULES?String(env.SIGNUP_MODULES).split(',').map(x=>x.trim()).filter(x=>MODULES.includes(x)):MODULES.filter(x=>x!=='whatsapp');
    create({name:'Teste gratuito',monthly:0,setup_fee:0,trial_days:days,modules:chosen.length?chosen:MODULES.filter(x=>x!=='whatsapp'),limits:{users:null,bots:null},active:true,public_signup:true});
  }

  // Plans saved before the 7-day ceiling may hold more: what the open signup shows and grants is never above it.
  const signupPlan=()=>{const plan=view(one('SELECT * FROM plans WHERE public_signup=1 AND active=1'));return plan&&{...plan,trial_days:Math.min(plan.trial_days,SELF_SERVICE_TRIAL_MAX_DAYS)};};
  return {planSchema,list,get,required,create,update,seedSignupPlan,signupPlan};
}
