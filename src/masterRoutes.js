// Each section of the master panel has its own URL, so reload, back and forward work.
export const MASTER_HOME='/master/empresas';

// Ids are UUIDs (or "legacy"): anything else in the URL is not a route and never reaches the API.
const ID_PATTERN=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const isValidId=value=>typeof value==='string'&&ID_PATTERN.test(value);

// Every id that goes into a URL or an API path is encoded, so it can never add a path segment.
export const seg=value=>encodeURIComponent(String(value));

export const masterPath={
  workshops:()=>'/master/empresas',
  company:id=>`/master/empresas/${seg(id)}`,
  bots:id=>`/master/empresas/${seg(id)}/bots`,
  keys:(id,botId)=>`/master/empresas/${seg(id)}/bots/${seg(botId)}/chaves`,
  integrations:id=>`/master/empresas/${seg(id)}/integracoes`,
  users:id=>`/master/empresas/${seg(id)}/usuarios`,
  settings:id=>`/master/empresas/${seg(id)}/configuracao`,
  learning:id=>`/master/empresas/${seg(id)}/aprendizado`,
  activity:id=>`/master/empresas/${seg(id)}/atividade`,
  charges:()=>'/master/cobrancas',
  plans:()=>'/master/planos'
};

// One URL segment per tab of the company page (the summary tab has no segment). Looked up with hasOwn, so
// a segment such as "constructor" or "__proto__" can never match.
const COMPANY_TABS={bots:'bots',integracoes:'integrations',usuarios:'users',configuracao:'settings',aprendizado:'learning',atividade:'activity'};

const NOT_FOUND={name:'notfound',nav:'workshops'};

// Strict: an unknown area, an invalid id or an extra segment is "notfound" (a trailing slash is tolerated).
export function parseMasterPath(pathname){
  const path=String(pathname??'');
  if(!/^\/master(?:\/|$)/.test(path))return NOT_FOUND;
  const parts=path.replace(/^\/master\/?/,'').split('/').filter(Boolean);
  const [area,id,section,botId,leaf]=parts;
  if(!parts.length)return {name:'workshops',nav:'workshops'};
  if(area==='cobrancas')return parts.length===1?{name:'charges',nav:'charges'}:NOT_FOUND;
  if(area==='planos')return parts.length===1?{name:'plans',nav:'plans'}:NOT_FOUND;
  if(area!=='empresas')return NOT_FOUND;
  if(parts.length===1)return {name:'workshops',nav:'workshops'};
  if(!isValidId(id))return NOT_FOUND;
  if(parts.length===2)return {name:'company',nav:'workshops',id,tab:'summary'};
  if(parts.length===3&&Object.hasOwn(COMPANY_TABS,section))return {name:'company',nav:'workshops',id,tab:COMPANY_TABS[section]};
  if(parts.length===5&&section==='bots'&&isValidId(botId)&&leaf==='chaves')return {name:'keys',nav:'workshops',id,botId};
  return NOT_FOUND;
}
