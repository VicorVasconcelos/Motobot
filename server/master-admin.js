import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import rateLimit from 'express-rate-limit';
import {z} from 'zod';
import {effectiveRole,hashPassword,isKodex,kodexEmails} from './auth.js';
import {backupDatabase} from './sqlite-backup.js';
import {backupSecretFromEnv,sha256File,writeEncryptedPackage} from './backup-crypto.js';
import {SEGMENT_IDS,businessSchema} from './segments.js';
import {parseBrand} from './brand.js';
import {parseRetail} from './retail-config.js';
import {hoursPatch,hoursView} from './business-hours.js';
import {enabled as lgpdEnabled,RETENTION_FIELDS,retentionView} from './lgpd.js';

// Per-company administration inside the master panel: users, Lara learning, database backup, full configuration and audit trail.
// Everything here runs behind the master session (requireUser + admin) and the origin check of platform.js; the workshop app serves none of it.
// Workshop users, memory and settings live in the company's own database (getRuntime(id).store); this module only reaches the company
// the :id names, so one company can never read or change another one.

const USER_ROLES=['admin','manager','attendant','mechanic','stock'];
const COMPANY_KEYS=['name','phone','address','opening','closing','lunchStart','lunchEnd','workingDays'];
const MASTER_KEYS=['welcome','reminderHours','followupDays','automations','business','stockCheckTimeoutMinutes','stockHoldMinutes','brand','retail'];
const RETAIL_NOT_DROGARIA='As regras de entrega, retirada, pagamento e receita são do segmento Drogaria. Defina o segmento da empresa como Drogaria antes de configurá-las.';
// AI configuration is edited on the company's main bot (PATCH /workshops/:id/bots/:botId), never through the settings route.
const AI_KEYS=['aiEnabled','aiProvider','aiKey','hasApiKey','aiModel','personality','autoReply','replyScope','testPhone'];

const createSchema=z.object({name:z.string().trim().min(2).max(200),email:z.string().trim().min(1).max(254),password:z.string().max(1000),role:z.enum(USER_ROLES)});
const patchUserSchema=z.object({active:z.boolean().optional(),role:z.enum(USER_ROLES).optional()});
const passwordSchema=z.object({password:z.string().max(1000)});
const decisionSchema=z.object({status:z.enum(['approved','rejected'])});
const reviewSchema=decisionSchema.extend({lesson:z.string().max(400).optional()});
const businessInputSchema=z.object({segment:z.enum(SEGMENT_IDS).optional(),assistantName:z.string().max(40).optional(),desiredImprovements:z.string().max(3000).optional()}).strict();
const settingFields={
  name:z.string().trim().min(2).max(120),phone:z.string().max(20),address:z.string().max(500),welcome:z.string().min(2).max(1500),
  opening:z.number().int().min(0).max(1410),closing:z.number().int().min(30).max(1440),lunchStart:z.number().int().min(0).max(1440),lunchEnd:z.number().int().min(0).max(1440),
  workingDays:z.array(z.number().int().min(0).max(6)).min(1).max(7),
  reminderHours:z.number().int().min(1).max(72),followupDays:z.number().int().min(1).max(30),automations:z.boolean(),business:businessInputSchema,
  // Minutes after which the human stock check raises an ALERT TO THE TEAM (urgent notice and audit record; the customer is not told) (per company, master panel only).
  stockCheckTimeoutMinutes:z.number().int().min(5).max(1440),
  // Minutes a time stays provisionally reserved for a request waiting for the stock check; when it passes Lara frees the time and warns the customer (per company, master panel only).
  stockHoldMinutes:z.number().int().min(30).max(1440),
  // Per-weekday hours and closed dates: validated by business-hours.js (the same rules as the workshop screen).
  businessHours:z.unknown(),closedDates:z.unknown(),
  // The tenant's brand (name, tagline, logo, colours): validated by brand.js (strict schema, contrast of the palette, logo file), null removes it.
  brand:z.unknown(),
  // Operational rules of a drogaria (delivery, pickup, payment, prescription): validated by retail-config.js (strict schema), null removes them. Master panel only.
  retail:z.unknown()
};
const settingsPatchSchema=z.object(settingFields).partial().strict();
// LGPD tools (flag LGPD_TOOLS): the retention keys exist only in the master panel and only while the flag is on; with it off they are unknown keys (400), as before.
const settingsPatchSchemaLgpd=z.object({...settingFields,...RETENTION_FIELDS}).partial().strict();

