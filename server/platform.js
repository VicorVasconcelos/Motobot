import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {createStore,id,now} from './db.js';
import {createAuth,equalSecret} from './auth.js';
import {createApp} from './app.js';
import {localClock} from './core.js';
import {calendarDay} from './growth.js';
import {createPillarLink} from './pillar.js';
import {SEGMENT_IDS,DEFAULT_SEGMENT,segmentOptions} from './segments.js';
import {createBilling} from './billing.js';
import {createMailer} from './mailer.js';
import {kodexContact} from './contact.js';
import {signupSchema,slugify,trialEnd,renderSignup,signupHeaders} from './signup.js';
import {randomInt} from 'node:crypto';

export const MODULES=['inbox','agenda','workshop','stock','maintenance','campaigns','insights','ai','whatsapp','export'];
const workshopSchema=z.object({name:z.string().trim().min(2).max(120),slug:z.string().regex(/^[a-z][a-z0-9-]{2,39}$/),joined_on:z.string(),monthly:z.number().int().min(0).max(100000000),setup_fee:z.number().int().min(0).max(100000000),modules:z.array(z.enum(MODULES)).max(MODULES.length),status:z.enum(['active','suspended']).default('active'),segment:z.enum(SEGMENT_IDS).default(DEFAULT_SEGMENT),plan_name:z.string().trim().max(60).default(''),trial_ends_on:z.string().nullable().optional()});
const chargeSchema=z.object({kind:z.enum(['setup','monthly','extra']),description:z.string().trim().min(3).max(300),amount:z.number().int().min(1).max(100000000),due_on:z.string(),period:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional()});

