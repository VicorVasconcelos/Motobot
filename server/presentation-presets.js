import {SAFE_COLORS} from './presentation-config.js';

// Presentation models (presets) that the master panel APPLIES to a company: the content is copied into that company's settings.presentation,
// where it is edited from then on. Nothing here reads or writes data; presetContent always returns a fresh deep copy.
// Wording rule: this is the store's page for its final customer — second
// person, ordering by WhatsApp, no implantation/proposal talk and no
// owner-facing benefits. Only what the system does today is stated as fact.

export const PRESET_IDS=Object.freeze(['drogaria-nacional','drogaria']);

const KODEX_CONTACT={whatsappLabel:'WhatsApp (61) 9-8277-5972',whatsappUrl:'https://wa.me/5561982775972',instagram:'@kodexsoftwarehouse',instagramUrl:'https://www.instagram.com/kodexsoftwarehouse/'};

const copy=(storeName='Drogaria Nacional')=>({
  hero:{
    headline:'Encontre seus produtos e faça seu pedido pelo WhatsApp',
    subtitle:`Consulte o catálogo da ${storeName} e converse com a Lara para confirmar preço, disponibilidade e a forma de receber seu pedido.`,
    cta:{label:'Peça pelo WhatsApp',url:KODEX_CONTACT.whatsappUrl}
  },
  steps:[
    {title:'Peça pelo WhatsApp',text:'Escreva o que você precisa, a qualquer hora, e a Lara responde na hora.'},
    {title:'A Lara confirma produto, preço e estoque',text:'A resposta usa o catálogo da loja e mostra os valores e as unidades disponíveis.'},
    {title:'Escolha entrega ou retirada',text:'Confirme o pedido e receba um código para acompanhar a separação e a entrega ou retirada.'}
  ],
  benefits:[
    {title:'Atendimento imediato',text:'A Lara responde na hora, sem você esperar na fila do telefone.'},
    {title:'Preço e disponibilidade confirmados',text:'Você sabe o valor e se o produto está disponível antes de confirmar.'},
    {title:'Pedido com código de acompanhamento',text:'Cada pedido confirmado recebe um código e você recebe os avisos de situação pelo WhatsApp.'},
    {title:'Entrega ou retirada',text:'Receba em casa, nas áreas atendidas, ou retire na loja.'},
    {title:'Equipe da loja quando precisar',text:'Se precisar, uma pessoa da loja continua a conversa com você.'}
  ],
  safety:{
    title:'Atendimento da equipe',
    text:`Se precisar, uma pessoa da ${storeName} pode continuar a conversa pelo WhatsApp.`
  },
  offer:{
    title:'Faça seu pedido',
    text:`Confira os produtos do catálogo e peça pelo WhatsApp da ${storeName}.`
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
    footer:{text:'Atendimento digital da Drogaria Nacional.'}
  }),
  drogaria:({name}={})=>({
    v:1,robots:'noindex',
    brand:{name:String(name||'').trim()||'Drogaria',tagline:'Atendimento pelo WhatsApp',colors:{...SAFE_COLORS}},
    ...copy(String(name||'Drogaria').trim()||'Drogaria'),
    footer:{text:`Atendimento digital da ${String(name||'Drogaria').trim()||'Drogaria'}.`}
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