export function registerMasterAdmin(master,{masterStore,getRuntime,workshop,planLimits,wrap,env=process.env}){
  // Sensitive operations (create users, new passwords, access changes) share a per-user ceiling so a stolen session cannot be used to churn accounts.
  const perUser=(limit,error)=>rateLimit({windowMs:10*60000,limit,standardHeaders:'draft-8',legacyHeaders:false,keyGenerator:req=>'master-user:'+req.user.id,message:{error}});
  const limited=perUser(30,'Muitas alterações seguidas. Aguarde alguns minutos e tente novamente.');
  // Heavy reads (a full database copy, the learning lists and the audit trail) have their own, separate ceilings per master user.
  const backupLimited=perUser(5,'Muitos backups seguidos. Aguarde alguns minutos e tente novamente.');
  const readLimited=perUser(60,'Muitas consultas seguidas. Aguarde alguns minutos e tente novamente.');
  const tenant=req=>{workshop(req.params.id);return getRuntime(req.params.id);};
  // Same event in the company's trail (entity = subject id) and in the master trail (entity = "company id:subject id"); the actor is always the master user. Never receives passwords or keys.
  const record=(req,runtime,action,entity='')=>{runtime.store.audit(req.user.id,action,entity);masterStore.audit(req.user.id,action,req.params.id+(entity?':'+entity:''));};

  // ---------- Users ----------
  // KodeX staff accounts (KODEX_ADMIN_EMAILS) are ours, not the customer's: they never use up a seat.
  // Without that list (development) every admin counts as KodeX, so there everyone is counted to keep the cap observable.
  const usesSeat=u=>!(kodexEmails().length&&isKodex(u));
  // effective_role is the profile the person really has inside the company (a stored 'admin' outside the KodeX list acts as manager); role stays as stored.
  const userView=u=>({id:u.id,name:u.name,email:u.email,role:u.role,effective_role:effectiveRole(u),active:!!u.active,created_at:u.created_at,counts_seat:usesSeat(u)});
  const seatsUsed=store=>store.all('SELECT email,role FROM users WHERE active=1').filter(usesSeat).length;
  function assertUserCap(key,store,candidate){
    const cap=planLimits(key).users;
    if(cap==null||!usesSeat(candidate))return;
    if(seatsUsed(store)>=cap)throw Error(`O plano permite até ${cap} ${cap===1?'usuário ativo':'usuários ativos'}.`);
  }
  // 'admin' is KodeX staff only; a KodeX address never gets a regular profile.
  function assertRoleAllowed(role,email){
    const staff=kodexEmails().includes(String(email).trim().toLowerCase());
    if(role==='admin'&&!staff)throw Error('O perfil Administrador é exclusivo da equipe KodeX (e-mails da lista KODEX_ADMIN_EMAILS). Para o dono ou os responsáveis da empresa, use o perfil Gerente.');
    if(role!=='admin'&&staff)throw Error('Este e-mail pertence à equipe KodeX e só pode ter o perfil Administrador.');
  }
  // The responsible people of a company are its managers (a stored 'admin' outside the KodeX list acts as manager). A company is never left
  // without an active one by deactivating or demoting the last: register or reactivate another manager first. KodeX can always do that here.
  const isResponsible=u=>effectiveRole(u)==='manager';
  function assertKeepsResponsible(store,target,{deactivating,newRole}){
    if(!target.active||!isResponsible(target))return;
    const leaving=deactivating||(newRole!==undefined&&!isResponsible({...target,role:newRole}));
    if(leaving&&!store.all('SELECT id,email,role FROM users WHERE active=1 AND id<>?',target.id).some(isResponsible))throw Error('Esta é a única pessoa responsável (Gerente) ativa da empresa. Cadastre ou reative outro Gerente antes de desativar ou alterar este perfil.');
  }
  function targetUser(store,userId){
    const user=store.one('SELECT id,name,email,role,active,created_at FROM users WHERE id=?',userId);
    if(!user)throw Error('Usuário não encontrado nesta empresa.');
    return user;
  }
  function assertRoleForSegment(runtime,role){
    if(role==='mechanic'&&['drogaria','confeitaria'].includes(runtime.store.publicSettings().profile.segment))throw Error('O perfil Mecânico não está disponível para empresas deste segmento.');
  }

  master.get('/api/workshops/:id/users',wrap(req=>{
    const {store}=tenant(req);
    return {users:store.all('SELECT id,name,email,role,active,created_at FROM users ORDER BY created_at,name').map(userView),seats:{used:seatsUsed(store),limit:planLimits(req.params.id).users??null}};
  }));
  master.post('/api/workshops/:id/users',limited,wrap(req=>{
    const runtime=tenant(req),store=runtime.store,p=createSchema.parse(req.body),email=p.email.toLowerCase();
    const created=store.transaction(()=>{
      assertRoleForSegment(runtime,p.role);assertRoleAllowed(p.role,email);
      if(store.one('SELECT id FROM users WHERE email=?',email))throw Error('Já existe um usuário com este e-mail nesta empresa.');
      assertUserCap(req.params.id,store,{role:p.role,email});
      // allowKodex only for the KodeX administrator; any other profile with a KodeX address is refused by createUser itself.
      return runtime.auth.createUser({name:p.name,email,password:p.password,role:p.role},{allowKodex:p.role==='admin'});
    });
    record(req,runtime,'user_created',created.id);
    return userView(targetUser(store,created.id));
  }));
  master.patch('/api/workshops/:id/users/:userId',limited,wrap(req=>{
    const runtime=tenant(req),store=runtime.store,p=patchUserSchema.parse(req.body);
    if(p.active===undefined&&p.role===undefined)throw Error('Informe o que alterar: active ou role.');
    const outcome=store.transaction(()=>{
      const target=targetUser(store,req.params.userId),role=p.role??target.role,active=p.active??!!target.active;
      const roleChanged=role!==target.role,activeChanged=active!==!!target.active;
      if(roleChanged){assertRoleForSegment(runtime,role);assertRoleAllowed(role,target.email);}
      if(active&&!target.active)assertUserCap(req.params.id,store,{role,email:target.email});
      assertKeepsResponsible(store,target,{deactivating:!active,newRole:roleChanged?role:undefined});
      store.run('UPDATE users SET role=?,active=? WHERE id=?',role,Number(active),target.id);
      // A deactivated person is signed out at once and any pending "forgot my password" link dies with the access.
      if(!active){store.run('DELETE FROM sessions WHERE user_id=?',target.id);store.run('DELETE FROM password_resets WHERE user_id=?',target.id);}
      return {roleChanged,activeChanged};
    });
    if(outcome.activeChanged)record(req,runtime,'user_access_changed',req.params.userId);
    if(outcome.roleChanged)record(req,runtime,'user_role_changed',req.params.userId);
    return userView(targetUser(store,req.params.userId));
  }));
  // A new password for a person of the company (provisional or after a loss). Every session and every pending reset link of that person ends; the password is never logged or audited.
  master.post('/api/workshops/:id/users/:userId/password',limited,wrap(req=>{
    const runtime=tenant(req),store=runtime.store,p=passwordSchema.parse(req.body);
    store.transaction(()=>{
      const target=targetUser(store,req.params.userId);
      store.run('UPDATE users SET password_hash=? WHERE id=?',hashPassword(p.password),target.id);
      store.run('DELETE FROM sessions WHERE user_id=?',target.id);
      store.run('DELETE FROM password_resets WHERE user_id=?',target.id);
    });
    record(req,runtime,'user_password_reset',req.params.userId);
    return {ok:true};
  }));

  // Exclusão definitiva de usuário (raiz): some da lista, sessões e links morrem, referências históricas
  // perdem nome/e-mail (ator vira 'deleted-user'), chaves de API criadas pela pessoa são revogadas e uma
  // eventual conta do Painel mestre com o mesmo e-mail também é removida. Proteções: confirmação digitando
  // o e-mail, nunca a si mesmo, nunca o último Gerente responsável nem o último Administrador ativo.
  // A auditoria do ato guarda só o hash do id excluído — nome/e-mail não ficam em tela nenhuma.
  const deleteUserSchema=z.object({confirmEmail:z.string().trim().min(1).max(254)}).strict();
  const scrubStore=(store,target)=>{
    store.run('DELETE FROM sessions WHERE user_id=?',target.id);
    store.run('DELETE FROM password_resets WHERE user_id=?',target.id);
    try{store.run('DELETE FROM support_sessions WHERE actor_id=? OR lower(actor_email)=?',target.id,target.email.toLowerCase());}catch{}
    const columns=table=>{try{return store.all(`PRAGMA table_info(${table})`).map(c=>c.name);}catch{return[];}};
    for(const [table,column] of [['audit','actor'],['learning_reviews','reviewed_by'],['customer_memories','approved_by'],['workshop_knowledge','approved_by']])
      if(columns(table).includes(column))store.run(`UPDATE ${table} SET ${column}='deleted-user' WHERE ${column}=?`,target.id);
    if(columns('audit').includes('entity')){
      store.run("UPDATE audit SET entity=replace(entity,?,'deleted-user') WHERE entity LIKE ?",target.email,'%'+target.email+'%');
      if(target.name)store.run("UPDATE audit SET entity=replace(entity,?,'deleted-user') WHERE entity LIKE ?",target.name,'%'+target.name+'%');
    }
  };
  master.delete('/api/workshops/:id/users/:userId',limited,wrap(req=>{
    const runtime=tenant(req),store=runtime.store,p=deleteUserSchema.parse(req.body||{});
    const target=targetUser(store,req.params.userId);
    if(p.confirmEmail.toLowerCase()!==target.email.toLowerCase())throw Error('Para excluir definitivamente, digite o e-mail exato da pessoa.');
    if(req.user.id===target.id||String(req.user.email||'').toLowerCase()===target.email.toLowerCase())throw Error('Você não pode excluir o seu próprio acesso.');
    assertKeepsResponsible(store,target,{deactivating:true});
    if(target.active&&target.role==='admin'&&!store.all("SELECT id FROM users WHERE active=1 AND role='admin' AND id<>?",target.id).length)
      throw Error('Este é o último Administrador ativo da empresa. Cadastre outro Administrador antes de excluir.');
    let masterAccountRemoved=false,keysRevoked=0;
    store.transaction(()=>{scrubStore(store,target);store.run('DELETE FROM users WHERE id=?',target.id);});
    // Chaves de API criadas pela pessoa nesta empresa: revogadas na hora, autoria sem nome.
    try{
      keysRevoked=masterStore.run("UPDATE bot_keys SET status='revoked',revoked_at=datetime('now'),revoked_by=? WHERE workshop_id=? AND created_by=? AND status='active'",req.user.id,req.params.id,target.id).changes;
      masterStore.run("UPDATE bot_keys SET created_by='deleted-user' WHERE created_by=?",target.id);
      masterStore.run("UPDATE bot_keys SET revoked_by='deleted-user' WHERE revoked_by=?",target.id);
      masterStore.run("UPDATE bots SET created_by='deleted-user' WHERE created_by=?",target.id);
    }catch{}
    // Conta do Painel mestre com o mesmo e-mail (acesso KodeX): removida também, salvo se for a sua ou a última.
    const masterUser=masterStore.one('SELECT id,name,email,role,active FROM users WHERE lower(email)=?',target.email.toLowerCase());
    if(masterUser&&masterUser.id!==req.user.id){
      const others=masterStore.all("SELECT id FROM users WHERE active=1 AND id<>?",masterUser.id).length;
      if(others>0){masterStore.transaction(()=>{scrubStore(masterStore,masterUser);masterStore.run('DELETE FROM users WHERE id=?',masterUser.id);});masterAccountRemoved=true;}
    }
    try{masterStore.run("UPDATE audit SET actor='deleted-user' WHERE actor=?",target.id);
      masterStore.run("UPDATE audit SET entity=replace(entity,?,'deleted-user') WHERE entity LIKE ?",target.email,'%'+target.email+'%');}catch{}
    record(req,runtime,'user_deleted',createHash('sha256').update(target.id).digest('hex').slice(0,16));
    return {ok:true,masterAccountRemoved,keysRevoked};
  }));

  // ---------- Lara learning ----------
  master.get('/api/workshops/:id/memory',readLimited,wrap(req=>tenant(req).memory.listForStaff()));
  master.patch('/api/workshops/:id/memory/candidates/:itemId',wrap(req=>tenant(req).memory.reviewCandidate(req.params.itemId,decisionSchema.parse(req.body).status,req.user.id)));
  master.patch('/api/workshops/:id/memory/memories/:itemId',wrap(req=>tenant(req).memory.reviewMemory(req.params.itemId,decisionSchema.parse(req.body).status,req.user.id)));
  master.patch('/api/workshops/:id/memory/reviews/:itemId',wrap(req=>{const p=reviewSchema.parse(req.body);return tenant(req).memory.reviewIssue(req.params.itemId,p.status,p.lesson,req.user.id);}));
  master.delete('/api/workshops/:id/memory/lessons/:itemId',wrap(req=>{tenant(req).memory.deleteLesson(req.params.itemId,req.user.id);return {ok:true};}));
  master.delete('/api/workshops/:id/memory/customers/:itemId',wrap(req=>{const runtime=tenant(req);runtime.core.required('customers',req.params.itemId);runtime.memory.clearCustomer(req.params.itemId,req.user.id);return {ok:true};}));
  master.delete('/api/workshops/:id/memory/knowledge/:itemId',wrap(req=>tenant(req).memory.deleteKnowledge(req.params.itemId,req.user.id)));

  // ---------- Backup ----------
  // The copy is made in a private temporary folder inside the company's own data directory, sent, and always removed afterwards (also on error).
  // M12: when BACKUP_KEY_FILE / BACKUP_PASSPHRASE is configured the download is an ENCRYPTED package (AES-256-GCM, see server/backup-crypto.js; restore with
  // scripts/backup-decrypt.mjs). Without either, the behavior is the one that always existed (the plain SQLite file) and the response carries the header
  // X-MotoBot-Backup: unencrypted (the body is not changed). A configured but invalid secret is refused: it never falls back to a plain download.
  master.get('/api/workshops/:id/backup',backupLimited,wrap(async(req,res)=>{
    const runtime=tenant(req),secret=backupSecretFromEnv(env),dir=fs.mkdtempSync(path.join(runtime.store.dir,'backups','download-'));
    try{
      const file=path.join(dir,'motobot.sqlite');
      await backupDatabase(runtime.store.db,file);
      fs.chmodSync(file,0o600);
      record(req,runtime,'database_backup');
      res.set('Cache-Control','no-store');
      const slug=workshop(req.params.id).slug;
      if(secret){
        const packed=path.join(dir,'backup.mbk'),manifest={version:1,kind:'motobot-company-backup',createdAt:new Date().toISOString(),entries:[{name:'motobot.sqlite',size:fs.statSync(file).size,sha256:await sha256File(file)}]};
        await writeEncryptedPackage(packed,[{name:'motobot.sqlite',file},{name:'MANIFEST.json',data:Buffer.from(JSON.stringify(manifest,null,2))}],secret);
        res.set('X-MotoBot-Backup','encrypted-v1');
        await new Promise((resolve,reject)=>res.download(packed,'motobot-'+slug+'.mbk',err=>err?reject(err):resolve()));
      }else{
        res.set('X-MotoBot-Backup','unencrypted');
        await new Promise((resolve,reject)=>res.download(file,'motobot-'+slug+'.sqlite',err=>err?reject(err):resolve()));
      }
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
  }));

  // ---------- Full configuration ----------
  // Never the AI fields (they stay on the main bot).
  function settingsView(runtime){
    const full=runtime.store.publicSettings();
    return {...Object.fromEntries([...COMPANY_KEYS,...MASTER_KEYS,'profile'].map(k=>[k,full[k]])),...hoursView(full),...(lgpdEnabled(env)?retentionView(full):{})};
  }
  master.get('/api/workshops/:id/settings',wrap(req=>settingsView(tenant(req))));
  master.patch('/api/workshops/:id/settings',wrap(req=>{
    const runtime=tenant(req),store=runtime.store,body=req.body;
    if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Corpo inválido.');
    if(Object.keys(body).some(k=>AI_KEYS.includes(k)))throw Error('A configuração de IA (provedor, chave, modelo, personalidade, resposta automática, alcance e telefone de teste) é feita no bot principal da empresa.');
    const patch=(lgpdEnabled(env)?settingsPatchSchemaLgpd:settingsPatchSchema).parse(body),current=store.settings(),merged={...Object.fromEntries([...COMPANY_KEYS,...MASTER_KEYS].map(k=>[k,current[k]])),...patch};
    if(!Object.hasOwn(patch,'businessHours')&&(merged.opening>=merged.closing||merged.lunchEnd<merged.lunchStart))throw Error('Confira os horários de funcionamento e intervalo.');
    const hours=hoursPatch(current,patch);
    if(patch.business){
      const mix={...current.business,...patch.business};
      for(const k of ['assistantName','desiredImprovements'])if(typeof mix[k]==='string'&&!mix[k].trim())delete mix[k];
      merged.business=businessSchema.parse(mix);
    }
    // The brand themes the tenant's panel, whatever the segment; null removes it (back to the default theme).
    if(Object.hasOwn(patch,'brand')&&patch.brand!==null)merged.brand=parseBrand(patch.brand);
    // The operational rules exist only for the "drogaria" segment too; null removes them (no rules = the behaviour that exists today).
    if(Object.hasOwn(patch,'retail')&&patch.retail!==null){
      if(merged.business?.segment!=='drogaria')throw Error(RETAIL_NOT_DROGARIA);
      merged.retail=parseRetail(patch.retail);
    }
    const keys=Object.keys(patch);
    store.transaction(()=>{
      store.saveSettings({...Object.fromEntries(keys.filter(k=>!['businessHours','closedDates'].includes(k)).map(k=>[k,merged[k]])),...hours});
      // The company row in the master list shows the segment: keep it equal to the configured one.
      if(keys.includes('business')&&merged.business.segment)masterStore.run('UPDATE workshops SET segment=? WHERE id=?',merged.business.segment,req.params.id);
    });
    record(req,runtime,'settings_saved',keys.join(','));
    return settingsView(runtime);
  }));

  // ---------- Audit trail of the company ----------
  master.get('/api/workshops/:id/audit',readLimited,wrap(req=>{
    const {store}=tenant(req),names=new Map([...masterStore.all('SELECT id,name FROM users').map(u=>[u.id,u.name+' (KodeX)']),...store.all('SELECT id,name FROM users').map(u=>[u.id,u.name])]);
    return {audit:store.all('SELECT id,actor,action,entity,created_at FROM audit ORDER BY created_at DESC LIMIT 100').map(e=>({...e,actor_name:names.get(e.actor)||(e.actor==='deleted-user'?'Usuário excluído':e.actor)}))};
  }));
}
