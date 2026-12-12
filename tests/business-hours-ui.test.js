import assert from 'node:assert/strict';
import test from 'node:test';
import {validateClosedDates,validateDays} from '../server/business-hours.js';
import {MAX_CLOSED_DATES,addClosedDate,affectedNotice,closedDateProblem,copyHours,dayText,formatClock,hoursChanged,hoursForm,hoursPayload,parseClock,problemLines,removeClosedDate,validateHours} from '../src/companyForm.js';

// The Empresa screen edits the week as texts ("08:00") and sends minutes; its checks mirror server/business-hours.js.
const WEEK=[0,1,2,3,4,5,6].map(day=>day===0?{day,open:false,opening:null,closing:null,lunchStart:null,lunchEnd:null}:{day,open:true,opening:480,closing:day===6?720:1080,lunchStart:day===6?null:720,lunchEnd:day===6?null:780});
const form=(change=()=>{})=>{const value=hoursForm({businessHours:WEEK,closedDates:[]});change(value);return value;};
const monday=value=>value.days.find(entry=>entry.day===1);

test('HH:MM and minutes convert both ways, with 24:00 as 1440 (closing at midnight)',()=>{
  for(const [text,minutes] of [['00:00',0],['08:00',480],['12:30',750],['23:59',1439],['24:00',1440],['8:05',485],['0800',480],['  17:45 ',1065]])assert.equal(parseClock(text),minutes,text);
  for(const bad of ['','abc','8','24:01','25:00','12:60','12:5','-1:00','12:00:00',null,undefined,'１２:００'])assert.equal(parseClock(bad),null,String(bad));
  for(const minutes of [0,1,59,60,480,720,1080,1439,1440])assert.equal(parseClock(formatClock(minutes)),minutes,'ida e volta '+minutes);
  assert.equal(formatClock(1440),'24:00');
  assert.equal(formatClock(null),'');
  assert.equal(formatClock(1441),'');
  assert.equal(formatClock(12.5),'');
});

test('the form model reads what the server sends (Monday first) and sends it back unchanged',()=>{
  const model=hoursForm({businessHours:WEEK,closedDates:[{date:'2026-12-25',reason:'Natal'},{date:'2026-01-01',reason:''}]});
  assert.deepEqual(model.days.map(entry=>entry.day),[1,2,3,4,5,6,0],'segunda primeiro, domingo por último');
  assert.deepEqual(model.days[0],{day:1,open:true,opening:'08:00',closing:'18:00',lunch:true,lunchStart:'12:00',lunchEnd:'13:00'});
  assert.deepEqual(model.days[5],{day:6,open:true,opening:'08:00',closing:'12:00',lunch:false,lunchStart:'12:00',lunchEnd:'13:00'},'sem almoço: os horários padrão ficam prontos para quando marcar');
  assert.deepEqual(model.days[6],{day:0,open:false,opening:'08:00',closing:'18:00',lunch:false,lunchStart:'12:00',lunchEnd:'13:00'});
  assert.deepEqual(model.closedDates.map(item=>item.date),['2026-01-01','2026-12-25'],'datas em ordem');
  assert.deepEqual(hoursPayload(model).businessHours,WEEK,'o que o servidor mandou volta igual');
  assert.deepEqual(hoursPayload(model).closedDates,[{date:'2026-01-01',reason:''},{date:'2026-12-25',reason:'Natal'}]);
  // Without data (older state) nothing breaks: every day closed, the screen asks for at least one open day.
  assert.equal(hoursForm(undefined).days.length,7);
  assert.equal(validateHours(hoursForm({})).general,'Mantenha pelo menos um dia de funcionamento aberto.');
});