export function createPlatform(directory,options={}){
  const root=path.resolve(directory),masterStore=createStore(path.join(root,'platform')),legacyStore=createStore(root),{one,all,run}=masterStore;
  masterStore.db.exec(`CREATE TABLE IF NOT EXISTS workshops(id TEXT PRIMARY KEY,name TEXT NOT NULL,slug TEXT NOT NULL UNIQUE,joined_on TEXT NOT NULL,monthly INTEGER NOT NULL,setup_fee INTEGER NOT NULL,modules_json TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS platform_charges(id TEXT PRIMARY KEY,workshop_id TEXT NOT NULL REFERENCES workshops(id),kind TEXT NOT NULL,description TEXT NOT NULL,amount INTEGER NOT NULL CHECK(amount>0),due_on TEXT NOT NULL,period TEXT,received_at TEXT,created_at TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS monthly_charge_unique ON platform_charges(workshop_id,period) WHERE kind='monthly';`);
  // Additive migrations: existing rows keep working and default to the workshop segment.
  const addColumn=(table,column,definition)=>{if(!masterStore.db.prepare('PRAGMA table_info('+table+')').all().some(c=>c.name===column))masterStore.db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+definition);};
  addColumn('workshops','segment',"TEXT NOT NULL DEFAULT 'oficina'");addColumn('workshops','plan_name',"TEXT NOT NULL DEFAULT ''");addColumn('workshops','trial_ends_on','TEXT');addColumn('platform_charges','external_ref','TEXT');addColumn('platform_charges','payment_url','TEXT');
  const env=options.env||process.env,billing=createBilling(env,options.fetcher||fetch),mailer=options.mailer||createMailer(env);
  if(!one("SELECT id FROM workshops WHERE id='legacy'"))run('INSERT INTO workshops(id,name,slug,joined_on,monthly,setup_fee,modules_json,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)','legacy',legacyStore.settings().name,'principal',localClock().day,0,0,JSON.stringify(MODULES),'active',now());
  const instances=new Map(),workshop=(key)=>{const w=one('SELECT * FROM workshops WHERE id=?',key);if(!w)throw Error('Oficina não encontrada.');return w;},publicWorkshop=w=>({...w,modules:JSON.parse(w.modules_json),modules_json:undefined,url:w.id==='legacy'?'/':'/w/'+w.slug+'/'});
  // A workshop has access while its plan is active: not suspended and, when a trial end is set, not past it.
  function accessBlock(w){if(w.status!=='active')return 'Acesso da oficina suspenso. Fale com a administração da plataforma.';if(w.trial_ends_on&&w.trial_ends_on<localClock().day)return 'O período de teste desta oficina terminou e não há plano ativo. Fale com a administração da plataforma para contratar.';return '';}
  function denyAccess(req,res,message){if(req.path.startsWith('/api/'))return res.status(403).json({error:message,blocked:true});return res.status(403).type('html').send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acesso bloqueado</title><body style="font-family:sans-serif;background:#1E2226;color:#F2F4F7;display:grid;place-items:center;min-height:100vh;margin:0"><main style="max-width:420px;padding:24px;text-align:center"><h1>Acesso bloqueado</h1><p>'+message+'</p><p>Fale com a KodeX: <a style=\"color:#76D600\" href=\"'+kodexContact(env).whatsapp+'\">'+kodexContact(env).phone+'</a></p></main>');}
  function getRuntime(key){if(instances.has(key))return instances.get(key);const w=workshop(key),store=key==='legacy'?legacyStore:createStore(path.join(root,'tenants',key)),cookiePath=key==='legacy'?'/':'/w/'+w.slug;
    const pillar=createPillarLink(root,key),runtime=createApp(store,{...options,signupUrl:key==='legacy'&&env.SIGNUP_ENABLED!=='false'?'/cadastro':null,auth:{cookieName:key==='legacy'?'motobot_session':'motobot_'+key.replaceAll('-',''),cookiePath},features:()=>pillar?pillar.features():JSON.parse(workshop(key).modules_json),workshop:()=>({name:workshop(key).name,joined_on:workshop(key).joined_on})});
    store.run("UPDATE jobs SET status='failed',error='Envio interrompido por reinício; confira a conversa antes de reenviar.' WHERE status='sending'");
    const gate=express();gate.use(async(req,res,next)=>{try{if(pillar&&req.path.startsWith('/api/')&&!['/api/session','/api/logout','/api/health'].includes(req.path))await pillar.check();next();}catch(e){res.status(403).json({error:e.message});}});gate.use(runtime.app);instances.set(key,{...runtime,app:gate,store,pillar});if(!options.noAutoStart&&w.status==='active'&&JSON.parse(w.modules_json).includes('whatsapp')&&fs.existsSync(path.join(store.dir,'whatsapp','session-oficina')))(async()=>{if(pillar){await pillar.check();if(!pillar.features().includes('whatsapp'))return;}await runtime.wa.start();})().catch(()=>store.audit('system','whatsapp_restore_failed'));return instances.get(key);
  }
  function provision(input){const p=workshopSchema.parse(input);calendarDay(p.joined_on);if(p.joined_on>localClock().day)throw Error('A adesão não pode ser futura.');if(new Set(p.modules).size!==p.modules.length)throw Error('Módulo duplicado.');if(one('SELECT id FROM workshops WHERE slug=?',p.slug))throw Error('Esse endereço já está em uso.');const key=id();try{return masterStore.transaction(()=>{run('INSERT INTO workshops(id,name,slug,joined_on,monthly,setup_fee,modules_json,status,created_at,segment,plan_name,trial_ends_on) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',key,p.name,p.slug,p.joined_on,p.monthly,p.setup_fee,JSON.stringify(p.modules),p.status,now(),p.segment,p.plan_name,p.trial_ends_on||null);const r=getRuntime(key);r.store.saveSettings({name:p.name,business:{segment:p.segment}});if(p.setup_fee>0)charge(key,{kind:'setup',description:'Adesão da oficina',amount:p.setup_fee,due_on:p.joined_on});return publicWorkshop(workshop(key));});}catch(e){const orphan=instances.get(key);if(orphan){orphan.wa.stop().catch(()=>{});orphan.store.db.close();instances.delete(key);}throw e;}}
  function update(key,input){const old=workshop(key),p=workshopSchema.omit({slug:true}).parse({...publicWorkshop(old),...input});calendarDay(p.joined_on);if(p.joined_on>localClock().day)throw Error('A adesão não pode ser futura.');run('UPDATE workshops SET name=?,joined_on=?,monthly=?,setup_fee=?,modules_json=?,status=?,segment=?,plan_name=?,trial_ends_on=? WHERE id=?',p.name,p.joined_on,p.monthly,p.setup_fee,JSON.stringify(p.modules),p.status,p.segment,p.plan_name,p.trial_ends_on||null,key);if((p.status==='suspended'||!p.modules.includes('whatsapp'))&&instances.has(key))instances.get(key).wa.stop().catch(()=>{});return publicWorkshop(workshop(key));}
  function charge(key,input){workshop(key);const p=chargeSchema.parse(input);calendarDay(p.due_on);if(p.kind==='monthly'&&!p.period)throw Error('Informe o mês da mensalidade.');if(p.kind==='setup'&&one("SELECT id FROM platform_charges WHERE workshop_id=? AND kind='setup'",key))throw Error('Adesão já lançada.');const k=id();run('INSERT INTO platform_charges(id,workshop_id,kind,description,amount,due_on,period,received_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)',k,key,p.kind,p.description,p.amount,p.due_on,p.kind==='monthly'?p.period:null,null,now());return one('SELECT * FROM platform_charges WHERE id=?',k);}
  function metrics(w){const s=getRuntime(w.id).store,from=w.joined_on,since=new Date(from+'T00:00:00-03:00').toISOString();
    const payments=s.one('SELECT COALESCE(SUM(total),0) total,COUNT(*) count FROM orders WHERE is_demo=0 AND paid=1 AND paid_at>=?',since),services=s.one("SELECT COUNT(*) n FROM orders WHERE is_demo=0 AND status='delivered' AND delivered_at>=?",since).n,appointments=s.one("SELECT COUNT(*) n FROM appointments WHERE is_demo=0 AND status='completed' AND day>=?",from).n,conversations=s.one("SELECT COUNT(DISTINCT m.conversation_id) n FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN customers x ON x.id=c.customer_id WHERE x.is_demo=0 AND c.channel='whatsapp' AND m.direction='in' AND m.created_at>=?",since).n,leads=s.one('SELECT COUNT(*) n FROM customers WHERE is_demo=0 AND created_at>=?',since).n,platform=one('SELECT COALESCE(SUM(CASE WHEN received_at IS NOT NULL THEN amount ELSE 0 END),0) received,COALESCE(SUM(CASE WHEN received_at IS NULL THEN amount ELSE 0 END),0) outstanding FROM platform_charges WHERE workshop_id=?',w.id);return {...publicWorkshop(w),sales:payments.total,payments:payments.count,services,appointments,conversations,leads,platformReceived:platform.received,platformOutstanding:platform.outstanding};}
  const master=express(),auth=createAuth(masterStore,{cookieName:'motobot_master',cookiePath:'/master'}),limited=rateLimit({windowMs:15*60000,limit:20,standardHeaders:'draft-8',legacyHeaders:false});
  master.disable('x-powered-by');master.set('trust proxy',1);master.use(helmet({contentSecurityPolicy:{directives:{defaultSrc:["'self'"],styleSrc:["'self'","'unsafe-inline'"],imgSrc:["'self'",'data:'],upgradeInsecureRequests:process.env.NODE_ENV==='production'?[]:null}}}));master.use(express.json({limit:'128kb'}));master.use('/api',(_,res,next)=>{res.set('Cache-Control','no-store');next();});master.use('/api',auth.origin);
  const wrap=fn=>async(req,res,next)=>{try{const r=await fn(req,res);if(!res.headersSent)res.json(r??{ok:true});}catch(e){next(e);}};
  master.get('/api/session',(req,res)=>res.json({user:auth.user(req),setupNeeded:!one('SELECT id FROM users LIMIT 1'),master:true}));
  master.post('/api/setup',limited,wrap(req=>masterStore.transaction(()=>{if(one('SELECT id FROM users LIMIT 1'))throw Error('Painel mestre já ativado.');if(!equalSecret(req.body.token,masterStore.setupToken()))throw Error('Código de ativação inválido.');const u=auth.createUser({...req.body,role:'admin'});masterStore.audit(u.id,'platform_activated');return {ok:true};})));
  master.post('/api/login',limited,wrap((req,res)=>{const r=auth.login(req.body.email,req.body.password);if(!r)return res.status(401).json({error:'E-mail ou senha inválidos.'});auth.cookie(res,r.token);return {user:r.user};}));
  master.use('/api',auth.requireUser,auth.allow('admin'));
  master.post('/api/logout',(req,res)=>{auth.logout(req,res);res.json({ok:true});});
  master.get('/api/state',wrap(()=>{const workshops=all('SELECT * FROM workshops ORDER BY created_at').map(metrics),charges=all('SELECT c.*,w.name workshop FROM platform_charges c JOIN workshops w ON w.id=c.workshop_id ORDER BY c.due_on DESC');return {workshops:workshops.map(w=>({...w,access:accessBlock(w)||null})),charges,modules:MODULES,segments:segmentOptions(),billing:billing.status(),totals:{monthlyContracted:workshops.filter(w=>w.status==='active').reduce((a,w)=>a+w.monthly,0),platformReceived:workshops.reduce((a,w)=>a+w.platformReceived,0),platformOutstanding:workshops.reduce((a,w)=>a+w.platformOutstanding,0),workshopSales:workshops.reduce((a,w)=>a+w.sales,0),conversations:workshops.reduce((a,w)=>a+w.conversations,0)}};}));
  master.post('/api/workshops',wrap(req=>{const w=provision(req.body);masterStore.audit(req.user.id,'workshop_created',w.id);return w;}));
  master.patch('/api/workshops/:id',wrap(req=>{const w=update(req.params.id,req.body);masterStore.audit(req.user.id,'workshop_updated',w.id);return w;}));
  master.get('/api/workshops/:id/activation',wrap(req=>{workshop(req.params.id);const s=getRuntime(req.params.id).store;if(s.one('SELECT id FROM users LIMIT 1'))throw Error('A oficina já tem administrador.');masterStore.audit(req.user.id,'workshop_activation_viewed',req.params.id);return {token:s.setupToken(),url:publicWorkshop(workshop(req.params.id)).url};}));
  master.post('/api/charges/:id/billing-link',wrap(async req=>{const c=one('SELECT c.*,w.name workshop FROM platform_charges c JOIN workshops w ON w.id=c.workshop_id WHERE c.id=?',req.params.id);if(!c)throw Error('Cobrança não encontrada.');if(c.received_at)throw Error('Esta cobrança já foi recebida.');const result=await billing.createCharge({id:c.id,description:c.description,amount:c.amount,due_on:c.due_on,customer:c.workshop});run('UPDATE platform_charges SET external_ref=?,payment_url=? WHERE id=?',result.reference||null,result.url||null,c.id);masterStore.audit(req.user.id,'platform_billing_link_created',c.id);return {reference:result.reference||null,url:result.url||null};}));
  master.post('/api/workshops/:id/charges',wrap(req=>{const r=charge(req.params.id,req.body);masterStore.audit(req.user.id,'platform_charge_created',r.id);return r;}));
  master.post('/api/charges/:id/receive',wrap(req=>{const c=one('SELECT * FROM platform_charges WHERE id=?',req.params.id);if(!c)throw Error('Cobrança não encontrada.');if(req.body.confirmation!=='RECEBIDO')throw Error('Confirme o recebimento.');if(!c.received_at){run('UPDATE platform_charges SET received_at=? WHERE id=?',now(),c.id);masterStore.audit(req.user.id,'platform_receipt_recorded',c.id);}return {ok:true};}));
  master.use('/api',(_,res)=>res.status(404).json({error:'Rota não encontrada.'}));
  const dist=path.resolve(options.dist||'dist');if(fs.existsSync(dist)){master.use(express.static(dist,{index:false}));master.get('/{*path}',(_,res)=>res.sendFile(path.join(dist,'index.html')));}
  master.use((e,req,res,next)=>{if(res.headersSent)return next(e);res.status(400).json({error:e instanceof z.ZodError?'Confira os campos e valores informados.':String(e.code||'').includes('SQLITE')?'Registro duplicado ou vínculo inválido.':e.message||'Não foi possível concluir.'});});
  const app=express();app.set('trust proxy',1);app.disable('x-powered-by');if(fs.existsSync(path.join(root,'pillar-licenses.json'))){const central=new URL(JSON.parse(fs.readFileSync(path.join(root,'pillar-licenses.json'),'utf8')).url);if(central.protocol!=='https:')throw Error('Pillar exige HTTPS.');app.use('/master',(_,res)=>res.redirect(303,central.origin+'/'));}else app.use('/master',master);
  // Open self-service signup: creates an isolated workshop with a free trial. Wired only when enabled.
  const trialDays=Math.max(1,Math.min(60,Number(env.SIGNUP_TRIAL_DAYS)||7)),signupModules=(env.SIGNUP_MODULES?String(env.SIGNUP_MODULES).split(',').map(x=>x.trim()).filter(x=>MODULES.includes(x)):MODULES.filter(x=>x!=='whatsapp'));
  const signupPage=(res,status,error,values={})=>res.status(status).set(signupHeaders).type('html').send(renderSignup({error,values,trialDays,env}));
  if(env.SIGNUP_ENABLED!=='false'){
    const signupLimited=rateLimit({windowMs:60*60000,limit:Number(env.SIGNUP_LIMIT_PER_HOUR)||5,standardHeaders:'draft-8',legacyHeaders:false,handler:(req,res)=>signupPage(res,429,'Muitas tentativas. Tente novamente mais tarde.')});
    app.get('/cadastro',(req,res)=>signupPage(res,200,''));
    app.post('/cadastro',signupLimited,express.urlencoded({extended:false,limit:'8kb'}),(req,res)=>{
      if(req.body?.website)return signupPage(res,400,'Não foi possível concluir o cadastro.');
      const parsed=signupSchema.safeParse(req.body||{}),values={company:req.body?.company,name:req.body?.name,email:req.body?.email};
      if(!parsed.success)return signupPage(res,400,parsed.error.issues[0].message,values);
      const p=parsed.data,today=localClock().day;let slug=slugify(p.company);
      for(let i=0;i<8&&one('SELECT id FROM workshops WHERE slug=?',slug);i++)slug=slugify(p.company).slice(0,34)+'-'+randomInt(100,1000);
      let w;
      try{
        w=provision({name:p.company,slug,joined_on:today,monthly:0,setup_fee:0,modules:signupModules,status:'active',segment:DEFAULT_SEGMENT,plan_name:'Teste gratuito',trial_ends_on:trialEnd(today,trialDays)});
        const r=getRuntime(w.id),tenantAuth=createAuth(r.store,{cookieName:'motobot_'+w.id.replaceAll('-',''),cookiePath:'/w/'+w.slug});
        tenantAuth.createUser({name:p.name,email:p.email,password:p.password,role:'admin'});
        tenantAuth.cookie(res,tenantAuth.login(p.email,p.password).token);
        masterStore.audit('system','workshop_self_signup',w.id);
        if(mailer.configured)mailer.send({to:p.email,subject:'Bem-vindo ao MotoBot',text:`Olá, ${p.name}!\n\nSua oficina "${p.company}" foi criada com ${trialDays} dias de teste gratuito.\nAcesse: ${(env.PUBLIC_URL?new URL(env.PUBLIC_URL).origin:req.protocol+'://'+req.get('host'))}/w/${w.slug}/\n\nPrecisa de algo personalizado? Fale com a KodeX: ${kodexContact(env).phone}`}).catch(e=>console.error('Falha ao enviar boas-vindas:',e.message));
        return res.redirect(303,'/w/'+w.slug+'/');
      }catch(e){
        if(w)run("UPDATE workshops SET status='suspended' WHERE id=?",w.id);
        return signupPage(res,400,'Não foi possível criar a conta agora. Tente novamente ou fale com a KodeX.',values);
      }
    });
  }  app.use('/w/:slug',(req,res,next)=>{const w=one('SELECT * FROM workshops WHERE slug=? AND id<>?',req.params.slug,'legacy');if(!w)return res.status(404).send('Oficina não encontrada.');const block=accessBlock(w);if(block)return denyAccess(req,res,block);getRuntime(w.id).app(req,res,next);});
  app.use((req,res,next)=>{const block=accessBlock(workshop('legacy'));if(block&&!req.path.startsWith('/assets/')&&req.path!=='/api/health')return denyAccess(req,res,block);getRuntime('legacy').app(req,res,next);});
  getRuntime('legacy');
  let ticking=false;async function tick(){if(ticking)return;ticking=true;try{for(const w of all("SELECT * FROM workshops WHERE status='active'")){const r=getRuntime(w.id);try{if(r.pillar){await r.pillar.check();if(!r.pillar.features().includes('whatsapp'))await r.wa.stop();}await r.tick();if(r.pillar){const m=metrics(w);await r.pillar.report({sales:m.sales,attendances:m.services,messages:r.store.one("SELECT COUNT(*) n FROM messages m JOIN conversations c ON m.conversation_id=c.id JOIN customers x ON c.customer_id=x.id WHERE m.direction='in' AND x.is_demo=0 AND m.created_at>=?",new Date(w.joined_on+'T00:00:00-03:00').toISOString()).n}).catch(()=>masterStore.audit('system','pillar_report_failed',w.id));}}catch{if(r.pillar)await r.wa.stop();masterStore.audit('system','workshop_scheduler_failed',w.id);}}run('DELETE FROM sessions WHERE expires_at<=?',now());}finally{ticking=false;}}
  async function close(){for(const r of instances.values()){await r.wa.stop();r.store.db.close();}if(!instances.has('legacy'))legacyStore.db.close();masterStore.db.close();}
  return {app,masterStore,legacyStore,provision,update,charge,metrics,getRuntime,tick,close};
}
