import {randomBytes,scryptSync,timingSafeEqual,createHash} from 'node:crypto';
import {id,now} from './db.js';
export const roles=['admin','manager','attendant','mechanic','stock'];
// KodeX staff are operational admins listed in KODEX_ADMIN_EMAILS (comma separated).
// Without the variable (development, tests) every admin counts as KodeX, so nobody is locked out.
export const kodexEmails=()=>String(process.env.KODEX_ADMIN_EMAILS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
export const isKodex=u=>!!u&&u.role==='admin'&&(kodexEmails().length===0||kodexEmails().includes(String(u.email||'').toLowerCase()));
export const hashToken=value=>createHash('sha256').update(value).digest('hex');
export function hashPassword(value){if(typeof value!=='string'||value.length<12||value.length>256)throw Error('Use uma senha de 12 a 256 caracteres.');const salt=randomBytes(16);return salt.toString('hex')+':'+scryptSync(value,salt,64).toString('hex');}
export function verifyPassword(value,hash){try{const [salt,expected]=hash.split(':');const actual=scryptSync(value,Buffer.from(salt,'hex'),64);const stored=Buffer.from(expected,'hex');return actual.length===stored.length&&timingSafeEqual(actual,stored);}catch{return false;}}
export function equalSecret(a,b){const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y);}
export function createAuth(store,{cookieName='motobot_session',cookiePath='/'}={}){
  const {one,run}=store;
  function token(req){return String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);}
  function user(req){const value=token(req);if(!value||!/^[a-f0-9]{64}$/.test(value))return null;return one('SELECT u.id,u.name,u.email,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires_at>? AND u.active=1',hashToken(value),now())||null;}
  function createUser({name,email,password,role='attendant'}){if(!roles.includes(role))throw Error('Perfil inválido.');if(typeof name!=='string'||name.trim().length<2||name.length>200)throw Error('Nome inválido.');if(typeof email!=='string'||!/^\S+@\S+\.\S+$/.test(email)||email.length>254)throw Error('E-mail inválido.');const key=id();run('INSERT INTO users(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)',key,name.trim(),email.trim().toLowerCase(),hashPassword(password),role,now());return {id:key,name,role,email};}
  function login(email,password){if(typeof email!=='string'||typeof password!=='string'||password.length>256)return null;const u=one('SELECT * FROM users WHERE email=? AND active=1',email.trim().toLowerCase());const dummy='00000000000000000000000000000000:'+ '0'.repeat(128);if(!verifyPassword(password,u?.password_hash||dummy))return null;const token=randomBytes(32).toString('hex');run('INSERT INTO sessions VALUES(?,?,?)',hashToken(token),u.id,new Date(Date.now()+7*86400000).toISOString());return {token,user:{id:u.id,name:u.name,email:u.email,role:u.role}};}
  function requireUser(req,res,next){const u=user(req);if(!u)return res.status(401).json({error:'Entre na sua conta para continuar.'});req.user=u;next();}
  function allow(...allowed){return (req,res,next)=>allowed.includes(req.user.role)?next():res.status(403).json({error:'Seu perfil não pode realizar esta ação.'});}
  const kodex=(req,res,next)=>isKodex(req.user)?next():res.status(403).json({error:'Esta configuração é feita pela equipe KodeX.'});
  function origin(req,res,next){if(['GET','HEAD','OPTIONS'].includes(req.method))return next();const expected=process.env.PUBLIC_URL?new URL(process.env.PUBLIC_URL).origin:`${req.protocol}://${req.get('host')}`;if(req.get('origin')!==expected)return res.status(403).json({error:'Origem da solicitação inválida.'});next();}
  function cookie(res,token){res.cookie(cookieName,token,{httpOnly:true,secure:process.env.PUBLIC_URL?.startsWith('https://')||false,sameSite:'strict',path:cookiePath,maxAge:7*86400000});}
  function logout(req,res){const value=token(req);if(value)run('DELETE FROM sessions WHERE hash=?',hashToken(value));res.clearCookie(cookieName,{path:cookiePath});}
  return {user,createUser,login,requireUser,allow,kodex,origin,cookie,logout};
}