test('the payload is accepted by the server validators (days and closed dates)',()=>{
  const model=form(value=>{Object.assign(monday(value),{opening:'07:30',closing:'24:00',lunch:true,lunchStart:'11:30',lunchEnd:'12:30'});value.days.find(entry=>entry.day===0).open=true;});
  model.closedDates=addClosedDate(model.closedDates,'2026-12-25',' Natal ');
  const payload=hoursPayload(model);
  const days=validateDays(payload.businessHours);
  assert.deepEqual(days[1],{day:1,open:true,opening:450,closing:1440,lunchStart:690,lunchEnd:750});
  assert.equal(days[0].open,true);
  assert.deepEqual(validateClosedDates(payload.closedDates),[{date:'2026-12-25',reason:'Natal'}]);
  // Lunch switched off sends nulls even when its texts are filled in.
  const noLunch=hoursPayload(form(value=>{Object.assign(monday(value),{lunch:false,lunchStart:'12:00',lunchEnd:'13:00'});}));
  assert.deepEqual(noLunch.businessHours[1],{day:1,open:true,opening:480,closing:1080,lunchStart:null,lunchEnd:null});
  // A closed day never sends hours.
  assert.deepEqual(hoursPayload(form(value=>{monday(value).open=false;})).businessHours[1],{day:1,open:false,opening:null,closing:null,lunchStart:null,lunchEnd:null});
});

test('client validation agrees with the server on the same cases and speaks plain Portuguese',()=>{
  const cases=[
    ['abre depois de fechar',value=>Object.assign(monday(value),{opening:'18:00',closing:'08:00'}),'A abertura deve ser antes do fechamento.'],
    ['abre e fecha na mesma hora',value=>Object.assign(monday(value),{opening:'10:00',closing:'10:00',lunch:false}),'A abertura deve ser antes do fechamento.'],
    ['expediente de 20 minutos',value=>Object.assign(monday(value),{opening:'10:00',closing:'10:20',lunch:false}),'pelo menos 30 minutos'],
    ['abertura em branco',value=>Object.assign(monday(value),{opening:''}),'abertura'],
    ['fechamento inválido',value=>Object.assign(monday(value),{closing:'25:00'}),'fechamento'],
    ['almoço antes da abertura',value=>Object.assign(monday(value),{lunchStart:'07:00',lunchEnd:'08:30'}),'dentro do expediente'],
    ['almoço até o fechamento',value=>Object.assign(monday(value),{lunchStart:'17:00',lunchEnd:'18:00'}),'dentro do expediente'],
    ['fim do almoço antes do início',value=>Object.assign(monday(value),{lunchStart:'13:00',lunchEnd:'12:00'}),'depois do início'],
    ['almoço sem hora',value=>Object.assign(monday(value),{lunchStart:'',lunchEnd:'13:00'}),'almoço'],
    ['nenhum dia aberto',value=>{for(const entry of value.days)entry.open=false;},'pelo menos um dia']
  ];
  for(const [name,change,expected] of cases){
    const model=form(change),problems=validateHours(model);
    assert.ok(problems.count>0,name+': o cliente recusa');
    assert.ok(problemLines(problems).join(' ').includes(expected),name+': '+problemLines(problems).join(' | '));
    assert.throws(()=>validateDays(hoursPayload(model).businessHours),name+': o servidor também recusa');
  }
  // Valid shapes pass on both sides, including closing at 24:00 and lunch switched off.
  for(const change of [()=>{},value=>Object.assign(monday(value),{closing:'24:00'}),value=>Object.assign(monday(value),{lunch:false,lunchStart:'zzz'}),value=>{value.days.find(entry=>entry.day===0).open=true;},value=>Object.assign(monday(value),{opening:'00:00',closing:'00:30',lunch:false}),value=>{monday(value).open=false;monday(value).opening='zzz';}]){
    const model=form(change);
    assert.equal(validateHours(model).count,0);
    assert.doesNotThrow(()=>validateDays(hoursPayload(model).businessHours));
  }
  // The message belongs to the day it is about, and the summary names the day.
  const problems=validateHours(form(value=>{Object.assign(monday(value),{opening:'18:00',closing:'08:00'});value.days.find(entry=>entry.day===0).open=true;value.days.find(entry=>entry.day===0).closing='x';}));
  assert.deepEqual(Object.keys(problems.days).sort(),['0','1']);
  assert.deepEqual(problemLines(problems),['Segunda-feira: A abertura deve ser antes do fechamento.','Domingo: Informe a hora de fechamento no formato HH:MM (até 24:00).']);
});

