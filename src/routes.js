// One URL per section: deep links, reload and the browser back button all work.
export const ROUTES={
  overview:'/operacao',inbox:'/atendimento',agenda:'/agenda',customers:'/clientes',quotes:'/orcamentos',
  orders:'/servicos',stock:'/estoque',maintenance:'/trocas-de-oleo',campaigns:'/campanhas',
  insights:'/oportunidades',connections:'/whatsapp-ia',company:'/empresa',settings:'/configuracoes'
};
// Retail (drogaria) sections speak the segment's language in the URL too; the
// workshop paths stay as aliases so old links keep working in every tenant.
export const RETAIL_ROUTES={agenda:'/pedidos',orders:'/produtos'};
export const CONFEITARIA_ROUTES={agenda:'/encomendas',orders:'/kits',insights:'/faturamento'};
const byPath={...Object.fromEntries(Object.entries(ROUTES).map(([page,path])=>[path,page])),
  ...Object.fromEntries(Object.entries(RETAIL_ROUTES).map(([page,path])=>[path,page])),
  ...Object.fromEntries(Object.entries(CONFEITARIA_ROUTES).map(([page,path])=>[path,page]))};

// `base` is the tenant prefix (for example /w/oficina) so the same app works per workshop.
export const pageFromPath=(pathname,base='')=>{
  const path=(pathname.startsWith(base)?pathname.slice(base.length):pathname).replace(/\/+$/,'')||'/';
  return byPath[path]||'overview';
};
export const pathFor=(page,base='',segment='')=>base+((segment==='drogaria'&&RETAIL_ROUTES[page])||(segment==='confeitaria'&&CONFEITARIA_ROUTES[page])||ROUTES[page]||ROUTES.overview);
