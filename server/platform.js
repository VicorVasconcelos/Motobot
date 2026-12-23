import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {randomBytes} from 'node:crypto';
import {createStore,id,now} from './db.js';
import {createAuth,equalSecret,kodexEmails,originAllowed,publicBase,hashToken} from './auth.js';
import {createApp} from './app.js';
import {seedDeniseTenant} from './confeitaria.js';
import {localClock} from './core.js';
import {calendarDay} from './growth.js';
import {createPillarLink} from './pillar.js';
import {SEGMENT_IDS,DEFAULT_SEGMENT,segmentOptions} from './segments.js';
import {createBilling} from './billing.js';
import {createMailer} from './mailer.js';
import {kodexContact} from './contact.js';
import {signupSchema,slugify,trialEnd,renderSignup,signupHeaders,welcomeText} from './signup.js';
import {legalFooterLinks,registerLegalPages} from './legal-pages.js';
import {randomInt} from 'node:crypto';
import {createPlans,validationMessage} from './plans.js';
import {createBots,PROVIDERS} from './botkeys.js';
import {createGoogleCalendar,DIRECTIONS,GOOGLE_ERROR_CODES} from './gcal.js';
import {registerMasterAdmin} from './master-admin.js';
import {enabled as lgpdEnabled,checkSignupAcceptance,recordSignupAcceptance,signupTermsView} from './lgpd.js';
import {createTenantLgpd,registerMasterLgpd} from './lgpd-master.js';
import {LGPD_MASTER_SCHEMA,upgradeMasterSchema} from './lgpd-schema.js';

export const MODULES=['inbox','agenda','workshop','stock','maintenance','campaigns','insights','ai','whatsapp','export'];
// Trial end: a real calendar day or nothing ('' from a form means "no trial").
const trialDay=z.preprocess(v=>v===''?null:v,z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>{try{calendarDay(v);return true;}catch{return false;}},'Data inválida.').nullable().optional());
const workshopSchema=z.object({name:z.string().trim().min(2).max(120),slug:z.string().regex(/^[a-z][a-z0-9-]{2,39}$/),joined_on:z.string(),status:z.enum(['active','suspended','canceled']).default('active'),segment:z.enum(SEGMENT_IDS).default(DEFAULT_SEGMENT),plan_id:z.string().min(1),trial_ends_on:trialDay});
const chargeSchema=z.object({kind:z.enum(['setup','monthly','extra']),description:z.string().trim().min(3).max(300),amount:z.number().int().min(1).max(100000000),due_on:z.string(),period:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional()});

