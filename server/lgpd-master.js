import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import rateLimit from 'express-rate-limit';
import {z} from 'zod';
import {id,now} from './db.js';
import {isValidEmail} from './auth.js';
import {AUDIT,LgpdError,SAFE_FILE,enabled,eraseGraceDays,sha256} from './lgpd.js';

// LGPD tools of the master panel (KodeX only): export and erasure of a whole company, and the retention routes of a company.
// The routes sit behind the master session (requireUser + admin) and the origin check of platform.js, and answer only with LGPD_TOOLS on.
// Tests and tools must only ever point this at a temporary data directory.

const SAFE_ID=/^[A-Za-z0-9][A-Za-z0-9-]{7,63}$/;
// What the application cannot reach: listed in every erasure result so that a person finishes the job by hand.
const MANUAL_PENDING=[
  'Backups manuais da VPS (cópias do diretório de dados feitas antes de atualizações, por exemplo "cp -a /opt/motobot/data …-backup-<data>") continuam existindo e contêm os dados desta empresa: apague-os manualmente conforme a política de backup [A DEFINIR].',
  'Snapshots ou backups do provedor de hospedagem/VPS, se existirem.',
  'Cópias de exportações (JSON/SQLite) baixadas pela equipe em computadores, e-mails ou nuvens pessoais.'
];

// The only place where a path is built for deletion: a plain folder named by a safe id, directly inside <data>/tenants, never a link.
export function assertSafeTenantId(key){
  if(typeof key!=='string'||key==='legacy'||!SAFE_ID.test(key))throw new LgpdError(400,'Identificador da empresa inválido para exclusão.');
  return key;
}
export function resolveTenantDir(root,key){
  assertSafeTenantId(key);
  const tenantsRoot=path.resolve(root,'tenants'),dir=path.resolve(tenantsRoot,key);
  if(path.dirname(dir)!==tenantsRoot||path.basename(dir)!==key)throw new LgpdError(400,'Identificador da empresa inválido para exclusão.');
  let stat;
  try{stat=fs.lstatSync(dir);}catch(e){if(e.code==='ENOENT')return {dir,exists:false};throw e;}
  if(stat.isSymbolicLink()||!stat.isDirectory())throw new LgpdError(400,'O diretório da empresa não é uma pasta comum: exclusão recusada.');
  const same=value=>process.platform==='win32'?value.toLowerCase():value,real=fs.realpathSync(dir),realRoot=fs.realpathSync(tenantsRoot);
  if(same(path.dirname(real))!==same(realRoot)||same(path.basename(real))!==same(key))throw new LgpdError(400,'O diretório da empresa aponta para fora da pasta de empresas: exclusão recusada.');
  return {dir,exists:true};
}

// A fingerprint of what the directory held (relative names and sizes, never contents) and the number of files.
function inventory(dir){
  const entries=[];
  const walk=(current,prefix)=>{
    for(const entry of fs.readdirSync(current,{withFileTypes:true})){
      const relative=prefix?prefix+'/'+entry.name:entry.name;
      if(entry.isDirectory())walk(path.join(current,entry.name),relative);
      else{let size=0;try{size=fs.lstatSync(path.join(current,entry.name)).size;}catch{}entries.push(`${relative}\t${size}`);}
    }
  };
  walk(dir,'');
  entries.sort();
  return {files:entries.length,mediaFiles:entries.filter(entry=>entry.startsWith('media/')).length,sha256:sha256(entries.join('\n'))};
}

