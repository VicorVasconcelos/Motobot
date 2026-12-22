import {id,now} from './db.js';
import {markHandoff} from './handoff.js';
import {normalize,localClock,timeLabel,money,statusLabels,parseTime,isConfirmation,minuteOf,MAX_VEHICLES_PER_CUSTOMER,isCancelIntent,isBareCancelVerb,pickNumber,parseVehicleText} from './core.js';
import {createAssistant,vehicleLabel,askVehicleLines} from './assistant.js';
import {createRegistration} from './registration.js';
import {createServiceFlow} from './service-flow.js';
import {resolveProfile} from './segments.js';
import {isUserFacing,reportInternalError} from './errors.js';
import {workshopPhone} from './contact.js';
import {AI_NOTICE_SHORT,identityReply,isIdentityQuestion} from './ai-notice.js';
import {createHoursReply} from './hours-reply.js';import {guardInbound,nextOpenNote} from './reply-guard.js';
import {createRetailConversation} from './retail.js';
import {createConfeitariaConversation} from './confeitaria.js';
export function createBot(store,core,ai,growth,hasFeature=()=>true,privacy,memory){
  const {one,all,run}=store;const hours=createHoursReply(store);
  const serviceFlow=createServiceFlow(store,core);
  const registration=createRegistration(store,core,ai,growth);
  const assistant=createAssistant(store,core,ai,registration,hasFeature,serviceFlow,memory,privacy,{marketingPrompt:c=>registration.marketingPrompt(c),handoffNote:()=>hours.handoff()});
  const retail=createRetailConversation(store,core,ai);
  const confeitaria=createConfeitariaConversation(store,core,ai);
  const menuBody='1 · 🔧 Manutenção ou revisão\n2 · 📝 Orçamento de serviços\n3 · 🏍️ Informações sobre sua moto\n4 · 📅 Agendamento de atendimento\n5 · 🧼 Lavagem\n6 · 💬 Outras dúvidas';
  const command=text=>normalize(String(text).replace(/\p{Cf}/gu,'')).replace(/[!?,.]+/g,' ').replace(/\s+/g,' ').trim();
  const isGreeting=text=>/^(?:(?:oi|ola|bom dia|boa tarde|boa noite|opa|e ai|hello)(?:\s+(?:oi|ola|bom dia|boa tarde|boa noite|opa|e ai))*)(?:\s+lara)?(?:\s+tudo bem(?: com voce)?)?$/.test(command(text));
  const isMenu=text=>/^(menu|menu principal|menu inicial|inicio|reiniciar|voltar|voltar ao menu|voltar ao menu principal|voltar para o menu|voltar para o menu principal|voltar pro menu)$/.test(command(text));
  const washBookingRequest=text=>/\b(?:quero|preciso|gostaria|agendar|marcar)\b.*\b(?:lavar|lavagem)\b/.test(command(text))&&!/\b(?:quanto|tempo|demora|preco|valor|custa|saber|informacao)\b/.test(command(text));
  const mainMenuChoice=text=>/^(1|2|3|4|5|6|manutencao|manutencao ou revisao|revisao|orcamento|orcamento de servicos|informacoes sobre sua moto|agendar|agendamento|agendamento de atendimento|lavagem|outras duvidas)$/.test(command(text));
  const waitingChoice=s=>!!(s.pendingChoice&&Date.now()<=s.pendingChoice.expiresAt),waitingSlots=s=>!!(s.pendingSlots&&Date.now()<=s.pendingSlots.expiresAt),pendingStep=s=>!!s.stage||waitingChoice(s)||waitingSlots(s);
  const menu=(c,s={})=>{
    const flow=serviceFlow.openRequest(c);
    const pending=flow?.status==='stock_pending'?'Sua solicitação continua pendente de conferência pela equipe. Para desistir, envie CANCELAR.':flow?.status==='stock_unavailable'?'A equipe informou que não temos o produto desejado. Para combinar alternativas, envie ATENDENTE; para encerrar, envie CANCELAR.':pendingStep(s)?'Seu atendimento continua pendente. Envie RETOMAR para continuar ou CANCELAR para encerrar.':flow?.status==='awaiting_booking'?'Sua solicitação segue pendente. Para continuar, envie AGENDAR; para desistir, envie CANCELAR.':'';
    return `${menuBody}\n\nDigite o número desejado ou escreva sua dúvida. 💬 Para voltar a este menu, envie MENU. 📋${pending?`\n\n${pending}`:''}`;
  };
  function welcome(c){
    const settings=store.settings(),profile=one('SELECT status FROM customer_profiles WHERE customer_id=?',c.customer_id);
    const name=profile?.status==='confirmed'?core.required('customers',c.customer_id).name.split(/\s+/)[0]:'';
    const configured=String(settings.welcome||'').trim().replace(/^ol[aá][!.,]?\s*/i,'').replace(/\bsou (?:o )?(?:motobot|lara)[^.!?\n]*[.!?]?/gi,'').replace(/\bcomo posso ajudar[?!]?/gi,'').trim();
    return `Olá${name?`, ${name}`:''}! Seja bem-vindo(a) à ${settings.name||'nossa oficina'}! 🏍️\nSou a ${resolveProfile(settings.business).assistantName}, ${AI_NOTICE_SHORT} da equipe. Uma pessoa da equipe confirma estoque, preços e o início do serviço; para falar com ela a qualquer momento, envie ATENDENTE. Como posso ajudar? 😊${configured?`\n${configured}`:''}`;
  }
  // Replies are {text,engine}. Helpers may hand back a bare string or a reply nested in `text`; any other non-string text is a bug.
  function asResponse(value,engine='fluxo'){
    if(typeof value==='string')return {text:value,engine};
    if(value&&typeof value==='object'){
      if(value.text&&typeof value.text==='object'&&typeof value.text.text==='string')return {...value,...value.text};
      if(value.text!=null&&typeof value.text!=='string')throw new TypeError('Resposta com texto inválido: '+typeof value.text);
    }
    return value;
  }
  // The registered workshop name is used exactly as saved ("Oficina - Kodex"), even when the AI rewrites it ("Oficina Kodex").
  function exactWorkshopName(text){
    const name=String(store.settings().name||'').trim(),words=name.match(/[\p{L}\p{N}]+/gu)||[];
    if(words.length<2)return text;
    return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${words.join('[\\s\\p{P}\\p{S}]+')}(?![\\p{L}\\p{N}])`,'giu'),()=>name);
  }
  // Any failure becomes a friendly message: user-facing (business) errors keep their text; internal errors are audited and hidden.
  async function respond(conversationId,text){
    try{return await compose(conversationId,text);}
    catch(e){
      if(isUserFacing(e))return {text:/\p{Extended_Pictographic}/u.test(e.message)?e.message:`${e.message} 🙏`,engine:'fluxo'};
      const c=one('SELECT * FROM conversations WHERE id=?',conversationId)||{id:conversationId};
      return {text:reportInternalError(store,memory,c,e,{stage:'bot_respond',text:String(text??'')}),engine:'fluxo · erro interno'};
    }
  }
  async function compose(conversationId,text){
    const c=core.required('conversations',conversationId),firstResponse=!one("SELECT id FROM messages WHERE conversation_id=? AND direction='out' AND COALESCE(engine,'') NOT IN ('equipe','privacidade') LIMIT 1",c.id);
    if(store.publicSettings().profile.segment==='confeitaria'){
      if(c.human)return null;
      return confeitaria.respond(c,text);
    }
    if(store.publicSettings().profile.segment==='drogaria'){
      if(c.human)return null;
      const answer=await retail.respond(c,text);
      // A returning customer already hears the greeting from retail itself; never say it twice.
      return firstResponse&&!/sou a lara, atendente virtual/i.test(answer.text)?{...answer,text:`Olá! Sou a Lara, atendente virtual da ${store.settings().name}. ${answer.text}`} : answer;
    }
    const answer=asResponse(await handle(conversationId,text));
    if(!answer?.text)return answer;
    let response=answer;
    if(firstResponse){
      const greeting=welcome(c);
      const registrationOffer=answer.engine==='pré-cadastro'&&answer.text.startsWith('Posso fazer um pré-cadastro');
      const body=registrationOffer?answer.text:answer.text.startsWith(menuBody)?answer.text:`${menuBody}\n\nDigite o número desejado ou escreva sua dúvida.\n\n${answer.text}`;
      response={...answer,text:`${greeting}\n\n${body}`};
    }
    // The MENU reminder appears only when it has not been shown recently, or after a failure.
    {const note=/privacidade|erro/.test(response.engine||'')?'':hours.notice(c,response.text);if(note)response={...response,text:`${response.text}\n\n${note}`};}
    const hintShown=all("SELECT body FROM messages WHERE conversation_id=? AND direction='out' ORDER BY rowid DESC LIMIT 6",c.id).some(m=>/envie menu/i.test(m.body));
    const failed=/indispon|retrata/.test(response.engine||'');
    if((failed||!hintShown)&&!/\bmenu\b/i.test(response.text)&&!response.text.includes('atendimento automático está pausado'))response={...response,text:`${response.text}\n\nEnvie MENU para ver as opções principais. 📋`};
    // Every reply carries at least one emoji, including those written by the AI.
    if(!/\p{Extended_Pictographic}/u.test(response.text))response={...response,text:response.text.replace(/^[^\n]*/,line=>`${line} ${failed?'🙏':'🏍️'}`)};
    return {...response,text:exactWorkshopName(response.text)};
  }
  function lastBotMessage(c){return one("SELECT body,engine FROM messages WHERE conversation_id=? AND direction='out' ORDER BY rowid DESC LIMIT 1",c.id);}
  function lastBotFailed(c){const last=lastBotMessage(c);return !!last&&(/indispon/.test(last.engine||'')||/^(Não consegui entender|Tive uma instabilidade|Tive um probleminha|Não consegui consultar)/.test(last.body));}
  const failureDetail=e=>`${e.name||'Erro'}${e.status?' '+e.status:''}: ${String(e.message||'').slice(0,200)}${Array.isArray(e.issues)?' · campos: '+e.issues.slice(0,4).map(x=>`${x.path.join('.')||'raiz'} (${x.code})`).join(', '):''}${e.retried?' · após nova tentativa':''}`;
  // Failures are audited and queued for human review so the team can teach the assistant.
  function planFailed(c,raw,e,action){
    store.audit('system',action,JSON.stringify({conversation:c.id,name:e.name,status:e.status,retried:!!e.retried,issues:e.issues?.map(x=>({path:x.path,code:x.code})),at:e.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600));
    memory?.reportIssue(c,{kind:'ai_failure',detail:failureDetail(e),text:raw});
  }
  function conversation(customerId,channel='demo',externalId){let c=externalId?one('SELECT * FROM conversations WHERE external_id=?',externalId):one('SELECT * FROM conversations WHERE customer_id=? AND channel=? ORDER BY updated_at DESC,rowid DESC',customerId,channel);if(!c){c={id:id(),customer_id:customerId,channel,external_id:externalId||null,human:0,state_json:'{}',unread:0,updated_at:now()};run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,?,?,?,?)',...Object.values(c));}return c;}
  // A simulator test always starts from a clean conversation: a brand-new row,
  // empty state and no history, so one test never contaminates the next.
  function newDemoConversation(customerId){const c={id:id(),customer_id:customerId,channel:'demo',external_id:null,human:0,state_json:'{}',unread:0,updated_at:now()};run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,?,?,?,?)',...Object.values(c));return c;}
  function message(conversationId,direction,body,{externalId=null,mediaId=null,engine='fluxo',status=direction==='in'?'received':'sent'}={}){if(externalId&&one('SELECT id FROM messages WHERE external_id=?',externalId))return null;const key=id();run('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',key,conversationId,externalId,direction,body,mediaId,engine,status,now());run('UPDATE conversations SET updated_at=?,unread=unread+? WHERE id=?',now(),direction==='in'?1:0,conversationId);return key;}
  function state(c,value){run('UPDATE conversations SET state_json=?,updated_at=? WHERE id=?',JSON.stringify(value),now(),c.id);}
  function vehiclePrompt(c,s){const vehicles=all('SELECT * FROM vehicles WHERE customer_id=?',c.customer_id);if(!vehicles.length){if(registration.real(c))return registration.start(c,{resumeState:s});state(c,{...s,stage:'newVehicle'});return 'Qual é o modelo da sua moto? Ex.: Honda CG 160 2022 (marca, modelo e ano).';}state(c,{...s,stage:'vehicle',vehicles:vehicles.map(v=>v.id)});return 'Qual moto deseja atender?\n'+vehicles.map((v,i)=>`${i+1} · ${v.model} ${v.plate?'· '+v.plate:''}`).join('\n')+(vehicles.length<MAX_VEHICLES_PER_CUSTOMER?'\nNOVA · Cadastrar outra moto':'');}
  function confirmSummary(c,s){const svc=core.required('services',s.serviceId),v=core.required('vehicles',s.vehicleId);return `Confira: ${svc.name}\nMoto: ${v.model}${v.plate?' · '+v.plate:''}\nData: ${s.day.split('-').reverse().join('/')} às ${s.time}\nValor cadastrado do serviço: ${money(svc.price)}\n\nDigite CONFIRMAR para reservar ou CANCELAR para encerrar. Peças/serviços adicionais dependem de orçamento aprovado.${serviceFlow.holdNote(c,s)}`;}
  const slotOptions=(c,s)=>({excludeId:s.appointmentId||'',demo:!!core.required('customers',c.customer_id).is_demo,vehicleId:s.vehicleId||''});
  // Picks a time; without a motorcycle yet (after a slot query), asks which one before confirming.
  function chooseTime(c,s,time){
    if(!time)return 'Digite o horário no formato HH:MM (por exemplo, 09:00) ou MENU.';
    const slots=core.slots(s.serviceId,s.day,slotOptions(c,s));
    if(!slots.some(x=>x.time===time)){
      if(!slots.length){state(c,{...s,stage:'day'});return 'Não há mais horários livres nessa data. Informe outra data (DD/MM/AAAA, HOJE ou AMANHÃ).';}
      const target=minuteOf(time),nearest=[...slots].sort((a,b)=>Math.abs(a.start-target)-Math.abs(b.start-target)||a.start-b.start).slice(0,3).sort((a,b)=>a.start-b.start).map(x=>x.time);
      return `Esse horário não está disponível. Os horários são de 30 em 30 minutos; os mais próximos livres são ${nearest.join(', ')}. Qual prefere? (Digite HH:MM ou MENU.)`;
    }
    if(!s.vehicleId)return vehiclePrompt(c,{...s,time});
    state(c,{...s,stage:'confirm',time});return confirmSummary(c,{...s,time});
  }
  // The question that waits after a slot query: the times (and the numbered motorcycles when it is still unknown which one), always with what was already chosen.
  function pendingSlotsPrompt(c,pending){
    const chosen=pending.vehicleId?one('SELECT * FROM vehicles WHERE id=? AND customer_id=?',pending.vehicleId,c.customer_id):null;
    const vehicles=(pending.vehicles||[]).map(vehicleId=>one('SELECT * FROM vehicles WHERE id=? AND customer_id=?',vehicleId,c.customer_id)).filter(Boolean);
    const slots=core.slots(pending.serviceId,pending.day,slotOptions(c,{vehicleId:pending.vehicleId||''}));
    if(!slots.length){state(c,{purpose:'booking',stage:'day',serviceId:pending.serviceId,vehicleId:pending.vehicleId});return 'Não há mais horários livres nessa data. Informe outra data (DD/MM/AAAA, HOJE ou AMANHÃ).';}
    const head=`Horários disponíveis em ${pending.day.split('-').reverse().join('/')} para ${core.required('services',pending.serviceId).name}:\n${slots.map(x=>x.time).join(' · ')}`;
    if(chosen)return `${head}\n\nMoto: ${vehicleLabel(chosen)}.\nQual horário prefere? Digite HH:MM.`;
    if(vehicles.length>1)return `${head}\n\nQual horário prefere e para qual moto?\n${askVehicleLines(vehicles)}`;
    return `${head}\n\nQual horário prefere? Digite HH:MM.`;
  }
  // The answer to "qual horário e qual moto?": a time, a motorcycle number, or both in any order ("17:00, 1", "1, 17:00", "às 17h, moto 2").
  // null when the message is anything else, so the rest of the bot (and the AI) can read it.
  function slotAnswer(raw,pending){
    if(pending.suggestedTime&&/^(sim|pode|pode ser|isso|isso mesmo|ok|certo|quero|esse|esse mesmo|fechado|combinado)$/.test(command(raw)))return {time:pending.suggestedTime};
    const whole=parseTime(raw);
    if(whole)return {time:whole};
    let rest=normalize(raw).replace(/[.!?]+$/,''),vehicleNumber;
    const named=/\b(?:moto|opcao|numero|num|n)\s*(\d{1,2})\b/.exec(rest);
    if(named){vehicleNumber=Number(named[1]);rest=rest.replace(named[0],' ');}
    else{
      // A bare number that is not part of a time ("às 9", "17:00", "17h") is the motorcycle.
      const bare=[...rest.matchAll(/(?<![\d:])(?<!\b(?:as|a)\s)(\d{1,2})(?![\d:]|\s*(?:h|horas?)\b)/g)];
      if(bare.length>1)return null;
      if(bare.length){vehicleNumber=Number(bare[0][1]);rest=rest.slice(0,bare[0].index)+' '+rest.slice(bare[0].index+bare[0][0].length);}
    }
    rest=rest.replace(/[,;]+/g,' ').replace(/\b(?:e|com|para|pra|na|no|horario|moto|opcao|numero|num|sim|pode|ser)\b/g,' ').replace(/\s+/g,' ').trim();
    const time=rest?parseTime(rest):null;
    if(rest&&!time||!time&&vehicleNumber===undefined)return null;
    return {...(time?{time}:{}),...(vehicleNumber!==undefined?{vehicleNumber}:{})};
  }
  // A number (or a time, or both) after a slot query is resolved against THAT question: it never falls through to the main menu.
  function answerSlots(c,s,raw){
    const pending=s.pendingSlots,answer=slotAnswer(raw,pending);
    if(!answer)return null;
    let vehicleId=pending.vehicleId;
    if(answer.vehicleNumber!==undefined){
      const ids=pending.vehicles||[];
      if(!ids.length&&!vehicleId){
        // No list was shown with this request: it is shown now (a number only means something against a list the customer has seen).
        const own=all('SELECT id FROM vehicles WHERE customer_id=? ORDER BY rowid',c.customer_id).map(v=>v.id);
        if(own.length>1){const next={...pending,vehicles:own,expiresAt:Date.now()+30*60000};state(c,{...s,pendingSlots:next});return {text:pendingSlotsPrompt(c,next),engine:'fluxo'};}
        return {text:pendingSlotsPrompt(c,pending),engine:'fluxo'};
      }
      if(!ids.length)return {text:`Não entendi "${raw.trim()}" como um horário.\n\n${pendingSlotsPrompt(c,pending)}`,engine:'fluxo'};
      const chosen=ids[answer.vehicleNumber-1];
      if(!chosen||!one('SELECT id FROM vehicles WHERE id=? AND customer_id=?',chosen,c.customer_id))return {text:`Não encontrei a opção ${answer.vehicleNumber}.\n\n${pendingSlotsPrompt(c,pending)}`,engine:'fluxo'};
      vehicleId=chosen;
    }
    const time=answer.time||(answer.vehicleNumber!==undefined?pending.suggestedTime:undefined);
    if(time){const next={purpose:'booking',serviceId:pending.serviceId,day:pending.day,vehicleId,stage:'time'};state(c,next);return asResponse(chooseTime(c,next,time));}
    const next={...pending,vehicleId,expiresAt:Date.now()+30*60000};
    state(c,{...s,pendingSlots:next});
    return {text:pendingSlotsPrompt(c,next),engine:'fluxo'};
  }
  function afterVehicle(c,s,vehicleId){if(s.purpose==='quote'){state(c,{stage:'quoteDescription',vehicleId});return 'Descreva o problema e quando começou. Você pode enviar fotos ou vídeos pelo WhatsApp; os arquivos serão anexados ao pedido. O diagnóstico e o valor serão preparados pela equipe.';}const blocked=serviceFlow.precheck(c,{serviceId:s.serviceId,vehicleId,flowId:s.flowId},s.appointmentId);if(blocked)return blocked.text;if(s.day&&s.time){state(c,{...s,stage:'confirm',vehicleId});return confirmSummary(c,{...s,vehicleId});}if(s.day)return slotPrompt(c,{...s,vehicleId},s.day);state(c,{...s,stage:'day',vehicleId});return 'Para qual data? Digite DD/MM/AAAA ou AMANHÃ. Vou consultar a agenda real da oficina.';}
  function afterNewVehicle(c,s,vehicle){
    if(s.serviceId||s.purpose==='quote')return afterVehicle(c,s,vehicle.id);
    state(c,{});return `Moto ${vehicle.model}${vehicle.year?' · '+vehicle.year:''} cadastrada. Quer agendar um serviço ou pedir um orçamento? Envie MENU para ver as opções.`;
  }
  // The service a request names ("lavagem", "troca de óleo", "pneus", "revisão"), when it is in the catalogue.
  function serviceHint(text){const n=normalize(text||''),key=/lavagem|lavar/.test(n)?'wash':/oleo/.test(n)?'oil':/pneu/.test(n)?'tires':/revisao/.test(n)?'review':null;return key&&one('SELECT id FROM services WHERE id=? AND active=1',key)?key:null;}
  // "Cancel" in everyday words: it ends the step in progress (never a marked appointment, which needs its code). When the customer has both, the bare verb asks which one.
  function cancelTarget(c,s,raw){
    const open=!!serviceFlow.openRequest(c);
    const pending=!!(s.stage||s.pendingChoice||(s.pendingSlots&&Date.now()<=s.pendingSlots.expiresAt)||open);
    const marked=all("SELECT code,day,start FROM appointments WHERE customer_id=? AND status='confirmed' AND day>=? ORDER BY day,start",c.customer_id,localClock().day);
    const list=marked.map(a=>`${a.code} (${a.day.split('-').reverse().join('/')} às ${timeLabel(a.start)})`).join('; ');
    if(marked.length&&isBareCancelVerb(raw)){
      if(pending)return {reply:{text:`Você tem um atendimento em andamento e o agendamento ${list}. Qual deseja cancelar?\n• Para encerrar o que estamos fazendo agora, envie CANCELAR.\n• Para cancelar o agendamento marcado, envie CANCELAR ${marked[0].code}.`,engine:'fluxo'}};
      return {reply:{text:`Não há nenhum atendimento em andamento. Para cancelar o agendamento marcado (${list}), envie CANCELAR ${marked[0].code}.`,engine:'fluxo'}};
    }
    return pending?{pending:true}:{};
  }
  // A numeric answer to the numbered question Lara asked last (a list written by the AI): resolved against that list first, never as a main-menu option.
  async function resolveChoice(c,s,pick){
    const choice=s.pendingChoice,option=choice.options.find(o=>o.number===pick);
    if(!option)return {text:`Não encontrei a opção ${pick}.\n\n${choice.text}`,engine:'fluxo'};
    delete s.pendingChoice;state(c,s);
    const hint=serviceHint(choice.origin);
    if(option.kind==='newVehicle'&&!choice.readOnly){
      if(registration.real(c))return registration.start(c,{intent:choice.origin});
      state(c,{...s,stage:'newVehicle',purpose:hint?'booking':'register',...(hint?{serviceId:hint}:{})});
      return {text:'Informe a marca, o modelo e o ano da moto. Ex.: Honda CG 160 2022.',engine:'fluxo'};
    }
    if(ai.plan){
      try{const answer=await assistant.respond(c,`Escolhi a opção ${pick}: ${option.label}. Pedido original: ${choice.origin}`,{readOnly:!!choice.readOnly});if(answer)return answer;}
      catch(e){planFailed(c,String(pick),e,'ai_plan_failed');}
    }
    // A list written during a read-only question never starts a booking by itself: the label goes back as a (read-only) question.
    if(choice.readOnly)return handle(c.id,option.label);
    // Without the AI the rule-based steps continue with what the choice already settled.
    const serviceId=option.serviceId||hint;
    if(option.vehicleId){
      if(serviceId){state(c,{purpose:'booking',serviceId});return asResponse(afterVehicle(c,{purpose:'booking',serviceId},option.vehicleId));}
      state(c,{stage:'service',purpose:'booking',vehicleId:option.vehicleId});return asResponse(repeatStage(c,{stage:'service'}));
    }
    if(option.serviceId)return asResponse(vehiclePrompt(c,{purpose:'booking',serviceId:option.serviceId}));
    return handle(c.id,option.label);
  }
  function parseDay(text){const n=normalize(text),clock=localClock();if(n==='hoje')return clock.day;if(n==='amanha'){const d=new Date(clock.day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);}const m=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());return m?`${m[3]}-${m[2]}-${m[1]}`:text.trim();}
  function slotPrompt(c,s,day){const slots=core.slots(s.serviceId,day,slotOptions(c,s));if(!slots.length){state(c,{...s,stage:'day'});const closed=core.dayClosedMessage(day);return `Não há horários disponíveis para esse serviço nessa data.${closed?' '+closed:''} Informe outra data, por favor.${closed?nextOpenNote(store.settings(),day):''}`;}state(c,{...s,stage:'time',day});return `Horários disponíveis em ${day.split('-').reverse().join('/')} para ${core.required('services',s.serviceId).name}:\n${slots.map(x=>x.time).join(' · ')}\n\nQual horário prefere? Digite HH:MM.`;}
  function repeatStage(c,s){
    if(['registrationConsent','registrationCollect','registrationConfirm','marketingConsent'].includes(s.stage))return registration.repeat(c,s);
    if(s.stage==='aiConfirm')return assistant.repeat(c,s);
    if(s.stage==='service'){const services=all('SELECT * FROM services WHERE active=1 ORDER BY name').filter(x=>s.category!=='maintenance'||!['wash','estimate'].includes(x.id));return `Qual serviço deseja agendar?\n${services.map((svc,i)=>`${i+1} · ${svc.name} · ${svc.duration} min · ${money(svc.price)}`).join('\n')}`;}
    if(s.stage==='vehicle')return vehiclePrompt(c,s);
    if(s.stage==='newVehicle')return 'Informe a marca, o modelo e o ano da moto. Ex.: Honda CG 160 2022.';
    if(s.stage==='newVehicleConfirm')return `Entendi: ${s.draft.model}${s.draft.year?', '+s.draft.year:''}. Está certo? Responda SIM para confirmar ou envie os dados da moto novamente.`;
    if(s.stage==='day')return 'Para qual data? Digite DD/MM/AAAA, HOJE ou AMANHÃ. Vou consultar a agenda real da oficina.';
    if(s.stage==='time')return slotPrompt(c,s,s.day);
    if(s.stage==='confirm'){
      const slot=core.slots(s.serviceId,s.day,slotOptions(c,s)).find(x=>x.time===s.time);
      if(!slot){state(c,{...s,stage:'day'});return 'Esse horário não está mais disponível. Informe outra data para consultar novamente.';}
      return confirmSummary(c,s);
    }
    if(s.stage==='cancelPick')return serviceFlow.cancelQuestion(c);
    if(s.stage==='quoteDescription')return 'Descreva o problema e quando começou. Você pode enviar fotos ou vídeos; a equipe avaliará e preparará os valores.';
    if(s.stage==='aiQuestion')return 'Qual é a sua dúvida? Vou responder usando somente as informações disponíveis no cadastro e nos dados da oficina.';
    if(s.stage==='partSearch')return 'Qual peça e modelo da moto você procura? Ex.: pastilha XRE 300.';
    return null;
  }
  async function handle(conversationId,text){const c=core.required('conversations',conversationId);const raw=String(text).trim(),n=normalize(raw),cmd=command(raw);let s=JSON.parse(c.state_json);
    if(/^(ver )?(minha )?memoria$/.test(n)){const facts=memory?.customerFacts(c.customer_id)||[],approved=facts.filter(item=>item.status==='approved'),waiting=facts.filter(item=>item.status!=='approved'),parts=[];if(approved.length)parts.push('Estas informações, aprovadas pela equipe, personalizam seu atendimento:\n'+approved.map(item=>'• '+item.fact).join('\n'));if(waiting.length)parts.push('Aguardando a aprovação da equipe (ainda não são usadas):\n'+waiting.map(item=>'• '+item.fact).join('\n'));return {text:parts.join('\n\n')||'Não há informações guardadas na sua memória individual.',engine:'privacidade'};}
    if(/^(apagar|limpar) (minha )?memoria$/.test(n)){memory?.clearCustomer(c.customer_id,'customer:'+c.customer_id);return {text:'Apaguei sua memória individual e as sugestões gerais ainda pendentes. A autorização continua ativa, então fatos úteis poderão ser guardados em conversas futuras. O histórico de mensagens e registros de serviço é separado. Para pausar o atendimento automático e retirar sua autorização, envie REVOGAR AUTORIZAÇÃO.',engine:'privacidade'};}
    if(/^(revogar (minha )?autorizacao|retirar (minha )?autorizacao)$/.test(n)){privacy?.revoke(c.customer_id);markHandoff(store,c.id,'privacidade');const phone=workshopPhone(store.settings()),mail=privacy?.contactEmail?.()||'';return {text:`Sua autorização foi retirada. A Lara foi pausada e sua memória individual e sugestões pendentes foram removidas.${phone?`\n\nPara falar com a equipe, ligue para ${phone}.`:''}${mail?`\n\nDúvidas sobre privacidade: ${mail}.`:''}`,engine:'privacidade'};}
    if(c.human)return null;
    // The promotions question is optional: any other message just continues the conversation.
    if(s.stage==='marketingConsent'&&!registration.marketingAnswer(raw)){s={};state(c,s);}
    if(!s.stage&&/^(quebrou|travou|bugou|deu erro|erro|nao funcionou|nao funciona|nao entendeu|voce nao entendeu|errado)$/.test(cmd)&&lastBotFailed(c)){
      memory?.reportIssue(c,{kind:'negative_feedback',detail:'O cliente reclamou logo após uma falha do atendimento.',text:raw,reply:lastBotMessage(c)?.body||''});
      return {text:'Desculpe, tive uma falha ao entender sua mensagem anterior e nada foi alterado. Pode repetir o que precisa? Se preferir, use AGENDAR, ORÇAMENTO, PEÇAS, STATUS ou ATENDENTE.',engine:'fluxo · retratação'};
    }
    if(cmd==='8'||/^(quero )?(falar com )?(um )?(atendente|humano|pessoa)( real)?$/.test(cmd)||/^(quero|preciso) falar com (um )?(atendente|uma pessoa)$/.test(cmd)){markHandoff(store,c.id,'atendente');return {text:'Vou encaminhar você para a equipe. O atendimento automático está pausado nesta conversa.'+(hours.handoff()?'\n\n'+hours.handoff():''),engine:'fluxo'};}
    // M9: "are you a person / a robot / an AI?" is answered by rule, in any step, without the model and without changing the step in progress.
    if(isIdentityQuestion(raw))return {text:identityReply(store.settings()),engine:'transparência'};
    // "cancela", "deixa pra lá", "desisto", "não quero mais"... leave the step in progress from any state (the exact word CANCELAR keeps working everywhere).
    if(cmd!=='cancelar'&&isCancelIntent(raw)){const target=cancelTarget(c,s,raw);if(target.reply)return target.reply;if(target.pending)return handle(conversationId,'CANCELAR');}
    // Questions about opening hours are answered by rule with the server's clock and settings, so they never depend on the AI.
    {const askable=!s.stage||['aiQuestion','day','time','service','vehicle'].includes(s.stage);const hoursReply=askable?hours.answer(raw):null;if(hoursReply){const again=({day:'Para continuar o agendamento, informe DD/MM/AAAA, HOJE ou AMANHÃ.',time:'Para continuar o agendamento, escolha um dos horários listados ou envie MENU.',service:'Para continuar, escolha um serviço da lista ou envie MENU.',vehicle:'Para continuar, escolha a moto ou envie MENU.'})[s.stage];return {...hoursReply,text:again?`${hoursReply.text}\n\n${again}`:hoursReply.text};}}
    if(isMenu(raw)){
      state(c,{...s,menuOpen:true});
      return {text:menu(c,s),engine:'fluxo'};
    }
    if(isGreeting(raw)){
      if(s.stage?.startsWith('registration')||s.stage==='marketingConsent'){state(c,{...s,menuOpen:true});return {text:menu(c,s),engine:'fluxo'};}
      const onboarding=await registration.handle(c,raw,s);
      if(onboarding)return onboarding;
      state(c,{...s,menuOpen:true});
      return {text:menu(c,s),engine:'fluxo'};
    }
    const choiceNumber=pickNumber(raw);
    if(s.pendingChoice&&Date.now()>s.pendingChoice.expiresAt){delete s.pendingChoice;state(c,s);}
    if(s.pendingChoice&&!s.menuOpen&&choiceNumber!==null){const answered=await resolveChoice(c,s,choiceNumber);if(answered)return answered;}
    // Anything but a number leaves the question behind (the AI already received it in its context: `c` is the conversation as it arrived).
    if(s.pendingChoice&&choiceNumber===null&&cmd!=='retomar'){delete s.pendingChoice;state(c,s);}
    if(s.menuOpen){
      const flow=serviceFlow.openRequest(c);
      if(mainMenuChoice(raw)&&(s.stage&&s.stage!=='aiQuestion'||waitingChoice(s)||waitingSlots(s)||!s.stage&&flow&&['stock_pending','awaiting_booking','stock_unavailable'].includes(flow.status)))return {text:'Seu atendimento anterior continua pendente. Envie RETOMAR para continuar ou CANCELAR para encerrar.',engine:'fluxo'};
    }
    if(cmd==='retomar'){
      delete s.menuOpen;
      state(c,s);
      if(s.pendingChoice)return {text:s.pendingChoice.text,engine:'fluxo'};
      const resumed=repeatStage(c,s);
      if(resumed)return typeof resumed==='string'?{text:resumed,engine:'fluxo'}:resumed;
      if(waitingSlots(s))return {text:pendingSlotsPrompt(c,s.pendingSlots),engine:'fluxo'};
      // A stock review (or a released request still waiting for its date) is an open flow too. A confirmed booking is NOT: its status is the STATUS command.
      const released=one("SELECT * FROM service_flows WHERE conversation_id=? AND status='awaiting_booking' ORDER BY rowid DESC LIMIT 1",c.id);
      if(released){state(c,{purpose:'booking',stage:'day',serviceId:released.service_id,vehicleId:released.vehicle_id,...(released.appointment_id?{appointmentId:released.appointment_id}:{})});return {text:`Retomando seu pedido de ${released.service_name}.\n${repeatStage(c,{stage:'day'})}`,engine:'fluxo'};}
      const pending=serviceFlow.openStatus(c);
      if(pending)return {text:pending,engine:'fluxo aprovado'};
      return {text:`Não há nada para retomar no momento.\n\n${menu(c,s)}`,engine:'fluxo'};
    }
    if(s.menuOpen){
      delete s.menuOpen;
      state(c,s);
    }
    if(s.stage==='registrationConsent'||s.stage==='registrationCollect'||s.stage==='registrationConfirm'||s.stage==='marketingConsent'){
      const onboarding=await registration.handle(c,raw,s);
      if(onboarding){
        if(onboarding.vehicleId&&onboarding.resumeState)onboarding.text+='\n\n'+afterVehicle(c,onboarding.resumeState,onboarding.vehicleId);
        else if(onboarding.resume){const next=asResponse(await handle(c.id,onboarding.resume));if(next?.text)onboarding.text+='\n\n'+next.text;}
        const {resume,resumeState,vehicleId,...response}=onboarding;return response;
      }
      s=JSON.parse(core.required('conversations',c.id).state_json);
    }
    if(s.stage==='cancelPick'){const picked=serviceFlow.cancelPick(c,raw);if(picked){const {keepState,...shown}=picked;if(!keepState)state(c,{});return shown;}s={};state(c,s);}
    if(cmd==='cancelar'){
      if(s.stage==='aiConfirm')return assistant.pending(c,raw,s);
      const flowResponse=serviceFlow.before(c,raw,{stage:s.stage,state:s});
      if(flowResponse){const {keepState,...shown}=flowResponse;if(!keepState)state(c,{});return shown;}
      state(c,{});
      return {text:'Solicitação encerrada. Nenhum novo agendamento foi confirmado.',engine:'fluxo'};
    }
    if(s.stage==='aiQuestion'&&mainMenuChoice(raw)){state(c,{});s={};}
    if(s.stage==='aiConfirm')return assistant.pending(c,raw,s);
    const preference=s.stage==='marketingConsent'?null:growth?.preferenceMessage(c,raw);if(preference)return {text:preference,engine:'preferências'};
    const flowResponse=serviceFlow.before(c,raw,{stage:s.stage,state:s});if(flowResponse)return flowResponse;
    if(growth&&hasFeature('maintenance')&&/oleo/.test(n)&&/(proxim|quando|data|vence|prazo)/.test(n))return {text:growth.oilAnswer(c.customer_id),engine:'histórico de manutenção'};
    const stageModule=['service','vehicle','newVehicle','newVehicleConfirm','day','time','confirm'].includes(s.stage)?(s.purpose==='quote'?'workshop':'agenda'):s.stage==='quoteDescription'?'workshop':null;
    const requestModule=stageModule||(!s.stage&&/^(1|4|5|agendar|agendamento|agendamento de atendimento|manutencao|manutencao ou revisao|revisao|lavagem|agenda|reagendar|cancelar ag)/.test(cmd)?'agenda':!s.stage&&/^(2|7|orcamento|orcamento de servicos|status|aprovar|recusar)/.test(cmd)?'workshop':!s.stage&&/^(pecas|reservar)/.test(cmd)?'stock':null);
    if(requestModule&&!hasFeature(requestModule))return {text:'Esta função não está disponível nesta oficina. Envie ATENDENTE para falar com a equipe.',engine:'plano da oficina'};/* Before the model, and also without it: an absurd fleet request, a price/discount/promise outside the registry and a closed day are answered by rule (registry + clock). */if(!s.stage||s.stage==='aiQuestion'){const guarded=guardInbound({text:raw,source:store.settings(),at:new Date(),services:all('SELECT id,name,price FROM services WHERE active=1'),vehicles:all('SELECT id,model,plate,year FROM vehicles WHERE customer_id=? ORDER BY rowid',c.customer_id),maxVehicles:MAX_VEHICLES_PER_CUSTOMER});if(guarded)return {text:guarded.text,engine:'fluxo · validação'};}
    const onboarding=await registration.handle(c,raw,s);
    if(onboarding){
      if(onboarding.vehicleId&&onboarding.resumeState)onboarding.text+='\n\n'+afterVehicle(c,onboarding.resumeState,onboarding.vehicleId);
      else if(onboarding.resume){const next=asResponse(await handle(c.id,onboarding.resume));if(next?.text)onboarding.text+='\n\n'+next.text;}
      const {resume,resumeState,vehicleId,...response}=onboarding;return response;
    }
    s=JSON.parse(core.required('conversations',c.id).state_json);
    if(s.stage==='aiConfirm')return assistant.pending(c,raw,s);
    if(s.stage==='aiQuestion'&&washBookingRequest(raw)){
      const service=one("SELECT id FROM services WHERE id='wash' AND active=1");
      if(!service)return {text:'A lavagem está indisponível. Peça ATENDENTE.',engine:'fluxo'};
      return asResponse(vehiclePrompt(c,{purpose:'booking',serviceId:service.id}));
    }
    if(!s.stage&&s.pendingSlots){
      // After a slot query the message is read inside that question: a time, a motorcycle number or both ("17:00, 1"), never as a main-menu option.
      const pendingSlots=s.pendingSlots;
      if(Date.now()>pendingSlots.expiresAt){delete s.pendingSlots;state(c,s);}
      else{const answered=answerSlots(c,s,raw);if(answered)return answered;}
    }
    if(isConfirmation(raw)&&!s.stage)return {text:'Não há solicitação pendente para confirmar. Descreva o que deseja fazer.',engine:'operação'};
    if(s.stage==='aiQuestion'){
      try{
        const answer=await assistant.respond(c,raw,{readOnly:true});
        if(answer)return answer;
      }catch(e){
        planFailed(c,raw,e,'ai_question_failed');
        return {text:'Não consegui consultar os dados agora. Tente novamente ou envie ATENDENTE para falar com a equipe.',engine:'consulta informativa indisponível'};
      }
      return {text:'Não tenho essa informação aqui. Posso verificar com a equipe; envie ATENDENTE.',engine:'consulta informativa'};
    }
    if(s.stage==='day'&&!/^(hoje|amanha|\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})$/.test(cmd)){
      try{
        const answer=await assistant.respond(c,raw,{readOnly:true});
        if(answer)return {...answer,text:`${answer.text}\n\nPara continuar o agendamento, informe DD/MM/AAAA, HOJE ou AMANHÃ.`};
      }catch(e){
        planFailed(c,raw,e,'ai_question_failed');
        return {text:'Não consegui consultar essa dúvida agora. Para continuar o agendamento, informe DD/MM/AAAA, HOJE ou AMANHÃ.' ,engine:'consulta informativa indisponível'};
      }
    }
    if(s.stage==='time'&&!parseTime(raw)&&/^(hoje|amanha|\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})$/.test(cmd)){try{return slotPrompt(c,s,parseDay(raw));}catch(e){if(!isUserFacing(e))throw e;return 'Não consegui identificar a data. Use DD/MM/AAAA, HOJE ou AMANHÃ.';}}
    if(s.stage==='time'&&!parseTime(raw)){
      try{
        const answer=await assistant.respond(c,raw,{readOnly:true});
        if(answer)return {...answer,text:`${answer.text}\n\nPara continuar o agendamento, escolha um dos horários listados ou envie MENU.`};
      }catch(e){
        planFailed(c,raw,e,'ai_question_failed');
        return {text:'Não consegui consultar essa dúvida agora. Escolha um dos horários listados ou envie MENU.',engine:'consulta informativa indisponível'};
      }
    }
    const exactCommand=/^([1-8]|agendar|agendamento|manutencao|manutencao ou revisao|revisao|orcamento|orcamento de servicos|solicitar orcamento|informacoes sobre sua moto|outras duvidas|agendamento de atendimento|lavagem|pneus|pecas|agenda|consultar agenda|status|acompanhar|acompanhar servico|confirmar)$/.test(cmd)||/^(aprovar|recusar)\s+orc-[a-z0-9]{8}$/i.test(n)||/^(cancelar|reagendar)\s+ag-[a-z0-9]{8}$/i.test(n)||(/^reservar\s+\S+(?:\s+\d+)?$/i.test(n)&&!!one('SELECT id FROM parts WHERE UPPER(sku)=?',raw.split(/\s+/)[1]?.toUpperCase()));
    let planFailure=null;
    if(!s.stage&&!exactCommand&&ai.plan){try{const response=await assistant.respond(c,raw);if(response)return response;}catch(e){planFailure=e;planFailed(c,raw,e,'ai_plan_failed');}}
    // When the model fails, rule-based handling still tries to serve the request before apologizing.
    const output=await workflow();return typeof output==='string'?{text:output,engine:'fluxo'}:output;
    async function workflow(){
      const approval=/^(aprovar|recusar)\s+(ORC-[A-Z0-9]{8})$/i.exec(raw);
      if(approval){const q=one('SELECT * FROM quotes WHERE code=? AND customer_id=?',approval[2].toUpperCase(),c.customer_id);if(!q)return 'Não encontrei esse orçamento no seu cadastro.';if(approval[1].toLowerCase()==='aprovar'){const order=core.approveQuote(q.id,c.customer_id,c.channel==='demo'?'demo':'whatsapp');state(c,{});return `Aprovação registrada! Ordem de serviço ${order.code} criada. Total autorizado: ${money(order.total)}. Você pode consultar o andamento enviando STATUS.`;}if(q.status!=='sent')return 'Esse orçamento não está aguardando resposta.';run("UPDATE quotes SET status='rejected' WHERE id=?",q.id);state(c,{});return 'Orçamento recusado. A equipe foi informada e pode conversar sobre outras opções.';}
      if(n.startsWith('cancelar ')||n.startsWith('reagendar ')){const token=raw.split(/\s+/)[1]?.toUpperCase();const a=one("SELECT * FROM appointments WHERE code=? AND customer_id=? AND status='confirmed'",token,c.customer_id);if(!a)return 'Não encontrei esse agendamento no seu cadastro. Envie CANCELAR AG-XXXXXXXX ou REAGENDAR AG-XXXXXXXX.';if(store.one("SELECT id FROM service_flows WHERE appointment_id=? AND status IN ('in_service','waiting_part','ready')",a.id))return 'O serviço já foi iniciado. Fale com a equipe para alterar.';if(n.startsWith('cancelar ')){run("UPDATE appointments SET status='cancelled' WHERE id=?",a.id);serviceFlow.cancelled(a.id);state(c,{});return `Agendamento ${a.code} cancelado. Se desejar, envie AGENDAR para escolher outro horário.`;}state(c,{purpose:'booking',stage:'day',serviceId:a.service_id,vehicleId:a.vehicle_id,appointmentId:a.id});return 'Para qual nova data? O horário anterior só será liberado depois de você confirmar o novo.';}
      if(s.stage==='service'){const services=all('SELECT * FROM services WHERE active=1 ORDER BY name').filter(x=>s.category!=='maintenance'||!['wash','estimate'].includes(x.id));const pick=pickNumber(raw),svc=(pick!==null?services[pick-1]:null)||services.find(x=>normalize(x.name)===n);if(!svc)return `Não encontrei essa opção. Escolha o número de um serviço da lista ou envie MENU.\n${repeatStage(c,s)}`;if(s.vehicleId)return afterVehicle(c,{purpose:'booking',serviceId:svc.id},s.vehicleId);return vehiclePrompt(c,{purpose:'booking',serviceId:svc.id});}
      if(s.stage==='vehicle'){if(n==='nova'){if(all('SELECT id FROM vehicles WHERE customer_id=?',c.customer_id).length>=MAX_VEHICLES_PER_CUSTOMER)return `Você já tem ${MAX_VEHICLES_PER_CUSTOMER} motos cadastradas, que é o limite por cliente. Escolha uma delas pelo número ou envie ATENDENTE.`;if(registration.real(c))return registration.start(c,{resumeState:s});state(c,{...s,stage:'newVehicle'});return 'Digite o modelo e ano da moto.';}const pick=pickNumber(raw);let v=pick!==null?s.vehicles[pick-1]:null;if(!v&&pick===null){const named=all('SELECT * FROM vehicles WHERE customer_id=?',c.customer_id).filter(x=>s.vehicles.includes(x.id)&&(n.length>=3&&normalize(x.model).includes(n)||n.includes(normalize(x.model))||x.plate&&n===normalize(x.plate)));if(named.length===1)v=named[0].id;}if(!v)return `Não encontrei essa opção. Escolha o número da moto ou digite NOVA.\n${vehiclePrompt(c,s)}`;return afterVehicle(c,s,v);}
      if(s.stage==='newVehicle'||s.stage==='newVehicleConfirm'){if(registration.real(c))return registration.start(c,{resumeState:s});if(s.stage==='newVehicleConfirm'){if(/^(sim|s|isso|isso mesmo|certo|correto|esta certo|ta certo|exato|confirmo|confirmar|pode ser|ok)$/.test(cmd)){try{const vehicle=core.createVehicle({customer_id:c.customer_id,model:s.draft.model,year:s.draft.year});const base={...s};delete base.draft;delete base.stage;return afterNewVehicle(c,base,vehicle);}catch(e){if(!isUserFacing(e))throw e;state(c,{...s,stage:'newVehicle',draft:undefined});return e.message;}}if(/^(nao|n|errado|incorreto|corrigir|nao esta certo|nao e isso)$/.test(cmd)){state(c,{...s,stage:'newVehicle',draft:undefined});return 'Sem problema. Informe a marca, o modelo e o ano da moto novamente. Ex.: Honda CG 160 2022.';}}const parsed=parseVehicleText(raw);if(!parsed)return 'Não consegui identificar a moto. Informe a marca, o modelo e o ano, como "Honda CG 160 2022" (o ano é opcional).';state(c,{...s,stage:'newVehicleConfirm',draft:parsed});return `Entendi: ${parsed.model}${parsed.year?', '+parsed.year:''}. Está certo? Responda SIM para confirmar ou envie os dados da moto novamente.`;}
      if(s.stage==='day'){try{return slotPrompt(c,s,parseDay(raw));}catch(e){if(!isUserFacing(e))throw e;return 'Não consegui identificar a data. Use DD/MM/AAAA, HOJE ou AMANHÃ.';}}
      if(s.stage==='time')return chooseTime(c,s,parseTime(raw));
      if(s.stage==='confirm'){if(!isConfirmation(raw))return 'Digite CONFIRMAR para reservar ou CANCELAR para encerrar.';let blocked;try{blocked=serviceFlow.gate(c,{serviceId:s.serviceId,vehicleId:s.vehicleId,day:s.day,time:s.time,flowId:s.flowId},s.appointmentId);}catch(e){if(!isUserFacing(e))throw e;state(c,{});return `${e.message} Envie MENU para recomeçar.`;}try{if(blocked)return blocked.text;const a=core.book({customer_id:c.customer_id,vehicle_id:s.vehicleId,service_id:s.serviceId,day:s.day,time:s.time},s.appointmentId);serviceFlow.booked(c,a);state(c,{});const promo=s.appointmentId?'':registration.marketingPrompt(c);return `Agendamento ${a.code} confirmado!\n${a.day.split('-').reverse().join('/')} às ${timeLabel(a.start)}\nPara cancelar: CANCELAR ${a.code}. Para alterar: REAGENDAR ${a.code}.${promo?`\n\n${promo}`:''}`;}catch(e){if(!isUserFacing(e))throw e;state(c,{...s,stage:'day'});return `${e.message} Informe a data novamente.`;}}
      if(s.stage==='quoteDescription'){if(raw.length<8)return 'Descreva o problema com um pouco mais de detalhe.';const q=core.saveQuote({customer_id:c.customer_id,vehicle_id:s.vehicleId,description:raw,lines:[]});run('UPDATE media SET quote_id=? WHERE conversation_id=? AND quote_id IS NULL',q.id,c.id);state(c,{});return `Solicitação ${q.code} registrada e enviada à equipe. Você pode mandar fotos ou vídeos nesta conversa para complementar. Um mecânico vai avaliar e preparar os valores. A execução só começa após sua aprovação.`;}
      const reservation=/^reservar\s+(\S+)(?:\s+(\d+))?$/i.exec(raw);if(reservation){const part=one('SELECT id FROM parts WHERE UPPER(sku)=?',reservation[1].toUpperCase());if(!part)return 'Não encontrei essa referência. Use RESERVAR seguido do código da peça mostrado na consulta.';const r=core.reserve(part.id,c.customer_id,Number(reservation[2]||1));return `Reserva ${r.code} confirmada por 24 horas. Peça: ${core.required('parts',part.id).name}. Quantidade: ${r.quantity}. Validade: ${new Date(r.expires_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}.`;} 
      if(/^(7|status|acompanhar|acompanhar servico)$/.test(n)||/como (esta|ta).*moto/.test(n)){const orders=all('SELECT * FROM orders WHERE customer_id=? ORDER BY created_at DESC LIMIT 4',c.customer_id);if(!orders.length)return 'Não há ordem de serviço no seu cadastro. Se sua moto já está na oficina, peça ATENDENTE para verificarmos.';return orders.map(o=>`${o.code}: ${statusLabels[o.status]} · ${money(o.total)}${o.paid?' · pagamento registrado':''}`).join('\n');}
      if(/^(agenda|consultar agenda)$/.test(n)){const rows=all("SELECT a.*,s.name service FROM appointments a JOIN services s ON s.id=a.service_id WHERE a.customer_id=? AND a.status='confirmed' AND a.day>=? ORDER BY a.day,a.start",c.customer_id,localClock().day);return rows.length?rows.map(a=>`${a.code} · ${a.service}\n${a.day.split('-').reverse().join('/')} às ${timeLabel(a.start)}\nAlterar: REAGENDAR ${a.code}\nCancelar: CANCELAR ${a.code}`).join('\n\n'):'Você não tem agendamento confirmado. Envie AGENDAR para escolher um horário.';}
      if(/^(1|manutencao|manutencao ou revisao|revisao)$/.test(cmd)){const services=all('SELECT * FROM services WHERE active=1 ORDER BY name').filter(x=>!['wash','estimate'].includes(x.id));state(c,{stage:'service',category:'maintenance'});return 'Qual manutenção ou revisão deseja?\n'+services.map((svc,i)=>`${i+1} · ${svc.name} · ${svc.duration} min · ${money(svc.price)}`).join('\n');}
      if(washBookingRequest(raw)){const svc=one("SELECT id FROM services WHERE id='wash' AND active=1");return svc?vehiclePrompt(c,{purpose:'booking',serviceId:svc.id}):'A lavagem está indisponível. Peça ATENDENTE.';}
      if(/^(4|agendar|agendamento|agendamento de atendimento)$/.test(cmd)||/agendar|trocar.*oleo|fazer.*revisao/.test(n)){state(c,{stage:'service'});return 'Qual serviço deseja agendar?\n'+all('SELECT * FROM services WHERE active=1 ORDER BY name').map((svc,i)=>`${i+1} · ${svc.name} · ${svc.duration} min · ${money(svc.price)}`).join('\n');}
      if(/^(2|orcamento|orcamento de servicos|solicitar orcamento)$/.test(cmd)||/quanto (custa|fica)|barulho|falhando|problema/.test(n))return vehiclePrompt(c,{purpose:'quote'});
      if(/^(3|6|informacoes sobre sua moto|outras duvidas)$/.test(cmd)){state(c,{stage:'aiQuestion'});return 'Qual é a sua dúvida? Vou responder usando somente as informações disponíveis no cadastro e nos dados da oficina.';}
      if(/^(5|lavagem)$/.test(cmd)){const svc=one("SELECT id FROM services WHERE id='wash' AND active=1");return svc?vehiclePrompt(c,{purpose:'booking',serviceId:svc.id}):'A lavagem está indisponível. Peça ATENDENTE.';}
      if(n==='pneus')return vehiclePrompt(c,{purpose:'booking',serviceId:'tires'});
      if(/peca|pastilha|pneu|oleo|relacao|estoque/.test(n)||s.stage==='partSearch'){if(n==='pecas'){state(c,{stage:'partSearch'});return 'Qual peça e modelo da moto você procura? Ex.: pastilha XRE 300.';}state(c,{});const words=n.split(/\s+/).filter(w=>w.length>2&&!['tem','para','voces','uma','minha','peca','estoque'].includes(w));const parts=all('SELECT * FROM parts WHERE is_demo=0 OR ?=1',Number(core.required('customers',c.customer_id).is_demo)).map(p=>({...p,score:words.filter(w=>normalize(p.name+' '+p.compatibility+' '+p.sku).includes(w)).length})).filter(p=>p.score>0).sort((a,b)=>b.score-a.score).slice(0,5);if(!parts.length)return 'Não encontrei essa peça no estoque cadastrado. A equipe pode consultar o fornecedor; envie ATENDENTE.';return parts.map(p=>`${p.name}\nCódigo: ${p.sku} · ${core.availableStock(p.id,!!core.required('customers',c.customer_id).is_demo)} disponíveis · ${money(p.price)}\nPara reservar: RESERVAR ${p.sku} 1`).join('\n\n');}
      try{const response=await ai.reply(c,raw,core);if(response)return response;}catch(e){store.audit('system','ai_reply_failed',c.id);return {text:'A consulta à IA não está disponível neste momento. Posso ajudar pelo menu: AGENDAR, ORÇAMENTO, PEÇAS, STATUS ou ATENDENTE.',engine:'fluxo · IA indisponível'};}
      if(planFailure){
        const waiting=s.pendingSlots&&Date.now()<s.pendingSlots.expiresAt;
        return {text:waiting?'Tive uma instabilidade para entender essa mensagem e nada foi alterado. Para escolher um dos horários que enviei, escreva só o horário (por exemplo, 09:00). Se preferir, envie ATENDENTE.':'Tive uma instabilidade para entender essa mensagem e nada foi alterado. Pode escrever de outro jeito? Se preferir, use AGENDAR, ORÇAMENTO, PEÇAS, STATUS ou ATENDENTE.',engine:'fluxo · IA indisponível'};
      }
      memory?.reportIssue(c,{kind:'unmatched',detail:'Nenhuma regra ou ação da IA tratou a mensagem.',text:raw,reply:lastBotMessage(c)?.body||''});
      return menu(c,s);
    }
  }
  return {conversation,newDemoConversation,message,respond,menu,serviceFlow,memory,privacy,preference:(c,text)=>growth?.preferenceMessage(c,text)};
}
