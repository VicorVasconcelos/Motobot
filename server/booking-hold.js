import {UserFacingError,isUserFacing} from './errors.js';
import {id as newId,now as stamp} from './db.js';
import {fold,normalize,parseTime,isConfirmation,isCancelIntent,isBookingRequest,timeLabel,clockLabelOf,money} from './core.js';
import {nextOpenNote} from './reply-guard.js';
import {newRequestCode,holdMinutesOf,OPEN_REQUEST_STATUSES} from './flow-schema.js';

// Booking with a provisional HOLD for the services that need the human stock check (approved design A2 = H2 + Q-min).
//   Order: motorcycle -> date -> time -> the customer CONFIRMS the summary -> only then the hold and the request (PD-XXXXXXXX) exist.
//   The hold is virtual: columns hold_* of service_flows. core.slots/core.book discount it from the capacity (service_flows is read there), it is never an
//   appointment and never reaches Google Calendar, the reminders or the exports. It ends by the clock (hold_until), so no job is needed to free the place.
//   When the team releases the check Lara confirms by herself (core.book revalidated) and tells the customer; when the hold expires, or the check is refused,
//   the place is freed and the customer is told, with the options REMARCAR / CANCELAR PD-... / ATENDENTE.
//   Up to MAX_PENDING_REQUESTS pending requests per customer, each with its own code; one wizard (conversation state) at a time.
// service-flow.js (minified) keeps the status machine and the notifications and delegates the rules below to this module.

export const MAX_PENDING_REQUESTS=2;
// The audit codes written by the hold. They are written through this object (never as literals at the call site), so the screen's label table
// (src/auditLabels.js) can map them all with the single prefix `service_hold_`.
export const AUDIT={created:'service_hold_created',expired:'service_hold_expired',confirmed:'service_hold_confirmed',released:'service_hold_released',slotLost:'service_hold_slot_lost'};
export const HOLD_AUDIT_CODES=Object.values(AUDIT);

// The conversation steps of the booking wizard: while one of them is open, the messages belong to it and not to the waiting requests.
const WIZARD=['service','vehicle','newVehicle','newVehicleConfirm','day','time','confirm','quoteDescription'];
const SERVICE_WORDS={oil:/oleo/,wash:/lav/,tires:/pneu/,review:/revis/,maintenance:/manuten/,complex:/manuten/,estimate:/avalia|orcamento/};
const WAIT_WORDS=/^(aguardar|aguardo|vou aguardar|pode aguardar|aguardo sim)$/;
const dm=day=>day.split('-').reverse().slice(0,2).join('/');
const dmy=day=>day.split('-').reverse().join('/');

