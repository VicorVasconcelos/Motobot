// Each section of the master panel has its own URL, so reload, back and forward work.
export const MASTER_HOME='/master/empresas';

export const masterPath={
  workshops:()=>'/master/empresas',
  company:id=>`/master/empresas/${id}`,
  bots:id=>`/master/empresas/${id}/bots`,
  keys:(id,botId)=>`/master/empresas/${id}/bots/${botId}/chaves`,
  integrations:id=>`/master/empresas/${id}/integracoes`,
  charges:()=>'/master/cobrancas',
  plans:()=>'/master/planos'
};

export function parseMasterPath(pathname){
  const [area,id,section,botId,leaf]=pathname.replace(/^\/master\/?/,'').split('/').filter(Boolean);
  if(!area||(area==='empresas'&&!id))return {name:'workshops',nav:'workshops'};
  if(area==='cobrancas'&&!id)return {name:'charges',nav:'charges'};
  if(area==='planos'&&!id)return {name:'plans',nav:'plans'};
  if(area==='empresas'&&id){
    if(!section)return {name:'company',nav:'workshops',id,tab:'summary'};
    if(section==='bots'&&!botId)return {name:'company',nav:'workshops',id,tab:'bots'};
    if(section==='bots'&&botId&&leaf==='chaves')return {name:'keys',nav:'workshops',id,botId};
    if(section==='integracoes'&&!botId)return {name:'company',nav:'workshops',id,tab:'integrations'};
  }
  return {name:'notfound',nav:'workshops'};
}