export function createPlatform(directory,options={}){
  const root=path.resolve(directory),keyEnv=options.env||process.env,masterStore=createStore(path.join(root,'platform'),{env:keyEnv,keyName:'platform'}),legacyStore=createStore(root,{env:keyEnv,keyName:'legacy'}),{one,all,run}=masterStore;
  masterStore.db.exec(`CREATE TABLE IF NOT EXISTS workshops(id TEXT PRIMARY KEY,name TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,joined_on TEXT NOT NULL,monthly INTEGER NOT NULL,setup_fee INTEGER NOT NULL,modules_json TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS platform_charges(id TEXT PRIMARY KEY,workshop_id TEXT NOT NULL REFERENCES workshops(id),kind TEXT NOT NULL,description TEXT NOT NULL,amount INTEGER NOT NULL CHECK(amount>0),due_on TEXT NOT NULL,period TEXT,received_at TEXT,created_at TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS monthly_charge_unique ON platform_charges(workshop_id,period) WHERE kind='monthly';`);
  // Additive migrations: existing rows keep working and default to the workshop segment.
  const hasColumn=(table,column)=>masterStore.db.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name===column);
  const addColumn=(table,column,definition)=>{if(!hasColumn(table,column))masterStore.db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+definition);};
  // The catalog table has to exist before workshops.plan_id can reference it.
  const env=options.env||process.env,plans=createPlans({masterStore,modules:MODULES,env});
  // All schema changes of the companies table share one transaction (DDL is transactional in SQLite): an error or crash between
  // the ALTER of plan_exempt and its UPDATE would otherwise leave the column in place and every existing company blocked as "no plan".
  masterStore.transaction(()=>{
    addColumn('workshops','segment',"TEXT NOT NULL DEFAULT 'oficina'");addColumn('workshops','plan_name',"TEXT NOT NULL DEFAULT ''");addColumn('workshops','trial_ends_on','TEXT');addColumn('platform_charges','external_ref','TEXT');addColumn('platform_charges','payment_url','TEXT');
    addColumn('workshops','plan_id','TEXT REFERENCES plans(id)');
    // Companies that existed before the plan catalog keep working: they are exempt from the "needs a plan" rule until KodeX assigns one.
    // The UPDATE runs only in the same transaction that creates the column, so a later start never touches the flag again.
    if(!hasColumn('workshops','plan_exempt')){masterStore.db.exec('ALTER TABLE workshops ADD COLUMN plan_exempt INTEGER NOT NULL DEFAULT 0');masterStore.db.exec('UPDATE workshops SET plan_exempt=1');}
    masterStore.db.exec('CREATE INDEX IF NOT EXISTS workshops_plan ON workshops(plan_id)');
  });
  const billing=createBilling(env,options.fetcher||fetch),mailer=options.mailer||createMailer(env);plans.seedSignupPlan();masterStore.db.exec(LGPD_MASTER_SCHEMA);upgradeMasterSchema(masterStore.db);
  if(!one("SELECT id FROM workshops WHERE id='legacy'"))run('INSERT INTO workshops(id,name,slug,joined_on,monthly,setup_fee,modules_json,status,created_at,plan_exempt) VALUES(?,?,?,?,?,?,?,?,?,1)','legacy',legacyStore.settings().name,'principal',localClock().day,0,0,JSON.stringify(MODULES),'active',now());
  const instances=new Map(),erasing=new Set(),workshop=(key)=>{const w=one('SELECT * FROM workshops WHERE id=?',key);if(!w)throw Error('Oficina não encontrada.');return w;},publicWorkshop=w=>({...w,modules:JSON.parse(w.modules_json),modules_json:undefined,lifecycle:lifecycle(w),url:w.id==='legacy'?'/':'/w/'+w.slug+'/'});
  // A workshop has access while its plan is active: not suspended and, when a trial end is set, not past it.
  function accessBlock(w){if(w.status==='canceled')return 'O contrato desta empresa foi cancelado. Fale com a administração da plataforma.';if(w.status!=='active')return 'Acesso da oficina suspenso. Fale com a administração da plataforma.';if(!w.plan_id&&!w.plan_exempt)return 'Esta empresa ainda não tem um plano ativo. Fale com a administração da plataforma para contratar.';if(w.trial_ends_on&&w.trial_ends_on<localClock().day)return 'O período de teste desta oficina terminou e não há plano ativo. Fale com a administração da plataforma para contratar.';return '';}
  // Single word describing where the company is in its plan: shown in the master panel.
  const lifecycle=w=>w.status==='canceled'?'canceled':w.status==='suspended'?'suspended':(!w.plan_id&&!w.plan_exempt)?'no_plan':(w.trial_ends_on&&w.trial_ends_on<localClock().day)?'trial_expired':(w.trial_ends_on&&w.trial_ends_on>=localClock().day)?'trial':'active';
  // Limits are read live from the catalog plan on every check (nothing is copied into the company), so editing a plan's limits
  // applies at once to every company that holds it; limits never delete or deactivate what already exists, they only block new ones.
  const planLimits=key=>{const w=one('SELECT plan_id FROM workshops WHERE id=?',key);return (w?.plan_id&&plans.get(w.plan_id)?.limits)||{users:null,bots:null};};
  function denyAccess(req,res,message){if(req.path.startsWith('/api/'))return res.status(403).json({error:message,blocked:true});return res.status(403).type('html').send('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acesso bloqueado</title><body style="font-family:sans-serif;background:#1E2226;color:#F2F4F7;display:grid;place-items:center;min-height:100vh;margin:0"><main style="max-width:420px;padding:24px;text-align:center"><h1>Acesso bloqueado</h1><p>'+message+'</p><p>Fale com a KodeX: <a style=\"color:#76D600\" href=\"'+kodexContact(env).whatsapp+'\">'+kodexContact(env).phone+'</a></p></main>');}
  function getRuntime(key){if(instances.has(key))return instances.get(key);if(erasing.has(key))throw Error('Empresa em exclusão.');const w=workshop(key),store=key==='legacy'?legacyStore:createStore(path.join(root,'tenants',key),{env:keyEnv,keyName:key}),cookiePath=key==='legacy'?'/':'/w/'+w.slug;
    const pillar=createPillarLink(root,key),tenantFeatures=()=>{const enabled=pillar?pillar.features():JSON.parse(workshop(key).modules_json);const segment=store.publicSettings().profile.segment;return segment==='drogaria'?enabled.filter(module=>!['workshop','maintenance','insights'].includes(module)):segment==='confeitaria'?enabled.filter(module=>!['workshop','maintenance'].includes(module)):enabled;},runtime=createApp(store,{...options,env,calendarRemove:ids=>google.removeEvents(key,ids),allowKodexSetup:key==='legacy',signupUrl:key==='legacy'&&env.SIGNUP_ENABLED!=='false'?'/cadastro':null,auth:{cookieName:key==='legacy'?'motobot_session':'motobot_'+key.replaceAll('-',''),cookiePath},features:tenantFeatures,workshop:()=>({name:workshop(key).name,joined_on:workshop(key).joined_on}),limits:()=>planLimits(key),calendar:()=>google.publicStatus(key)});
    store.run("UPDATE jobs SET status='failed',error='Envio interrompido por reinício; confira a conversa antes de reenviar.' WHERE status='sending'");
    const gate=express();gate.use(async(req,res,next)=>{try{if(pillar&&req.path.startsWith('/api/')&&!['/api/session','/api/logout','/api/health'].includes(req.path))await pillar.check();next();}catch(e){res.status(403).json({error:e.message});}});gate.use(runtime.app);instances.set(key,{...runtime,app:gate,store,pillar});if(!options.noAutoStart&&w.status==='active'&&tenantFeatures().includes('whatsapp')&&(fs.existsSync(path.join(store.dir,'whatsapp','session-oficina'))||fs.existsSync(path.join(store.dir,'whatsapp','baileys-auth'))))(async()=>{if(pillar){await pillar.check();if(!tenantFeatures().includes('whatsapp'))return;}await runtime.wa.start('restore');})().catch(()=>store.audit('system','whatsapp_restore_failed'));return instances.get(key);
  }
  const bots=createBots({masterStore,getTenantStore:key=>getRuntime(key).store,planLimits}),google=createGoogleCalendar({masterStore,getRuntime,env,fetcher:options.googleFetcher||fetch});
  // Only the presence of the provider key ever leaves the server (never its value): the panel shows
  // "Chave do provedor: cadastrada" from this boolean, apart from the bot's own integration keys.
  const botViews=(key,actor)=>{const has=getRuntime(key).store.publicSettings().hasApiKey;return bots.list(key,actor).map(b=>({...b,has_provider_key:!!b.is_primary&&!!has}));};
  // Money, modules and trial come from the catalog plan: a company can only hold a catalog plan.
  function planFor(planId){const p=plans.required(planId);if(!p.active)throw Error('Este plano está inativo no catálogo.');return p;}
  function provision(input){const p=workshopSchema.parse(input),plan=planFor(p.plan_id);calendarDay(p.joined_on);if(p.joined_on>localClock().day)throw Error('A adesão não pode ser futura.');if(one('SELECT id FROM workshops WHERE slug=?',p.slug))throw Error('Esse endereço já está em uso.');const trial=p.trial_ends_on!==undefined?p.trial_ends_on:(plan.trial_days>0?trialEnd(p.joined_on,plan.trial_days):null);const key=id();try{return masterStore.transaction(()=>{run('INSERT INTO workshops(id,name,slug,joined_on,monthly,setup_fee,modules_json,status,created_at,segment,plan_name,trial_ends_on,plan_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',key,p.name,p.slug,p.joined_on,plan.monthly,plan.setup_fee,JSON.stringify(plan.modules),p.status,now(),p.segment,plan.name,trial||null,plan.id);const r=getRuntime(key);r.store.saveSettings({name:p.name,business:{segment:p.segment}});if(p.slug==='denise-fonseca'&&p.segment==='confeitaria')seedDeniseTenant(r.store);if(plan.setup_fee>0)charge(key,{kind:'setup',description:'Adesão da oficina',amount:plan.setup_fee,due_on:p.joined_on});return publicWorkshop(workshop(key));});}catch(e){const orphan=instances.get(key);if(orphan){orphan.wa.stop().catch(()=>{});orphan.store.db.close();instances.delete(key);}throw e;}}
  function update(key,input){const old=workshop(key),merged={...publicWorkshop(old),...input,plan_id:input.plan_id||old.plan_id||undefined},p=workshopSchema.omit({slug:true}).partial({plan_id:true}).parse(merged);calendarDay(p.joined_on);if(p.joined_on>localClock().day)throw Error('A adesão não pode ser futura.');let planId=old.plan_id,monthly=old.monthly,modules=JSON.parse(old.modules_json),planName=old.plan_name,trial=input.trial_ends_on!==undefined?(p.trial_ends_on||null):old.trial_ends_on;if(p.plan_id&&p.plan_id!==old.plan_id){const plan=planFor(p.plan_id);planId=plan.id;monthly=plan.monthly;modules=plan.modules;planName=plan.name;if(input.trial_ends_on===undefined){const history=!!(old.trial_ends_on||old.plan_id||old.plan_exempt);trial=plan.trial_days<=0?null:history?old.trial_ends_on:trialEnd(localClock().day,plan.trial_days);}}run('UPDATE workshops SET name=?,joined_on=?,monthly=?,modules_json=?,status=?,segment=?,plan_name=?,plan_id=?,trial_ends_on=?,plan_exempt=CASE WHEN ? IS NOT NULL THEN 0 ELSE plan_exempt END WHERE id=?',p.name,p.joined_on,monthly,JSON.stringify(modules),p.status,p.segment,planName,planId,trial,planId,key);
    // An explicit segment in the edit also goes to the company's own settings (the real segment): writing only the
    // workshops row would leave the panel label and the company's behaviour pointing at different segments. A partial
    // edit without segment never touches it, so a stale row can never overwrite the configured segment.
    if(Object.hasOwn(input,'segment')){const store=getRuntime(key).store,business=store.settings().business||{};if(business.segment!==p.segment)store.saveSettings({business:{...business,segment:p.segment}});}
    if((p.status!=='active'||!modules.includes('whatsapp'))&&instances.has(key))instances.get(key).wa.stop().catch(()=>{});return publicWorkshop(workshop(key));}
  function charge(key,input){workshop(key);const p=chargeSchema.parse(input);calendarDay(p.due_on);if(p.kind==='monthly'&&!p.period)throw Error('Informe o mês da mensalidade.');if(p.kind==='setup'&&one("SELECT id FROM platform_charges WHERE workshop_id=? AND kind='setup'",key))throw Error('Adesão já lançada.');const k=id();run('INSERT INTO platform_charges(id,workshop_id,kind,description,amount,due_on,period,received_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)',k,key,p.kind,p.description,p.amount,p.due_on,p.kind==='monthly'?p.period:null,null,now());return one('SELECT * FROM platform_charges WHERE id=?',k);}
  // The company's own settings hold the real segment (they drive its behaviour); the workshops row is only the copy
  // the master list reads. A company configured before the copy was kept in sync can disagree: the panel shows the
  // real segment and the copy is repaired, so a drogaria never reads "Oficina de veículos" in the list.
  function realSegment(w){const segment=getRuntime(w.id).store.publicSettings().profile.segment;if(segment!==w.segment)run('UPDATE workshops SET segment=? WHERE id=?',segment,w.id);return segment;}
  function metrics(w){const s=getRuntime(w.id).store,from=w.joined_on,since=new Date(from+'T00:00:00-03:00').toISOString();
    const payments=s.one('SELECT COALESCE(SUM(total),0) total,COUNT(*) count FROM orders WHERE is_demo=0 AND paid=1 AND paid_at>=?',since),services=s.one("SELECT COUNT(*) n FROM orders WHERE is_demo=0 AND status='delivered' AND delivered_at>=?",since).n,appointments=s.one("SELECT COUNT(*) n FROM appointments WHERE is_demo=0 AND status='completed' AND day>=?",from).n,conversations=s.one("SELECT COUNT(DISTINCT m.conversation_id) n FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN customers x ON x.id=c.customer_id WHERE x.is_demo=0 AND c.channel='whatsapp' AND m.direction='in' AND m.created_at>=?",since).n,leads=s.one('SELECT COUNT(*) n FROM customers WHERE is_demo=0 AND created_at>=?',since).n,platform=one('SELECT COALESCE(SUM(CASE WHEN received_at IS NOT NULL THEN amount ELSE 0 END),0) received,COALESCE(SUM(CASE WHEN received_at IS NULL THEN amount ELSE 0 END),0) outstanding FROM platform_charges WHERE workshop_id=?',w.id);return {...publicWorkshop(w),segment:realSegment(w),sales:payments.total,payments:payments.count,services,appointments,conversations,leads,platformReceived:platform.received,platformOutstanding:platform.outstanding};}
  const master=express(),auth=createAuth(masterStore,{cookieName:'motobot_master',cookiePath:'/master'}),limited=rateLimit({windowMs:15*60000,limit:20,standardHeaders:'draft-8',legacyHeaders:false});
  master.disable('x-powered-by');master.set('trust proxy',1);master.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'"],imgSrc:["'self'",'data:'],upgradeInsecureRequests:process.env.NODE_ENV==='production'?[]:null}}}));master.use(express.json({limit:'128kb'}));master.use('/api',(_,res,next)=>{res.set('Cache-Control','no-store');next();});master.use('/api',auth.origin,auth.body);
  const wrap=fn=>async(req,res,next)=>{try{const r=await fn(req,res);if(!res.headersSent)res.json(r??{ok:true});}catch(e){next(e);}};
  master.get('/api/session',(req,res)=>res.json({user:auth.user(req),setupNeeded:!one('SELECT id FROM users LIMIT 1'),master:true}));
  master.post('/api/setup',limited,wrap(req=>masterStore.transaction(()=>{if(one('SELECT id FROM users LIMIT 1'))throw Error('Painel mestre já ativado.');if(!equalSecret(req.body.token,masterStore.setupToken()))throw Error('Código de ativação inválido.');const u=auth.createUser({...req.body,role:'admin'},{allowKodex:true});masterStore.audit(u.id,'platform_activated');return {ok:true};})));
  master.post('/api/login',limited,wrap((req,res)=>{const r=auth.login(req.body.email,req.body.password);if(!r)return res.status(401).json({error:'E-mail ou senha inválidos.'});auth.cookie(res,r.token);return {user:r.user};}));
  // Google sends the browser back from accounts.google.com, so the master cookie (SameSite=Strict) does not travel: this route comes
  // before requireUser and trusts only the `state` that connect issued (random, single use, 10 minutes, tied to one company and to the user who started it).
  master.get('/api/google/callback',(req,res)=>{
    const fail=code=>res.redirect(303,'/master/empresas?google_erro='+encodeURIComponent(GOOGLE_ERROR_CODES.includes(code)?code:'falha'));
    if(req.query.error)return fail('cancelado');
    google.handleCallback(String(req.query.code||''),String(req.query.state||'')).then(workshopId=>res.redirect(303,'/master/empresas/'+encodeURIComponent(workshopId)+'/integracoes?google=conectado')).catch(e=>{if(!e.expose)console.error('[google] falha ao concluir a conexão:',e.message);fail(e.expose?e.code:'falha');});
  });
  master.use('/api',auth.requireUser,auth.allow('admin'));
  master.post('/api/logout',(req,res)=>{auth.logout(req,res);res.json({ok:true});});
  master.get('/api/state',wrap(()=>{const workshops=all('SELECT * FROM workshops ORDER BY created_at').map(metrics),charges=all('SELECT c.*,w.name workshop FROM platform_charges c JOIN workshops w ON w.id=c.workshop_id ORDER BY c.due_on DESC');return {workshops:workshops.map(w=>({...w,access:accessBlock(w)||null,plan:w.plan_id?plans.get(w.plan_id):null})),plans:plans.list(),charges,modules:MODULES,segments:segmentOptions(),billing:billing.status(),totals:{monthlyContracted:workshops.filter(w=>w.status==='active').reduce((a,w)=>a+w.monthly,0),platformReceived:workshops.reduce((a,w)=>a+w.platformReceived,0),platformOutstanding:workshops.reduce((a,w)=>a+w.platformOutstanding,0),workshopSales:workshops.reduce((a,w)=>a+w.sales,0),conversations:workshops.reduce((a,w)=>a+w.conversations,0)}};}));
  master.post('/api/workshops',wrap(req=>{const w=provision(req.body);masterStore.audit(req.user.id,'workshop_created',w.id);return w;}));
  master.patch('/api/workshops/:id',wrap(req=>{const w=update(req.params.id,req.body);masterStore.audit(req.user.id,'workshop_updated',w.id);return w;}));
  master.get('/api/workshops/:id/activation',wrap(req=>{workshop(req.params.id);const s=getRuntime(req.params.id).store;if(s.one('SELECT id FROM users LIMIT 1'))throw Error('A oficina já tem administrador.');masterStore.audit(req.user.id,'workshop_activation_viewed',req.params.id);return {token:s.setupToken(),url:publicWorkshop(workshop(req.params.id)).url};}));
  master.post('/api/workshops/:id/support-access',wrap(req=>{const w=workshop(req.params.id),p=z.object({reason:z.string().trim().min(8).max(500),minutes:z.number().int().min(5).max(60)}).strict().parse(req.body),runtime=getRuntime(w.id),token=randomBytes(32).toString('hex'),sessionId=id(),expires=new Date(Date.now()+p.minutes*60000).toISOString(),s=runtime.store;s.run('INSERT INTO support_sessions(id,token_hash,actor_id,actor_name,actor_email,reason,expires_at,revoked_at,created_at) VALUES(?,?,?,?,?,?,?,NULL,?)',sessionId,hashToken(token),req.user.id,req.user.name,req.user.email,p.reason,expires,now());const entry=JSON.stringify({sessionId,companyId:w.id,company:w.name,actor:req.user.email,reason:p.reason,expires});masterStore.audit(req.user.id,'support_access_created',entry);s.audit(req.user.id,'support_access_created',entry);return {id:sessionId,url:publicWorkshop(w).url+'?support='+token,expires_at:expires,company:w.name,reason:p.reason};}));
  master.post('/api/workshops/:id/support-access/:sessionId/revoke',wrap(req=>{const w=workshop(req.params.id),s=getRuntime(w.id).store,entry=s.one('SELECT * FROM support_sessions WHERE id=?',req.params.sessionId);if(!entry)throw Error('Acesso assistido não encontrado.');if(!entry.revoked_at)s.run('UPDATE support_sessions SET revoked_at=? WHERE id=?',now(),entry.id);masterStore.audit(req.user.id,'support_access_revoked',JSON.stringify({sessionId:entry.id,companyId:w.id,actor:req.user.email}));s.audit(req.user.id,'support_access_revoked',entry.id);return {ok:true};}));
  master.get('/api/plans',wrap(()=>({plans:plans.list()})));
  master.post('/api/plans',wrap(req=>{const p=plans.create(req.body);masterStore.audit(req.user.id,'plan_created',p.id);return p;}));
  // Editing a plan updates price and modules of the companies that hold it; the one-off setup fee is never re-charged.
  // Plan and companies change in one transaction (never a plan edited with companies left on the old modules), and a company that
  // lost the whatsapp module has its WhatsApp stopped right away. Limits (users, bots) are read live, so they need no copy.
  master.patch('/api/plans/:id',wrap(async req=>{const p=masterStore.transaction(()=>{const edited=plans.update(req.params.id,req.body);run('UPDATE workshops SET monthly=?,modules_json=?,plan_name=? WHERE plan_id=?',edited.monthly,JSON.stringify(edited.modules),edited.name,edited.id);return edited;});masterStore.audit(req.user.id,'plan_updated',p.id);if(!p.modules.includes('whatsapp'))for(const w of all('SELECT id FROM workshops WHERE plan_id=?',p.id)){try{await instances.get(w.id)?.wa.stop();}catch(e){console.error('Falha ao parar o WhatsApp da empresa '+w.id+':',e.message);}}return p;}));
  master.get('/api/workshops/:id',wrap(req=>{const w=workshop(req.params.id);return {workshop:{...publicWorkshop(w),segment:realSegment(w),access:accessBlock(w)||null,plan:w.plan_id?plans.get(w.plan_id):null},bots:botViews(w.id,req.user.id),google:google.status(w.id),charges:all('SELECT c.*,w.name workshop FROM platform_charges c JOIN workshops w ON w.id=c.workshop_id WHERE c.workshop_id=? ORDER BY c.due_on DESC',w.id)};}));
  master.get('/api/workshops/:id/bots',wrap(req=>{workshop(req.params.id);return {bots:botViews(req.params.id,req.user.id)};}));
  master.post('/api/workshops/:id/bots',wrap(req=>{workshop(req.params.id);const b=bots.create(req.params.id,req.body,req.user.id);masterStore.audit(req.user.id,'bot_created',b.id);return {...b,has_provider_key:false};}));
  master.patch('/api/workshops/:id/bots/:botId',wrap(req=>{workshop(req.params.id);const {provider_key,...config}=req.body||{};const b=bots.update(req.params.id,req.params.botId,config,provider_key,req.user.id);masterStore.audit(req.user.id,'bot_updated',b.id);return b;}));
  master.post('/api/workshops/:id/bots/:botId/keys',wrap(req=>{workshop(req.params.id);return bots.issueKey(req.params.id,req.params.botId,req.user.id,{rotate:req.body?.rotate===true});}));
  // Provider checks for a company's main bot, using the company's own runtime (server/ai.js): the key typed in the form or, when blank, the one already saved
  // (encrypted) in the company. The key is never returned, logged or written to the audit trail, and is scrubbed from any error text before it leaves.
  const providerLimited=rateLimit({windowMs:10*60000,limit:30,standardHeaders:'draft-8',legacyHeaders:false,keyGenerator:req=>'master-user:'+req.user.id,message:{error:'Muitos testes seguidos. Aguarde alguns minutos e tente novamente.'}});
  const providerRequest=z.object({provider:z.enum(PROVIDERS).optional(),apiKey:z.string().trim().max(500).refine(v=>v===''||v.length>=8,'Chave inválida.').optional(),model:z.string().regex(/^[a-zA-Z0-9_.\/-]*$/).max(200).optional()});
  const KEY_LIKE=/\b(?:sk-[A-Za-z0-9_*.-]{4,}|AIza[A-Za-z0-9_*-]{4,}|nvapi-[A-Za-z0-9_*-]{4,}|Bearer\s+[A-Za-z0-9._~+\/=*-]{8,})/g;
  const scrubKeys=text=>String(text??'').replace(KEY_LIKE,'[chave removida]');
  async function providerCheck(req,action,task){
    workshop(req.params.id);
    if(!bots.get(req.params.id,req.params.botId).is_primary)throw Error('Só o bot principal usa a chave do provedor. Selecione o bot principal para listar modelos ou testar.');
    const p=providerRequest.parse(req.body||{}),runtime=getRuntime(req.params.id),secrets=[p.apiKey,runtime.store.settings().aiKey].filter(k=>k&&k.length>=8);
    if(action)masterStore.audit(req.user.id,action,req.params.botId);
    try{return await task(runtime.ai,{...p,apiKey:p.apiKey||undefined});}
    catch(e){
      // The provider refusing the credentials always gets one fixed sentence: its own text can echo (part of) the key.
      if(e?.status===401||e?.status===403)throw Error('O provedor recusou a chave informada.');
      if(secrets.some(k=>String(e?.message).includes(k)))throw Error('O provedor recusou o pedido. Confira a chave, o modelo e o provedor.');
      if(['TimeoutError','AbortError'].includes(e?.name))throw Error('O provedor demorou a responder. Tente novamente.');
      if(e instanceof SyntaxError||e instanceof z.ZodError)throw Error('O modelo não respondeu no formato do protocolo operacional. Selecione outro modelo e teste novamente.');
      // Anything left is shown with every key-looking fragment (sk-…, AIza…, nvapi-…, Bearer …) removed.
      const clean=scrubKeys(e?.message);
      if(typeof e?.message==='string'&&clean!==e.message)throw Error(clean);
      throw e;
    }
  }
  master.post('/api/workshops/:id/bots/:botId/models',providerLimited,wrap(req=>providerCheck(req,null,async(ai,p)=>({models:await ai.models(p.apiKey,p.provider)}))));
  master.post('/api/workshops/:id/bots/:botId/test',providerLimited,wrap(req=>providerCheck(req,'bot_provider_tested',(ai,p)=>ai.test(p))));
  master.post('/api/workshops/:id/bots/:botId/test-flow',providerLimited,wrap(req=>providerCheck(req,'bot_flow_tested',(ai,p)=>ai.flowTest(p))));
  master.post('/api/workshops/:id/bots/:botId/keys/:keyId/revoke',wrap(req=>{workshop(req.params.id);return bots.revokeKey(req.params.id,req.params.botId,req.params.keyId,req.user.id);}));  // Google Calendar: configured per company, only here. The OAuth callback returns to this panel.
  // (the Google callback is registered above, before the session check)
  master.get('/api/workshops/:id/google',wrap(req=>{workshop(req.params.id);return google.status(req.params.id);}));
  master.post('/api/workshops/:id/google/connect',wrap(req=>{workshop(req.params.id);return {url:google.authUrl(req.params.id,req.user.id)};}));
  master.get('/api/workshops/:id/google/calendars',wrap(async req=>{workshop(req.params.id);return {calendars:await google.calendars(req.params.id)};}));
  master.patch('/api/workshops/:id/google',wrap(req=>{workshop(req.params.id);const body=z.object({calendar_id:z.string().min(1).max(300).optional(),calendar_name:z.string().min(1).max(300).optional(),direction:z.enum(DIRECTIONS).optional()}).parse(req.body||{});return google.configure(req.params.id,body,req.user.id);}));
  master.post('/api/workshops/:id/google/sync',wrap(async req=>{workshop(req.params.id);return {...await google.sync(req.params.id,{force:true}),status:google.status(req.params.id)};}));
  master.post('/api/workshops/:id/google/disconnect',wrap(async req=>{workshop(req.params.id);return google.disconnect(req.params.id,req.user.id);}));  master.post('/api/charges/:id/billing-link',wrap(async req=>{const c=one('SELECT c.*,w.name workshop FROM platform_charges c JOIN workshops w ON w.id=c.workshop_id WHERE c.id=?',req.params.id);if(!c)throw Error('Cobrança não encontrada.');if(c.received_at)throw Error('Esta cobrança já foi recebida.');const result=await billing.createCharge({id:c.id,description:c.description,amount:c.amount,due_on:c.due_on,customer:c.workshop});run('UPDATE platform_charges SET external_ref=?,payment_url=? WHERE id=?',result.reference||null,result.url||null,c.id);masterStore.audit(req.user.id,'platform_billing_link_created',c.id);return {reference:result.reference||null,url:result.url||null};}));
  master.post('/api/workshops/:id/charges',wrap(req=>{const r=charge(req.params.id,req.body);masterStore.audit(req.user.id,'platform_charge_created',r.id);return r;}));
  master.post('/api/charges/:id/receive',wrap(req=>{const c=one('SELECT * FROM platform_charges WHERE id=?',req.params.id);if(!c)throw Error('Cobrança não encontrada.');if(req.body.confirmation!=='RECEBIDO')throw Error('Confirme o recebimento.');if(!c.received_at){run('UPDATE platform_charges SET received_at=? WHERE id=?',now(),c.id);masterStore.audit(req.user.id,'platform_receipt_recorded',c.id);}return {ok:true};}));
  // Users, Lara learning, backup, full configuration and audit of each company: the workshop app serves none of these (server/master-admin.js).
  registerMasterAdmin(master,{masterStore,getRuntime,workshop,planLimits,wrap,env});
  // LGPD tools of the master panel (export / erasure of a company, retention): the routes answer only with LGPD_TOOLS on.
  const tenantLgpd=createTenantLgpd({masterStore,root,env,instances,getRuntime,google,erasing});
  registerMasterLgpd(master,{masterStore,getRuntime,tenantLgpd,env,graceDays:options.lgpdGraceDays});
  master.use('/api',(_,res)=>res.status(404).json({error:'Rota não encontrada.'}));
  const dist=path.resolve(options.dist||'dist');if(fs.existsSync(dist)){master.use(express.static(dist,{index:false}));master.get('/{*path}',(_,res)=>res.sendFile(path.join(dist,'index.html')));}
  // File-system and network failures (mkdtemp, chmod, disk full...) carry server paths in their text: the master panel only gets a generic sentence, the detail goes to the server log (code and syscall only).
  const systemFailure=e=>typeof e?.syscall==='string'||/^E[A-Z0-9]+$/.test(String(e?.code||''));
  master.use((e,req,res,next)=>{if(res.headersSent)return next(e);if(!(e instanceof z.ZodError)&&systemFailure(e)){console.error('[master] falha do sistema ao concluir a operação:',e.code||'sem código',e.syscall||'');return res.status(400).json({error:'Não foi possível concluir a operação.'});}res.status(400).json({error:e instanceof z.ZodError?validationMessage(e):String(e.code||'').includes('SQLITE')?'Registro duplicado ou vínculo inválido.':e.message||'Não foi possível concluir.'});});
  const app=express();app.set('trust proxy',1);app.disable('x-powered-by');if(fs.existsSync(path.join(root,'pillar-licenses.json'))){const central=new URL(JSON.parse(fs.readFileSync(path.join(root,'pillar-licenses.json'),'utf8')).url);if(central.protocol!=='https:')throw Error('Pillar exige HTTPS.');app.use('/master',(_,res)=>res.redirect(303,central.origin+'/'));}else app.use('/master',master);
  // Public legal pages (flag LGPD_PUBLIC_PAGES, off by default): privacy policy, terms and cookies, read from approved files (see server/legal-pages.js).
  registerLegalPages(app,{env});
  // Open self-service signup: creates an isolated workshop with a free trial. Wired only when enabled.
  const signupPage=(res,status,error,values={})=>res.status(status).set(signupHeaders).type('html').send(renderSignup({error,values,trialDays:plans.signupPlan()?.trial_days||0,env,terms:lgpdEnabled(env)?signupTermsView():undefined,legalLinks:legalFooterLinks(env)}));
  if(env.SIGNUP_ENABLED!=='false'){
    const signupLimited=rateLimit({windowMs:60*60000,limit:Number(env.SIGNUP_LIMIT_PER_HOUR)||5,standardHeaders:'draft-8',legacyHeaders:false,handler:(req,res)=>signupPage(res,429,'Muitas tentativas. Tente novamente mais tarde.')});
    // Global ceiling on top of the per-address one: counts only signups that succeeded (invalid attempts create nothing).
    const signupGlobalLimited=rateLimit({windowMs:60*60000,limit:Number(env.SIGNUP_GLOBAL_LIMIT_PER_HOUR)||30,keyGenerator:()=>'signup-global',skipFailedRequests:true,standardHeaders:false,legacyHeaders:false,handler:(req,res)=>signupPage(res,429,'Muitas tentativas. Tente novamente mais tarde.')});
    const welcomeFailed=(key,e)=>{console.error('Falha ao enviar boas-vindas:',e.message);try{masterStore.audit('system','welcome_mail_failed',key);}catch{}};
    // The welcome e-mail is best effort and built apart from the signup: a mail or URL failure never touches the account.
    function sendWelcome(req,w,address,plan){
      if(!mailer.configured)return;
      let text;
      try{text=welcomeText({url:publicBase(req,env)+'/w/'+w.slug+'/',planName:plan.name,trialDays:plan.trial_days,phone:kodexContact(env).phone});}catch(e){return welcomeFailed(w.id,e);}
      try{Promise.resolve(mailer.send({to:address,subject:'Bem-vindo ao MotoBot',text})).catch(e=>welcomeFailed(w.id,e));}catch(e){welcomeFailed(w.id,e);}
    }
    // A company that was provisioned but could not finish the signup is canceled (not left suspended) and
    // its still unpaid setup charge is dropped, so it never shows up as money owed.
    function abandonSignup(key,reason){
      console.error('Cadastro aberto cancelado ('+key+'):',reason.message);
      try{
        run("UPDATE workshops SET status='canceled' WHERE id=?",key);
        const dropped=run('DELETE FROM platform_charges WHERE workshop_id=? AND received_at IS NULL',key).changes;
        masterStore.audit('system','signup_workshop_canceled',key);
        if(dropped>0)masterStore.audit('system','signup_setup_charge_canceled',key);
        instances.get(key)?.wa.stop().catch(()=>{});
      }catch(e){console.error('Falha ao cancelar o cadastro incompleto ('+key+'):',e.message);}
    }
    app.get('/cadastro',(req,res)=>plans.signupPlan()?signupPage(res,200,''):signupPage(res,503,'O cadastro está temporariamente indisponível. Fale com a KodeX para contratar.'));
    // Same cross-site rule as auth.origin (Sec-Fetch-Site, then Origin); a request with neither header (not a browser) is still accepted.
    const signupOrigin=(req,res,next)=>originAllowed(req,{env,allowMissingOrigin:true})?next():signupPage(res,403,'Origem da solicitação inválida. Abra a página de cadastro e tente novamente.');
    app.post('/cadastro',signupOrigin,signupLimited,signupGlobalLimited,express.urlencoded({extended:false,limit:'8kb'}),(req,res)=>{
      if(req.body?.website)return signupPage(res,400,'Não foi possível concluir o cadastro.');
      const parsed=signupSchema.safeParse(req.body||{}),values={company:req.body?.company,name:req.body?.name,email:req.body?.email};
      if(!parsed.success)return signupPage(res,400,parsed.error.issues[0].message,values);
      if(kodexEmails().includes(parsed.data.email))return signupPage(res,400,'Não foi possível criar a conta com este e-mail. Use outro endereço.',values);
      // LGPD tools: with the flag on the terms (with their current version) must be accepted before anything is created.
      if(lgpdEnabled(env)){const terms=checkSignupAcceptance(req.body);if(terms.error)return signupPage(res,400,terms.error,values);}
      const p=parsed.data,today=localClock().day,plan=plans.signupPlan();if(!plan)return signupPage(res,503,'O cadastro está temporariamente indisponível. Fale com a KodeX para contratar.',values);let slug=slugify(p.company);
      for(let i=0;i<8&&one('SELECT id FROM workshops WHERE slug=?',slug);i++)slug=slugify(p.company).slice(0,34)+'-'+randomInt(100,1000);
      let w;
      try{
        w=provision({name:p.company,slug,joined_on:today,status:'active',segment:DEFAULT_SEGMENT,plan_id:plan.id,trial_ends_on:plan.trial_days>0?trialEnd(today,plan.trial_days):null});
        const r=getRuntime(w.id),tenantAuth=createAuth(r.store,{cookieName:'motobot_'+w.id.replaceAll('-',''),cookiePath:'/w/'+w.slug});
        const owner=tenantAuth.createUser({name:p.name,email:p.email,password:p.password,role:'manager'});
        if(lgpdEnabled(env))recordSignupAcceptance(masterStore,{workshopId:w.id,userId:owner.id,ip:req.ip,ua:req.get('user-agent'),env});
        tenantAuth.cookie(res,tenantAuth.login(p.email,p.password).token);
        masterStore.audit('system','workshop_self_signup',w.id);
        sendWelcome(req,w,p.email,plan);
        return res.redirect(303,'/w/'+w.slug+'/');
      }catch(e){
        console.error('Falha no cadastro aberto:',e.message);
        try{masterStore.audit('system','workshop_self_signup_failed',w?.id||'');}catch{}
        if(w)abandonSignup(w.id,e);
        return signupPage(res,500,'Não foi possível criar a conta agora. Tente novamente ou fale com a KodeX.',values);
      }
    });
  }
  // Machine endpoint for a bot: authenticated only by that bot's own key, scoped to its company.
  const botApiLimited=rateLimit({windowMs:60000,limit:60,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Muitas requisições. Aguarde um instante.'}});
  app.get('/bot-api/:slug/:botId/status',botApiLimited,(req,res)=>{const w=one('SELECT * FROM workshops WHERE slug=?',req.params.slug),header=req.get('authorization')||'',plain=header.startsWith('Bearer ')?header.slice(7).trim():'',bot=w&&!accessBlock(w)?bots.verify(w.id,req.params.botId,plain):null;if(!bot)return res.status(401).set('Cache-Control','no-store').json({error:'Chave inválida, revogada ou sem acesso.'});res.set('Cache-Control','no-store').json({ok:true,bot:{id:bot.id,name:bot.name},workshop:{slug:w.slug}});});
    app.use('/w/:slug',(req,res,next)=>{const w=one('SELECT * FROM workshops WHERE slug=? AND id<>?',req.params.slug,'legacy');if(!w)return res.status(404).send('Oficina não encontrada.');const block=accessBlock(w);if(block)return denyAccess(req,res,block);getRuntime(w.id).app(req,res,next);});
  // Static files the pages need to draw themselves (also the master panel, which lives on the same origin) stay reachable when the
  // legacy company is blocked; its API and pages remain blocked. /master is mounted above and is never subject to this block.
  const publicAsset=p=>p.startsWith('/assets/')||['/theme-init.js','/logo-kodex.png','/apple-touch-icon.png'].includes(p)||/^\/favicon[\w.-]*$/.test(p);
  app.use((req,res,next)=>{const block=accessBlock(workshop('legacy'));if(block&&!publicAsset(req.path)&&req.path!=='/api/health')return denyAccess(req,res,block);getRuntime('legacy').app(req,res,next);});
  getRuntime('legacy');
  // Google rounds run apart from the tick, so a slow or failing Google never delays the reminders of any company. At most
  // GOOGLE_CONCURRENCY run at once, each company at most once, and each round has its own deadline (inside sync).
  const GOOGLE_CONCURRENCY=3,GOOGLE_SYNC_TIMEOUT_MS=4*60000,googleWaiting=[],googleActive=new Set(),googleRuns=new Set();let closing=false;
  async function googleRound(key){
    try{
      const before=google.status(key).last_error||'';
      await google.sync(key,{timeoutMs:GOOGLE_SYNC_TIMEOUT_MS}).catch(()=>{});
      // sync already saved the problem as last_error: one audit line per distinct error, not one every two minutes.
      const after=google.status(key).last_error||'';
      if(after&&after!==before)masterStore.audit('system','google_sync_failed',(key+': '+after).slice(0,300));
    }catch(e){console.error('Falha ao registrar a sincronização do Google da empresa '+key+':',e.message);}
  }
  function pumpGoogle(){
    while(!closing&&googleActive.size<GOOGLE_CONCURRENCY&&googleWaiting.length){
      const key=googleWaiting.shift();googleActive.add(key);
      const job=googleRound(key).finally(()=>{googleActive.delete(key);googleRuns.delete(job);pumpGoogle();});googleRuns.add(job);
    }
  }
  function scheduleGoogle(key){if(closing||!google.connectedWorkshops().includes(key)||googleActive.has(key)||googleWaiting.includes(key))return;googleWaiting.push(key);pumpGoogle();}
  let ticking=false;async function tick(){if(ticking)return;ticking=true;try{await tenantLgpd.runDue();for(const w of all('SELECT * FROM workshops')){if(accessBlock(w)){try{await instances.get(w.id)?.wa.stop();}catch(e){console.error('Falha ao parar o WhatsApp da empresa bloqueada '+w.id+':',e.message);}continue;}try{const r=getRuntime(w.id);if(r.pillar){await r.pillar.check();if(!r.pillar.features().includes('whatsapp'))await r.wa.stop();}await r.tick();scheduleGoogle(w.id);if(r.pillar){const m=metrics(w);await r.pillar.report({sales:m.sales,attendances:m.services,messages:r.store.one("SELECT COUNT(*) n FROM messages m JOIN conversations c ON m.conversation_id=c.id JOIN customers x ON c.customer_id=x.id WHERE m.direction='in' AND x.is_demo=0 AND m.created_at>=?",new Date(w.joined_on+'T00:00:00-03:00').toISOString()).n}).catch(()=>masterStore.audit('system','pillar_report_failed',w.id));}}catch(e){console.error('Falha no agendador da empresa '+w.id+':',e.message);try{const r=instances.get(w.id);if(r?.pillar)await r.wa.stop();}catch{}try{masterStore.audit('system','workshop_scheduler_failed',w.id);}catch{}}}run('DELETE FROM sessions WHERE expires_at<=?',now());}finally{ticking=false;}}
  // Closing first stops any new Google round (scheduler or queue) and waits for the running ones, so no round touches a closed database.
  async function close(){closing=true;googleWaiting.length=0;while(googleRuns.size)await Promise.allSettled([...googleRuns]);for(const r of instances.values()){await r.wa.stop();r.store.db.close();}if(!instances.has('legacy'))legacyStore.db.close();masterStore.db.close();}
  return {app,masterStore,legacyStore,plans,bots,google,provision,update,charge,metrics,getRuntime,accessBlock,tick,close,googleIdle:()=>Promise.allSettled([...googleRuns])};
}
