// Billing integration point. The provider is chosen by environment variables, never
// by code: BILLING_PROVIDER (name, "manual" when unset), BILLING_API_URL and
// BILLING_API_KEY. The adapter POSTs a generic JSON charge and expects
// {"reference":"...","url":"..."} back; map a specific gateway behind that URL.
// The payment link is rendered as a clickable link in the master panel: only plain https links are accepted
// (never javascript:, data: or http:, and no embedded credentials).
export function httpsLink(value){
  if(typeof value!=='string')return null;
  const text=value.trim();
  if(!text||text.length>1000)return null;
  try{const parsed=new URL(text);return parsed.protocol==='https:'&&!parsed.username&&!parsed.password?text:null;}catch{return null;}
}
export function createBilling(env=process.env,fetcher=fetch){
  const provider=String(env.BILLING_PROVIDER||'manual').trim().toLowerCase()||'manual';
  const url=String(env.BILLING_API_URL||'').trim(),key=String(env.BILLING_API_KEY||'').trim();
  const configured=provider!=='manual'&&!!url&&!!key;
  return {
    status:()=>({provider,configured}),
    async createCharge(charge){
      if(!configured)throw Error('Provedor de cobrança não configurado. Defina BILLING_PROVIDER, BILLING_API_URL e BILLING_API_KEY no servidor; até lá, registre os recebimentos manualmente.');
      if(new URL(url).protocol!=='https:')throw Error('O endereço do provedor de cobrança precisa usar HTTPS.');
      const response=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify({provider,...charge}),signal:AbortSignal.timeout(20000)});
      if(!response.ok)throw Error(`O provedor de cobrança respondeu com erro ${response.status}.`);
      const body=await response.json().catch(()=>({}));
      const link=httpsLink(body.url);
      if(!link&&!body.reference)throw Error(body.url?'O provedor de cobrança retornou um link inválido: só são aceitos links https.':'O provedor de cobrança não retornou um link ou uma referência.');
      return {reference:body.reference?String(body.reference).slice(0,200):null,url:link};
    }
  };
}