const publicWorkshopView=w=>({id:w.id,name:w.name,slug:w.slug,joined_on:w.joined_on,monthly:w.monthly,setup_fee:w.setup_fee,modules:JSON.parse(w.modules_json),status:w.status,segment:w.segment,plan_id:w.plan_id,plan_name:w.plan_name,trial_ends_on:w.trial_ends_on,created_at:w.created_at});
const parsed=text=>{try{return JSON.parse(text);}catch{return {};}};
const MANUAL_PENDING_CALENDAR='Eventos já criados no Google Calendar do dono (com nome do cliente e placa) permanecem na agenda dele depois de desconectar o MotoBot: o dono precisa removê-los manualmente.';
// Outside the tenant folder, so never touched here: listed for a person to finish (the Google revocation whenever Google did not confirm it).
export function manualPending(root,key,revoked){
  const list=[...MANUAL_PENDING,MANUAL_PENDING_CALENDAR];
  if(fs.existsSync(path.join(root,'pillar-cache-'+key+'.json')))list.push(`O cache de licença Pillar desta empresa (<diretório de dados>/pillar-cache-${key}.json) fica fora da pasta da empresa e não foi tocado: apague-o manualmente.`);
  if(revoked!==true)list.push('A revogação do acesso ao Google não foi confirmada: peça ao dono da conta para remover o MotoBot em myaccount.google.com/permissions.');
  return list;
}

// A company erasure that failed is retried by the scheduler after RETRY_AFTER_MS, at most MAX_ATTEMPTS times; then an alert is left in the audit.
const MAX_ATTEMPTS=5,RETRY_AFTER_MS=60*60*1000;

