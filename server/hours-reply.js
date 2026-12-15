import {WEEKDAY_NAMES,WEEKDAY_PLURAL,addDays,clockOf,closedSince,describe,describeClosedDates,hoursForDate,hoursPhrase,nextOpenAfter,scheduleOf,shortDate,statusAt,statusText,timeLabel,upcomingClosedDates,weekdayOf,whenLabel} from './business-hours.js';

// How Lara talks about opening hours. Every fact comes from the server (settings + clock); the AI never computes whether the
// workshop is open. Questions about hours are answered by rule, so they work even when the AI is off or failing.
const fold=text=>String(text??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9 ]+/g,' ').replace(/\s+/g,' ').trim();
const WEEKDAY_WORDS=[/\bdomingos?\b/,/\bsegundas?(?: feiras?)?\b/,/\btercas?(?: feiras?)?\b/,/\bquartas?(?: feiras?)?\b/,/\bquintas?(?: feiras?)?\b/,/\bsextas?(?: feiras?)?\b/,/\bsabados?\b/];
const VERB='(?:abre|abrem|abrimos|abriu|fecha|fecham|fechamos|funciona|funcionam|trabalha|trabalham|trabalhamos|encerra|encerram|atende|atendem|atendemos)';
const DAYWORD='(?:hoje|agora|amanha|domingos?|sabados?|segundas?|tercas?|quartas?|quintas?|sextas?|feriados?|almoco)';
const QUESTIONS=[
  /\bhorarios? (?:de )?(?:funcionamento|atendimento|abertura|trabalho)\b/,/\bexpediente\b/,/\bhorarios? d[aeo]s? (?:voces|vcs|oficina|loja)\b/,
  new RegExp(`\\bque horas?\\b.*\\b${VERB}\\b|\\b${VERB}\\b.*\\bque horas?\\b`),
  /\b(?:ta|esta|estao|tao)\b.*\babert[oa]s?\b/,/\b(?:ta|esta|estao|tao)\b.*\bfechad[oa]s?\b/,/\bfechou (?:hoje|agora)\b/,
  new RegExp(`\\b${VERB}\\b.*\\b${DAYWORD}\\b|\\b${DAYWORD}\\b.*\\b${VERB}\\b`)
];
// A question about opening hours in the customer's words, or null. Booking and quote messages are never taken for one.
export function hoursQuestion(text){
  const n=fold(text);
  if(!n||n.length>100||n.split(' ').length>16)return null;
  if(/\b(?:agend\w*|marc\w*|reserv\w*|orcament\w*|cancel\w*|reagend\w*|pecas?|moto|motor|freio|pneu|bateria|farol|troc\w*|revis\w*|oleo|quero|preciso|pode ser)\b/.test(n))return null;
  // An explicit time ("10h", "14:30", "às 10") means the customer is proposing a schedule, not asking when we open: the normal flow handles it.
  if(/\b\d{1,2}h\d{0,2}\b|\b\d{1,2} \d{2}\b|\bas \d/.test(n))return null;
  if(!QUESTIONS.some(pattern=>pattern.test(n)))return null;
  if(/\b(?:feriados?|folgas?|emendas?)\b/.test(n))return {kind:'holiday'};
  const weekday=WEEKDAY_WORDS.findIndex(pattern=>pattern.test(n));
  if(weekday>=0)return {kind:'weekday',weekday};
  if(/\bamanha\b/.test(n))return {kind:'tomorrow'};
  if(/\b(?:hoje|agora|abert[oa]s?|fechad[oa]s?|abriu)\b/.test(n))return {kind:'now'};
  return {kind:'general'};
}

const reasonOf=hours=>hours.closedReason?`: ${hours.closedReason}`:'';
// "Agora estamos fechados 🌙 Abrimos amanhã às 08:00." These openings are also how the notice is recognised in the history.
export const CLOSED_MARKERS=['Agora estamos fechados','Agora estamos no intervalo de almoço','Hoje estamos fechados'];
const MARKER=/agora estamos fechados|agora estamos no intervalo de almo[cç]o|hoje estamos fechados/i;
export function closedLead(status){
  const when=status.nextOpen?whenLabel(status.nextOpen,status.date):'';
  if(status.reason==='almoco')return `Agora estamos no intervalo de almoço 🍽️ Voltamos às ${status.nextOpen.time}.`;
  if(status.reason==='data_fechada')return `Hoje estamos fechados (feriado/folga${reasonOf(status.today)}) 🌙${when?` Abrimos ${when}.`:''}`;
  return `Agora estamos fechados 🌙${when?` Abrimos ${when}.`:''}`;
}