export function createBookingHold({store,core,notify,transition,get,current,reviewFor,needsCheck,booked,teamAlert,statusText,waitWindow}){
  const {one,all,run,transaction}=store;
  const OPEN=OPEN_REQUEST_STATUSES.map(status=>`'${status}'`).join(',');
  const holdMinutes=()=>holdMinutesOf(store.settings());
  const alertMinutes=()=>Math.min(1440,Math.max(5,Number(store.settings().stockCheckTimeoutMinutes)||30));
  const spanText=minutes=>minutes%60===0?`${minutes/60} ${minutes===60?'hora':'horas'}`:`${minutes} minutos`;
  const minutesSince=flow=>Math.max(1,Math.round((Date.now()-Date.parse(flow.created_at))/60000));
  // A hold counts while the request waits for the team, the hold is active and its deadline has not passed.
  const live=flow=>flow.status==='stock_pending'&&flow.hold_state==='active'&&!!flow.hold_day&&Date.parse(flow.hold_until)>Date.now();
  // Deadline passed but nobody processed it yet (the tick or the next message does).
  const lapsed=flow=>flow.status==='stock_pending'&&flow.hold_state==='active'&&Date.parse(flow.hold_until)<=Date.now();
  const gaveBack=flow=>flow.hold_state==='expired'||lapsed(flow);
  const slotText=flow=>`${dm(flow.hold_day)} às ${timeLabel(flow.hold_start)}`;
  const until=flow=>clockLabelOf(flow.hold_until);
  const bikeOf=flow=>core.required('vehicles',flow.vehicle_id).model;
  const setState=(conversationId,value)=>run('UPDATE conversations SET state_json=? WHERE id=?',JSON.stringify(value),conversationId);
  const clearState=conversation=>run("UPDATE conversations SET state_json='{}' WHERE id=?",conversation.id);
  const stateOf=conversation=>JSON.parse(core.required('conversations',conversation.id).state_json||'{}');

  // The code of a request. Rows that never got one (created by an older version or inserted by hand) receive it the first time it is needed.
  function codeOf(flow){
    if(flow.code)return flow.code;
    let code=newRequestCode();
    while(one('SELECT 1 n FROM service_flows WHERE code=?',code))code=newRequestCode();
    run('UPDATE service_flows SET code=? WHERE id=? AND code IS NULL',code,flow.id);
    return one('SELECT code FROM service_flows WHERE id=?',flow.id).code;
  }
  const withCode=flow=>({...flow,code:codeOf(flow)});
  const pendingOf=customerId=>all("SELECT * FROM service_flows WHERE customer_id=? AND status='stock_pending' ORDER BY rowid",customerId).map(withCode);
  const openOf=customerId=>all(`SELECT * FROM service_flows WHERE customer_id=? AND status IN (${OPEN}) ORDER BY rowid`,customerId).map(withCode);
  const openRequest=conversation=>one(`SELECT * FROM service_flows WHERE customer_id=? AND status IN (${OPEN}) ORDER BY rowid DESC LIMIT 1`,conversation.customer_id);

  // ------------------------------------------------------------ texts
  const lineOf=flow=>`• ${flow.code} · ${flow.service_name} — ${bikeOf(flow)} (há ${minutesSince(flow)} min)${live(flow)?` · ${slotText(flow)}, reservado até ${until(flow)}`:gaveBack(flow)&&flow.hold_day?' · horário liberado':''}`;
  const listOf=pending=>pending.map(lineOf).join('\n');
  const optionsText=pending=>`• AGUARDAR — mantenho ${pending.length>1?'os pedidos':'o pedido'} e aviso você quando a equipe liberar.\n• CANCELAR ${pending.map(flow=>flow.code).join(' ou CANCELAR ')} — encerro só ${pending.length>1?'aquele pedido':'esse pedido'} e libero o horário dele.\n• ATENDENTE — chamo a equipe para tratar ${pending.length>1?'dos pedidos':'do pedido'}.`;
  const limitText=pending=>`Você já tem ${pending.length} pedidos aguardando a conferência da equipe (o máximo ao mesmo tempo é ${MAX_PENDING_REQUESTS}):\n${listOf(pending)}\nPara não misturar os pedidos, escolha como prosseguir:\n${optionsText(pending)}\nResponda com uma dessas opções.`;
  const duplicateText=flow=>`Você já pediu ${flow.service_name} para a ${bikeOf(flow)} (${flow.code}): a equipe ainda está conferindo o estoque (há ${minutesSince(flow)} min).${live(flow)?` Seu horário ${slotText(flow)} segue reservado até ${until(flow)}.`:''} Assim que liberar, confirmo o agendamento por aqui e aviso você. Para desistir, envie CANCELAR ${flow.code}.`;
  const cancelQuestion=pending=>`Você tem ${pending.length} pedidos aguardando a conferência. Qual deseja cancelar?\n${pending.map((flow,index)=>`${index+1} · ${flow.code} — ${flow.service_name} (${bikeOf(flow)})`).join('\n')}\nResponda com o número ou com o código (por exemplo, CANCELAR ${pending[0].code}). Para manter todos, envie MENU.`;
  function createdText(flow,service,withSlot,again){
    if(!withSlot)return `A equipe vai conferir pessoalmente o estoque e a compatibilidade para ${service.name} na sua moto. Assim que o atendente liberar, continuo o agendamento e peço sua confirmação. Nenhum horário foi reservado. Pedido ${flow.code}.`;
    return `Pedido ${flow.code} ${again?'atualizado':'registrado'}! A equipe vai conferir pessoalmente o estoque e a compatibilidade para ${service.name} na sua moto, em breve. Reservei ${slotText(flow)} para você até ${until(flow)}. Se a conferência não terminar até lá, aviso você, libero o horário e ofereço remarcar, cancelar ou chamar a equipe. Quando a equipe liberar, confirmo o agendamento sozinha e aviso você. Para desistir, envie CANCELAR.`;
  }
  // Said at the summary step (before the CONFIRMAR) so the customer knows what the confirmation does.
  function holdNote(conversation,{serviceId,vehicleId,appointmentId}){
    if(!needsCheck(serviceId)||reviewFor(conversation,serviceId,vehicleId,appointmentId))return '';
    return `\n\nEste serviço precisa da conferência de estoque pela equipe. Ao confirmar, reservo esse horário para você por até ${spanText(holdMinutes())} e peço a conferência; quando a equipe liberar, confirmo o agendamento sozinha e aviso você. Se a conferência não terminar nesse prazo, aviso você e libero o horário.`;
  }
  function noticeText(flow){
    if(!flow.hold_day)return `O prazo de espera pela conferência de ${flow.service_name} (${flow.code}) passou e a equipe ainda não liberou. Peço desculpas pela demora! 🙏 O que você prefere?\n• CANCELAR ${flow.code} — encerro este pedido.\n• ATENDENTE — chamo a equipe agora.\n• AGUARDAR — mantenho o pedido e aviso você assim que liberar.\nSe preferir outro serviço, cancele este pedido e me diga o que precisa.`;
    return `O prazo de reserva do horário ${slotText(flow)} para ${flow.service_name} (${flow.code}) acabou e a equipe ainda não concluiu a conferência. Para não deixar o horário parado, liberei o horário. Peço desculpas pela demora! 🙏 O que você prefere?\n• REMARCAR — escolho outra data e horário com você (o pedido continua aguardando a equipe).\n• CANCELAR ${flow.code} — encerro este pedido.\n• ATENDENTE — chamo a equipe agora.\n• AGUARDAR — mantenho o pedido sem horário reservado e aviso você quando a equipe liberar.`;
  }
  const nudge=flow=>{
    const head=`Ainda estamos conferindo o estoque e a compatibilidade para ${flow.service_name}. A equipe já foi avisada;`;
    return live(flow)?`${head} seu horário ${slotText(flow)} segue reservado até ${until(flow)} e, assim que liberar, confirmo o agendamento por aqui.`:`${head} assim que liberar, continuo o agendamento por aqui.`;
  };
  // What the status listing appends to a request: its code and what happened to its time.
  function statusExtra(flow){
    if(!OPEN_REQUEST_STATUSES.includes(flow.status))return '';
    const code=codeOf(flow);
    return ` Pedido ${code}.${live(flow)?` Horário reservado provisoriamente: ${slotText(flow)} (até ${until(flow)}).`:flow.status==='stock_pending'&&flow.hold_day&&gaveBack(flow)?` O horário reservado foi liberado; envie REMARCAR, CANCELAR ${code} ou ATENDENTE.`:''}`;
  }

  // ------------------------------------------------------------ the limits: two pending requests, no duplicate (same service and motorcycle)
  function blocker(conversation,a){
    const pending=pendingOf(conversation.customer_id),own=a.flowId?pending.find(flow=>flow.id===a.flowId):null;
    const duplicate=pending.find(flow=>flow.id!==own?.id&&flow.service_id===a.serviceId&&flow.vehicle_id===a.vehicleId);
    if(duplicate)return {text:duplicateText(duplicate),engine:'conferência humana pendente'};
    if(!own&&pending.length>=MAX_PENDING_REQUESTS)return {text:limitText(pending),engine:'conferência humana pendente'};
    return null;
  }
  function validate(conversation,a){
    if(core.required('vehicles',a.vehicleId).customer_id!==conversation.customer_id)throw new UserFacingError('Moto não pertence ao cliente.');
    const service=core.required('services',a.serviceId);
    if(!service.active)throw new UserFacingError('Serviço indisponível.');
    return service;
  }
  // Before the wizard goes on (motorcycle chosen) or the AI proposes: a third request, or the same service for the same motorcycle, is explained at once.
  function precheck(conversation,a,appointmentId){
    const service=validate(conversation,a);
    if(!service.requires_stock_check||reviewFor(conversation,a.serviceId,a.vehicleId,appointmentId))return null;
    const blocked=blocker(conversation,a);
    if(blocked)clearState(conversation);
    return blocked;
  }

  // ------------------------------------------------------------ the request and its hold (the gate, after the customer's CONFIRMAR)
  function open(conversation,a,appointmentId){
    const service=validate(conversation,a),blocked=blocker(conversation,a);
    if(blocked){clearState(conversation);return blocked;}
    return transaction(()=>create(conversation,a,service,appointmentId));
  }
  function slotLost(conversation,a,service,appointmentId,own){
    const why=core.timeProblem(a.day,a.time,service.duration);
    setState(conversation.id,{purpose:'booking',stage:'day',serviceId:a.serviceId,vehicleId:a.vehicleId,...(appointmentId?{appointmentId}:{}),...(own?{flowId:own.id}:{})});
    return {text:`${why||'Esse horário acabou de ser reservado por outra pessoa.'} Informe outra data, por favor: DD/MM/AAAA, HOJE ou AMANHÃ.`,engine:'operação',slotLost:true};
  }
  function create(conversation,a,service,appointmentId){
    const own=a.flowId?pendingOf(conversation.customer_id).find(flow=>flow.id===a.flowId)||null:null,withSlot=!!(a.day&&a.time);
    let slot=null;
    if(withSlot){
      slot=core.slots(a.serviceId,a.day,{demo:!!core.required('customers',conversation.customer_id).is_demo,vehicleId:a.vehicleId,excludeId:appointmentId||'',holdFlowId:own?.id||''}).find(x=>x.time===a.time)||null;
      if(!slot)return slotLost(conversation,a,service,appointmentId,own);
    }
    // The deadline is the hold time of the company, but a hold never outlives the time it holds.
    const slotStart=withSlot?Date.parse(`${a.day}T${timeLabel(slot.start)}:00-03:00`):Infinity,deadline=new Date(Math.min(Date.now()+holdMinutes()*60000,slotStart)).toISOString(),hold=withSlot?[a.day,slot.start,slot.end,service.resource_id]:[null,null,null,null];
    let flow;
    if(own){
      run("UPDATE service_flows SET requested_day=?,requested_time=?,hold_day=?,hold_start=?,hold_end=?,hold_resource_id=?,hold_until=?,hold_state='active',hold_notified_at=NULL,wait_reply_at=?,revision=revision+1,updated_at=? WHERE id=?",a.day||null,a.time||null,...hold,deadline,stamp(),stamp(),own.id);
      flow=withCode(get(own.id));
    }else{
      // Only an older attempt for the very same service and motorcycle is superseded; other requests are never closed in silence.
      for(const older of all("SELECT * FROM service_flows WHERE conversation_id=? AND service_id=? AND vehicle_id=? AND status IN ('awaiting_booking','stock_unavailable')",conversation.id,a.serviceId,a.vehicleId))transition(older,'closed');
      const id=newId();
      let code=newRequestCode();
      while(one('SELECT 1 n FROM service_flows WHERE code=?',code))code=newRequestCode();
      run("INSERT INTO service_flows(id,conversation_id,customer_id,vehicle_id,service_id,requested_day,requested_time,service_name,service_price,appointment_id,created_at,updated_at,wait_reply_at,code,hold_day,hold_start,hold_end,hold_resource_id,hold_until,hold_state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active')",id,conversation.id,conversation.customer_id,a.vehicleId,a.serviceId,a.day||null,a.time||null,service.name,service.price,appointmentId||null,stamp(),stamp(),stamp(),code,...hold,deadline);
      flow=get(id);
    }
    run("UPDATE conversations SET state_json='{}',unread=unread+1,updated_at=? WHERE id=?",stamp(),conversation.id);
    if(withSlot)store.audit('customer:'+conversation.customer_id,AUDIT.created,flow.id);
    return {text:createdText(flow,service,withSlot,!!own),engine:'aguardando conferência humana'};
  }

  // ------------------------------------------------------------ the deadline: team alert, hold expiry
  // Marks the hold as given back (once) and returns the text for the customer; null when it was already processed.
  function expire(flow){
    if(!run("UPDATE service_flows SET hold_state='expired',hold_notified_at=? WHERE id=? AND hold_state='active'",stamp(),flow.id).changes)return null;
    store.audit('system',AUDIT.expired,flow.id);
    return noticeText(withCode(get(flow.id)));
  }
  // Called by the scheduler: alerts the team after the alert threshold and warns the customer of every hold that expired (once, via the notification queue).
  function sweep(){
    for(const flow of all("SELECT * FROM service_flows WHERE status='stock_pending' AND timed_out_at IS NULL AND created_at<?",new Date(Date.now()-alertMinutes()*60000).toISOString()))teamAlert(flow);
    for(const flow of all("SELECT * FROM service_flows WHERE status='stock_pending' AND hold_state='active' AND hold_until<=?",stamp())){
      const text=expire(flow);
      if(text&&Date.parse(flow.hold_until)>Date.now()-864e5)notify(flow,'hold_expired',text);
    }
  }
  // A request that leaves the waiting state (cancelled, closed by the team, refused) gives its place back.
  function afterTransition(flow,status){
    if(status!=='closed'&&status!=='stock_unavailable')return;
    run("UPDATE service_flows SET hold_state='released' WHERE id=? AND hold_state IN ('active','expired')",flow.id);
    if(flow.hold_day&&flow.hold_state==='active')store.audit('system',AUDIT.released,flow.id);
  }

  // ------------------------------------------------------------ the team releases / refuses the check
  function wizardBusy(conversation){return !!JSON.parse(conversation.state_json||'{}').stage;}
  // Sets the next step of the customer's conversation, unless the customer is in the middle of another step (that one is never wiped).
  function continueWith(conversationId,state,text){
    const conversation=core.required('conversations',conversationId);
    if(wizardBusy(conversation))return `${text}\n\nQuando terminarmos o que estamos fazendo agora, envie RETOMAR para continuar este pedido.`;
    run('UPDATE conversations SET human=0,handoff_at=NULL,handoff_reason=NULL,handoff_episode=NULL,state_json=? WHERE id=?',JSON.stringify(state),conversationId);
    return text;
  }
  function confirmHeld(flow,notes){
    try{
      const appointment=core.book({customer_id:flow.customer_id,vehicle_id:flow.vehicle_id,service_id:flow.service_id,day:flow.hold_day,time:flow.requested_time||timeLabel(flow.hold_start)},flow.appointment_id||undefined,{holdFlowId:flow.id});
      booked(core.required('conversations',flow.conversation_id),appointment);
      run("UPDATE service_flows SET hold_state='converted' WHERE id=?",flow.id);
      store.audit('system',AUDIT.confirmed,flow.id);
      return {text:`Estoque conferido pela equipe. ${notes}\nAgendamento ${appointment.code} confirmado!\n${dmy(appointment.day)} às ${timeLabel(appointment.start)}.\nPara cancelar, envie CANCELAR ${appointment.code}. Para alterar: REAGENDAR ${appointment.code}.`};
    }catch(error){
      if(!isUserFacing(error))throw error;
      return {reason:error.message.replace(/\s*Escolha outro( horário)?\.$/,'')};
    }
  }
  function slotLostText(flow,notes,reason){
    run("UPDATE service_flows SET hold_state='released' WHERE id=? AND hold_state IN ('active','expired')",flow.id);
    store.audit('system',AUDIT.slotLost,flow.id);
    let free=[];
    try{free=core.slots(flow.service_id,flow.hold_day,{demo:!!core.required('customers',flow.customer_id).is_demo,vehicleId:flow.vehicle_id,excludeId:flow.appointment_id||''});}catch{free=[];}
    const base={purpose:'booking',serviceId:flow.service_id,vehicleId:flow.vehicle_id,...(flow.appointment_id?{appointmentId:flow.appointment_id}:{})},head=`A equipe concluiu a conferência para ${flow.service_name}. ${notes}\nMas não consegui manter o horário ${slotText(flow)}: ${reason}`;
    if(free.length)return continueWith(flow.conversation_id,{...base,stage:'time',day:flow.hold_day},`${head}\nHorários livres em ${dmy(flow.hold_day)}:\n${free.map(x=>x.time).join(' · ')}\n\nQual horário prefere? Digite HH:MM ou informe outra data (DD/MM/AAAA, HOJE ou AMANHÃ).`);
    return continueWith(flow.conversation_id,{...base,stage:'day'},`${head}\nPara qual data deseja agendar? Informe DD/MM/AAAA, HOJE ou AMANHÃ.${nextOpenNote(store.settings(),flow.hold_day)}`);
  }
  // The released request whose hold was already given back (or never existed): the customer is asked, as before, for the date or to CONFIRM the old time.
  function askAgain(flow,notes){
    run("UPDATE service_flows SET hold_state='released' WHERE id=? AND hold_state IN ('active','expired')",flow.id);
    const vehicle=core.required('vehicles',flow.vehicle_id);
    let state={purpose:'booking',stage:'day',appointmentId:flow.appointment_id||undefined,serviceId:flow.service_id,vehicleId:flow.vehicle_id},text=`A equipe concluiu a conferência para ${flow.service_name}. ${notes}\nPara qual data deseja agendar? Vou consultar a disponibilidade real antes de confirmar qualquer horário.`,free=false;
    try{free=!!flow.requested_day&&!!flow.requested_time&&core.slots(flow.service_id,flow.requested_day,{demo:!!core.required('customers',flow.customer_id).is_demo,excludeId:flow.appointment_id||''}).some(x=>x.time===flow.requested_time);}catch{free=false;}
    if(free){
      state={stage:'aiConfirm',proposal:flow.appointment_id?{action:'reschedule',code:core.required('appointments',flow.appointment_id).code,day:flow.requested_day,time:flow.requested_time}:{action:'book',serviceId:flow.service_id,vehicleId:flow.vehicle_id,day:flow.requested_day,time:flow.requested_time},expiresAt:Date.now()+6e5};
      text=`Estoque conferido pela equipe. ${notes}\nConfira o pedido:\n${flow.service_name} · ${vehicle.model}\n${dmy(flow.requested_day)} às ${flow.requested_time}\nServiço: ${money(flow.service_price)}. Itens adicionais dependem de orçamento.\nDigite CONFIRMAR para agendar ou CANCELAR para encerrar.`;
    }
    return continueWith(flow.conversation_id,state,text);
  }
  // `before` is the request as it was when the team opened the review (its hold still active), `flow` the one after the status change.
  function afterReview(before,flow,review){
    if(review.result==='unavailable')return `A equipe conferiu o estoque para ${flow.service_name}: ${review.notes}\nInfelizmente não temos o produto desejado.${live(before)?` Liberei o horário ${slotText(before)}.`:''} O que você prefere?\n• REMARCAR — escolho outra data e horário com você (a equipe confere o estoque de novo).\n• CANCELAR ${codeOf(flow)} — encerro este pedido.\n• ATENDENTE — chamo a equipe para apresentar alternativas.`;
    if(live(before)){
      const confirmed=confirmHeld(flow,review.notes);
      return confirmed.text||slotLostText(flow,review.notes,confirmed.reason);
    }
    return askAgain(flow,review.notes);
  }

  // ------------------------------------------------------------ what the customer says while requests wait (called before everything else in the bot)
  function sameService(flow,text){
    const o=normalize(text),words=normalize(flow.service_name).split(/\s+/).filter(word=>word.length>3).map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).filter(Boolean);
    return (SERVICE_WORDS[flow.service_id]||new RegExp(words.join('|')||'$^')).test(o);
  }
  function closeRequest(conversation,flow){
    const showedHold=live(flow);
    transition(flow,'closed');
    const state=stateOf(conversation);
    if(state.stage==='cancelPick'||state.flowId===flow.id)clearState(conversation);
    const rest=pendingOf(flow.customer_id);
    return {text:`Pedido ${flow.code} (${flow.service_name}) cancelado.${showedHold?' O horário reservado foi liberado.':''} Nenhum agendamento foi confirmado por ele.${rest.length?` ${rest.map(other=>`${other.code} (${other.service_name})`).join(' e ')} ${rest.length>1?'seguem':'segue'} aguardando a conferência da equipe.`:''} Quando precisar, é só chamar.`,engine:'fluxo aprovado'};
  }
  function askWhich(conversation,pending){
    setState(conversation.id,{stage:'cancelPick'});
    return {text:cancelQuestion(pending),engine:'fluxo aprovado',keepState:true};
  }
  // The answer to "qual deseja cancelar?": a number of the list or a code. null when it is anything else (the question is then left behind).
  function cancelPick(conversation,text){
    const pending=pendingOf(conversation.customer_id),o=fold(text),byCode=/^(?:cancelar )?pd ([a-z0-9]{8})$/.exec(o),byNumber=/^(?:opcao |numero )?(\d{1,2})$/.exec(o);
    const target=byCode?pending.find(flow=>flow.code==='PD-'+byCode[1].toUpperCase()):byNumber?pending[Number(byNumber[1])-1]:null;
    if(target)return closeRequest(conversation,target);
    if(pending.length>=2&&(o==='cancelar'||isCancelIntent(text)))return {text:cancelQuestion(pending),engine:'fluxo aprovado',keepState:true};
    return null;
  }
  function cancelBare(conversation,m,pending,latest,wizard){
    if(wizard){
      // The step in progress ends; a released request that the step continues ends with it; the other pending requests stay.
      const state=m.state||{},continuing=all("SELECT * FROM service_flows WHERE customer_id=? AND status='awaiting_booking' ORDER BY rowid DESC",conversation.customer_id).find(flow=>flow.service_id===state.serviceId&&flow.vehicle_id===state.vehicleId);
      if(continuing){
        transition(continuing,'closed');
        run("UPDATE conversations SET state_json='{}',human=0,handoff_at=NULL,handoff_reason=NULL,handoff_episode=NULL WHERE id=?",conversation.id);
        return {text:'Atendimento encerrado a seu pedido. Nenhum novo agendamento foi confirmado. Quando precisar, é só chamar.',engine:'fluxo aprovado'};
      }
      if(!pending.length)return null;
      clearState(conversation);
      return {text:`Encerrei o agendamento que estávamos montando; nenhum novo pedido foi criado.\n${listOf(pending)}\n${pending.length>1?'Esses pedidos continuam aguardando':'Esse pedido continua aguardando'} a conferência da equipe. Para desistir ${pending.length>1?'de um deles':'dele'}, envie CANCELAR ${pending[0].code}.`,engine:'fluxo aprovado'};
    }
    if(pending.length>=2)return askWhich(conversation,pending);
    const target=pending[0]||withCode(latest),showedHold=live(target);
    transition(target,'closed');
    run("UPDATE conversations SET state_json='{}',human=0,handoff_at=NULL,handoff_reason=NULL,handoff_episode=NULL WHERE id=?",conversation.id);
    return {text:`Atendimento encerrado a seu pedido (${target.code}).${showedHold?' O horário reservado foi liberado.':''} Nenhum novo agendamento foi confirmado. Quando precisar, é só chamar.`,engine:'fluxo aprovado'};
  }
  function remarcar(conversation,pending,code){
    const unavailable=all("SELECT * FROM service_flows WHERE customer_id=? AND status='stock_unavailable' ORDER BY rowid",conversation.customer_id).map(withCode);
    const eligible=[...pending.filter(gaveBack),...unavailable],chosen=code?eligible.find(flow=>flow.code===code):eligible.length===1?eligible[0]:null;
    if(!chosen){
      if(eligible.length>1||code)return {text:eligible.length?`Qual pedido deseja remarcar? ${eligible.map(flow=>`REMARCAR ${flow.code} (${flow.service_name})`).join(' ou ')}.`:`Não encontrei um pedido para remarcar${code?` com o código ${code}`:''}. Os horários reservados só podem ser trocados depois de cancelar o pedido.`,engine:'fluxo aprovado'};
      return null;
    }
    const ask='Para qual data deseja agendar? Informe DD/MM/AAAA, HOJE ou AMANHÃ; vou consultar a agenda real da oficina.';
    if(chosen.status==='stock_unavailable'){
      transition(chosen,'closed');
      setState(conversation.id,{purpose:'booking',stage:'day',serviceId:chosen.service_id,vehicleId:chosen.vehicle_id,...(chosen.appointment_id?{appointmentId:chosen.appointment_id}:{})});
      return {text:`Combinado! Encerrei o pedido ${chosen.code} e vamos escolher outra data para ${chosen.service_name}. Quando você confirmar o novo horário, a equipe confere o estoque de novo. ${ask}`,engine:'fluxo aprovado'};
    }
    if(lapsed(chosen))expire(chosen);
    setState(conversation.id,{purpose:'booking',stage:'day',serviceId:chosen.service_id,vehicleId:chosen.vehicle_id,flowId:chosen.id,...(chosen.appointment_id?{appointmentId:chosen.appointment_id}:{})});
    return {text:`Vamos remarcar ${chosen.service_name} (${chosen.code}). O pedido continua aguardando a conferência da equipe. ${ask}`,engine:'fluxo aprovado'};
  }
  function waitText(pending){
    if(pending.length>1)return `Combinado! Sigo aguardando a equipe liberar ${pending.map(flow=>`${flow.code} (${flow.service_name})`).join(' e ')}. Assim que liberar cada um, aviso você${pending.some(live)?' e confirmo os horários reservados sozinha':''}. Para desistir de um deles, envie CANCELAR ${pending[0].code}.`;
    const flow=pending[0],svc=flow.service_name;
    if(live(flow))return `Combinado! Sigo aguardando a equipe liberar ${svc} (${flow.code}). Seu horário ${slotText(flow)} segue reservado até ${until(flow)}; assim que liberar, confirmo o agendamento sozinha e aviso você. Se mudar de ideia, é só enviar CANCELAR.`;
    if(flow.hold_day)return `Combinado! Sigo aguardando a equipe liberar ${svc} (${flow.code}). O horário que reservei já foi liberado; quando a equipe liberar, peço uma nova data. Se mudar de ideia, é só enviar CANCELAR.`;
    return `Combinado! Sigo aguardando a equipe liberar ${svc}. Assim que liberar, continuo o agendamento por aqui e aviso você. Se mudar de ideia, é só enviar CANCELAR.`;
  }
  function answerFor(flow,kind,time,viaRequest){
    const svc=flow.service_name,mins=minutesSince(flow),tail=' Para desistir, envie CANCELAR.',other=viaRequest?' Se quiser pedir o mesmo serviço para outra moto, envie AGENDAR e escolha a moto.':'';
    if(live(flow)){
      const slot=`${slotText(flow)} para ${svc} (${flow.code})`;
      if(kind==='time')return `Seu horário ${slot} já está reservado até ${until(flow)}; a equipe ainda está conferindo o estoque (há ${mins} min). Não consigo trocar por ${time} agora: para escolher outro horário, cancele o pedido e peça de novo. Assim que a equipe liberar, confirmo o agendamento sozinha e aviso você.`;
      if(kind==='confirm')return `Não há nada para confirmar agora: ${svc} (${flow.code}) já está com o horário ${slotText(flow)} reservado e aguarda a liberação da equipe (há ${mins} min). Assim que liberar, confirmo o agendamento sozinha e aviso você.${tail}`;
      if(kind==='day')return `Seu pedido ${flow.code} (${svc}) já está com o horário ${slotText(flow)} reservado até ${until(flow)}. Para escolher outra data, cancele o pedido e peça de novo.${tail}`;
      return `Ainda conferindo ${svc} (${flow.code}): a equipe ainda não liberou (há ${mins} min). Seu horário ${slotText(flow)} está reservado até ${until(flow)}; assim que liberar, confirmo o agendamento sozinha e aviso você.${other}${tail}`;
    }
    if(flow.hold_day)return `O horário que eu tinha reservado para ${svc} (${flow.code}) já foi liberado e a equipe ainda não concluiu a conferência (há ${mins} min). Para escolher um novo horário, envie REMARCAR; para desistir, CANCELAR ${flow.code}; ou chame a equipe com ATENDENTE.`;
    if(Date.now()-Date.parse(flow.wait_reply_at||flow.created_at)>=waitWindow){
      run('UPDATE service_flows SET wait_reply_at=? WHERE id=?',stamp(),flow.id);
      return `Sua solicitação de ${svc} está aguardando a conferência de estoque pelo atendente humano há ${mins} min. Assim que a equipe liberar, continuo o agendamento por aqui e aviso você.${tail}`;
    }
    if(kind==='time')return `Ainda não consigo reservar às ${time}: a equipe precisa liberar ${svc} antes (há ${mins} min). Assim que liberar, mostro os horários e peço sua confirmação.${tail}`;
    if(kind==='confirm')return `Ainda não há nada para confirmar: ${svc} aguarda a liberação da equipe (há ${mins} min). Assim que liberar, peço sua confirmação.${tail}`;
    if(kind==='day')return `Ainda não consigo reservar essa data: ${svc} aguarda a liberação da equipe (há ${mins} min). Assim que liberar, consulto a agenda com você.${tail}`;
    return `Ainda sem novidades: a equipe não liberou ${svc} (há ${mins} min). Aviso você assim que liberar.${tail}${other}`;
  }
  function answerForMany(pending,kind){
    return `Você tem ${pending.length} pedidos aguardando a conferência da equipe:\n${listOf(pending)}\n${kind==='status'?'Ainda sem novidades.':'Os horários já estão reservados para os pedidos acima.'} Assim que a equipe liberar, aviso você e confirmo os horários reservados sozinha. Para desistir de um deles, envie CANCELAR ${pending[0].code}.`;
  }
  function before(conversation,text,m={}){
    const pending=pendingOf(conversation.customer_id),latest=current(conversation);
    if(!latest&&!pending.length)return null;
    if(latest?.appointment_id&&core.required('appointments',latest.appointment_id).status==='cancelled'){transition(latest,'closed');return null;}
    const o=normalize(text),fo=fold(text),wizard=WIZARD.includes(m.stage);
    if((/^(status|7)$/.test(o)&&!(o==='7'&&m.stage))||/como (esta|ta).*moto|previsao|quanto tempo|que horas.*(pront|termin)|(moto|servico).*(pront|termin|andamento)/.test(o))return {text:statusText(conversation),engine:'fluxo aprovado'};
    const named=/^cancelar pd ([a-z0-9]{8})$/.exec(fo);
    if(named){
      const code='PD-'+named[1].toUpperCase(),flow=openOf(conversation.customer_id).find(item=>item.code===code);
      return flow?closeRequest(conversation,flow):{text:`Não encontrei o pedido ${code} no seu cadastro.${pending.length?` Seus pedidos em espera:\n${listOf(pending)}`:''}`,engine:'fluxo aprovado'};
    }
    const cancelWord=wizard?o==='cancelar'||isCancelIntent(text):/^(cancelar|nao|nao quero|desistir|encerrar)$/.test(o)||isCancelIntent(text);
    if(cancelWord&&(pending.length||(latest&&OPEN_REQUEST_STATUSES.includes(latest.status))))return cancelBare(conversation,m,pending,latest,wizard);
    const again=!wizard?/^(?:quero )?remarcar(?: (?:o )?(?:pedido )?pd ([a-z0-9]{8}))?$/.exec(fo):null;
    if(again)return remarcar(conversation,pending,again[1]?'PD-'+again[1].toUpperCase():null);
    if(!pending.length)return null;
    if(WAIT_WORDS.test(fo)){
      const fresh=pending.map(flow=>{if(!lapsed(flow))return flow;expire(flow);return withCode(get(flow.id));});
      for(const flow of fresh)run('UPDATE service_flows SET wait_reply_at=? WHERE id=?',stamp(),flow.id);
      return {text:waitText(fresh),engine:'conferência humana pendente'};
    }
    for(const flow of pending)if(!flow.timed_out_at&&Date.now()-Date.parse(flow.created_at)>=alertMinutes()*60000)teamAlert(flow);
    if(wizard)return null;
    const notices=pending.filter(lapsed).map(expire).filter(Boolean);
    if(notices.length)return {text:notices.join('\n\n'),engine:'conferência humana · reserva vencida'};
    const time=parseTime(text),same=pending.some(flow=>sameService(flow,text)),viaRequest=isBookingRequest(text)&&same;
    // A request for another service is not an answer to the wait: the rest of the bot reads it (the limits are applied when the service and motorcycle are known).
    if(isBookingRequest(text)&&!same)return null;
    const kind=time?'time':isConfirmation(text)||/^(sim|ok|pode|pode ser|certo|isso|beleza|blz|fechado|combinado|quero)$/.test(fo)?'confirm':/^(hoje|amanha)$/.test(fo)||/^(\d{1,2}\/\d{1,2}(\/\d{2,4})?|\d{4}-\d{2}-\d{2})[^\w\/]*$/.test(o)||/\b(segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/.test(fo)?'day':/\b(liberou|libera|liberar|liberado|novidade|novidades|resposta|retorno|demora|demorando|ainda|cade|alguem|alguma)\b/.test(fo)||viaRequest?'status':null;
    if(!kind)return null;
    return {text:pending.length>1?answerForMany(pending,kind):answerFor(pending[0],kind,time,viaRequest),engine:'conferência humana pendente'};
  }

  return {open,precheck,holdNote,before,cancelPick,cancelQuestion:conversation=>{const pending=pendingOf(conversation.customer_id);return pending.length>1?cancelQuestion(pending):'Você não tem pedidos em espera para escolher. Envie MENU para ver as opções.';},afterReview,afterTransition,sweep,nudge,statusExtra,live,openRequest};
}
