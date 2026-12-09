import nodemailer from 'nodemailer';

// E-mail delivery is chosen by environment, never by code. Two options:
//  1. SMTP (e.g. Gmail with an app password): SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM.
//  2. HTTPS API: MAIL_API_URL, MAIL_API_KEY, MAIL_FROM; the adapter POSTs {from,to,subject,text}.
export function createMailer(env=process.env,fetcher=fetch,smtpFactory=nodemailer.createTransport){
  const from=String(env.MAIL_FROM||'').trim();
  const host=String(env.SMTP_HOST||'').trim(),user=String(env.SMTP_USER||'').trim(),pass=String(env.SMTP_PASS||'');
  if(host&&user&&pass&&from){
    const port=Number(env.SMTP_PORT)||465,transport=smtpFactory({host,port,secure:port===465,auth:{user,pass}});
    return {
      configured:true,
      async send({to,subject,text}){await transport.sendMail({from,to,subject,text});}
    };
  }
  const url=String(env.MAIL_API_URL||'').trim(),key=String(env.MAIL_API_KEY||'').trim();
  const configured=!!url&&!!key&&!!from&&/^https:/i.test(url);
  return {
    configured,
    async send({to,subject,text}){
      if(!configured)throw Error('E-mail não configurado. Defina SMTP_HOST, SMTP_USER, SMTP_PASS e MAIL_FROM (ou MAIL_API_URL, MAIL_API_KEY e MAIL_FROM).');
      const response=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify({from,to,subject,text}),signal:AbortSignal.timeout(20000)});
      if(!response.ok)throw Error(`O provedor de e-mail respondeu com erro ${response.status}.`);
    }
  };
}
