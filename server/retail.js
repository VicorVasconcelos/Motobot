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
 function respond(c,text){
  c=one('SELECT * FROM conversations WHERE id=?',c.id)||c;
  const raw=String(text).trim(),n=slug(raw),state=JSON.parse(c.state_json||'{}');
  if(/\b(atendente|pessoa|humano)\b/.test(n)){run('UPDATE conversations SET human=1,state_json=? WHERE id=?','{}',c.id);return {text:'Vou chamar uma pessoa da equipe para continuar seu atendimento.',engine:'drogaria'};}
  if(state.stage==='fulfillment'){
   const fulfillment=/\b(retirada|retirar|buscar|balcao)\b/.test(n)?'pickup':/\b(entrega|entregar)\b/.test(n)?'delivery':'';
   if(!fulfillment)return {text:store.settings().retail?.delivery?.enabled?'Você prefere entrega ou retirada?':'A entrega ainda não está configurada. Você pode escolher retirada.',engine:'drogaria'};
   const rules=store.settings().retail||{};if(fulfillment==='delivery'&&!rules.delivery?.enabled)return {text:'A entrega ainda não está configurada. Você pode escolher retirada.',engine:'drogaria'};if(fulfillment==='pickup'&&rules.pickup?.enabled===false)return {text:'A retirada não está disponível. Vou chamar uma pessoa da equipe para ajudar.',engine:'drogaria'};
   state.fulfillment=fulfillment;state.fee=fulfillment==='delivery'&&!rules.delivery.fee?.example?Number(rules.delivery.fee?.amount||0):0;state.stage=fulfillment==='delivery'?'address':'confirm';run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(state),c.id);
   return {text:fulfillment==='delivery'?'Qual é o endereço para entrega?':'Pedido para retirada. O pagamento será via Pix no momento da retirada. Para confirmar, responda CONFIRMAR.',engine:'drogaria'};
  }
  if(state.stage==='address'){
   if(n.length<8)return {text:'Envie o endereço completo para entrega, por favor.',engine:'drogaria'};
   state.address=raw.slice(0,300);state.stage='confirm';run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(state),c.id);
   return {text:`Confirme: entrega em ${state.address}. Total dos produtos ${money(state.subtotal)}${state.fee?` + taxa configurada de ${money(state.fee)}`:''}. Pagamento via Pix na entrega. Responda CONFIRMAR para registrar.`,engine:'drogaria'};
  }
  if(state.stage==='confirm'){
   if(!/^(sim|confirmar|confirmo|pode confirmar|fechado|ok)$/.test(n))return {text:'O pedido ainda não foi registrado. Responda CONFIRMAR para concluir ou envie ATENDENTE para falar com a equipe.',engine:'drogaria'};
   const code='DR-'+Math.random().toString(36).slice(2,8).toUpperCase(),orderId=id();
   store.transaction(()=>{for(const item of state.items){const changed=run('UPDATE products SET stock=stock-?,updated_at=? WHERE id=? AND stock>=?',item.quantity,now(),item.id,item.quantity).changes;if(!changed)throw Error(`O estoque de ${item.name} mudou. Vou chamar uma pessoa da equipe para ajudar.`);}run('INSERT INTO retail_orders(id,code,customer_id,status,fulfillment,address,subtotal,delivery_fee,payment_method,created_at,updated_at) VALUES(?,?,?,\'received\',?,?,?,?,\'pix_on_delivery\',?,?)',orderId,code,c.customer_id,state.fulfillment,state.address||'',state.subtotal,state.fee,now(),now());for(const item of state.items)run('INSERT INTO retail_order_items(id,order_id,product_id,name,quantity,unit_price) VALUES(?,?,?,?,?,?)',id(),orderId,item.id,item.name,item.quantity,item.price);});
   run('UPDATE conversations SET state_json=? WHERE id=?','{}',c.id);store.audit('bot','retail_order_created',orderId);
   return {text:`Pedido confirmado! Código ${code}. ${state.fulfillment==='delivery'?'Vamos entregar no endereço informado.':'Seu pedido está separado para retirada.'} Você paga por Pix no recebimento.`,engine:'drogaria'};
  }
  // Sem repetir a saudação: o bot.js já prefixa "Olá! Sou a Lara..." na primeira resposta da conversa.
  if(/^(oi|ola|bom dia|boa tarde|boa noite|menu)$/.test(n))return {text:'Quais produtos você procura?',engine:'drogaria'};
  const allProducts=store.all('SELECT * FROM products WHERE active=1 ORDER BY name'),terms=n.split(/[^a-z0-9]+/).filter(Boolean);
  const matches=allProducts.filter(p=>slug(p.name).split(' ').some(w=>w.length>3&&terms.some(term=>near(w,term))));
  if(!matches.length){const unavailable=store.all('SELECT * FROM products WHERE active=1').find(p=>slug(p.name).split(' ').some(w=>w.length>3&&n.includes(w)));if(unavailable)return {text:`No momento não há ${unavailable.name} disponível. Posso chamar uma pessoa da equipe para ajudar com uma alternativa.`,engine:'drogaria'};return {text:'Não encontrei esse produto no catálogo cadastrado. Posso chamar uma pessoa da equipe para ajudar.',engine:'drogaria'};}
  const items=matches.map(p=>{const words=slug(p.name).split(' '),at=terms.findIndex(term=>words.some(w=>near(w,term))),quantity=Math.max(1,Math.min(50,Number(terms[at-1])||1));return {id:p.id,name:p.name,price:p.price,quantity};});
  const unavailable=items.find(i=>allProducts.find(p=>p.id===i.id).stock<i.quantity);if(unavailable){run('UPDATE conversations SET human=1,state_json=? WHERE id=?','{}',c.id);return {text:`Não há unidades suficientes de ${unavailable.name} no saldo atual. Vou chamar uma pessoa da equipe para ajudar.`,engine:'drogaria'};}
  const subtotal=items.reduce((sum,p)=>sum+p.price*p.quantity,0),rules=store.settings().retail||{},options=[rules.delivery?.enabled?'entrega':'',rules.pickup?.enabled!==false?'retirada':''].filter(Boolean).join(' ou ');state.stage='fulfillment';state.items=items;state.subtotal=subtotal;state.fee=0;run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(state),c.id);
  return {text:`Encontrei: ${items.map(p=>`${p.quantity>1?p.quantity+' × ':''}${p.name} — ${money(p.price*p.quantity)}`).join('; ')}. Total ${money(subtotal)}. Confirma esses itens? ${options?`Prefere ${options}?`:'Vou chamar uma pessoa da equipe para ajudar.'}`,engine:'drogaria'};
 }
 return {respond};
}
function money(cents){return new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(cents/100);}