test('closed dates: valid, repeated, out of range, with a long reason, too old and over the limit of 60',()=>{
  assert.equal(closedDateProblem('2026-12-25','Natal',[],'2026-12-12'),'');
  assert.equal(closedDateProblem('2026-12-25','',[],''),'', 'o motivo é opcional');
  assert.match(closedDateProblem('','x',[]),/Escolha a data/);
  for(const bad of ['2026-02-30','25/12/2026','2026-13-01','1999-12-31','2101-01-01','abc'])assert.match(closedDateProblem(bad,'',[]),/Data inválida/,bad);
  assert.match(closedDateProblem('2026-12-25','',[{date:'2026-12-25',reason:''}]),/25\/12\/2026 já está na lista/);
  assert.match(closedDateProblem('2026-12-25','x'.repeat(61),[]),/até 60 caracteres/);
  assert.match(closedDateProblem('2026-09-01','',[],'2026-12-12'),/mais de 60 dias no passado/);
  assert.equal(closedDateProblem('2026-10-14','',[],'2026-12-12'),'','60 dias atrás ainda vale');
  let list=[];
  list=addClosedDate(list,'2026-12-25','Natal');list=addClosedDate(list,'2026-01-01','  ');list=addClosedDate(list,'2026-04-21','Tiradentes');
  assert.deepEqual(list.map(item=>item.date),['2026-01-01','2026-04-21','2026-12-25'],'sempre em ordem');
  assert.equal(list[0].reason,'');
  assert.deepEqual(removeClosedDate(list,'2026-04-21').map(item=>item.date),['2026-01-01','2026-12-25']);
  assert.equal(list.length,3,'a lista original não muda');
  // The same checks run over the whole list before saving.
  const bulk=Array.from({length:MAX_CLOSED_DATES+1},(_,index)=>({date:new Date(Date.UTC(2026,0,1+index)).toISOString().slice(0,10),reason:''}));
  assert.match(validateHours({days:form().days,closedDates:bulk}).dates,/no máximo 60 datas/);
  assert.throws(()=>validateClosedDates(bulk));
  assert.equal(validateHours({days:form().days,closedDates:bulk.slice(0,MAX_CLOSED_DATES)}).count,0);
  assert.match(validateHours({days:form().days,closedDates:[{date:'2026-12-25',reason:''},{date:'2026-12-25',reason:'x'}]}).dates,/já está na lista/);
  assert.match(problemLines(validateHours({days:form().days,closedDates:[{date:'2026-02-30',reason:''}]}))[0],/^Feriados e folgas: Data inválida/);
});

test('copy buttons: Monday (or the first open day) goes to Monday–Friday or to every day',()=>{
  const model=form(value=>{Object.assign(monday(value),{opening:'09:00',closing:'19:00',lunch:true,lunchStart:'12:30',lunchEnd:'13:30'});value.days.find(entry=>entry.day===3).open=false;});
  const weekdays=copyHours(model.days,'weekdays');
  assert.equal(weekdays.source,1);
  for(const entry of weekdays.days.filter(item=>[1,2,3,4,5].includes(item.day)))assert.deepEqual([entry.open,entry.opening,entry.closing,entry.lunch,entry.lunchStart,entry.lunchEnd],[true,'09:00','19:00',true,'12:30','13:30'],'dia '+entry.day);
  assert.deepEqual(weekdays.days.find(item=>item.day===6),model.days.find(item=>item.day===6),'o sábado não muda');
  assert.equal(weekdays.days.find(item=>item.day===0).open,false,'o domingo continua fechado');
  const all=copyHours(model.days,'all');
  assert.ok(all.days.every(entry=>entry.open&&entry.opening==='09:00'&&entry.closing==='19:00'&&entry.lunch),'todos os dias, inclusive sábado e domingo');
  assert.equal(model.days.find(item=>item.day===3).open,false,'o modelo original não muda');
  // Monday closed: the first open day is the source.
  const tuesday=copyHours(form(value=>{monday(value).open=false;Object.assign(value.days.find(entry=>entry.day===2),{opening:'10:00',closing:'16:00',lunch:false});}).days,'weekdays');
  assert.equal(tuesday.source,2);
  assert.equal(tuesday.days.find(entry=>entry.day===1).opening,'10:00');
  // Nothing open: nothing to copy.
  const closed=form(value=>{for(const entry of value.days)entry.open=false;}).days;
  assert.deepEqual(copyHours(closed,'all'),{days:closed,source:null});
  // The copy is a valid week.
  assert.equal(validateHours({days:all.days,closedDates:[]}).count,0);
});

