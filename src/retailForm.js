// Pure helpers of the master panel for the Drogaria Nacional demonstration (src/MasterDemo.jsx) and for the "Regras da drogaria" of a company
// (src/MasterPresentation.jsx): the state of the demonstration, money in cents <-> reais, and settings.retail (version 1) <-> form.
// No React, no network. The server (server/retail-config.js, server/retail-seed.js) stays the authority; tests/retail-form.test.js compares both.
import {cleanText} from './presentationForm.js';

export const DEMO_SLUG='drogaria-nacional';
export const DEMO_NOTICE='Página em modo demonstração (não indexada). A marca só pode ser usada publicamente após autorização do dono da Drogaria Nacional.';
export const REAPPLY_WARNING='Isto SOBRESCREVE a apresentação e as regras da drogaria com o modelo original. Edições feitas no painel serão perdidas.';
export const RETAIL_NOTE='Estas regras ainda não são usadas pelo atendimento (fluxo de pedidos na próxima etapa).';
export const RETAIL_LIMITS=Object.freeze({areaName:60,areas:50,amount:100000000});
export const EMPTY_RETAIL=Object.freeze({
  v:1,
  delivery:{enabled:false,areas:[],fee:{amount:600,currency:'BRL',example:true,label:'Exemplo: R$ 6,00'},minimumOrder:{amount:0}},
  pickup:{enabled:true},
  payment:{methods:['pix_on_delivery','cash','card_on_delivery'],online:false},
  prescription:{policy:'pharmacist_only'}
});

// ---------------------------------------------------------------- state of the demonstration (answer of GET /demo/drogaria-nacional)
// absent: the company does not exist; blocked: it exists but its access is blocked (the server says why); published / unpublished: its page opens or not.
export function demoState(view){
  if(!view||!view.exists)return {key:'absent',label:'Não criada',badge:'pending',detail:''};
  if(view.access)return {key:'blocked',label:'Bloqueada',badge:'failed',detail:String(view.access)};
  return view.published?{key:'published',label:'Criada e publicada',badge:'active',detail:''}:{key:'unpublished',label:'Criada, não publicada',badge:'pending',detail:''};
}

// ---------------------------------------------------------------- money: cents (integers, as the server stores) <-> "R$ 6,00"
export function formatMoney(cents){
  if(!Number.isInteger(cents)||cents<0)return '';
  return 'R$ '+String(Math.floor(cents/100)).replace(/\B(?=(\d{3})+(?!\d))/g,'.')+','+String(cents%100).padStart(2,'0');
}
export const moneyInput=cents=>formatMoney(cents).replace(/^R\$ /,'');
// "6", "6,5", "6,50", "R$ 6,50", "1.234,56" -> cents; anything else (negative, three decimals, "6.5", letters) -> null.
export function parseMoney(text){
  const value=String(text??'').trim().replace(/^R\$\s*/i,'');
  if(!/^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/.test(value))return null;
  const [whole,decimals='']=value.replace(/\./g,'').split(','),cents=Number(whole)*100+Number((decimals+'0').slice(0,2));
  return Number.isSafeInteger(cents)&&cents<=RETAIL_LIMITS.amount?cents:null;
}
// A fee that is only an illustration is ALWAYS written as such: "Exemplo: R$ 6,00".
export const exampleFeeLabel=cents=>'Exemplo: '+formatMoney(cents);
export const feeLabel=(cents,example)=>example?exampleFeeLabel(cents):'Taxa de entrega: '+formatMoney(cents);

// ---------------------------------------------------------------- reading of settings.retail
const METHOD_LABELS={pix_on_delivery:'Pix na entrega',cash:'Dinheiro',card_on_delivery:'Cartão na entrega'};
const PRESCRIPTION_LABELS={pharmacist_only:'Medicamento com receita só com o farmacêutico'};
const onOff=value=>value?'Ligada':'Desligada';
// Plain lines for the read-only view. `example:true` marks the fee line, so the panel can tag it visibly as an example.
export function summarizeRetail(retail){
  if(!retail)return [];
  const {delivery,pickup,payment,prescription}=retail,fee=delivery.fee||{},areas=delivery.areas||[];
  const feeText=fee.example?(/^Exemplo/i.test(fee.label||'')?fee.label:exampleFeeLabel(fee.amount)):(fee.label||formatMoney(fee.amount));
  return [
    {key:'delivery',label:'Entrega',value:delivery.enabled?`Ligada (${areas.length} ${areas.length===1?'área':'áreas'})`:'Desligada'},
    {key:'fee',label:'Taxa de entrega',value:feeText,example:!!fee.example},
    {key:'minimum',label:'Pedido mínimo',value:delivery.minimumOrder?.amount>0?formatMoney(delivery.minimumOrder.amount):'Sem pedido mínimo'},
    {key:'areas',label:'Áreas de entrega',value:areas.length?areas.map(a=>`${a.name} (${formatMoney(a.fee)})`).join('; '):'Nenhuma área cadastrada'},
    {key:'pickup',label:'Retirada na loja',value:onOff(pickup?.enabled)},
    {key:'payment',label:'Pagamento',value:(payment?.methods||[]).map(m=>METHOD_LABELS[m]||m).join(', ')+(payment?.online===false?' (pagamento online ainda não existe)':'')},
    {key:'prescription',label:'Receita',value:PRESCRIPTION_LABELS[prescription?.policy]||'Política não reconhecida'}
  ];
}

