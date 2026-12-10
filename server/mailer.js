import nodemailer from 'nodemailer';
import {isValidEmail} from './auth.js';

const SMTP_GROUP=['SMTP_HOST','SMTP_USER','SMTP_PASS'],API_GROUP=['MAIL_API_URL','MAIL_API_KEY'];
const warned=new WeakMap();

// Lists, in plain words and without any value, what is missing when e-mail is only partly configured.
export function mailConfigIssues(env=process.env){
  const has=key=>!!String(env[key]??'').trim(),missing=keys=>keys.filter(key=>!has(key));
  const smtpReady=missing([...SMTP_GROUP,'MAIL_FROM']).length===0,apiReady=missing([...API_GROUP,'MAIL_FROM']).length===0&&/^https:/i.test(String(env.MAIL_API_URL).trim());
  if(smtpReady||apiReady)return [];
  const issues=[];
  if([...SMTP_GROUP,'SMTP_PORT'].some(has))issues.push(`E-mail por SMTP incompleto: faltam ${missing([...SMTP_GROUP,'MAIL_FROM']).join(', ')}. O envio de e-mails está desativado.`);
  if(API_GROUP.some(has)){const lacking=missing([...API_GROUP,'MAIL_FROM']);if(has('MAIL_API_URL')&&!/^https:/i.test(String(env.MAIL_API_URL).trim()))lacking.push('MAIL_API_URL precisa usar https');issues.push(`E-mail por API incompleto: ${lacking.length?'faltam/ajuste '+lacking.join(', '):'configuração inválida'}. O envio de e-mails está desativado.`);}
  if(!issues.length&&has('MAIL_FROM'))issues.push('MAIL_FROM definido, mas sem SMTP_HOST/SMTP_USER/SMTP_PASS nem MAIL_API_URL/MAIL_API_KEY. O envio de e-mails está desativado.');
  return issues;
}
// One plain address only: a list, display name or line break would let callers redirect or multiply the message.
function assertMessage({to,subject}){
  if(!isValidEmail(to))throw Error('Destinatário de e-mail inválido: informe um único endereço.');
  if(typeof subject!=='string'||/[\r\n]/.test(subject))throw Error('Assunto de e-mail inválido.');
}
const snippet=(text,secrets)=>secrets.filter(Boolean).reduce((value,secret)=>value.split(secret).join('[redigido]'),String(text||'')).replace(/\s+/g,' ').trim().slice(0,200);

// E-mail delivery is chosen by environment, never by code. Two options:
//  1. SMTP (e.g. Gmail with an app password): SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM.
//  2. HTTPS API: MAIL_API_URL, MAIL_API_KEY, MAIL_FROM; the adapter POSTs {from,to,subject,text}.
export function createMailer(env=process.env,fetcher=fetch,smtpFactory=nodemailer.createTransport,logger=console){
  const seen=warned.get(logger)||new Set();warned.set(logger,seen);
  for(const issue of mailConfigIssues(env))if(!seen.has(issue)){seen.add(issue);logger.warn(issue);}
  const from=String(env.MAIL_FROM||'').trim();
  const host=String(env.SMTP_HOST||'').trim(),user=String(env.SMTP_USER||'').trim(),pass=String(env.SMTP_PASS||'');
  if(host&&user&&pass&&from){
    const port=Number(env.SMTP_PORT)||465,transport=smtpFactory({host,port,secure:port===465,requireTLS:port!==465,connectionTimeout:15000,greetingTimeout:15000,socketTimeout:20000,auth:{user,pass}});
    return {
      configured:true,
      async send({to,subject,text}){assertMessage({to,subject});await transport.sendMail({from,to,subject,text});}
    };
  }
  const url=String(env.MAIL_API_URL||'').trim(),key=String(env.MAIL_API_KEY||'').trim();
  const configured=!!url&&!!key&&!!from&&/^https:/i.test(url);
  return {
    configured,
    async send({to,subject,text}){
      if(!configured)throw Error('E-mail não configurado. Defina SMTP_HOST, SMTP_USER, SMTP_PASS e MAIL_FROM (ou MAIL_API_URL, MAIL_API_KEY e MAIL_FROM).');
      assertMessage({to,subject});
      const response=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify({from,to,subject,text}),signal:AbortSignal.timeout(20000)});
      if(!response.ok){
        const detail=snippet(await response.text().catch(()=>''),[key,url]);
        logger.error(`Provedor de e-mail respondeu ${response.status}${detail?': '+detail:''}`);
        throw Error(`O provedor de e-mail respondeu com erro ${response.status}.`);
      }
    }
  };
}
