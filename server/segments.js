import {z} from 'zod';

// Segment defaults are resolved per tenant. Tenant overrides remain in settings.business.
export const SEGMENT_PROFILES={
  oficina:{
    label:'Oficina de veículos',
    assistant:{name:'Lara'},
    vocab:{
      customer:'Cliente',customers:'Clientes',
      asset:'Moto',assets:'Motos',
      customersAndAssets:'Clientes e motos',
      maintenance:'Trocas de óleo',
      service:'Serviço',orders:'Serviços',quotes:'Orçamentos',stock:'Estoque',
      resource:'Tipo de agendamento',allResources:'Todos os tipos de agendamento',
      resourceExample:'Bancada'
    },
    navigation:{assets:true,maintenance:true,quotes:true,orders:true,stock:true,campaigns:true,insights:true},
    customerFields:[
      {key:'name',label:'Nome completo',required:true},
      {key:'phone',label:'WhatsApp (DDI + DDD)',required:true},
      {key:'asset_model',label:'Modelo da moto',required:true},
      {key:'asset_plate',label:'Placa',required:false},
      {key:'asset_year',label:'Ano',required:false}
    ]
  }
};
SEGMENT_PROFILES.drogaria={
  label:'Drogaria',assistant:{name:'Lara'},
  vocab:{customer:'Cliente',customers:'Clientes',asset:'',assets:'',customersAndAssets:'Clientes',agenda:'Pedidos',maintenance:'',service:'Produto',orders:'Produtos',quotes:'',stock:'Estoque de produtos',resource:'Entrega ou retirada',allResources:'Todos os pedidos',resourceExample:'Separação'},
  navigation:{assets:false,maintenance:false,quotes:false,orders:true,stock:true,campaigns:true,insights:false},
  customerFields:[{key:'name',label:'Nome completo',required:true},{key:'phone',label:'WhatsApp (DDI + DDD)',required:true}]
};
SEGMENT_PROFILES.confeitaria={
  label:'Confeitaria',assistant:{name:'Lara'},
  vocab:{customer:'Cliente',customers:'Clientes',asset:'',assets:'',customersAndAssets:'Clientes',agenda:'Encomendas',maintenance:'',service:'Kit',orders:'Catálogo',quotes:'',stock:'',resource:'Entrega ou retirada',allResources:'Todas as encomendas',resourceExample:'Produção'},
  navigation:{assets:false,maintenance:false,quotes:false,orders:true,stock:false,campaigns:true,insights:true},
  customerFields:[{key:'name',label:'Nome completo',required:true},{key:'phone',label:'WhatsApp (DDI + DDD)',required:true}]
};
export const SEGMENT_IDS=Object.keys(SEGMENT_PROFILES);
export const DEFAULT_SEGMENT='oficina';
export const segmentOptions=()=>SEGMENT_IDS.map(id=>({id,label:SEGMENT_PROFILES[id].label}));

export const businessSchema=z.object({
  segment:z.enum(SEGMENT_IDS).default(DEFAULT_SEGMENT),
  assistantName:z.string().trim().min(2).max(40).optional(),
  labels:z.record(z.string().max(40),z.string().trim().min(1).max(60)).optional(),
  navigation:z.record(z.string().max(40),z.boolean()).optional(),
  desiredImprovements:z.string().max(3000).optional()
}).strict();

// Merges the segment defaults with the tenant overrides saved in settings.business.
export function resolveProfile(business={}){
  const parsed=businessSchema.safeParse(business||{});
  const config=parsed.success?parsed.data:{segment:DEFAULT_SEGMENT};
  const base=SEGMENT_PROFILES[config.segment]||SEGMENT_PROFILES[DEFAULT_SEGMENT];
  return {
    segment:config.segment,
    label:base.label,
    assistantName:config.assistantName||base.assistant.name,
    vocab:{...base.vocab,...(config.labels||{})},
    navigation:{...base.navigation,...(config.navigation||{})},
    customerFields:base.customerFields,
    desiredImprovements:config.desiredImprovements||''
  };
}

// The assistant persona name is configuration; the shipped prompt is written for "Lara".
export function personalize(instructions,profile){
  const name=profile?.assistantName||SEGMENT_PROFILES[DEFAULT_SEGMENT].assistant.name;
  return name==='Lara'?instructions:instructions.replaceAll('Lara',name);
}
