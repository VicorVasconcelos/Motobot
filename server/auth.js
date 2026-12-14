import {randomBytes,scryptSync,timingSafeEqual,createHash} from 'node:crypto';
import {z} from 'zod';
import {id,now} from './db.js';
export const roles=['admin','manager','attendant','mechanic','stock'];
// KodeX staff are operational admins listed in KODEX_ADMIN_EMAILS (comma separated).
// Without the variable (development, tests) every admin counts as KodeX, so nobody is locked out.
export const kodexEmails=()=>String(process.env.KODEX_ADMIN_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
export const isKodex=u=>!!u&&u.role==='admin'&&(kodexEmails().length===0||kodexEmails().includes(String(u.email||'').toLowerCase()));
// In a workshop, 'admin' means KodeX staff only. A stored 'admin' whose e-mail is not on the KodeX list is the workshop owner
// from before the profile split: it acts as 'manager' (nothing is migrated). Without KODEX_ADMIN_EMAILS every admin is KodeX.
export const effectiveRole=u=>u&&u.role==='admin'&&!isKodex(u)?'manager':u?.role;
// In production the server must not start without the KodeX staff list (otherwise every workshop admin
// would count as KodeX) or without the public URL (used for e-mail links and the origin check).
export function assertProductionConfig(env=process.env){
  if(env.NODE_ENV!=='production')return;
  const problems=[],url=String(env.PUBLIC_URL||'').trim();
  if(!String(env.KODEX_ADMIN_EMAILS||'').split(',').some(x=>x.trim()))problems.push('KODEX_ADMIN_EMAILS (e-mails da equipe KodeX, separados por vírgula): sem ela todo administrador de oficina teria acesso à área KodeX.');
  if(!url)problems.push('PUBLIC_URL (endereço público do sistema, com https): usado nos links dos e-mails e na verificação de origem.');
  else{try{if(new URL(url).protocol!=='https:')problems.push('PUBLIC_URL precisa usar https:// em produção.');}catch{problems.push('PUBLIC_URL não é um endereço válido.');}}
  if(problems.length)throw Error('Configuração insegura para produção. Defina antes de iniciar:\n- '+problems.join('\n- '));
}
// The base address used in e-mail links. It never comes from the Host header in production; outside
// production (development, tests) the request host is accepted so nothing needs configuring.
export function publicBase(req,env=process.env){
  const url=String(env.PUBLIC_URL||'').trim();
  if(url)return new URL(url).origin;
  if(env.NODE_ENV==='production')throw Error('PUBLIC_URL é obrigatório em produção.');
  return `${req.protocol}://${req.get('host')}`;
}
// Cross-site request check shared by every state-changing route. Browsers always send Sec-Fetch-Site: anything other than
// same-origin is refused. When Origin is present it must be exactly the public base. A request without Origin is accepted
// only where allowMissingOrigin is set AND Sec-Fetch-Site is absent too (clients that are not browsers).
export function originAllowed(req,{env=process.env,allowMissingOrigin=false}={}){
  const site=req.get('sec-fetch-site');
  if(site&&site!=='same-origin')return false;
  let expected;
  try{expected=publicBase(req,env);}catch{return false;}
  const sent=req.get('origin');
  if(sent===undefined)return allowMissingOrigin&&!site;
  return sent===expected;
}
// A single plain address: no lists, display names, quotes, spaces or line breaks (blocks recipient/header injection).
export function isValidEmail(value){
  if(typeof value!=='string'||value.length<6||value.length>254||/[\s,;<>"()\[\]\\:\x00-\x1f\x7f]/.test(value))return false;
  const parts=value.split('@');
  return parts.length===2&&parts[0].length>=1&&parts[0].length<=64&&z.string().email().safeParse(value).success;
}
export const hashToken=value=>createHash('sha256').update(value).digest('hex');
export function hashPassword(value){if(typeof value!=='string'||value.length<12||value.length>256)throw Error('Use uma senha de 12 a 256 caracteres.');const salt=randomBytes(16);return salt.toString('hex')+':'+scryptSync(value,salt,64).toString('hex');}
export function verifyPassword(value,hash){try{const [salt,expected]=hash.split(':');const actual=scryptSync(value,Buffer.from(salt,'hex'),64);const stored=Buffer.from(expected,'hex');return actual.length===stored.length&&timingSafeEqual(actual,stored);}catch{return false;}}
export function equalSecret(a,b){const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y);}
export function createAuth(store,{cookieName='motobot_session',cookiePath='/',workshopRoles=false,supportCookieName='motobot_support'}={}){
  const {one,run}=store;
  // workshopRoles is on for workshop apps only: the master panel keeps the stored role (its own admins are KodeX by definition).
  const shaped=u=>u&&workshopRoles?{...u,role:effectiveRole(u)}:u;
  function token(req){return String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);}
  function supportToken(req){return String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(supportCookieName+'='))?.slice(supportCookieName.length+1);}
  function user(req){const value=token(req);if(value&&/^[a-f0-9]{64}$/.test(value)){const regular=shaped(one('SELECT u.id,u.name,u.email,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires_at>? AND u.active=1',hashToken(value),now()));if(regular)return regular;}const support=supportToken(req);if(!support||!/^[a-f0-9]{64}$/.test(support))return null;const row=one('SELECT * FROM support_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>? ',hashToken(support),now());return row?{id:'support:'+row.id,name:row.actor_name+' · KodeX',email:row.actor_email,role:'manager',support:true,supportId:row.id,supportReason:row.reason,supportExpiresAt:row.expires_at}:null;}
  // KodeX staff addresses (KODEX_ADMIN_EMAILS) are refused unless the caller explicitly vouches for the context
  // ({allowKodex:true}: the master panel setup, the master user routes and the main workshop setup).
  function createUser({name,email,password,role='attendant'},{allowKodex=false}={}){if(!roles.includes(role))throw Error('Perfil inválido.');if(typeof name!=='string'||name.trim().length<2||name.length>200)throw Error('Nome inválido.');if(typeof email!=='string'||!isValidEmail(email.trim()))throw Error('E-mail inválido.');if(allowKodex!==true&&kodexEmails().includes(email.trim().toLowerCase()))throw Error('Não foi possível criar a conta com este e-mail. Use outro endereço.');const key=id();run('INSERT INTO users(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)',key,name.trim(),email.trim().toLowerCase(),hashPassword(password),role,now());return {id:key,name,role,email};}
  function login(email,password){if(typeof email!=='string'||typeof password!=='string'||password.length>256)return null;const u=one('SELECT * FROM users WHERE email=? AND active=1',email.trim().toLowerCase());const dummy='00000000000000000000000000000000:'+ '0'.repeat(128);if(!verifyPassword(password,u?.password_hash||dummy))return null;const token=randomBytes(32).toString('hex');run('INSERT INTO sessions VALUES(?,?,?)',hashToken(token),u.id,new Date(Date.now()+7*86400000).toISOString());return {token,user:shaped({id:u.id,name:u.name,email:u.email,role:u.role})};}
  function requireUser(req,res,next){const u=user(req);if(!u)return res.status(401).json({error:'Entre na sua conta para continuar.'});req.user=u;next();}
  function allow(...allowed){return (req,res,next)=>allowed.includes(req.user.role)?next():res.status(403).json({error:'Seu perfil não pode realizar esta ação.'});}
  const kodex=(req,res,next)=>isKodex(req.user)?next():res.status(403).json({error:'Esta configuração é feita pela equipe KodeX.'});
  // Browsers always send Sec-Fetch-Site: anything other than same-origin (a page on another site or
  // sub-domain) is refused before the Origin comparison. Non-browser clients do not send it.
  function origin(req,res,next){if(['GET','HEAD','OPTIONS'].includes(req.method))return next();if(!originAllowed(req))return res.status(403).json({error:'Origem da solicitação inválida.'});next();}
  // Express 5 leaves req.body undefined when no body was sent: handlers can then read fields safely.
  const body=(req,res,next)=>{if(req.body===undefined||req.body===null)req.body={};next();};
  function cookie(res,token){res.cookie(cookieName,token,{httpOnly:true,secure:process.env.PUBLIC_URL?.startsWith('https://')||false,sameSite:'strict',path:cookiePath,maxAge:7*86400000});}
  function supportLogin(value,res){if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))throw Error('Link de acesso assistido inválido ou expirado.');const row=one('SELECT * FROM support_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?',hashToken(value),now());if(!row)throw Error('Link de acesso assistido inválido ou expirado.');res.cookie(supportCookieName,value,{httpOnly:true,secure:process.env.PUBLIC_URL?.startsWith('https://')||false,sameSite:'strict',path:cookiePath,maxAge:Math.max(1000,new Date(row.expires_at)-Date.now())});store.audit('support:'+row.id,'support_session_started',row.id);return {ok:true};}
  function logout(req,res){const value=token(req);if(value)run('DELETE FROM sessions WHERE hash=?',hashToken(value));const support=supportToken(req);if(support&&/^[a-f0-9]{64}$/.test(support))run('UPDATE support_sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL',now(),hashToken(support));res.clearCookie(cookieName,{path:cookiePath});res.clearCookie(supportCookieName,{path:cookiePath});}
  return {user,createUser,login,requireUser,allow,kodex,origin,body,cookie,logout,supportLogin};
}
