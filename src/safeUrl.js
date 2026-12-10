// URLs that come from the server (payment links, activation links, OAuth redirects) are rendered as
// links or followed by the browser. Only https: and same-site paths are accepted, so a value such as
// "javascript:" or "data:" can never become a clickable link or a navigation target.
// Returns the safe URL as a string, or null when it must not be used.
export function safeUrl(value,{allowRelative=true}={}){
  if(typeof value!=='string')return null;
  const url=value.trim();
  if(!url||url.length>2048||/[\u0000-\u001F\u007F\\]/.test(url))return null;
  if(url.startsWith('/'))return allowRelative&&!url.startsWith('//')?url:null;
  try{
    const parsed=new URL(url);
    return parsed.protocol==='https:'&&parsed.hostname?parsed.href:null;
  }catch{return null;}
}
