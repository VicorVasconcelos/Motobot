// E-mail delivery is chosen by environment, never by code: MAIL_API_URL (HTTPS),
// MAIL_API_KEY and MAIL_FROM. The adapter POSTs {from,to,subject,text}; map a
// specific provider (Resend, Brevo, SES...) behind that URL.
export function createMailer(env=process.env,fetcher=fetch){
  const url=String(env.MAIL_API_URL||'').trim(),key=String(env.MAIL_API_KEY||'').trim(),from=String(env.MAIL_FROM||'').trim();
  const configured=!!url&&!!key&&!!from&&/^https:/i.test(url);
  return {
    configured,
    async send({to,subject,text}){
      if(!configured)throw Error('E-mail não configurado. Defina MAIL_API_URL (HTTPS), MAIL_API_KEY e MAIL_FROM no servidor.');
      const response=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify({from,to,subject,text}),signal:AbortSignal.timeout(20000)});
      if(!response.ok)throw Error(`O provedor de e-mail respondeu com erro ${response.status}.`);
    }
  };
}