// ---------------------------------------------------------------- form <-> settings.retail (what the master edits: delivery on/off, default fee, minimum order, areas)
export function retailToForm(retail){
  const delivery=retail?.delivery||EMPTY_RETAIL.delivery,fee=delivery.fee||{};
  return {
    enabled:!!delivery.enabled,feeText:moneyInput(fee.amount??0),feeExample:fee.example!==false,minText:moneyInput(delivery.minimumOrder?.amount??0),
    areas:(delivery.areas||[]).map((area,i)=>({id:'a'+(i+1),name:area.name,feeText:moneyInput(area.fee)}))
  };
}
export function addArea(form){
  if(form.areas.length>=RETAIL_LIMITS.areas)return form;
  const next=Math.max(0,...form.areas.map(a=>Number(String(a.id).replace(/\D/g,''))||0))+1;
  return {...form,areas:[...form.areas,{id:'a'+next,name:'',feeText:'0,00'}]};
}
export const removeArea=(form,id)=>({...form,areas:form.areas.filter(a=>a.id!==id)});

const MONEY_ERROR='use um valor em reais, por exemplo 6,00';
// {retail, errors}: the whole object the server stores (pickup, payment and prescription are carried over untouched from `base`).
// errors is keyed by form path (feeText, minText, areas.<n>.name, areas.<n>.feeText, areas); the rules between fields (delivery on needs an area and a real fee)
// are the server's to enforce and are only announced as a warning (deliveryWarnings).
export function buildRetail(form,base){
  base=base||EMPTY_RETAIL;
  const errors={},fee=parseMoney(form.feeText),minimum=parseMoney(form.minText);
  if(fee===null)errors.feeText=MONEY_ERROR;
  if(minimum===null)errors.minText=MONEY_ERROR;
  if(form.areas.length>RETAIL_LIMITS.areas)errors.areas=`informe no máximo ${RETAIL_LIMITS.areas} áreas`;
  const seen=new Set(),areas=form.areas.map((area,i)=>{
    const name=cleanText(area.name),cents=parseMoney(area.feeText),key=name.toLocaleLowerCase('pt-BR');
    if(!name)errors[`areas.${i}.name`]='preencha este campo';
    else if(name.length>RETAIL_LIMITS.areaName)errors[`areas.${i}.name`]=`texto longo demais (máximo ${RETAIL_LIMITS.areaName} caracteres)`;
    else if(/[<>]/.test(name))errors[`areas.${i}.name`]='não pode conter marcação HTML (os sinais < e >)';
    else if(seen.has(key))errors[`areas.${i}.name`]='nome de área repetido';
    seen.add(key);
    if(cents===null)errors[`areas.${i}.feeText`]=MONEY_ERROR;
    return {name,fee:cents??0};
  });
  const before=base?.delivery?.fee,amount=fee??0,example=!!form.feeExample;
  // The label is kept while the fee is untouched; a new amount (or a changed example flag) writes a new label, "Exemplo: ..." whenever it is only an example.
  const label=before&&before.amount===amount&&!!before.example===example?before.label:feeLabel(amount,example);
  const retail={
    ...base,v:1,
    delivery:{enabled:!!form.enabled,areas,fee:{amount,currency:'BRL',example,label},minimumOrder:{amount:minimum??0}},
    pickup:base?.pickup,payment:base?.payment,prescription:base?.prescription
  };
  return {retail,errors};
}
export const retailChanged=(saved,form)=>JSON.stringify(buildRetail(retailToForm(saved),saved).retail)!==JSON.stringify(buildRetail(form,saved).retail);

// Why the server will refuse to switch delivery on (empty when nothing is in the way).
export function deliveryWarnings(form){
  if(!form.enabled)return [];
  const out=[];
  if(form.feeExample)out.push('A taxa de exemplo não pode estar ativa: desmarque “Esta taxa é só um exemplo” e informe a taxa real.');
  if(form.areas.length===0)out.push('Cadastre pelo menos uma área de entrega antes de ligar a entrega.');
  return out;
}
export const fieldLabel=path=>{
  const [group,index,leaf]=String(path).split('.');
  if(group==='areas'&&leaf)return `Área ${Number(index)+1}: ${leaf==='name'?'nome':'taxa'}`;
  return {feeText:'Taxa de entrega padrão',minText:'Pedido mínimo',areas:'Áreas de entrega'}[path]||path;
};
export const problemLines=errors=>Object.entries(errors).map(([path,message])=>`${fieldLabel(path)}: ${message}`);