export function hoursAnswer(source,question,at=new Date(),{name='',noun='oficina'}={}){
  const schedule=scheduleOf(source),status=statusAt(schedule,at),{day}=clockOf(at),summary=describe(schedule),closedList=describeClosedDates(schedule,{from:day});
  const statusLine=status.open?'Agora estamos abertos ✅':closedLead(status);
  switch(question.kind){
    case 'now':
      if(status.open)return `Sim, estamos abertos agora! ✅ Hoje atendemos ${hoursPhrase(status.today)}.`;
      return `${closedLead(status)}\nNosso horário de funcionamento: ${summary}.`;
    case 'weekday':{
      const entry=schedule.businessHours[question.weekday],plural=WEEKDAY_PLURAL[question.weekday];
      const first=cap(plural),date=addDays(day,(question.weekday-weekdayOf(day)+7)%7),next=hoursForDate(schedule,date);
      const note=next.reason==='data_fechada'?` Atenção: ${shortDate(date)} está marcado como fechado (feriado/folga${reasonOf(next)}).`:'';
      return `${entry.open?`${first} atendemos ${hoursPhrase(entry)}. 🕗`:`${first} a ${noun} fica fechada. 📅`}${note}`;
    }
    case 'tomorrow':{
      const date=addDays(day,1),hours=hoursForDate(schedule,date),label=`${WEEKDAY_NAMES[hours.weekday]}, ${shortDate(date)}`;
      if(hours.open)return `Amanhã (${label}) atendemos ${hoursPhrase(hours)}. 🕗`;
      const back=nextOpenAfter(schedule,date);
      return `Amanhã a ${noun} fica fechada${hours.reason==='data_fechada'?` (feriado/folga${reasonOf(hours)})`:''}. 🌙${back?` Voltamos ${whenLabel(back,day)}.`:''}`;
    }
    case 'holiday':
      return closedList?`Datas em que a ${noun} fica fechada: ${closedList}. 📅 Nos demais dias seguimos o horário: ${summary}.`:`No momento não há feriado ou folga cadastrado: seguimos o horário normal (${summary}). 📅 Para uma data específica, envie ATENDENTE.`;
    default:
      return `Nosso horário de funcionamento${name?` (${name})`:''}: ${summary}. 🕗${closedList?`\nDatas fechadas: ${closedList}.`:''}\n${statusLine}`;
  }
}
const cap=text=>text.charAt(0).toUpperCase()+text.slice(1);

// What the assistant model receives: the week, the upcoming closed dates and the state NOW, all computed here.
export function hoursContext(source,at=new Date()){
  const schedule=scheduleOf(source),status=statusAt(schedule,at),{day}=clockOf(at);
  const lunch=entry=>Number.isInteger(entry.lunchStart)&&entry.lunchEnd>entry.lunchStart?`${timeLabel(entry.lunchStart)}–${timeLabel(entry.lunchEnd)}`:null;
  return {
    summary:describe(schedule),
    weekly:schedule.businessHours.map(entry=>({weekday:WEEKDAY_NAMES[entry.day],open:entry.open,opens:entry.open?timeLabel(entry.opening):null,closes:entry.open?timeLabel(entry.closing):null,lunch:entry.open?lunch(entry):null})),
    closedDates:upcomingClosedDates(schedule,day,20).map(item=>({date:item.date,reason:item.reason})),
    now:{date:day,time:timeLabel(status.minute),open:status.open,reason:status.reason,text:statusText(status),closesAt:status.closesAt,nextOpen:status.nextOpen?{date:status.nextOpen.date,time:status.nextOpen.time,label:whenLabel(status.nextOpen,day)}:null}
  };
}

export function createHoursReply(store){
  const schedule=()=>scheduleOf(store.settings());
  const sentSince=(conversation,since)=>{
    const last=store.one("SELECT created_at FROM messages WHERE conversation_id=? AND direction='out' AND (body LIKE '%Agora estamos fechados%' OR body LIKE '%Agora estamos no intervalo de almoço%' OR body LIKE '%Hoje estamos fechados%') ORDER BY rowid DESC LIMIT 1",conversation.id);
    if(!last)return false;
    if(!since)return true;
    const at=clockOf(new Date(last.created_at));
    return at.day>since.day||(at.day===since.day&&at.minute>=since.minute);
  };
  return {
    // Deterministic answer to "que horas abre?", "tá aberto?", "funciona sábado/feriado?", or null when the text is something else.
    answer(text,at=new Date()){
      const question=hoursQuestion(text);
      return question?{text:hoursAnswer(schedule(),question,at,{name:String(store.settings().name||'').trim()}),engine:'horário de funcionamento'}:null;
    },
    // The short "we are closed" notice, once per closed period of a conversation; '' while open, when already shown or when the reply says it.
    notice(conversation,replyText='',at=new Date()){
      const current=schedule(),status=statusAt(current,at);
      if(status.open||MARKER.test(replyText))return '';
      if(sentSince(conversation,closedSince(current,at)))return '';
      return `${closedLead(status)} Eu continuo por aqui para ajudar! 😊`;
    },
    // Added to the hand-over to a person: when closed, the team answers at the next opening.
    handoff(at=new Date()){
      const current=schedule(),status=statusAt(current,at);
      if(status.open)return '';
      const when=status.nextOpen?whenLabel(status.nextOpen,status.date):'';
      return status.reason==='almoco'?`Agora estamos no intervalo de almoço 🍽️ A equipe responde assim que voltar, às ${status.nextOpen.time}.`:`${closedLead(status).replace(/ Abrimos .*$/,'')} A equipe responde no próximo expediente${when?`: ${when}`:''}.`;
    },
    context:(at=new Date())=>hoursContext(schedule(),at)
  };
}