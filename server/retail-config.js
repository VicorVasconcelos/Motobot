import {z} from 'zod';
import {cleanText} from './brand.js';

// settings.retail (version 1): the operational rules of a company of the "drogaria" segment (delivery, pickup, payment, prescription).
// It lives in the company's own settings (outside "business"), is edited only in the master
// panel (server/master-admin.js) and is validated here, strictly, before it is saved. Absent (or null) means "no rules": the behaviour that exists today.
// Money is always an integer number of cents. A delivery fee marked as example (example:true) is only an illustration: it can never be active,
// its label always says "Exemplo", and nothing public shows it.

const PREFIX='Regras da drogaria: ';

export const PAYMENT_METHODS=Object.freeze(['pix_on_delivery','cash','card_on_delivery']);
export const PRESCRIPTION_POLICIES=Object.freeze(['pharmacist_only']);
export const RETAIL_LIMITS=Object.freeze({label:60,areaName:60,areas:50,amount:100000000,totalBytes:8192});
const L=RETAIL_LIMITS;

// Custom messages: "§text" is shown as is; "¤text" is shown after the field name.
const label=max=>z.preprocess(cleanText,z.string('¤use um texto').min(1,'¤preencha este campo').max(max,`¤texto longo demais (máximo ${max} caracteres)`).refine(v=>!/[<>]/.test(v),'¤não pode conter marcação HTML (os sinais < e >)'));
const money=z.number('¤use um valor em centavos (número inteiro)').int('¤use um valor em centavos (número inteiro)').min(0,'¤o valor não pode ser negativo (use centavos, de 0 em diante)').max(L.amount,`¤valor máximo de ${L.amount} centavos`);
const flag=z.boolean('¤use true ou false');
const area=z.object({name:label(L.areaName),fee:money}).strict();
const schema=z.object({
  v:z.literal(1,'§Regras da drogaria: use v:1 (versão 1 do formato).'),
  delivery:z.object({
    enabled:flag,
    areas:z.array(area,'¤use uma lista de áreas').max(L.areas,`¤informe no máximo ${L.areas} áreas`),
    fee:z.object({amount:money,currency:z.literal('BRL','¤use BRL (real)'),example:flag,label:label(L.label)}).strict(),
    minimumOrder:z.object({amount:money}).strict()
  }).strict(),
  pickup:z.object({enabled:flag}).strict(),
  payment:z.object({
    methods:z.array(z.enum(PAYMENT_METHODS,`¤forma de pagamento não aceita (use ${PAYMENT_METHODS.join(', ')})`),'¤use uma lista de formas de pagamento').min(1,'¤escolha pelo menos uma forma de pagamento').max(PAYMENT_METHODS.length,`¤escolha no máximo ${PAYMENT_METHODS.length} formas de pagamento`),
    online:z.literal(false,'¤o pagamento online ainda não existe: use false'),
    // Optional Pix key the Lara may show the customer; absent means "Pix on pickup/delivery", never an invented key.
    pixKey:label(140).optional()
  }).strict(),
  prescription:z.object({policy:z.enum(PRESCRIPTION_POLICIES,'¤política de receita inválida: use pharmacist_only (medicamento com receita só com o farmacêutico)')}).strict(),
  // Pós-venda de cuidado (opcional; ausente = ligado, 7 dias): uma mensagem após o pedido confirmado, sem vender.
  postSale:z.object({enabled:flag,days:z.number('¤use 7 ou 14 dias').int('¤use 7 ou 14 dias').refine(v=>[7,14].includes(v),'¤use 7 ou 14 dias')}).strict().optional()
}).strict();

const LABELS={
  '':'Regras',v:'Versão',delivery:'Entrega','delivery.enabled':'Entrega ligada','delivery.areas':'Áreas de entrega','delivery.areas.name':'Nome da área','delivery.areas.fee':'Taxa da área',
  'delivery.fee':'Taxa de entrega','delivery.fee.amount':'Valor da taxa','delivery.fee.currency':'Moeda da taxa','delivery.fee.example':'Taxa de exemplo','delivery.fee.label':'Rótulo da taxa',
  'delivery.minimumOrder':'Pedido mínimo','delivery.minimumOrder.amount':'Valor do pedido mínimo',pickup:'Retirada','pickup.enabled':'Retirada ligada',
  payment:'Pagamento',postSale:'Pós-venda','postSale.enabled':'Pós-venda ligado','postSale.days':'Dias do pós-venda','payment.methods':'Formas de pagamento','payment.online':'Pagamento online','payment.pixKey':'Chave Pix',prescription:'Receita','prescription.policy':'Política de receita'
};
function describe(issue){
  const parts=(issue.path||[]).map(String),key=parts.filter(p=>!/^\d+$/.test(p)).join('.');
  const where=parts.map(p=>/^\d+$/.test(p)?` ${Number(p)+1}`:'').join('');
  const name=(LABELS[key]||'Campo "'+key.replace(/[^\w.]/g,'').slice(0,60)+'"')+where;
  const message=String(issue.message||'');
  if(message.startsWith('§'))return message.slice(1);
  if(message.startsWith('¤'))return PREFIX+`${name}: ${message.slice(1)}.`;
  switch(issue.code){
    case 'unrecognized_keys':return PREFIX+`${name}: campo não permitido (${(issue.keys||[]).map(k=>String(k).replace(/[^\w.-]/g,'').slice(0,30)).join(', ')}).`;
    case 'invalid_type':return PREFIX+(issue.input===undefined?`${name}: campo obrigatório.`:`${name}: valor em formato inválido.`);
    case 'too_small':case 'too_big':return PREFIX+`${name}: quantidade ou tamanho fora do permitido.`;
    default:return PREFIX+`${name}: valor não aceito.`;
  }
}

// Validates and normalises the whole configuration; throws an Error whose message is plain Portuguese and safe to show in the master panel.
export function parseRetail(input){
  const parsed=schema.safeParse(input);
  if(!parsed.success)throw Error(describe(parsed.error.issues[0]));
  const data=parsed.data,{delivery,payment}=data;
  if(new Set(payment.methods).size!==payment.methods.length)throw Error(PREFIX+'Formas de pagamento: forma de pagamento repetida.');
  if(payment.pixKey&&!payment.methods.includes('pix_on_delivery'))throw Error(PREFIX+'Chave Pix: a chave só pode ser informada quando o Pix está entre as formas de pagamento.');
  const names=delivery.areas.map(a=>a.name.toLocaleLowerCase('pt-BR'));
  if(new Set(names).size!==names.length)throw Error(PREFIX+'Áreas de entrega: nome de área repetido.');
  if(delivery.fee.example&&!/^Exemplo/i.test(delivery.fee.label))throw Error(PREFIX+'Rótulo da taxa: uma taxa marcada como exemplo precisa de um rótulo que comece com "Exemplo" (por exemplo "Exemplo: R$ 6,00").');
  if(delivery.enabled&&delivery.fee.example)throw Error(PREFIX+'Entrega ligada: a taxa de exemplo não pode estar ativa. Informe a taxa real e marque example:false antes de ligar a entrega.');
  if(delivery.enabled&&delivery.areas.length===0)throw Error(PREFIX+'Entrega ligada: cadastre pelo menos uma área de entrega antes de ligar a entrega.');
  if(JSON.stringify(data).length>L.totalBytes)throw Error(`${PREFIX}conteúdo grande demais (máximo ${L.totalBytes} caracteres no total).`);
  return data;
}
