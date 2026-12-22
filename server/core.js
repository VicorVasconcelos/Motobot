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
export const fold=text=>normalize(String(text??'').replace(/\p{Cf}/gu,'')).replace(/[^a-z0-9 ]+/g,' ').replace(/\s+/g,' ').trim();
// "Cancel what I am doing right now", in everyday words, as the WHOLE message ("cancela, deixa pra lá", "desisto", "não quero mais").
// A sentence about a marked appointment ("cancelar meu agendamento de amanhã") is NOT this: it has other words and goes to the appointment flow.
const CANCEL_PHRASE='(?:cancel(?:ar|a|e|o)(?: tudo| isso| esse pedido| o pedido| a solicitacao| minha solicitacao| o atendimento)?|deixa(?: pra| para)? la|deixa quieto|deixa isso|desist(?:o|i|ir|imos)|(?:quero|vou|resolvi|prefiro) desistir|esquec(?:e|a|er)(?: isso| tudo| o pedido)?|pode esquecer|(?:nao|n) (?:quero|preciso|vou querer) mais(?: nao)?|nao precisa mais|nao vou querer|encerrar|encerra)';
const CANCEL_FILLER='(?:ok|entao|bom|pode|por favor|pf|pfv|obrigado|obrigada|valeu|ah|olha|e|ta|tudo bem|mas|na verdade)';
const CANCEL_INTENT=new RegExp(`^(?:${CANCEL_FILLER} )*${CANCEL_PHRASE}(?: (?:${CANCEL_FILLER}|${CANCEL_PHRASE}))*$`);
// "Não, quero mais" (comma right after the "não") answers "no, I want more": the fold erases the comma, so the original text is checked here.
const NO_COMMA_WANT_MORE=/(?:^|\s)(?:nao|n)\s*[,;:.!?…-]+\s*(?:quero|preciso|vou querer)\s+mais\b/;
export const isCancelIntent=text=>{const n=fold(text);return n.length>0&&n.length<=70&&!NO_COMMA_WANT_MORE.test(normalize(String(text??'').replace(/\p{Cf}/gu,'')))&&CANCEL_INTENT.test(n);};
// The cancel verb alone ("cancela", "cancelar"): it may mean the step in progress or a marked appointment. "deixa pra lá" / "desisto" cannot mean an appointment.
export const isBareCancelVerb=text=>isCancelIntent(text)&&/\bcancel/.test(fold(text))&&!/\b(?:deixa|desist|esquec|nao quero|nao preciso|nao vou|encerr)/.test(fold(text));
// A request to book something, in everyday words. Price/time questions, cancellations and appointment codes are not booking requests.
export const isBookingRequest=text=>{
  const n=fold(text);
  if(!n||/\b(?:quanto|preco|valor|custa|custo|tempo|demora|duracao|funciona|abre|fecha|aberto|aberta)\b/.test(n)||/\b(?:cancel\w*|desmarc\w*|reagend\w*|remarc\w*)\b/.test(n)||/\bag [a-z0-9]{8}\b/.test(n))return false;
  return /\b(?:agendar|agendamento|marcar|marcacao)\b/.test(n)||(/\b(?:quero|preciso|gostaria|queria|vou querer)\b/.test(n)&&/\b(?:lavagem|lavar|troca de oleo|trocar o oleo|trocar oleo|revisao|pneus?|manutencao)\b/.test(n));
};
// A short numeric answer ("2", "2.", "opção 2", "número 2", "2️⃣"): the number, or null when the message is anything else.
export function pickNumber(text){const m=/^(?:opcao|numero|num|n|a|o)?\s*(\d{1,2})$/.exec(fold(text));return m?Number(m[1]):null;}
// The numbered options of a message ("1 · Yamaha MT-03", "2) Honda CG 160"): consecutive from 1, at least two. [] when there is no list.
export function parseNumberedOptions(text){
  let options=[];
  for(const line of String(text??'').split(/\r?\n/)){
    const m=/^\s*(\d{1,2})\s*(?:\uFE0F?\u20E3|[.)\]:·•–-])\s*(\S.*?)\s*$/.exec(line);
    if(!m)continue;
    const number=Number(m[1]);
    if(number===1)options=[{number,label:m[2]}];
    else if(number===options.length+1&&options.length)options.push({number,label:m[2]});
  }
  return options.length>=2?options:[];
}
// Brand, model and year in everyday words ("Honda CG 160 2022", "Honda, CG 160, 2022", "minha moto é uma Honda CG 160 2022", "2021 Honda Biz 125").
// The year is a four-digit number from 1950 to next year; an implausible 19xx/20xx number is dropped; the rest is brand + model. null when there is no model.
export function parseVehicleText(text){
  let t=String(text??'').replace(/\p{Cf}/gu,' ').replace(/\s+/g,' ').trim();
  t=t.replace(/^(?:(?:oi|ola|olá|bom dia|boa tarde|boa noite)[,!.\s]+)?(?:(?:a\s+)?minha(?:\s+moto)?\s+(?:e|é|seria)\s+|(?:eu\s+)?(?:tenho|possuo|uso)\s+|(?:e|é)\s+)?(?:uma?\s+|a\s+|o\s+)?/i,'');
  const limit=new Date().getFullYear()+1,tokens=t.split(/[\s,;·]+/).map(x=>x.replace(/^[.,;:!?()]+|[.,;:!?()]+$/g,'')).filter(Boolean);
  let yearAt=-1;
  tokens.forEach((token,index)=>{if(/^(?:18|19|20)\d{2}$/.test(token)&&Number(token)>=1950&&Number(token)<=limit)yearAt=index;});
  const kept=[];
  tokens.forEach((token,index)=>{
    if(index===yearAt)return;
    if(/^(?:18|19|20)\d{2}$/.test(token)&&(Number(token)<1950||Number(token)>limit))return;
    if(/^ano:?$/i.test(token)&&index+1===yearAt)return;
    kept.push(token);
  });
  while(kept.length&&/^(?:moto|motocicleta)$/i.test(kept.at(-1)))kept.pop();
  const model=kept.join(' ').trim();
  if(model.length<2||model.length>100||(model.match(/\p{L}/gu)||[]).length<2||/^\d+$/.test(model)||/^(?:sim|nao|ok|confirmar|confirmo|cancelar|menu|pular|atendente|voltar|retomar|obrigado|obrigada|oi|ola)$/.test(fold(model)))return null;
  return {model,year:yearAt>=0?tokens[yearAt]:''};
}
export function phone(value) { const p=digits(value); if (!/^\d{10,15}$/.test(p)) throw new UserFacingError('Informe um telefone válido com DDI e DDD.'); return p; }
export function localClock(date=new Date()) { const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(x=>[x.type,x.value])); return {day:`${parts.year}-${parts.month}-${parts.day}`,minute:Number(parts.hour)*60+Number(parts.minute)}; }
export const timeLabel = minute => `${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;
// The clock time of an instant in Brazil's time zone ("15:57"); another day than `at` is named ("00:30 de 13/12").
export function clockLabelOf(instant,at=new Date()) {
  const date=new Date(instant),clock=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(date),day=localClock(date).day;
  return day===localClock(at).day?clock:`${clock} de ${day.split('-').reverse().slice(0,2).join('/')}`;
}
export function dateDay(value) { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new UserFacingError('Informe uma data válida.'); const d=new Date(value+'T12:00:00Z'); if (Number.isNaN(d.valueOf()) || d.toISOString().slice(0,10)!==value) throw new UserFacingError('Informe uma data válida.'); return value; }
export function minuteOf(value) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new UserFacingError('Horário inválido.'); const [h,m]=value.split(':').map(Number); return h*60+m; }
export const code = prefix => `${prefix}-${id().slice(0,8).toUpperCase()}`;
const text=z.string().trim().min(1).max(200);
export const customerSchema=z.object({name:text,phone:z.string().transform(phone),notes:z.string().max(3000).default(''),is_demo:z.boolean().default(false)});
export const vehicleSchema=z.object({customer_id:z.string(),model:text,plate:z.string().trim().max(12).default(''),year:z.string().max(4).default(''),notes:z.string().max(3000).default('')});
export const MAX_VEHICLES_PER_CUSTOMER=3;
export const normalizePlate=value=>String(value||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
export const serviceSchema=z.object({name:text,duration:z.number().int().min(15).max(480),price:z.number().int().min(0).max(100000000),resource_id:text,active:z.boolean().default(true),requires_stock_check:z.boolean().optional()});
export const partSchema=z.object({name:text,sku:text,compatibility:z.string().max(500).default(''),stock:z.number().int().min(0).max(1000000),price:z.number().int().min(0).max(100000000),minimum:z.number().int().min(0).max(10000).default(2),is_demo:z.boolean().default(false)});
export const lineSchema=z.object({kind:z.enum(['service','part','labor']),partId:z.string().optional(),description:text,quantity:z.number().int().min(1).max(1000),unitPrice:z.number().int().min(0).max(10000000)});
export const quoteSchema=z.object({customer_id:text,vehicle_id:z.string().nullable().optional(),description:z.string().trim().min(5).max(6000),lines:z.array(lineSchema).max(50).default([]),version:z.number().int().optional(),is_demo:z.boolean().default(false)});
export const orderStatuses=['waiting','in_progress','waiting_parts','testing','ready','delivered'];
export const statusLabels={waiting:'Aguardando execução',in_progress:'Em execução',waiting_parts:'Aguardando peças',testing:'Teste final',ready:'Pronta para retirada',delivered:'Entregue'};

export function createCore(store) {
  const {one,all,run,transaction}=store;
  function required(table,key) { const allowed=['customers','vehicles','services','quotes','orders','parts','resources','conversations','appointments']; if(!allowed.includes(table))throw Error('Registro inválido.'); const row=one(`SELECT * FROM ${table} WHERE id=?`,key); if(!row)throw Error('Registro não encontrado.'); return row; }
  function createCustomer(input) { const p=customerSchema.parse(input); const row={id:id(),...p,is_demo:Number(p.is_demo),created_at:now()}; run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,?,?)',row.id,row.name,row.phone,row.notes,row.is_demo,row.created_at); return row; }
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
  // Provisional holds: a stock-check request that reserved a time (service_flows.hold_*) takes capacity like a confirmed booking until the team decides,
  // the customer cancels or its deadline (hold_until) passes. It is read straight from service_flows and is never an appointment, so it cannot reach
  // the exports, the reminders or Google Calendar. Expiry is by the clock: no job is needed to free the capacity.
  const ACTIVE_HOLD="f.status='stock_pending' AND f.hold_state='active' AND f.hold_day IS NOT NULL AND f.hold_until>?";
  const holdRange=row=>({id:row.id,code:row.code,vehicle_id:row.vehicle_id,start:row.hold_start,end:row.hold_end,until:row.hold_until});
  function resourceHolds({day,resourceId,demo=false,excludeFlowId=''}) { return all(`SELECT f.id,f.code,f.vehicle_id,f.hold_start,f.hold_end,f.hold_until FROM service_flows f JOIN customers c ON c.id=f.customer_id WHERE ${ACTIVE_HOLD} AND f.hold_day=? AND f.hold_resource_id=? AND c.is_demo=? AND f.id<>?`,now(),day,resourceId,Number(demo),excludeFlowId).map(holdRange); }
  function vehicleHolds({vehicleId,day,excludeFlowId=''}) { return all(`SELECT f.id,f.code,f.vehicle_id,f.hold_start,f.hold_end,f.hold_until FROM service_flows f WHERE ${ACTIVE_HOLD} AND f.hold_day=? AND f.vehicle_id=? AND f.id<>?`,now(),day,vehicleId,excludeFlowId).map(holdRange); }
  // The hold that makes a time unavailable (null when the time is closed or busy for any other reason, or when no hold overlaps it).
  function holdBlock(serviceId,day,time,{excludeId='',demo=false,vehicleId='',holdFlowId=''}={}) {
    const svc=required('services',serviceId),start=minuteOf(time),end=start+svc.duration,overlap=rows=>rows.find(x=>x.start<end&&x.end>start);
    if(!slots(serviceId,day,{excludeId,demo,vehicleId,holdFlowId,ignoreHolds:true}).some(x=>x.time===time))return null;
    return overlap(resourceHolds({day,resourceId:svc.resource_id,demo,excludeFlowId:holdFlowId}))||(vehicleId?overlap(vehicleHolds({vehicleId,day,excludeFlowId:holdFlowId})):null);
  }
  // What the panel shows on the agenda as PROVISIONAL (same fields as an appointment row, plus code/until/status). Only active holds of today onward.
  // `resource_id` is the id of the type of booking the hold reserved (the interface filters by it, never by the name).
  function holds() {
    return all(`SELECT f.id,f.code,f.hold_day,f.hold_start,f.hold_end,f.hold_until,f.hold_resource_id,f.service_id,f.service_name,f.vehicle_id,f.customer_id,c.name customer_name,c.is_demo,v.model vehicle,r.name resource FROM service_flows f JOIN customers c ON c.id=f.customer_id JOIN vehicles v ON v.id=f.vehicle_id JOIN resources r ON r.id=f.hold_resource_id WHERE ${ACTIVE_HOLD} AND f.hold_day>=? ORDER BY f.hold_day,f.hold_start,f.rowid`,now(),localClock().day).map(row=>({id:row.id,code:row.code,day:row.hold_day,start:row.hold_start,end:row.hold_end,time:timeLabel(row.hold_start),service:row.service_name,service_id:row.service_id,resource:row.resource,resource_id:row.hold_resource_id,customer_name:row.customer_name,customer:row.customer_name,customer_id:row.customer_id,vehicle:row.vehicle,vehicle_id:row.vehicle_id,until:row.hold_until,status:'provisional',is_demo:row.is_demo}));
  }
  function slots(serviceId,day,{excludeId='',allowPast=false,demo=false,vehicleId='',holdFlowId='',ignoreHolds=false}={}) {
    dateDay(day); const svc=required('services',serviceId); if(!svc.active)throw new UserFacingError('Serviço inativo.'); const resource=required('resources',svc.resource_id);
    // The hours of that very day (each weekday has its own hours and a closed date has none): nothing outside them is ever offered or booked.
    const hours=hoursForDate(scheduleOf(store.settings()),day); if(!hours.open)return [];
    const lunch=Number.isInteger(hours.lunchStart)&&Number.isInteger(hours.lunchEnd)&&hours.lunchEnd>hours.lunchStart;
    const clock=localClock(); if(!allowPast&&day<clock.day)return [];
      const booked=all("SELECT start,end FROM appointments WHERE resource_id=? AND day=? AND status='confirmed' AND id<>? AND is_demo=?",svc.resource_id,day,excludeId,Number(demo));
    // A provisional hold takes its place in the capacity exactly like a confirmed booking (its own request, `holdFlowId`, is not counted against itself).
    if(!ignoreHolds)booked.push(...resourceHolds({day,resourceId:svc.resource_id,demo,excludeFlowId:holdFlowId}));
    // A motorcycle cannot be in two services at once, so its own bookings block overlapping times.
    const mine=vehicleId?[...all("SELECT start,end FROM appointments WHERE vehicle_id=? AND day=? AND status='confirmed' AND id<>?",vehicleId,day,excludeId),...(ignoreHolds?[]:vehicleHolds({vehicleId,day,excludeFlowId:holdFlowId}))]:[];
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
  function book(input,existingId,{holdFlowId=''}={}) { return transaction(()=>{
    const p=z.object({customer_id:text,vehicle_id:text,service_id:text,day:z.string(),time:z.string(),notes:z.string().max(3000).default('')}).parse(input);
    const customer=required('customers',p.customer_id),vehicle=required('vehicles',p.vehicle_id),svc=required('services',p.service_id);
    if(vehicle.customer_id!==customer.id)throw new UserFacingError('A moto não pertence a este cliente.');
    if(existingId){const old=required('appointments',existingId);if(old.customer_id!==customer.id||old.status!=='confirmed')throw new UserFacingError('Agendamento não pode ser alterado.');}
    const slot=slots(svc.id,p.day,{excludeId:existingId||'',demo:!!customer.is_demo,holdFlowId}).find(s=>s.time===p.time); if(!slot){const why=timeProblem(p.day,p.time,svc.duration);if(why)throw new UserFacingError(`${why} Escolha outro.`);const held=holdBlock(svc.id,p.day,p.time,{excludeId:existingId||'',demo:!!customer.is_demo,holdFlowId});if(held)throw new UserFacingError(`Horário reservado provisoriamente para o pedido ${held.code||'em conferência'} até ${clockLabelOf(held.until)}. Escolha outro horário.`);throw new UserFacingError('Este horário não está mais disponível. Escolha outro.');}
    if(one("SELECT id FROM appointments WHERE vehicle_id=? AND day=? AND status='confirmed' AND id<>? AND start<? AND end>?",p.vehicle_id,p.day,existingId||'',slot.end,slot.start))throw new UserFacingError('Esta moto já tem outro serviço agendado nesse horário. Escolha outro horário.');
    const ownHold=vehicleHolds({vehicleId:p.vehicle_id,day:p.day,excludeFlowId:holdFlowId}).find(x=>x.start<slot.end&&x.end>slot.start);if(ownHold)throw new UserFacingError(`Esta moto já tem o pedido ${ownHold.code||'em conferência'} com horário reservado provisoriamente até ${clockLabelOf(ownHold.until)}. Escolha outro horário.`);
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
    const q=saveQuote({customer_id:customers[0].c.id,vehicle_id:customers[0].v.id,description:'Revisão preventiva e troca de óleo. Dados fictícios de demonstração.',lines:[{kind:'service',description:'Revisão preventiva',quantity:1,unitPrice:45000},{kind:'labor',description:'Regulagem de corrente',quantity:1,unitPrice:6000}]});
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
      if(!one("SELECT id FROM appointments WHERE customer_id=? AND (day>? OR (day=? AND start>?)) AND status='confirmed'",c.id,localClock().day,localClock().day,localClock().minute)){const svc=['review','oil','estimate'][i],slot=slots(svc,day,{demo:true})[i];if(slot)book({customer_id:c.id,vehicle_id:v.id,service_id:svc,day,time:slot.time,notes:'Cenário fictício do simulador MotoBot.'});}
      if(!one('SELECT id FROM orders WHERE customer_id=?',c.id)){const q=saveQuote({customer_id:c.id,vehicle_id:v.id,description:'Histórico fictício: manutenção preventiva concluída.',lines:[{kind:'service',description:'Manutenção simples · demonstração',quantity:1,unitPrice:15000}]});run("UPDATE quotes SET status='sent' WHERE id=?",q.id);const o=approveQuote(q.id,c.id,'demo');run("UPDATE orders SET status='delivered',paid=1,payment_method='Demonstração',mechanic='Carlos · demo' WHERE id=?",o.id);}
      if(!one("SELECT id FROM quotes WHERE customer_id=? AND status='sent'",c.id)){const q=saveQuote({customer_id:c.id,vehicle_id:v.id,description:'Proposta fictícia: revisão preventiva e regulagem da corrente.',lines:[{kind:'service',description:'Revisão preventiva',quantity:1,unitPrice:45000},{kind:'labor',description:'Regulagem da corrente',quantity:1,unitPrice:6000}]});run("UPDATE quotes SET status='sent' WHERE id=?",q.id);}
    }
    return {ready:true,customers:people.length,parts:one('SELECT count(*) n FROM parts WHERE is_demo=1').n};
  });}
  return {required,createCustomer,createVehicle,availableStock,slots,book,holds,holdBlock,dayClosedMessage,timeProblem,nextOpenDay,saveQuote,approveQuote,reserve,quoteText,seedDemo,prepareDemo};
}
