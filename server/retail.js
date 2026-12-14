import {id,now} from './db.js';

export const INITIAL_PRODUCTS=Object.freeze([
  ['Fralda descartável tamanho M','FRALDA-M','Higiene',12,4290,3],['Vitamina C 1 g','VIT-C-1G','Vitaminas',18,1890,4],
  ['Protetor solar FPS 50','PROT-SOL-50','Cuidados pessoais',9,3990,2],['Dipirona 500 mg','DIP-500','Medicamentos',20,990,5],
  ['Álcool 70% 1 L','ALC-70-1L','Higiene',14,1190,3],['Termômetro digital','TERM-DIG','Saúde',6,2490,2]
]);
const slug=s=>String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR');
function near(a,b){if(a===b)return true;if(Math.abs(a.length-b.length)>1)return false;let i=0,j=0,d=0;while(i<a.length&&j<b.length){if(a[i]===b[j]){i++;j++;}else if(++d>1)return false;else if(a.length>b.length)i++;else if(b.length>a.length)j++;else{i++;j++;}}return d+(i<a.length||j<b.length?1:0)<=1;}
export function ensureRetailCatalog(store){
  const {one,run}=store;
  if(one('SELECT id FROM products LIMIT 1'))return;
  store.transaction(()=>{for(const [name,sku,category,stock,price,minimum] of INITIAL_PRODUCTS)run('INSERT INTO products(id,name,sku,category,stock,price,minimum,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,1,?,?)',id(),name,sku,category,stock,price,minimum,now(),now());});
}
// Cenários nomeados do simulador da drogaria (equivalentes aos demo da oficina): telefones fictícios reservados, is_demo=1.
// O antigo 'Cliente simulador' (550000000099), se já existir, é mantido como está — nunca apagado aqui.
export const RETAIL_SIMULATOR_CUSTOMERS=Object.freeze([
  Object.freeze({name:'Mariana Costa · demo',phone:'550000000091'}),
  Object.freeze({name:'Rafael Souza · demo',phone:'550000000092'}),
  Object.freeze({name:'Juliana Almeida · demo',phone:'550000000093'})
]);
export function seedRetailSimulator(store){
 const customers=RETAIL_SIMULATOR_CUSTOMERS.map(({name,phone})=>{
  const existing=store.one('SELECT * FROM customers WHERE phone=?',phone);
  if(existing){if(existing.name!==name||existing.is_demo!==1)store.run('UPDATE customers SET name=?,is_demo=1 WHERE id=?',name,existing.id);return store.one('SELECT * FROM customers WHERE id=?',existing.id);}
  const customer={id:id(),name,phone,notes:'Conta fictícia exclusiva do simulador de pedidos da drogaria.',is_demo:1,created_at:now()};
  store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,1,?)',customer.id,customer.name,customer.phone,customer.notes,customer.created_at);return customer;
 });
 return customers[0];
}
// Cabeçalhos aceitos: português (com ou sem acento) e inglês. O separador é detectado pelo cabeçalho:
// planilha brasileira usa ';' (a vírgula fica para o decimal, ex. 12,50); vírgula continua aceita.
const CSV_COLUMNS={nome:'name',name:'name',codigo:'sku',sku:'sku',preco:'price',price:'price',estoque:'stock',stock:'stock',minimo:'minimum',estoque_minimo:'minimum',minimum:'minimum',categoria:'category',category:'category'};
const CSV_REQUIRED=[['name','nome'],['sku','código'],['price','preço'],['stock','estoque'],['minimum','mínimo']];
export function parseProductCsv(input){
  const source=String(input||'').replace(/^\uFEFF/,'');
  if(source.length>1_000_000)throw Error('O arquivo CSV deve ter no máximo 1 MB.');
  const firstLine=source.split(/\r?\n/,1)[0]||'';
  const delimiter=(firstLine.match(/;/g)||[]).length>(firstLine.match(/,/g)||[]).length?';':',';
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<source.length;i++){const c=source[i];if(c==='"'){if(quoted&&source[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(c===delimiter&&!quoted){row.push(cell);cell='';}else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&source[i+1]==='\n')i++;row.push(cell);if(row.some(x=>x.trim()))rows.push(row);row=[];cell='';}else cell+=c;}
  if(quoted)throw Error('CSV inválido: aspas sem fechamento.');row.push(cell);if(row.some(x=>x.trim()))rows.push(row);
  if(!rows.length)throw Error('O CSV está vazio.');
  const headers=rows.shift().map(x=>{const key=slug(x.trim()).replace(/[\s-]+/g,'_');return CSV_COLUMNS[key]||key;});
  for(const [key,label] of CSV_REQUIRED)if(!headers.includes(key))throw Error(`Coluna obrigatória ausente: ${label}. Use o cabeçalho nome;código;preço;estoque;mínimo;categoria.`);
  if(rows.length>5000)throw Error('O CSV pode ter no máximo 5.000 produtos.');
  const number=v=>{const clean=String(v||'').replace(/^R\$\s*/,'').trim();return Number(clean.includes(',')?clean.replace(/\./g,'').replace(',','.'):clean);};
  const out=rows.map((cells,index)=>{const v=Object.fromEntries(headers.map((h,i)=>[h,(cells[i]||'').trim()]));const price=number(v.price),stock=number(v.stock),minimum=number(v.minimum);if(!v.name||!v.sku||!Number.isFinite(price)||price<0||!Number.isInteger(stock)||stock<0||!Number.isInteger(minimum)||minimum<0)throw Error(`Linha ${index+2}: nome, código, preço, estoque ou mínimo inválido.`);return {name:v.name,sku:v.sku.toUpperCase(),category:v.category||'',price:Math.round(price*100),stock,minimum};});
  if(new Set(out.map(x=>x.sku)).size!==out.length)throw Error('O CSV contém códigos duplicados.');return out;
}
export function saveProducts(store,rows){
  const {one,run}=store;
  store.transaction(()=>{for(const p of rows){const old=one('SELECT id FROM products WHERE sku=?',p.sku),key=old?.id||id();run('INSERT INTO products(id,name,sku,category,stock,price,minimum,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,1,?,?) ON CONFLICT(sku) DO UPDATE SET name=excluded.name,category=excluded.category,stock=excluded.stock,price=excluded.price,minimum=excluded.minimum,active=1,updated_at=excluded.updated_at',key,p.name,p.sku,p.category,p.stock,p.price,p.minimum,now(),now());}});
}
export const retailStatusLabels={received:'Recebido',separating:'Em separação',out_for_delivery:'Saiu para entrega',ready_for_pickup:'Pronto para retirada',delivered:'Entregue',cancelled:'Cancelado'};
export function createRetailConversation(store,core){
 const {one,run}=store;
 const reply=text=>({text,engine:'drogaria'});
 const NUMBER_WORDS={um:1,uma:1,dois:2,duas:2,tres:3,quatro:4,cinco:5,seis:6,sete:7,oito:8,nove:9,dez:10,onze:11,doze:12};
 const GENERIC_WORDS=new Set(['tamanho','para','com','sem']);
 const singular=w=>w.replace(/ois$/,'ol').replace(/oes$/,'ao').replace(/ais$/,'al').replace(/eis$/,'el').replace(/(.{3,})s$/,'$1');
 const wordMatches=(term,word)=>{const a=singular(term),b=singular(word);return a===b||(a.length>3&&near(a,b));};
 const productWords=p=>slug(p.name).split(/[^a-z0-9]+/).filter(Boolean);
 const distinctiveWords=p=>productWords(p).filter(w=>w.length>2&&!/^\d+$/.test(w)&&!GENERIC_WORDS.has(w)&&!['mg','fps'].includes(w));
 const specNumbers=p=>productWords(p).filter(w=>/^\d+$/.test(w));
 const letterSpec=p=>productWords(p).find(w=>/^[a-z]$/.test(w))||'';
 const rules=()=>store.settings().retail||{};
 const deliveryEnabled=()=>rules().delivery?.enabled===true;
 const pickupEnabled=()=>rules().pickup?.enabled!==false;
 const pixKey=()=>String(rules().payment?.pixKey||'').trim();
 const acceptedMethods=()=>{const methods=rules().payment?.methods;return Array.isArray(methods)&&methods.length?methods:['pix_on_delivery','cash','card_on_delivery'];};
 const METHOD_OF={pix:'pix_on_delivery',cash:'cash',card:'card_on_delivery'};
 const METHOD_LABEL={pix:'Pix',cash:'dinheiro',card:'cartão'};
 function defaultPayment(){const methods=acceptedMethods();return methods.includes('pix_on_delivery')?'pix':methods[0]==='cash'?'cash':methods[0]==='card_on_delivery'?'card':'pix';}
 function paymentText(state){
  const payment=state.payment||defaultPayment(),where=state.fulfillment==='delivery'?'na entrega':state.fulfillment==='pickup'?'na retirada':deliveryEnabled()?'na entrega ou na retirada':'na retirada';
  if(payment==='pix')return pixKey()?`Pix (chave: ${pixKey()})`:`Pix ${where}`;
  return `${METHOD_LABEL[payment]} ${where}`;
 }
 const subtotalOf=items=>items.reduce((sum,i)=>sum+i.price*i.quantity,0);
 const itemsText=items=>items.map(i=>`• ${i.quantity} × ${i.name} — ${money(i.price*i.quantity)}`).join('\n');
 function save(c,state){run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(state),c.id);}
 function stageOf(state){return !state.fulfillment?'fulfillment':state.fulfillment==='delivery'&&!state.address?'address':'confirm';}
 function nextQuestion(state){
  if(state.stockIssue)return stockIssueText(state);
  if(!state.fulfillment)return deliveryEnabled()?'Prefere entrega ou retirada?':'A retirada é na loja. Posso seguir para confirmar? Responda SIM ou RETIRADA.';
  if(state.fulfillment==='delivery'&&!state.address)return 'Qual é o endereço para entrega?';
  return 'Para confirmar, responda CONFIRMAR. Se quiser mudar algo, é só me dizer (adicionar ou remover item, trocar a forma de pagamento) ou enviar CANCELAR.';
 }
 function summary(state,head){
  const subtotal=subtotalOf(state.items),fee=state.fulfillment==='delivery'?Number(state.fee||0):0;
  const lines=[head,itemsText(state.items),`Total dos produtos: ${money(subtotal)}${fee?` + taxa configurada de ${money(fee)} = ${money(subtotal+fee)}`:''}`];
  if(state.fulfillment==='pickup')lines.push('Retirada na loja.');
  if(state.fulfillment==='delivery'&&state.address)lines.push(`Entrega em ${state.address}.`);
  lines.push(`Pagamento: ${paymentText(state)}.`,nextQuestion(state));
  return lines.join('\n');
 }
 function stockIssueText(state){
  const issue=state.stockIssue,item=state.items.find(i=>i.id===issue.id);
  const name=item?.name||issue.name;
  if(issue.available<=0)return `No momento não há unidades de ${name} disponíveis, então não consigo incluir esse item. Quer que eu remova do pedido? Responda SIM para remover, ou envie ATENDENTE para falar com a equipe.`;
  return `Temos só ${issue.available} ${issue.available===1?'unidade':'unidades'} de ${name} no momento, e você pediu ${issue.requested}. Quer que eu ajuste para ${issue.available}? Responda SIM para ajustar, informe outra quantidade, ou envie ATENDENTE para falar com a equipe.`;
 }
 // Re-reads prices/stock from the catalogue and flags the first item above the real stock; never caps in silence.
 function checkStock(state,products){
  for(const item of state.items){const p=products.find(x=>x.id===item.id);if(p){item.name=p.name;item.price=p.price;}}
  const over=state.items.find(i=>{const p=products.find(x=>x.id===i.id);return !p||i.quantity>p.stock;});
  if(over){const p=products.find(x=>x.id===over.id);state.stockIssue={id:over.id,name:over.name,requested:over.quantity,available:p?p.stock:0};}
  else delete state.stockIssue;
  return state.stockIssue||null;
 }
 function mentionsIn(terms,products){
  const found=[];
  terms.forEach((term,index)=>{
   const product=products.find(p=>distinctiveWords(p).some(w=>wordMatches(term,w)));
   if(!product)return;
   const previous=found[found.length-1];
   if(previous&&previous.product.id===product.id&&index-previous.index<=2)return; // "protetor solar": one mention
   found.push({product,index});
  });
  for(const mention of found){
   const {product,index}=mention,letter=letterSpec(product),next=terms[index+1];
   if(letter&&next&&/^[a-z]$/.test(next)&&next!==letter)mention.mismatch=next.toUpperCase();
   const fpsAt=terms.indexOf('fps');
   if(fpsAt>=0&&/^\d+$/.test(terms[fpsAt+1]||'')&&specNumbers(product).length&&!specNumbers(product).includes(terms[fpsAt+1]))mention.mismatch='FPS '+terms[fpsAt+1];
   mention.quantity=quantityFor(mention,terms,products);
  }
  return found;
 }
 function quantityFor(mention,terms,products){
  const {product,index}=mention;
  const isProductTerm=term=>products.some(p=>distinctiveWords(p).some(w=>wordMatches(term,w)));
  for(let i=index-1;i>=Math.max(0,index-3);i--){
   const term=terms[i];
   if(term==='e'||isProductTerm(term))break;
   if(/^\d+$/.test(term))return {value:Number(term),explicit:true};
   if(NUMBER_WORDS[term])return {value:NUMBER_WORDS[term],explicit:true};
   if(/^x\d+$/.test(term))return {value:Number(term.slice(1)),explicit:true};
  }
  const specs=new Set(specNumbers(product));
  for(let i=index+1;i<=Math.min(terms.length-1,index+5);i++){
   const term=terms[i];
   if(/^x\d+$/.test(term))return {value:Number(term.slice(1)),explicit:true};
   const numeric=/^\d+$/.test(term)?Number(term):NUMBER_WORDS[term];
   if(numeric&&!specs.has(term)){
    const before=terms[i-1],after=terms[i+1];
    if(['sao','e','quero','coloca','mais','total'].includes(before)||['unidade','unidades'].includes(after))return {value:numeric,explicit:true};
   }
   if(term==='e')break;
  }
  return {value:1,explicit:false};
 }
 function orderStatusText(c,code){
  const order=code?one('SELECT * FROM retail_orders WHERE customer_id=? AND UPPER(code)=?',c.customer_id,code.toUpperCase())
   :one('SELECT * FROM retail_orders WHERE customer_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1',c.customer_id);
  if(!order)return code?`Não encontrei o pedido ${code.toUpperCase()} no seu cadastro. Confira o código ou envie ATENDENTE para a equipe verificar.`
   :'Ainda não encontrei nenhum pedido seu por aqui. Quer fazer um pedido? É só me dizer o produto.';
  const items=store.all('SELECT * FROM retail_order_items WHERE order_id=?',order.id);
  const total=order.subtotal+Number(order.delivery_fee||0);
  return `Pedido ${order.code}: ${retailStatusLabels[order.status]||order.status}.\n${items.map(i=>`• ${i.quantity} × ${i.name}`).join('\n')}\nTotal: ${money(total)}. ${order.fulfillment==='delivery'?'Entrega no endereço informado.':'Retirada na loja.'}`;
 }
 function respond(c,text){
  c=one('SELECT * FROM conversations WHERE id=?',c.id)||c;
  const raw=String(text).trim(),n=slug(raw),state=JSON.parse(c.state_json||'{}');
  const terms=n.split(/[^a-z0-9%]+/).filter(Boolean).map(t=>t.replace(/%$/,''));
  const products=store.all('SELECT * FROM products WHERE active=1 ORDER BY name');
  const mentions=mentionsIn(terms,products);
  const goodMentions=mentions.filter(m=>!m.mismatch),mismatch=mentions.find(m=>m.mismatch);
  const hasCart=Array.isArray(state.items)&&state.items.length>0;
  const deliveryIntent=/\b(entrega|entregar|entregue|entregam)\b|em casa|domicilio|motoboy/.test(n);
  const pickupIntent=/\b(retirada|retirar|retira|retirando|buscar|busco|balcao)\b|pego ai|passo ai/.test(n);
  const paymentIntent=/\bpix\b/.test(n)?'pix':/\b(dinheiro|especie)\b/.test(n)?'cash':/\b(cartao|credito|debito)\b/.test(n)?'card':'';
  const removeIntent=goodMentions.length>0&&(/\b(remove|remover|tira|tirar|exclui|excluir|cancela|cancelar)\b/.test(n)||/\bsem (o|a|os|as)\b/.test(n)||/nao quero( mais)? (o|a|os|as)\b/.test(n));
  const cancelIntent=!removeIntent&&(/\b(cancela|cancelar|desisti|desisto|desistir)\b/.test(n)||/nao quero mais|deixa pra la|esquece isso/.test(n));
  const codeMatch=/\bDR-[A-Za-z0-9]{4,}\b/i.exec(raw);
  const statusIntent=/\bstatus\b|andamento|como (esta|ta)[^.?!]*(pedido)|meu pedido|pedido (esta|ta|ficou) (pronto|como)/.test(n)||(codeMatch&&!cancelIntent);
  const priceIntent=/quanto (custa|e|fica|sai)|qual (e )?(o )?(preco|valor)|preco d[aeo]|valor d[aeo]/.test(n);
  const discountIntent=/desconto|promocao|cupom|mais barato|abatimento/.test(n);
  const confirmIntent=/^(sim|confirmar|confirmo|confirma|pode confirmar|quero confirmar|fechado|ok|isso|pode|quero)$/.test(n.replace(/[!?.]+$/,''));
  const yesIntent=/^(sim|pode|pode ser|quero|isso|ok|fechado|confirmar|confirmo)$/.test(n.replace(/[!?.]+$/,''));

  if(/\b(atendente|pessoa|humano)\b/.test(n)&&!goodMentions.length){run('UPDATE conversations SET human=1,state_json=? WHERE id=?','{}',c.id);return reply('Vou chamar uma pessoa da equipe para continuar seu atendimento.');}

  // 13. Cancel: any pre-confirmation stage ends clean, with no code; a confirmed order is never faked as cancelled.
  if(cancelIntent){
   if(hasCart||state.stage||state.pendingOffer){save(c,{});return reply('Pedido cancelado. Nenhum código foi gerado e nada ficou reservado. Quer começar outro pedido? É só me dizer o produto.');}
   const order=codeMatch?one('SELECT * FROM retail_orders WHERE customer_id=? AND UPPER(code)=?',c.customer_id,codeMatch[0].toUpperCase())
    :one("SELECT * FROM retail_orders WHERE customer_id=? AND status NOT IN ('delivered','cancelled') ORDER BY created_at DESC,rowid DESC LIMIT 1",c.customer_id);
   if(order){run('UPDATE conversations SET human=1,state_json=? WHERE id=?','{}',c.id);return reply(`Seu pedido ${order.code} já está confirmado (${retailStatusLabels[order.status]||order.status}), então eu não consigo cancelar por aqui e ele ainda NÃO foi cancelado. Vou chamar uma pessoa da equipe para tratar do cancelamento do pedido ${order.code} com você.`);}
   return reply('Não há pedido em andamento para cancelar. Quer fazer um pedido? É só me dizer o produto.');
  }

  // 14. Status of the customer's last order, or of the code they inform.
  if(statusIntent&&!goodMentions.length){
   const answer=orderStatusText(c,codeMatch?.[0]);
   return reply(hasCart?`${answer}\n\nSeu pedido atual continua em andamento.\n${summary(state,'Resumo atual:')}`:answer);
  }

  // 16. Discount: differentiated answer, the order in progress is kept.
  if(discountIntent){
   const head='No momento não temos desconto ou promoção vigente, então vale o preço do catálogo.';
   return reply(hasCart?`${head}\n${summary(state,'Seu pedido continua assim:')}`:`${head} Quer pedir algum produto? É só me dizer qual.`);
  }

  // 11 (resolution). A quantity above the real stock waits for the customer's choice; it is never capped in silence.
  if(state.stockIssue&&hasCart&&!goodMentions.length){
   const issue=state.stockIssue,item=state.items.find(i=>i.id===issue.id);
   const bareNumber=/^\d+$/.test(n)?Number(n):NUMBER_WORDS[n]||(terms.length<=4?Number((/\b(\d+)\b/.exec(n)||[])[1])||undefined:undefined);
   const adjustYes=/^(sim|pode|pode ser|quero|isso|ok|fechado)$/.test(n.replace(/[!?.]+$/,''));
   if(adjustYes||bareNumber){
    const wanted=adjustYes?issue.available:bareNumber;
    if(item){if(wanted<=0)state.items=state.items.filter(i=>i.id!==issue.id);else item.quantity=wanted;}
    delete state.stockIssue;
    if(!state.items.length){save(c,{});return reply('Tudo bem, removi o item e o pedido ficou vazio. Quer começar outro pedido? É só me dizer o produto.');}
    checkStock(state,products);state.stage=stageOf(state);save(c,state);
    return reply(summary(state,state.stockIssue?'Ainda preciso ajustar um item:':'Ajustado! Resumo atualizado:'));
   }
   if(state.stage==='confirm'&&confirmIntent)return reply(stockIssueText(state));
  }

  // 17. Price question: answer the price and ask; never turn it into an order by presumption.
  if(priceIntent){
   if(goodMentions.length){
    const offered=goodMentions.map(m=>({id:m.product.id,name:m.product.name,price:m.product.price,quantity:m.quantity.value}));
    state.pendingOffer=offered;save(c,state);
    const lines=offered.map(i=>`${i.quantity>1?i.quantity+' × ':''}${i.name} — ${money(i.price*i.quantity)}${i.quantity>1?` (${money(i.price)} cada)`:''}`).join('\n');
    return reply(`${lines}\nQuer que eu ${hasCart?'adicione ao seu pedido':'monte um pedido com isso'}? Responda SIM para adicionar.`);
   }
   if(mismatch)return reply(mismatchText(mismatch,state,c));
   if(hasCart)return reply(summary(state,'O total do seu pedido até aqui é este:'));
   return reply('De qual produto você quer saber o preço? Trabalhamos com medicamentos, vitaminas, higiene e cuidados pessoais.');
  }
  if(state.pendingOffer&&yesIntent&&!goodMentions.length){
   const offered=state.pendingOffer;delete state.pendingOffer;
   return applyItems(c,state,offered.map(i=>({product:products.find(p=>p.id===i.id)||i,quantity:{value:i.quantity,explicit:true}})),products,{mode:'add',head:hasCart?'Adicionei! Resumo atualizado:':'Encontrei:'});
  }
  if(state.pendingOffer&&/^(nao|agora nao|depois)$/.test(n.replace(/[!?.]+$/,''))){delete state.pendingOffer;save(c,state);return reply(hasCart?summary(state,'Tudo bem, não adicionei. Seu pedido continua assim:'):'Tudo bem! Se quiser algum produto, é só me dizer.');}

  // 12. Add / remove / correct items at any pre-confirmation stage.
  if(goodMentions.length){
   if(paymentIntent&&acceptedMethods().includes(METHOD_OF[paymentIntent]))state.payment=paymentIntent;
   if(removeIntent){
    if(!hasCart)return reply('Ainda não há pedido em andamento para remover item. Quer fazer um pedido? É só me dizer o produto.');
    const removed=[];
    for(const m of goodMentions){const before=state.items.length;state.items=state.items.filter(i=>i.id!==m.product.id);if(state.items.length<before)removed.push(m.product.name);}
    if(!removed.length)return reply(summary(state,'Esse item não está no seu pedido. Resumo atual:'));
    if(!state.items.length){save(c,{});return reply(`Removi ${removed.join(', ')} e o pedido ficou vazio. Quer começar outro pedido? É só me dizer o produto.`);}
    checkStock(state,products);state.stage=stageOf(state);save(c,state);
    return reply(summary(state,`Removi ${removed.join(', ')}. Resumo atualizado:`));
   }
   const correction=/na verdade|corrige|corrigir|muda|altera|troca|em vez|ao inves/.test(n)
    ||(hasCart&&/\bsao \d+\b/.test(n)&&!/\btambem\b|\bmais\b/.test(n)&&goodMentions.every(m=>state.items.some(i=>i.id===m.product.id)));
   const mode=!hasCart?'add':correction?'set':'add';
   return applyItems(c,state,goodMentions,products,{mode,deliveryIntent,pickupIntent,head:!hasCart?'Encontrei:':mode==='set'?'Corrigido! Resumo atualizado:':'Adicionei! Resumo atualizado:'});
  }
  if(mismatch)return reply(mismatchText(mismatch,state,c));

  // Quantity-only correction for a single-item order ("muda pra 3").
  if(hasCart&&state.items.length===1&&/na verdade|corrige|muda|altera|troca/.test(n)){
   const number=terms.map(t=>/^\d+$/.test(t)?Number(t):NUMBER_WORDS[t]).find(v=>v>0);
   if(number){state.items[0].quantity=number;checkStock(state,products);state.stage=stageOf(state);save(c,state);return reply(summary(state,'Corrigido! Resumo atualizado:'));}
  }

  // 18. Payment informed on its own is remembered and shown in the summary.
  if(paymentIntent&&!/quanto|preco/.test(n)){
   if(!acceptedMethods().includes(METHOD_OF[paymentIntent])){
    const accepted=acceptedMethods().map(m=>m==='pix_on_delivery'?'Pix':m==='cash'?'dinheiro':'cartão').join(', ');
    return reply(hasCart?`Não aceitamos ${METHOD_LABEL[paymentIntent]} no momento; aceitamos ${accepted}.\n${summary(state,'Seu pedido continua assim:')}`:`Não aceitamos ${METHOD_LABEL[paymentIntent]} no momento; aceitamos ${accepted}. Quer pedir algum produto?`);
   }
   state.payment=paymentIntent;
   if(hasCart){save(c,state);return reply(summary(state,`Anotado: pagamento via ${paymentText(state)}. Resumo atualizado:`));}
   save(c,state);
   return reply(`Anotado: pagamento via ${paymentText(state)}. Quais produtos você procura?`);
  }

  // 16. Unknown product / out of context, also mid-order: differentiated answer, cart kept.
  if(state.stage!=='address'&&!deliveryIntent&&!pickupIntent&&!/confirm/.test(n)&&(/\b(quero|adiciona|inclui|tem|vende|vendem|procuro)\b/.test(n)||/\b(lanche|pizza|hamburguer|comida|restaurante|roupa|sapato|tenis|celular|gasolina|cerveja|passagem|hotel)\b/.test(n))){
   const answer=unknownText(c,state,terms,products,n);
   return reply(hasCart?`${answer}\n${summary(state,'Seu pedido continua assim:')}`:answer);
  }

  if(state.stage==='fulfillment'&&hasCart){
   if(deliveryIntent&&!deliveryEnabled())return reply(`No momento trabalhamos só com retirada na loja.\n${summary(state,'Seu pedido:')}`);
   if(deliveryIntent&&deliveryEnabled()){state.fulfillment='delivery';state.fee=deliveryFee();state.stage='address';save(c,state);return reply(summary(state,'Pedido para entrega:'));}
   if(pickupIntent||(yesIntent&&!deliveryEnabled())){
    if(!pickupEnabled())return reply('A retirada não está disponível no momento. Envie ATENDENTE para falar com a equipe.');
    state.fulfillment='pickup';state.fee=0;state.stage='confirm';save(c,state);
    return reply(summary(state,'Pedido para retirada. Confira o resumo:'));
   }
   return reply(summary(state,'Seu pedido:'));
  }
  if(state.stage==='address'&&hasCart){
   if(pickupIntent&&!deliveryIntent){state.fulfillment='pickup';state.fee=0;delete state.address;state.stage='confirm';save(c,state);return reply(summary(state,'Mudado para retirada na loja. Confira o resumo:'));}
   if(n.length<8)return reply('Envie o endereço completo para entrega, por favor (rua, número e bairro).');
   state.address=raw.slice(0,300);state.stage='confirm';save(c,state);
   return reply(summary(state,'Confira o resumo:'));
  }
  if(state.stage==='confirm'&&hasCart){
   if(deliveryIntent&&state.fulfillment==='pickup'){
    if(!deliveryEnabled())return reply(`No momento trabalhamos só com retirada na loja.\n${summary(state,'Seu pedido continua para retirada:')}`);
    state.fulfillment='delivery';state.fee=deliveryFee();state.stage='address';save(c,state);return reply(summary(state,'Mudado para entrega:'));
   }
   if(pickupIntent&&state.fulfillment==='delivery'){state.fulfillment='pickup';state.fee=0;delete state.address;save(c,state);return reply(summary(state,'Mudado para retirada na loja. Confira o resumo:'));}
   if(confirmIntent)return confirmOrder(c,state,products);
   return reply(summary(state,'O pedido ainda não foi registrado. Resumo:'));
  }
  if(confirmIntent)return reply('Não há pedido aguardando confirmação. Quer fazer um pedido? É só me dizer o produto.');

  // Sem repetir a saudação: o bot.js já prefixa "Olá! Sou a Lara..." na primeira resposta da conversa.
  if(/^(oi|ola|bom dia|boa tarde|boa noite|menu)$/.test(n))return reply('Quais produtos você procura?');
  if(/^(obrigado|obrigada|valeu)$/.test(n))return reply('Por nada! Se precisar de algum produto, é só me dizer.');
  if(deliveryIntent&&!deliveryEnabled())return reply('No momento trabalhamos só com retirada na loja. Quais produtos você procura?');
  if(deliveryIntent&&deliveryEnabled())return reply('Fazemos entrega sim. Quais produtos você quer pedir?');
  return reply(unknownText(c,state,terms,products,n));
 }
 // 16. Out of context vs. a product we simply do not carry (with the closest alternative, when there is one).
 function unknownText(c,state,terms,products,n){
  if(/\b(lanche|pizza|hamburguer|comida|restaurante|roupa|sapato|tenis|celular|gasolina|cerveja|passagem|hotel)\b/.test(n))
   return 'Aqui é uma drogaria: trabalhamos com medicamentos, vitaminas, higiene e cuidados pessoais, então isso eu não consigo vender por aqui. Quer algum produto da drogaria? É só me dizer qual.';
  const suggestion=products.find(p=>distinctiveWords(p).some(w=>terms.some(t=>t.length>=5&&(t.startsWith(w.slice(0,5))||w.startsWith(t.slice(0,5))))));
  if(suggestion){state.pendingOffer=[{id:suggestion.id,name:suggestion.name,price:suggestion.price,quantity:1}];save(c,state);return `Não encontrei esse produto no catálogo cadastrado. O mais próximo que temos é ${suggestion.name} — ${money(suggestion.price)}. Quer esse? Responda SIM para adicionar.`;}
  return 'Não encontrei esse produto no catálogo cadastrado. Trabalhamos com medicamentos, vitaminas, higiene e cuidados pessoais. Pode me dizer outro produto, ou enviar ATENDENTE para falar com a equipe.';
 }
 function deliveryFee(){const fee=rules().delivery?.fee;return fee?.example?0:Number(fee?.amount||0);}
 function mismatchText(mismatch,state,c){
  const p=mismatch.product;
  state.pendingOffer=[{id:p.id,name:p.name,price:p.price,quantity:mismatch.quantity.value}];
  save(c,state);
  return `Não encontrei esse produto no catálogo cadastrado. Temos ${p.name} — ${money(p.price)}. Quer esse? Responda SIM para adicionar.`;
 }
 // Merges the mentioned items into the cart (add or set quantities), then answers with the updated summary
 // and the next step. Delivery/pickup/payment informed in the same message are honoured right away (15, 18).
 function applyItems(c,state,mentions,products,{mode,deliveryIntent=false,pickupIntent=false,head}){
  const hadCart=Array.isArray(state.items)&&state.items.length>0;
  if(!Array.isArray(state.items))state.items=[];
  const zeroStock=mentions.find(m=>m.product.stock<=0&&mode==='add'&&!state.items.some(i=>i.id===m.product.id));
  if(zeroStock&&!hadCart&&mentions.length===1){
   run('UPDATE conversations SET human=1,state_json=? WHERE id=?','{}',c.id);
   return reply(`No momento não há ${zeroStock.product.name} disponível. Vou chamar uma pessoa da equipe para ajudar com uma alternativa.`);
  }
  for(const m of mentions){
   const existing=state.items.find(i=>i.id===m.product.id);
   if(existing)existing.quantity=mode==='set'?m.quantity.value:existing.quantity+m.quantity.value;
   else state.items.push({id:m.product.id,name:m.product.name,price:m.product.price,quantity:m.quantity.value});
  }
  let note='';
  if(deliveryIntent){
   if(deliveryEnabled()){state.fulfillment='delivery';state.fee=deliveryFee();delete state.address;}
   else{note='No momento trabalhamos só com retirada na loja.\n';if(!state.fulfillment)state.fulfillment='pickup';}
  }else if(pickupIntent&&pickupEnabled()&&!state.fulfillment){state.fulfillment='pickup';state.fee=0;}
  checkStock(state,products);
  state.stage=stageOf(state);
  save(c,state);
  return reply(note+summary(state,head));
 }
 // 19. Confirming decrements products.stock in the same transaction that creates the order, so the panel
 // (which reads products.stock) already shows the reserved quantity as unavailable. Stock is re-checked
 // first: if it changed, the customer chooses instead of the order failing or going through impossible.
 function confirmOrder(c,state,products){
  const issue=checkStock(state,products);
  if(issue){save(c,state);return reply(stockIssueText(state));}
  const code='DR-'+Math.random().toString(36).slice(2,8).toUpperCase(),orderId=id();
  const payment=state.payment||defaultPayment(),subtotal=subtotalOf(state.items);
  store.transaction(()=>{
   for(const item of state.items){
    const changed=run('UPDATE products SET stock=stock-?,updated_at=? WHERE id=? AND stock>=?',item.quantity,now(),item.id,item.quantity).changes;
    if(!changed)throw Error(`O estoque de ${item.name} mudou.`);
   }
   run('INSERT INTO retail_orders(id,code,customer_id,status,fulfillment,address,subtotal,delivery_fee,payment_method,created_at,updated_at) VALUES(?,?,?,\'received\',?,?,?,?,?,?,?)',
    orderId,code,c.customer_id,state.fulfillment,state.address||'',subtotal,state.fulfillment==='delivery'?Number(state.fee||0):0,METHOD_OF[payment],now(),now());
   for(const item of state.items)run('INSERT INTO retail_order_items(id,order_id,product_id,name,quantity,unit_price) VALUES(?,?,?,?,?,?)',id(),orderId,item.id,item.name,item.quantity,item.price);
  });
  save(c,{});store.audit('bot','retail_order_created',orderId);
  const total=subtotal+(state.fulfillment==='delivery'?Number(state.fee||0):0);
  return reply(`Pedido confirmado! Código ${code}. Total ${money(total)}. ${state.fulfillment==='delivery'?'Reservamos os itens e vamos entregar no endereço informado.':'Reservamos os itens para você retirar na loja.'} Pagamento: ${paymentText(state)}. Para acompanhar, envie STATUS.`);
 }
 return {respond};
}
function money(cents){return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(cents/100).replace(/\u00a0/g,' ');}
