import {z} from 'zod';
import {id,now} from './db.js';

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
    limits:z.object({users:z.number().int().min(1).max(10000).nullable().default(null),bots:z.number().int().min(1).max(1000).nullable().default(null)}).default({users:null,bots:null}),
    active:z.boolean().default(true),
    public_signup:z.boolean().default(false)
  });

  masterStore.db.exec(`CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE COLLATE NOCASE,monthly INTEGER NOT NULL,setup_fee INTEGER NOT NULL,trial_days INTEGER NOT NULL,modules_json TEXT NOT NULL,limits_json TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,public_signup INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);`);

  const view=r=>r&&{id:r.id,name:r.name,monthly:r.monthly,setup_fee:r.setup_fee,trial_days:r.trial_days,modules:JSON.parse(r.modules_json),limits:JSON.parse(r.limits_json),active:!!r.active,public_signup:!!r.public_signup,created_at:r.created_at,updated_at:r.updated_at};
  const list=()=>all('SELECT * FROM plans ORDER BY active DESC,monthly,name').map(view);
  const get=planId=>view(one('SELECT * FROM plans WHERE id=?',planId));
  const required=planId=>{const p=get(planId);if(!p)throw Error('Plano não encontrado no catálogo.');return p;};

  function create(input){
    const p=planSchema.parse(input);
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
    const current=required(planId),p=planSchema.parse({...current,...input});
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
    const days=Math.max(1,Math.min(60,Number(env.SIGNUP_TRIAL_DAYS)||7));
    const chosen=env.SIGNUP_MODULES?String(env.SIGNUP_MODULES).split(',').map(x=>x.trim()).filter(x=>MODULES.includes(x)):MODULES.filter(x=>x!=='whatsapp');
    create({name:'Teste gratuito',monthly:0,setup_fee:0,trial_days:days,modules:chosen.length?chosen:MODULES.filter(x=>x!=='whatsapp'),limits:{users:null,bots:null},active:true,public_signup:true});
  }

  const signupPlan=()=>view(one('SELECT * FROM plans WHERE public_signup=1 AND active=1'));
  return {planSchema,list,get,required,create,update,seedSignupPlan,signupPlan};
}