test('read-only text for a day and the warning about appointments left outside the new hours',()=>{
  assert.equal(dayText(WEEK[1]),'08:00–18:00 · almoço 12:00–13:00');
  assert.equal(dayText(WEEK[6]),'08:00–12:00');
  assert.equal(dayText(WEEK[0]),'Fechado');
  assert.equal(dayText({day:2,open:true,opening:0,closing:1440,lunchStart:null,lunchEnd:null}),'00:00–24:00');
  assert.equal(dayText(undefined),'Fechado');
  assert.equal(affectedNotice(undefined),null);
  assert.equal(affectedNotice({total:0,items:[]}),null);
  const items=Array.from({length:7},(_,index)=>({code:'AG-'+(100+index),day:'2026-12-14',start:420+index*30,reason:index?'fora_do_expediente':'almoco'}));
  const notice=affectedNotice({total:9,items});
  assert.equal(notice.message,'9 agendamentos confirmados ficaram fora do novo horário — revise na Agenda');
  assert.equal(notice.items.length,5,'lista no máximo 5');
  assert.deepEqual(notice.items[0],{code:'AG-100',when:'Seg 14/12/2026 às 07:00',reason:'no horário do almoço'});
  assert.equal(notice.more,4);
  assert.equal(affectedNotice({total:1,items:[{code:'AG-1',day:'2026-12-25',start:600,reason:'data_fechada'}]}).message,'1 agendamento confirmado ficou fora do novo horário — revise na Agenda');
  assert.equal(affectedNotice({total:1,items:[{code:'AG-1',day:'lixo',start:600,reason:'novo'}]}).items[0].when,'— às 10:00','dados inesperados não quebram a tela');
});

test('expired closed dates are not loaded into the form, so they never block saving; only NEW old dates are refused',()=>{
  const today='2026-06-15',settings={businessHours:WEEK,closedDates:[{date:'2026-01-01',reason:'Antiga'},{date:'2026-04-15',reason:'Expirada'},{date:'2026-04-16',reason:'Limite'},{date:'2026-12-25',reason:'Natal'}]};
  const model=hoursForm(settings,{today});
  assert.deepEqual(model.closedDates.map(item=>item.date),['2026-04-16','2026-12-25']);
  assert.equal(validateHours(model,{today}).dates,'','o que veio do servidor sempre pode ser salvo');
  assert.equal(validateHours(model,{today}).count,0);
  assert.equal(hoursForm(settings).closedDates.length,4,'sem a data de hoje nada é filtrado');
  assert.match(closedDateProblem('2026-04-15','',[],today),/60 dias/,'uma data nova muito antiga continua recusada');
  assert.equal(closedDateProblem('2026-04-16','',[],today),'');
});

test('the Painel mestre checks the hours only when the week or the closed dates changed',()=>{
  assert.equal(hoursChanged({name:'Oficina Nova'}),false);
  assert.equal(hoursChanged({}),false);
  assert.equal(hoursChanged({businessHours:[]}),true);
  assert.equal(hoursChanged({closedDates:[]}),true);
  assert.equal(hoursChanged(null),false);
});