export function createTenantLgpd({masterStore,root,env=process.env,instances,getRuntime,google,erasing}){
  // One execution per company at a time (route and scheduler share this set).
  const inFlight=new Set();
  // ----- export -----
  // Every table of the company database is dumped (so a table added later is never forgotten), except credentials: users and sessions are
  // listed apart without hashes, the settings without the AI key, and the consent link token never leaves.
  function exportTenant(w,runtime){
    const store=runtime.store,skip=new Set(['users','sessions','password_resets','settings','lgpd_gate']),deny={customer_consents:['token_hash','token_cipher']},tables={};
    for(const {name} of store.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")){
      if(skip.has(name))continue;
      const rows=store.all('SELECT * FROM "'+name.replaceAll('"','""')+'"'),hidden=deny[name];
      tables[name]=hidden?rows.map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>!hidden.includes(key)))):rows;
    }
    const mediaDir=path.join(store.dir,'media');
    const media=store.all('SELECT id,customer_id,conversation_id,quote_id,mime,filename,size,created_at,storage_name FROM media ORDER BY rowid').map(({storage_name,...row})=>{
      let exists=false,hash=null;
      if(SAFE_FILE.test(storage_name)){try{hash=createHash('sha256').update(fs.readFileSync(path.join(mediaDir,storage_name))).digest('hex');exists=true;}catch{}}
      return {...row,exists,sha256:hash};
    });
    const {aiKey,...settings}=store.settings();
    const bots=masterStore.all('SELECT id,name,provider,model,personality,ai_enabled,auto_reply,reply_scope,test_phone,is_primary,created_by,created_at,updated_at FROM bots WHERE workshop_id=? ORDER BY created_at',w.id).map(bot=>({...bot,keys:masterStore.all('SELECT id,status,created_at,last_used_at,revoked_at FROM bot_keys WHERE bot_id=? ORDER BY created_at',bot.id)}));
    const link=masterStore.one('SELECT account_email,calendar_id,calendar_name,direction,connected_at,connected_by,last_sync_at,last_pull_at,last_attempt_at,last_error FROM gcal_connections WHERE workshop_id=?',w.id);
    return {
      kind:'lgpd_tenant_export',version:1,exportedAt:new Date().toISOString(),workshop:publicWorkshopView(w),
      billing:{charges:masterStore.all('SELECT id,kind,description,amount,due_on,period,received_at,created_at FROM platform_charges WHERE workshop_id=? ORDER BY due_on',w.id)},
      bots,google:link?{connected:true,...link}:{connected:false},
      accountConsents:masterStore.all("SELECT * FROM consents WHERE subject_type='workshop' AND subject_id=? ORDER BY rowid",w.id),
      masterAudit:masterStore.all('SELECT id,actor,action,entity,created_at FROM audit WHERE entity=? OR entity LIKE ? ORDER BY created_at',w.id,w.id+':%'),
      tenant:{settings,users:store.all('SELECT id,name,email,role,active,created_at FROM users ORDER BY created_at,name'),tables,media}
    };
  }

  // ----- execution -----
  const countOf=(store,sql)=>{try{return store.one(sql).n;}catch{return 0;}};
  async function executeErasure(request,{actor}){
    const key=request.workshop_id;
    if(inFlight.has(key))throw new LgpdError(409,'Já há uma exclusão desta empresa em andamento. Aguarde a conclusão.');
    inFlight.add(key);
    const prior=parsed(request.details),attempt=(Number(prior.attempts)||0)+1;
    let saved=prior.plan||null;
    try{
      const w=masterStore.one('SELECT * FROM workshops WHERE id=?',key);
      if(!w)throw new LgpdError(404,'Oficina não encontrada.');
      if(w.id!==key||w.slug!==request.slug)throw new LgpdError(400,'A solicitação não corresponde mais a esta empresa.');
      const target=resolveTenantDir(root,key);
      let categories={customers:0,vehicles:0,conversations:0,messages:0,appointments:0,quotes:0,orders:0,users:0,files:0,media_files:0},fingerprint={files:0,mediaFiles:0,sha256:sha256('')},runtime=null,revoked=null;
      if(target.exists){
        runtime=getRuntime(key);
        const s=runtime.store;
        fingerprint=inventory(target.dir);
        categories={customers:countOf(s,'SELECT COUNT(*) n FROM customers'),vehicles:countOf(s,'SELECT COUNT(*) n FROM vehicles'),conversations:countOf(s,'SELECT COUNT(*) n FROM conversations'),messages:countOf(s,'SELECT COUNT(*) n FROM messages'),appointments:countOf(s,'SELECT COUNT(*) n FROM appointments'),quotes:countOf(s,'SELECT COUNT(*) n FROM quotes'),orders:countOf(s,'SELECT COUNT(*) n FROM orders'),users:countOf(s,'SELECT COUNT(*) n FROM users'),files:fingerprint.files,media_files:fingerprint.mediaFiles};
        saved={categories,inventory_sha256:fingerprint.sha256,files:fingerprint.files,media_files:fingerprint.mediaFiles};
      }else if(saved?.categories){
        // A retry after the files were already removed: the inventory taken by the first attempt is reused.
        categories=saved.categories;fingerprint={files:saved.files||0,mediaFiles:saved.media_files||0,sha256:saved.inventory_sha256||fingerprint.sha256};
      }
      // The request is 'executing' and the company blocked (not served, not billed) BEFORE anything is removed: if the process dies or a step
      // fails from here on, the state says so and the scheduler finishes the job later.
      masterStore.transaction(()=>{
        masterStore.run("UPDATE lgpd_tenant_requests SET status='executing',details=? WHERE id=?",JSON.stringify({attempts:attempt,last_attempt_at:now(),plan:saved}),request.id);
        masterStore.run("UPDATE workshops SET status='canceled' WHERE id=?",key);
      });
      // From here on nothing may reopen the company (a request for /w/<slug> would recreate its folder).
      erasing.add(key);
      let finished=false;
      try{
        if(runtime){try{await runtime.wa.stop(true);}catch{}}
        try{const result=await google.disconnect(key,actor);revoked=result?.revoked??null;}catch{masterStore.run('DELETE FROM gcal_connections WHERE workshop_id=?',key);}
        if(runtime){try{runtime.store.db.close();}catch{}instances.delete(key);}
        if(target.exists){
          fs.rmSync(target.dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
          if(fs.existsSync(target.dir))throw Error('Não foi possível apagar todos os arquivos da empresa.');
        }
        const stamp=now();
        masterStore.transaction(()=>{
          masterStore.run('INSERT INTO lgpd_gate(token) VALUES(?)',request.id);
          masterStore.run("UPDATE consents SET meta='{\"anonymized\":true}' WHERE subject_type='workshop' AND subject_id=?",key);
          masterStore.run('DELETE FROM lgpd_gate WHERE token=?',request.id);
          // What fiscal rules may still require is kept as a minimal summary (amounts and dates, no description or payment link).
          const charges=masterStore.all('SELECT kind,amount,due_on,period,received_at FROM platform_charges WHERE workshop_id=? ORDER BY due_on',key);
          masterStore.run('DELETE FROM bot_keys WHERE workshop_id=?',key);
          masterStore.run('DELETE FROM bots WHERE workshop_id=?',key);
          masterStore.run('DELETE FROM gcal_connections WHERE workshop_id=?',key);
          masterStore.run('DELETE FROM platform_charges WHERE workshop_id=?',key);
          masterStore.run('DELETE FROM workshops WHERE id=?',key);
          const pending=manualPending(root,key,revoked);
          masterStore.run('INSERT INTO lgpd_tenant_erasures(id,request_id,workshop_id,slug,requested_by,requester_email_sha256,requested_at,erase_after,executed_at,executed_by,inventory_sha256,categories_json,fiscal_json,manual_pending_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id(),request.id,key,request.slug,request.requested_by,sha256(request.requester_email||''),request.created_at,request.erase_after,stamp,actor,fingerprint.sha256,JSON.stringify(categories),JSON.stringify({charges}),JSON.stringify(pending));
          masterStore.run("UPDATE lgpd_tenant_requests SET status='executed',executed_at=?,executed_by=?,requester_email=NULL,details=? WHERE id=?",stamp,actor,JSON.stringify({categories,manual_pending:pending.length}),request.id);
          masterStore.audit(actor,AUDIT.tenantErased,key);
        });
        finished=true;
        return {status:'executed',workshop_id:key,slug:request.slug,executed_at:stamp,categories,inventory_sha256:fingerprint.sha256,manualPending:manualPending(root,key,revoked)};
      }finally{
        // After a failure the company stays blocked from being reopened while its files are already gone; the retry removes the mark.
        if(finished||fs.existsSync(target.dir))erasing.delete(key);
      }
    }catch(e){
      try{
        const info={attempts:attempt,last_attempt_at:now(),error:e instanceof LgpdError?e.message:String(e?.code||e?.name||'Error').slice(0,60),...(saved?{plan:saved}:{})};
        masterStore.run("UPDATE lgpd_tenant_requests SET status='failed',details=? WHERE id=? AND status<>'executed'",JSON.stringify(info),request.id);
        masterStore.audit(actor,AUDIT.tenantEraseFailed,String(key).slice(0,100));
        if(attempt>=MAX_ATTEMPTS)masterStore.audit(actor,AUDIT.tenantEraseFailed,String(key).slice(0,100)+':max_attempts');
      }catch{}
      throw e;
    }finally{inFlight.delete(key);}
  }
  // The scheduler: a scheduled erasure whose grace period is over is executed here, never before; a failed one (or one left 'executing' by
  // a crash) is tried again after RETRY_AFTER_MS, up to MAX_ATTEMPTS times.
  async function runDue(){
    if(!enabled(env))return;
    const at=now(),stamp=Date.now();
    const due=masterStore.all("SELECT * FROM lgpd_tenant_requests WHERE status IN ('scheduled','failed','executing') AND erase_after<=? ORDER BY erase_after LIMIT 50",at).filter(request=>{
      if(inFlight.has(request.workshop_id))return false;
      if(request.status==='scheduled')return true;
      const info=parsed(request.details),last=Date.parse(info.last_attempt_at||'');
      return (Number(info.attempts)||0)<MAX_ATTEMPTS&&(Number.isNaN(last)||stamp-last>=RETRY_AFTER_MS);
    }).slice(0,5);
    for(const request of due){
      try{await executeErasure(request,{actor:'system'});}catch(e){console.error('[lgpd] exclusão de empresa não concluída:',e?.status||e?.code||e?.name||'erro');}
    }
  }
  return {exportTenant,executeErasure,runDue};
}

export function registerMasterLgpd(master,{masterStore,getRuntime,tenantLgpd,env=process.env,graceDays:graceOverride}){
  const gate=(req,res,next)=>enabled(env)?next():next('route');
  const handle=fn=>async(req,res,next)=>{try{const value=await fn(req,res);if(!res.headersSent)res.json(value??{ok:true});}catch(e){if(e instanceof LgpdError)return res.status(e.status).json({error:e.message,...(e.plan?{plan:e.plan}:{})});next(e);}};
  const perUser=(limit,error)=>rateLimit({windowMs:10*60000,limit,standardHeaders:'draft-8',legacyHeaders:false,keyGenerator:req=>'master-lgpd:'+req.user.id,message:{error}});
  const exportLimited=perUser(20,'Muitas exportações seguidas. Aguarde alguns minutos e tente novamente.'),changeLimited=perUser(60,'Muitas solicitações seguidas. Aguarde alguns minutos e tente novamente.');
  const find=req=>{const w=masterStore.one('SELECT * FROM workshops WHERE id=?',req.params.id);if(!w)throw new LgpdError(404,'Oficina não encontrada.');return w;};
  // Same event in the company's trail and in the master trail; the actor is the master user. Never receives personal data or secrets.
  const record=(req,runtime,action,entity='')=>{runtime.store.audit(req.user.id,action,entity);masterStore.audit(req.user.id,action,req.params.id+(entity?':'+entity:''));};
  const confirmBody=z.object({confirm:z.string().max(200)}).strict(),eraseBody=z.object({confirm:z.string().max(200),requesterEmail:z.string().max(254)}).strict(),retentionBody=z.object({confirm:z.string().max(200),confirmLargePurge:z.boolean().optional()}).strict();
  const phraseFor=(prefix,w)=>`${prefix} ${w.slug}`;
  const wrongPhrase=prefix=>new LgpdError(400,`Confirmação inválida. Envie {"confirm":"${prefix} <endereço da empresa>"}.`);

  master.get('/api/workshops/:id/lgpd/export',gate,exportLimited,handle((req,res)=>{
    const w=find(req),runtime=getRuntime(w.id),data=tenantLgpd.exportTenant(w,runtime);
    record(req,runtime,AUDIT.tenantExport);
    res.attachment(`motobot-empresa-${w.slug}.json`);
    return data;
  }));

  master.get('/api/workshops/:id/lgpd/requests',gate,handle(req=>{
    if(!/^[A-Za-z0-9-]{1,64}$/.test(req.params.id))throw new LgpdError(404,'Oficina não encontrada.');
    return {
      requests:masterStore.all('SELECT id,workshop_id,slug,requested_by,requester_email,status,erase_after,created_at,cancelled_at,cancelled_by,executed_at,executed_by,details FROM lgpd_tenant_requests WHERE workshop_id=? ORDER BY created_at DESC,rowid DESC',req.params.id).map(row=>({...row,details:parsed(row.details)})),
      erasures:masterStore.all('SELECT id,request_id,workshop_id,slug,requested_by,requested_at,erase_after,executed_at,executed_by,inventory_sha256,categories_json,fiscal_json,manual_pending_json FROM lgpd_tenant_erasures WHERE workshop_id=? ORDER BY executed_at DESC',req.params.id).map(({categories_json,fiscal_json,manual_pending_json,...row})=>({...row,categories:parsed(categories_json),fiscal:parsed(fiscal_json),manualPending:parsed(manual_pending_json)}))
    };
  }));

  // 1) request: nothing is deleted now; the grace period (LGPD_ERASE_GRACE_DAYS, 30 by default, never below 7) starts.
  master.post('/api/workshops/:id/lgpd/erase',gate,changeLimited,handle(req=>{
    const w=find(req);
    if(w.id==='legacy')throw new LgpdError(400,'A empresa principal (legado) não pode ser apagada por esta ferramenta.');
    assertSafeTenantId(w.id);
    const body=eraseBody.parse(req.body);
    if(body.confirm!==phraseFor('APAGAR EMPRESA',w))throw wrongPhrase('APAGAR EMPRESA');
    const email=body.requesterEmail.trim().toLowerCase();
    if(!isValidEmail(email))throw new LgpdError(400,'Informe um e-mail válido do solicitante.');
    if(masterStore.one("SELECT id FROM lgpd_tenant_requests WHERE workshop_id=? AND status='scheduled'",w.id))throw new LgpdError(409,'Já existe uma solicitação de exclusão agendada para esta empresa.');
    const graceDays=eraseGraceDays(env,{override:graceOverride}),eraseAfter=new Date(Date.now()+graceDays*86400000).toISOString(),key=id(),runtime=getRuntime(w.id);
    masterStore.run("INSERT INTO lgpd_tenant_requests(id,workshop_id,slug,requested_by,requester_email,status,erase_after,created_at) VALUES(?,?,?,?,?,'scheduled',?,?)",key,w.id,w.slug,req.user.id,email,eraseAfter,now());
    record(req,runtime,AUDIT.tenantEraseScheduled,key);
    return {id:key,status:'scheduled',graceDays,erase_after:eraseAfter,slug:w.slug};
  }));

  // 2) cancel during the grace period.
  master.post('/api/workshops/:id/lgpd/erase/cancel',gate,changeLimited,handle(req=>{
    const w=find(req),request=masterStore.one("SELECT * FROM lgpd_tenant_requests WHERE workshop_id=? AND status='scheduled' ORDER BY created_at DESC LIMIT 1",w.id);
    if(!request)throw new LgpdError(409,'Não há solicitação de exclusão agendada para esta empresa.');
    masterStore.run("UPDATE lgpd_tenant_requests SET status='cancelled',cancelled_at=?,cancelled_by=?,requester_email=NULL WHERE id=?",now(),req.user.id,request.id);
    record(req,getRuntime(w.id),AUDIT.tenantEraseCancelled,request.id);
    return {id:request.id,status:'cancelled'};
  }));

  // 3) explicit execution, only after the grace period (the scheduler does the same on the tick).
  master.post('/api/workshops/:id/lgpd/erase/execute',gate,changeLimited,handle(async req=>{
    const w=find(req),body=confirmBody.parse(req.body);
    if(body.confirm!==phraseFor('APAGAR EMPRESA',w))throw wrongPhrase('APAGAR EMPRESA');
    const request=masterStore.one("SELECT * FROM lgpd_tenant_requests WHERE workshop_id=? AND status IN ('scheduled','failed','executing') ORDER BY created_at DESC LIMIT 1",w.id);
    if(!request)throw new LgpdError(409,'Não há solicitação de exclusão agendada para esta empresa.');
    if(request.erase_after>now())throw new LgpdError(409,`A carência ainda não terminou: a exclusão só pode ser executada a partir de ${request.erase_after}.`);
    return tenantLgpd.executeErasure(request,{actor:req.user.id});
  }));

  // ----- retention (M6) -----
  master.get('/api/workshops/:id/lgpd/retention-plan',gate,handle(req=>getRuntime(find(req).id).lgpd.retention.plan()));
  master.post('/api/workshops/:id/lgpd/retention-run',gate,changeLimited,handle(async req=>{
    const w=find(req),body=retentionBody.parse(req.body);
    if(body.confirm!==phraseFor('EXPURGAR',w))throw wrongPhrase('EXPURGAR');
    const runtime=getRuntime(w.id),result=await runtime.lgpd.retention.run({actor:req.user.id,confirmLargePurge:body.confirmLargePurge===true});
    masterStore.audit(req.user.id,AUDIT.retentionRun,w.id+':'+(result.protocol||'sem-itens'));
    return result;
  }));
}
