import {SAFE_COLORS} from './presentation-config.js';

// Presentation models (presets) that the master panel APPLIES to a company: the content is copied into that company's settings.presentation,
// where it is edited from then on. Nothing here reads or writes data; presetContent always returns a fresh deep copy.
// Wording rule: only what the system does today is stated as fact; what the retail flow still has to deliver (orders, delivery, order status)
// is written as "objetivo da implantação" until the Fatia 1 ships it.

export const PRESET_IDS=Object.freeze(['drogaria-nacional','drogaria']);

const KODEX_CONTACT={whatsappLabel:'WhatsApp (61) 9-8277-5972',whatsappUrl:'https://wa.me/5561982775972',instagram:'@kodexsoftwarehouse',instagramUrl:'https://www.instagram.com/kodexsoftwarehouse/'};

const copy=()=>({
  hero:{
    headline:'Quantos pedidos sua drogaria perde por demorar a responder no WhatsApp?',
    subtitle:'A Lara é a atendente virtual da sua drogaria: responde na hora pelo WhatsApp e, na implantação, é configurada para confirmar produto, preço e estoque conforme o seu catálogo e organizar o pedido para entrega ou retirada.',
    cta:{label:'Falar com a KodeX no WhatsApp',url:KODEX_CONTACT.whatsappUrl}
  },
  steps:[
    {title:'O cliente pede pelo WhatsApp',text:'Ele escreve o que precisa, a qualquer hora, e a Lara responde na hora.'},
    {title:'A Lara confirma produto, preço e estoque',text:'Na implantação, o catálogo da drogaria é cadastrado e a Lara passa a confirmar se o produto está disponível e qual é o preço.'},
    {title:'O pedido é separado para entrega ou retirada',text:'Objetivo da implantação: o pedido chega organizado para a equipe separar e entregar ou deixar para retirada. A equipe só entra quando precisa.'}
  ],
  benefits:[
    {title:'Atendimento imediato',text:'A Lara responde na hora, inclusive no horário de pico e fora do horário comercial.'},
    {title:'Pedidos organizados',text:'Objetivo da implantação: os pedidos chegam organizados, sem depender de anotação.'},
    {title:'Status para o cliente',text:'Objetivo da implantação: o cliente consulta o andamento do pedido pelo próprio WhatsApp.'},
    {title:'Estoque mínimo avisando antes de faltar',text:'O painel avisa quando um item chega ao estoque mínimo definido pela drogaria.'},
    {title:'Histórico do cliente e dos pedidos',text:'As conversas e os dados do cliente ficam registrados no painel; o histórico dos pedidos faz parte da implantação.'}
  ],
  safety:{
    title:'Segurança e responsabilidade',
    text:'Medicamento com receita e orientação farmacêutica ficam sempre com a equipe e o farmacêutico: a Lara recebe o pedido e chama uma pessoa. A Lara nunca vende medicamento controlado e nunca orienta uso, dose ou substituição de medicamento.'
  },
  offer:{
    title:'2 meses grátis',
    text:'Implantação feita pela KodeX: cadastramos os produtos principais, os horários, a área de entrega e as regras de receita da sua drogaria, sem cartão e sem compromisso. Pedido, entrega e estoque são configurados nessa implantação, conforme o catálogo cadastrado.'
  },
  contact:{...KODEX_CONTACT}
});

const BUILDERS={
  'drogaria-nacional':()=>({
    v:1,robots:'noindex',
    brand:{
      name:'Drogaria Nacional',tagline:'Atendimento pelo WhatsApp',
      logo:{
        src:'/brand/drogaria-nacional/logo-drogaria-nacional-256.png',alt:'Logo da Drogaria Nacional: círculo amarelo com o nome em verde',width:256,height:256,
        variants:[128,256,420].map(width=>({src:`/brand/drogaria-nacional/logo-drogaria-nacional-${width}.png`,width}))
      },
      // Measured from the logo (primary green, yellow, blue): yellow only as a stripe or on green; green button with white text; blue focus ring.
      colors:{primary:'#094606',onPrimary:'#FFFFFF',accent:'#FCC705',accentOn:'#1A1A1A',ink:'#1A1A1A',bg:'#F7FAF5',link:'#094606',focus:'#092B7A'}
    },
    ...copy(),
    client:{instagram:'@drogarianacionaldf',instagramUrl:'https://www.instagram.com/drogarianacionaldf/'},
    footer:{text:'Demonstração preparada pela KodeX Software House.'}
  }),
  drogaria:({name}={})=>({
    v:1,robots:'noindex',
    brand:{name:String(name||'').trim()||'Drogaria',tagline:'Atendimento pelo WhatsApp',colors:{...SAFE_COLORS}},
    ...copy(),
    footer:{text:'Apresentação preparada pela KodeX Software House.'}
  })
};

const INFO={
  'drogaria-nacional':{label:'Drogaria Nacional (com a marca do cliente)',description:'Logo e cores da Drogaria Nacional, Instagram do cliente no rodapé. Fica oculta para buscadores (noindex) até o dono da marca autorizar o uso público.'},
  drogaria:{label:'Drogaria genérica (sem marca)',description:'Apresentação neutra com o nome da empresa, sem logo e sem Instagram do cliente. Serve para a próxima drogaria.'}
};

export const presetList=()=>PRESET_IDS.map(id=>({id,...INFO[id]}));
export function presetContent(id,options={}){
  if(typeof id!=='string'||!Object.hasOwn(BUILDERS,id))throw Error('Modelo de apresentação desconhecido.');
  return BUILDERS[id](options);
}
