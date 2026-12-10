// One URL per section: deep links, reload and the browser back button all work.
export const ROUTES={
  overview:'/operacao',inbox:'/atendimento',agenda:'/agenda',customers:'/clientes',quotes:'/orcamentos',
  orders:'/servicos',stock:'/estoque',maintenance:'/trocas-de-oleo',campaigns:'/campanhas',
  insights:'/oportunidades',connections:'/whatsapp-ia',company:'/empresa',settings:'/configuracoes'
};
const byPath=Object.fromEntries(Object.entries(ROUTES).map(([page,path])=>[path,page]));

// `base` is the tenant prefix (for example /w/oficina) so the same app works per workshop.
export const pageFromPath=(pathname,base='')=>{
  const path=(pathname.startsWith(base)?pathname.slice(base.length):pathname).replace(/\/+$/,'')||'/';
  return byPath[path]||'overview';
};
export const pathFor=(page,base='')=>base+(ROUTES[page]||ROUTES.overview);