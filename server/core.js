import { z } from 'zod';
import { id, now } from './db.js';
import { UserFacingError } from './errors.js';
import { scheduleOf, hoursForDate, addDays, WEEKDAY_PLURAL } from './business-hours.js';
export const money = cents => new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(cents/100);
export const normalize = text => String(text).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
// Punctuation and short courtesy words around CONFIRMAR are tolerated; a bare "sim" is not enough for a booking.
export const isConfirmation = text => /^(?:(?:ok|sim|pode)\s+)?(?:confirmar|confirmo|confirmado)(?:\s+(?:sim|agora))?$/.test(normalize(text).replace(/[^a-z0-9 ]+/g,' ').replace(/\s+/g,' ').trim());
// Accepts 16:30, 16h30, 16h, 9 and "às 9h" and returns HH:MM, or null when the text is not a time.
export function parseTime(text) {
  const clean=normalize(text).replace(/[.!?]+$/,'').trim(),m=/^(as\s+|a\s+)?(\d{1,2})(?:\s*(?::|h|horas?)\s*([0-5]\d)?)?\s*(?:h|horas?)?$/.exec(clean);
  // A lone digit is ambiguous with menu options; it needs "às", "h" or ":".
  if(!m||(m[2].length===1&&!m[1]&&!/[:h]/.test(clean)))return null; const hour=Number(m[2]),minute=Number(m[3]||0);
  return hour>23?null:`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;
}
export const digits = text => String(text).replace(/\D/g,'');
// Reads a time mentioned inside a sentence ("14/12 ás 13:30", "pode ser 16h30", "às 9") and returns HH:MM, or null. Dates are ignored.
export function requestedTime(text) {
  const clean=normalize(text??'').replace(/\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/g,' ');
  const m=/(?:^|[^\d:])([01]?\d|2[0-3])(?:\s*:\s*([0-5]\d)|\s*h\s*([0-5]\d)?(?![a-z0-9]))/.exec(clean)||/\bas\s+([01]?\d|2[0-3])(?![\d:\/])(?:\s*(?:h|horas?))?(?![a-z0-9])/.exec(clean);
  return m?`${String(Number(m[1])).padStart(2,'0')}:${m[2]||m[3]||'00'}`:null;
}
export function phone(value) { const p=digits(value); if (!/^\d{10,15}$/.test(p)) throw new UserFacingError('Informe um telefone válido com DDI e DDD.'); return p; }
export function localClock(date=new Date()) { const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(x=>[x.type,x.value])); return {day:`${parts.year}-${parts.month}-${parts.day}`,minute:Number(parts.hour)*60+Number(parts.minute)}; }
export const timeLabel = minute => `${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;
export function dateDay(value) { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new UserFacingError('Informe uma data válida.'); const d=new Date(value+'T12:00:00Z'); if (Number.isNaN(d.valueOf()) || d.toISOString().slice(0,10)!==value) throw new UserFacingError('Informe uma data válida.'); return value; }
export function minuteOf(value) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new UserFacingError('Horário inválido.'); const [h,m]=value.split(':').map(Number); return h*60+m; }
export const code = prefix => `${prefix}-${id().slice(0,8).toUpperCase()}`;
const text=z.string().trim().min(1).max(200);
export const customerSchema=z.object({name:text,phone:z.string().transform(phone),notes:z.string().max(3000).default(''),is_demo:z.boolean().default(false)});
export const vehicleSchema=z.object({customer_id:z.string(),model:text,plate:z.string().trim().max(12).default(''),year:z.string().max(4).default(''),notes:z.string().max(3000).default('')});
export const MAX_VEHICLES_PER_CUSTOMER=3;
export const normalizePlate=value=>String(value||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
export const serviceSchema=z.object({name:text,duration:z.number().int().min(15).max(480),price:z.number().int().min(0).max(100000000),resource_id:text,active:z.boolean().default(true)});
export const partSchema=z.object({name:text,sku:text,compatibility:z.string().max(500).default(''),stock:z.number().int().min(0).max(1000000),price:z.number().int().min(0).max(100000000),minimum:z.number().int().min(0).max(10000).default(2),is_demo:z.boolean().default(false)});
export const lineSchema=z.object({kind:z.enum(['service','part','labor']),partId:z.string().optional(),description:text,quantity:z.number().int().min(1).max(1000),unitPrice:z.number().int().min(0).max(10000000)});
export const quoteSchema=z.object({customer_id:text,vehicle_id:z.string().nullable().optional(),description:z.string().trim().min(5).max(6000),lines:z.array(lineSchema).max(50).default([]),version:z.number().int().optional(),is_demo:z.boolean().default(false)});
export const orderStatuses=['waiting','in_progress','waiting_parts','testing','ready','delivered'];
export const statusLabels={waiting:'Aguardando execução',in_progress:'Em execução',waiting_parts:'Aguardando peças',testing:'Teste final',ready:'Pronta para retirada',delivered:'Entregue'};

export function createCore(store) {
  const {one,all,run,transaction}=store;
  function required(table,key) { const allowed=['customers','vehicles','services','quotes','orders','parts','resources','conversations','appointments']; if(!allowed.includes(table))throw Error('Registro inválido.'); const row=one(`SELECT * FROM ${table} WHERE id=?`,key); if(!row)throw Error('Registro não encontrado.'); return row; }
  function createCustomer(input) { const p=customerSchema.parse(input); const row={id:id(),...p,is_demo:Number(p.is_demo),created_at:now()}; run('INSERT INTO customers VALUES(?,?,?,?,?,?)',row.id,row.name,row.phone,row.notes,row.is_demo,row.created_at); return row; }
  function createVehicle(input) { const p=vehicleSchema.parse(input); required('customers',p.customer_id); const plate=normalizePlate(p.plate);
    if(one('SELECT COUNT(*) AS n FROM vehicles WHERE customer_id=?',p.customer_id).n>=MAX_VEHICLES_PER_CUSTOMER)throw new UserFacingError(`Cada cliente pode ter até ${MAX_VEHICLES_PER_CUSTOMER} motos cadastradas.`);
    // The plate identifies a motorcycle: it cannot be registered twice, for any customer.
    if(plate){const owner=all("SELECT customer_id,plate FROM vehicles WHERE plate<>''").find(v=>normalizePlate(v.plate)===plate);if(owner)throw new UserFacingError(owner.customer_id===p.customer_id?'Você já tem uma moto cadastrada com essa placa.':'Essa placa já está cadastrada. Se a moto é sua, fale com a equipe: envie ATENDENTE.');}
    const row={id:id(),...p,plate,created_at:now()}; run('INSERT INTO vehicles VALUES(?,?,?,?,?,?,?)',row.id,row.customer_id,row.model,row.plate,row.year,row.notes,row.created_at); return row; }
  function availableStock(partId,demo=false) { const p=required('parts',partId);if(p.is_demo&&!demo)return 0;const reserved=one("SELECT COALESCE(SUM(quantity),0) AS n FROM reservations WHERE part_id=? AND status='active' AND expires_at>? AND is_demo=?",partId,now(),Number(demo)).n; return Math.max(0,p.stock-reserved); }
  // Why a day or time is outside the workshop hours, in Portuguese for the customer ('' when it is inside). Capacity is not considered here.
  function dayClosedMessage(day) { const h=hoursForDate(scheduleOf(store.settings()),day); if(h.open)return ''; return h.reason==='data_fechada'?`Nesse dia a oficina está fechada (feriado/folga${h.closedReason?': '+h.closedReason:''}).`:`Nesse dia a oficina está fechada (não abrimos ${WEEKDAY_PLURAL[h.weekday]}).`; }
  function timeProblem(day,time,duration=0) {
    const closed=dayClosedMessage(day); if(closed)return closed; if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(time)))return '';
    const h=hoursForDate(scheduleOf(store.settings()),day),start=minuteOf(time),end=start+duration,hours=`${timeLabel(h.opening)}–${timeLabel(h.closing)}`;
    if(start<h.opening||start>=h.closing)return `Esse horário não está disponível: fora do expediente (${hours} nesse dia).`;
    if(end>h.closing)return `Esse horário não está disponível: o serviço não cabe antes de a oficina fechar, às ${timeLabel(h.closing)} nesse dia.`;
    if(Number.isInteger(h.lunchStart)&&h.lunchEnd>h.lunchStart&&start<h.lunchEnd&&end>h.lunchStart)return `Esse horário não está disponível: cai no intervalo de almoço (${timeLabel(h.lunchStart)}–${timeLabel(h.lunchEnd)}).`;
    return '';
  }
  // The first day after `from` on which the workshop opens (the day after `from` when it never does).
  function nextOpenDay(from) { for(let ahead=1;ahead<=400;ahead++){const day=addDays(from,ahead);if(hoursForDate(scheduleOf(store.settings()),day).open)return day;} return addDays(from,1); }
  function slots(serviceId,day,{excludeId='',allowPast=false,demo=false,vehicleId=''}={}) {
    dateDay(day); const svc=required('services',serviceId); if(!svc.active)throw new UserFacingError('Serviço inativo.'); const resource=required('resources',svc.resource_id);
    // The hours of that very day (each weekday has its own hours and a closed date has none): nothing outside them is ever offered or booked.
    const hours=hoursForDate(scheduleOf(store.settings()),day); if(!hours.open)return [];
    const lunch=Number.isInteger(hours.lunchStart)&&Number.isInteger(hours.lunchEnd)&&hours.lunchEnd>hours.lunchStart;
    const clock=localClock(); if(!allowPast&&day<clock.day)return [];
      const booked=all("SELECT start,end FROM appointments WHERE resource_id=? AND day=? AND status='confirmed' AND id<>? AND is_demo=?",svc.resource_id,day,excludeId,Number(demo));
    // A motorcycle cannot be in two services at once, so its own bookings block overlapping times.
    const mine=vehicleId?all("SELECT start,end FROM appointments WHERE vehicle_id=? AND day=? AND status='confirmed' AND id<>?",vehicleId,day,excludeId):[];
    const result=[];
    for(let start=hours.opening;start+svc.duration<=hours.closing;start+=30){
      const end=start+svc.duration;
      if(mine.some(x=>x.start<end&&x.end>start))continue;
      if(!allowPast&&day===clock.day&&start<=clock.minute)continue;
      if(lunch&&start<hours.lunchEnd&&end>hours.lunchStart)continue;
      // Check every occupancy boundary: counting all overlapping rows would wrongly reject non-overlapping bookings.
      const points=[start,...booked.filter(x=>x.start>start&&x.start<end).map(x=>x.start)];
      if(points.some(point=>booked.filter(x=>x.start<=point&&x.end>point).length>=resource.capacity))continue;
      result.push({time:timeLabel(start),start,end,resource:resource.name});
    }
    return result;
  }
  function book(input,existingId) { return transaction(()=>{
    const p=z.object({customer_id:text,vehicle_id:text,service_id:text,day:z.string(),time:z.string(),notes:z.string().max(3000).default('')}).parse(input);
    const customer=required('customers',p.customer_id),vehicle=required('vehicles',p.vehicle_id),svc=required('services',p.service_id);
    if(vehicle.customer_id!==customer.id)throw new UserFacingError('A moto não pertence a este cliente.');
    if(existingId){const old=required('appointments',existingId);if(old.customer_id!==customer.id||old.status!=='confirmed')throw new UserFacingError('Agendamento não pode ser alterado.');}
    const slot=slots(svc.id,p.day,{excludeId:existingId||'',demo:!!customer.is_demo}).find(s=>s.time===p.time); if(!slot){const why=timeProblem(p.day,p.time,svc.duration);throw new UserFacingError(why?`${why} Escolha outro.`:'Este horário não está mais disponível. Escolha outro.');}
    if(one("SELECT id FROM appointments WHERE vehicle_id=? AND day=? AND status='confirmed' AND id<>? AND start<? AND end>?",p.vehicle_id,p.day,existingId||'',slot.end,slot.start))throw new UserFacingError('Esta moto já tem outro serviço agendado nesse horário. Escolha outro horário.');
    const row={id:existingId||id(),code:existingId?required('appointments',existingId).code:code('AG'),...p,resource_id:svc.resource_id,start:slot.start,end:slot.end,status:'confirmed',is_demo:customer.is_demo,created_at:now()};
    if(existingId)run('UPDATE appointments SET service_id=?,resource_id=?,day=?,start=?,end=?,vehicle_id=?,notes=? WHERE id=?',svc.id,svc.resource_id,p.day,slot.start,slot.end,p.vehicle_id,p.notes,row.id);
    else run('INSERT INTO appointments VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',row.id,row.code,row.customer_id,row.vehicle_id,row.service_id,row.resource_id,row.day,row.start,row.end,row.status,row.notes,row.is_demo,row.created_at);
    return row;
  }); }
  function saveQuote(input,quoteId) { const p=quoteSchema.parse(input),customer=required('customers',p.customer_id);if(p.vehicle_id&&required('vehicles',p.vehicle_id).customer_id!==customer.id)throw new UserFacingError('Moto de outro cliente.');
    for(const line of p.lines)if(line.kind==='part'){if(!line.partId||!one('SELECT id FROM parts WHERE id=?',line.partId))throw new UserFacingError('Selecione a peça do estoque.');if(required('parts',line.partId).is_demo&&!customer.is_demo)throw new UserFacingError('Uma peça DEMO não pode ser usada na operação real.');}
    const total=p.lines.reduce((sum,l)=>sum+l.quantity*l.unitPrice,0);if(total>100000000)throw new UserFacingError('Valor do orçamento excede o limite.');
    if(quoteId){const old=required('quotes',quoteId);if(!['analysis','draft'].includes(old.status))throw new UserFacingError('Somente orçamentos em análise ou rascunho podem ser editados.');if(p.version!==undefined&&p.version!==old.version)throw new UserFacingError('Este orçamento foi alterado por outra pessoa. Reabra para atualizar.');run('UPDATE quotes SET customer_id=?,vehicle_id=?,description=?,lines_json=?,total=?,status=?,is_demo=?,version=version+1 WHERE id=?',customer.id,p.vehicle_id||null,p.description,JSON.stringify(p.lines),total,p.lines.length?'draft':'analysis',customer.is_demo,quoteId);return required('quotes',quoteId);}
    const row={id:id(),code:code('ORC'),...p,lines_json:JSON.stringify(p.lines),total,status:p.lines.length?'draft':'analysis',is_demo:customer.is_demo,created_at:now()};
    run('INSERT INTO quotes(id,code,customer_id,vehicle_id,description,lines_json,total,status,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',row.id,row.code,customer.id,row.vehicle_id||null,row.description,row.lines_json,row.total,row.status,row.is_demo,row.created_at);return required('quotes',row.id);
  }
  function approveQuote(quoteId,customerId,source) { return transaction(()=>{
    const q=required('quotes',quoteId); if(q.customer_id!==customerId)throw new UserFacingError('Orçamento não pertence ao cliente.');
    const existing=one('SELECT * FROM orders WHERE quote_id=?',q.id);if(existing)return existing;
    if(q.status!=='sent')throw new UserFacingError('O orçamento deve ser enviado antes da aprovação.');
    const lines=JSON.parse(q.lines_json);if(!lines.length)throw new UserFacingError('Orçamento sem itens.');
    const needed=new Map();for(const l of lines)if(l.kind==='part')needed.set(l.partId,(needed.get(l.partId)||0)+l.quantity);
    for(const [partId,qty]of needed){const own=one("SELECT COALESCE(SUM(quantity),0) n FROM reservations WHERE part_id=? AND customer_id=? AND status='active' AND expires_at>? AND is_demo=0",partId,q.customer_id,now()).n;if(!q.is_demo&&availableStock(partId)+own<qty)throw new UserFacingError('Estoque insuficiente para aprovar este orçamento. A equipe precisa revisar as peças.');}
    for(const [partId,qty]of needed)if(!q.is_demo){let left=qty;for(const r of all("SELECT * FROM reservations WHERE part_id=? AND customer_id=? AND status='active' AND expires_at>? AND is_demo=0 ORDER BY created_at",partId,q.customer_id,now())){if(left<=0)break;const used=Math.min(left,r.quantity);if(used===r.quantity)run("UPDATE reservations SET status='fulfilled' WHERE id=?",r.id);else run('UPDATE reservations SET quantity=quantity-? WHERE id=?',used,r.id);left-=used;}run('UPDATE parts SET stock=stock-? WHERE id=?',qty,partId);run('INSERT INTO stock_moves VALUES(?,?,?,?,?)',id(),partId,-qty,'Aprovação '+q.code,now());}
    const row={id:id(),code:code('OS'),quote_id:q.id,customer_id:q.customer_id,vehicle_id:q.vehicle_id,total:q.total,is_demo:q.is_demo,created_at:now()};
    run('INSERT INTO orders(id,code,quote_id,customer_id,vehicle_id,total,is_demo,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',row.id,row.code,q.id,q.customer_id,q.vehicle_id,q.total,q.is_demo,row.created_at,row.created_at);
    run("UPDATE quotes SET status='approved',approval_source=?,approved_at=? WHERE id=?",source,now(),q.id);return required('orders',row.id);
  }); }
  function reserve(partId,customerId,quantity=1) { return transaction(()=>{const customer=required('customers',customerId);z.number().int().min(1).max(100).parse(quantity); if(availableStock(partId,!!customer.is_demo)<quantity)throw new UserFacingError('Quantidade indisponível para reserva.'); const row={id:id(),code:code('RES'),part_id:partId,customer_id:customerId,quantity,expires_at:new Date(Date.now()+86400000).toISOString(),is_demo:customer.is_demo,created_at:now()};run('INSERT INTO reservations(id,code,part_id,customer_id,quantity,expires_at,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?)',row.id,row.code,partId,customerId,quantity,row.expires_at,row.is_demo,row.created_at);return row;}); }
  function quoteText(q) { const lines=JSON.parse(q.lines_json);return `Seu orçamento ${q.code} está pronto!\n${lines.map(l=>`${l.quantity}x ${l.description}: ${money(l.quantity*l.unitPrice)}`).join('\n')}\nTotal: ${money(q.total)}\n\nPara autorizar, responda APROVAR ${q.code}. Para recusar, RECUSAR ${q.code}. Você também pode pedir um atendente.`; }
  function seedDemo() { if(one('SELECT id FROM customers WHERE is_demo=1 LIMIT 1'))return {already:true};return transaction(()=>{
    const customers=[['João Silva · demo','550000000001','Honda CG 160','ABC1D23'],['Camila Duarte · demo','550000000002','Yamaha MT-03','DEMO123'],['Pedro Lima · demo','550000000003','Honda XRE 300','DEMO300']].map(([name,p,model,plate])=>{const c=createCustomer({name,phone:p,is_demo:true});const v=createVehicle({customer_id:c.id,model,plate,year:'2024'});return {c,v};});
    if(!one('SELECT id FROM parts WHERE is_demo=1 LIMIT 1'))for(const p of [['Pastilha de freio XRE 300','DEMO-PST-XRE300','Honda XRE 300',3,14500],['Óleo 10W30 1L','DEMO-OLEO-10W30','Honda CG 160, Biz 125',12,4500],['Kit relação CG 160','DEMO-REL-CG160','Honda CG 160',4,18900]])run('INSERT INTO parts(id,name,sku,compatibility,stock,price,is_demo) VALUES(?,?,?,?,?,?,1)',id(),...p);
    const day=localClock().day;let index=0;for(const {c,v}of customers){const svc=['review','oil','estimate'][index];const start=[540,840,960][index++];run('INSERT INTO appointments(id,code,customer_id,vehicle_id,service_id,resource_id,day,start,end,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,?,1,?)',id(),code('AG'),c.id,v.id,svc,required('services',svc).resource_id,day,start,start+required('services',svc).duration,now());}
    const q=saveQuote({customer_id:customers[0].c.id,vehicle_id:customers[0].v.id,description:'Revisão preventiva e troca de óleo. Dados fictícios para apresentação.',lines:[{kind:'service',description:'Revisão preventiva',quantity:1,unitPrice:45000},{kind:'labor',description:'Regulagem de corrente',quantity:1,unitPrice:6000}]});
    run("UPDATE quotes SET status='sent' WHERE id=?",q.id);
    const q2=saveQuote({customer_id:customers[1].c.id,vehicle_id:customers[1].v.id,description:'Troca de óleo e inspeção. Demonstração.',lines:[{kind:'service',description:'Troca de óleo',quantity:1,unitPrice:8000}]});run("UPDATE quotes SET status='sent' WHERE id=?",q2.id);const order=approveQuote(q2.id,q2.customer_id,'demo');run("UPDATE orders SET status='in_progress',mechanic='Carlos · demo' WHERE id=?",order.id);
    return {created:true};
  }); }
  function prepareDemo(){seedDemo();return transaction(()=>{
    const people=all("SELECT * FROM customers WHERE is_demo=1 AND phone IN ('550000000001','550000000002','550000000003') ORDER BY phone");
    const samples=[['Filtro de óleo CG 160','DEMO-FIL-CG160','Honda CG 160 2020–2026',8,3200],['Pneu traseiro CG 160 90/90-18','DEMO-PNEU-CG160','Honda CG 160 · conferir medida',5,28900],['Óleo sintético 10W40 1L','DEMO-OLEO-MT03','Yamaha MT-03 · conferir manual',10,6900],['Pastilha dianteira MT-03','DEMO-PST-MT03','Yamaha MT-03 · conferir ano',4,17900],['Bateria 12V 5Ah','DEMO-BAT-5AH','Aplicação mediante conferência',3,21900]];
    for(const p of samples)run('INSERT OR IGNORE INTO parts(id,name,sku,compatibility,stock,price,is_demo) VALUES(?,?,?,?,?,?,1)',id(),...p);
    const day=nextOpenDay(localClock().day);
    for(const [i,c] of people.entries()){
      const v=one('SELECT * FROM vehicles WHERE customer_id=? ORDER BY created_at LIMIT 1',c.id);if(!v)continue;
      if(!one("SELECT id FROM appointments WHERE customer_id=? AND (day>? OR (day=? AND start>?)) AND status='confirmed'",c.id,localClock().day,localClock().day,localClock().minute)){const svc=['review','oil','estimate'][i],slot=slots(svc,day,{demo:true})[i];if(slot)book({customer_id:c.id,vehicle_id:v.id,service_id:svc,day,time:slot.time,notes:'Cenário fictício de apresentação MotoBot.'});}
      if(!one('SELECT id FROM orders WHERE customer_id=?',c.id)){const q=saveQuote({customer_id:c.id,vehicle_id:v.id,description:'Histórico fictício: manutenção preventiva concluída.',lines:[{kind:'service',description:'Manutenção simples · demonstração',quantity:1,unitPrice:15000}]});run("UPDATE quotes SET status='sent' WHERE id=?",q.id);const o=approveQuote(q.id,c.id,'demo');run("UPDATE orders SET status='delivered',paid=1,payment_method='Demonstração',mechanic='Carlos · demo' WHERE id=?",o.id);}
      if(!one("SELECT id FROM quotes WHERE customer_id=? AND status='sent'",c.id)){const q=saveQuote({customer_id:c.id,vehicle_id:v.id,description:'Proposta fictícia: revisão preventiva e regulagem da corrente.',lines:[{kind:'service',description:'Revisão preventiva',quantity:1,unitPrice:45000},{kind:'labor',description:'Regulagem da corrente',quantity:1,unitPrice:6000}]});run("UPDATE quotes SET status='sent' WHERE id=?",q.id);}
    }
    return {ready:true,customers:people.length,parts:one('SELECT count(*) n FROM parts WHERE is_demo=1').n};
  });}
  return {required,createCustomer,createVehicle,availableStock,slots,book,dayClosedMessage,timeProblem,nextOpenDay,saveQuote,approveQuote,reserve,quoteText,seedDemo,prepareDemo};
}
