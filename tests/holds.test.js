import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {HOLD_CONVERTED_TEXT,HOLD_ENDED_TEXT,HOLD_RELEASED_TEXT,HOLD_WAITING_TEXT,dayMonth,flowHold,flowPageFor,holdBadgeText,holdClock,holdDeadline,holdFlowLink,isLiveHold,minuteClock,provisionalCount,provisionalHolds,timelineOf} from '../src/holds.js';

const read=file=>fs.readFileSync(new URL('../src/'+file,import.meta.url),'utf8');
const NOW=Date.parse('2026-12-12T13:00:00.000Z');// 10:00 em Brasília
const hold=(patch={})=>({id:'f1',code:'PD-AAAA1111',day:'2026-12-13',start:540,end:600,time:'09:00',service:'Troca de óleo',service_id:'oil',resource:'Bancada',customer:'Ana',customer_name:'Ana',customer_id:'c1',vehicle:'CG 160',vehicle_id:'v1',until:'2026-12-12T15:30:00.000Z',status:'provisional',is_demo:0,...patch});

test('the deadline is shown as a clock in Brasília time, with the date only when it falls on another day',()=>{
  assert.equal(holdClock('2026-12-12T15:30:00.000Z'),'12:30');
  assert.equal(holdClock('2026-12-13T02:30:00.000Z'),'23:30','meia-noite UTC ainda é o dia 12 em Brasília');
  assert.equal(holdClock('2026-12-12T03:05:00.000Z'),'00:05','a hora é sempre de dois dígitos');
  assert.equal(holdClock('lixo'),'');
  assert.equal(holdDeadline('2026-12-12T15:30:00.000Z','2026-12-12'),'12:30');
  assert.equal(holdDeadline('2026-12-13T12:00:00.000Z','2026-12-12'),'13/12 09:00');
  assert.equal(holdDeadline('2026-12-12T15:30:00.000Z'),'12:30');
  assert.equal(holdDeadline('lixo','2026-12-12'),'');
  assert.equal(holdBadgeText(hold(),'2026-12-12'),'Provisório · reservado até 12:30');
  assert.equal(holdBadgeText(hold({until:'2026-12-13T12:00:00.000Z'}),'2026-12-12'),'Provisório · reservado até 13/12 09:00');
  assert.equal(minuteClock(540),'09:00');assert.equal(minuteClock(615),'10:15');assert.equal(dayMonth('2026-12-13'),'13/12');
  assert.equal(provisionalCount(1),'1 provisório');assert.equal(provisionalCount(2),'2 provisórios');assert.equal(provisionalCount(0),'0 provisórios');
});

test('only live holds inside the period are listed, in timeline order; a deadline that passed hides the hold at once',()=>{
  const rows=[
    hold({id:'late',day:'2026-12-14',start:600}),
    hold({id:'b',start:660,end:720}),
    hold({id:'a',start:540}),
    hold({id:'gone',until:'2026-12-12T12:59:59.000Z'}),
    hold({id:'now',until:'2026-12-12T13:00:00.000Z'}),
    hold({id:'other',resource:'Alinhamento'}),
    hold({id:'weird',status:'confirmed'}),
    hold({id:'outside',day:'2026-12-20'})
  ];
  const ids=options=>provisionalHolds(rows,{now:NOW,...options}).map(h=>h.id);
  assert.deepEqual(ids({from:'2026-12-12',to:'2026-12-14'}),['a','other','b','late'],'vencidos (inclusive o que vence agora) e não provisórios ficam de fora');
  assert.deepEqual(ids({from:'2026-12-13',to:'2026-12-13'}),['a','other','b']);
  assert.deepEqual(ids({from:'2026-12-13',to:'2026-12-13',resourceName:'Alinhamento'}),['other']);
  assert.deepEqual(ids({from:'2026-12-13',to:'2026-12-13',resourceName:'Inexistente'}),[]);
  assert.deepEqual(provisionalHolds(undefined,{now:NOW,from:'2026-12-12',to:'2026-12-14'}),[],'sem a lista (plano sem agenda) não há erro');
  assert.equal(isLiveHold(hold(),NOW),true);assert.equal(isLiveHold(hold({status:'confirmed'}),NOW),false);assert.equal(isLiveHold(null,NOW),false);
  assert.equal(rows.length,8,'a lista original não é alterada');
});

test('appointments and holds share one timeline; a confirmed appointment comes before a hold at the same time',()=>{
  const appointments=[{id:'a2',day:'2026-12-13',start:600},{id:'a1',day:'2026-12-13',start:540}];
  const holds=[{id:'h1',day:'2026-12-13',start:540},{id:'h0',day:'2026-12-12',start:900}];
  assert.deepEqual(timelineOf(appointments,holds).map(x=>x.kind+':'+x.row.id),['hold:h0','appointment:a1','hold:h1','appointment:a2']);
  assert.deepEqual(timelineOf([],[]),[]);
});

test('the request list says what happened to the reserved time',()=>{
  const flow={status:'stock_pending',hold_day:'2026-12-13',hold_start:540,hold_end:600,hold_until:'2026-12-12T15:30:00.000Z',hold_state:'active',hold_active:true};
  assert.deepEqual(flowHold(flow,NOW),{state:'active',text:'Horário reservado: 13/12 09:00 até 10:00',detail:'Reserva provisória até 12:30'});
  assert.deepEqual(flowHold({...flow,hold_state:'expired'},NOW),{state:'expired',text:HOLD_RELEASED_TEXT,detail:'Era 13/12 09:00 até 10:00'});
  assert.equal(HOLD_RELEASED_TEXT,'Horário liberado (prazo encerrado)');
  assert.equal(flowHold({...flow,hold_until:'2026-12-12T12:00:00.000Z'},NOW).state,'expired','prazo passou e a varredura ainda não rodou: já está liberado');
  assert.equal(flowHold({...flow,hold_active:false},NOW).state,'expired','o servidor diz que não está mais vigente');
  assert.deepEqual(flowHold({...flow,status:'awaiting_arrival',hold_state:'converted'},NOW),{state:'converted',text:HOLD_CONVERTED_TEXT,detail:'Horário 13/12 09:00 até 10:00'});
  assert.equal(HOLD_CONVERTED_TEXT,'Confirmado automaticamente');
  assert.equal(flowHold({...flow,status:'closed',hold_state:'released'},NOW).text,HOLD_ENDED_TEXT);
  assert.equal(flowHold({...flow,status:'closed'},NOW),null,'encerrado com a reserva ainda "ativa" no registro: nada a prometer');
  assert.equal(flowHold({status:'stock_pending'},NOW),null,'pedido que nunca reservou horário');
  assert.equal(flowHold({...flow,hold_day:null},NOW),null);
  assert.equal(flowHold(undefined,NOW),null);
  assert.equal(HOLD_WAITING_TEXT,'Aguardando conferência de estoque');
});

test('the shortcut from a hold to its request exists only for who receives the request list and has a screen for it',()=>{
  const modules=['inbox','agenda','workshop'],profile={navigation:{}};
  const attendant={role:'attendant'},mechanic={role:'mechanic'},manager={role:'manager'};
  assert.equal(flowPageFor({user:attendant,modules,profile}),'inbox');
  assert.equal(flowPageFor({user:manager,modules,profile}),'inbox');
  assert.equal(flowPageFor({user:mechanic,modules,profile}),'orders','o mecânico não vê o Atendimento, vê a página de serviços');
  assert.equal(flowPageFor({user:attendant,modules:['agenda','workshop'],profile}),'orders','sem o módulo de atendimento');
  assert.equal(flowPageFor({user:attendant,modules:['agenda'],profile}),'','sem tela que liste os pedidos');
  assert.equal(flowPageFor({user:attendant,modules,profile:{navigation:{inbox:false}}}),'orders');
  assert.equal(flowPageFor({user:mechanic,modules,profile:{navigation:{orders:false}}}),'');
  assert.equal(flowPageFor({user:null,modules,profile}),'');
  assert.equal(flowPageFor({user:attendant}),'inbox','sem lista de módulos = sem restrição');
  const flows=[{id:'f1'}];
  assert.deepEqual(holdFlowLink({hold:hold(),flows,user:attendant,modules,profile}),{page:'inbox',flowId:'f1'});
  assert.equal(holdFlowLink({hold:hold(),flows:[],user:attendant,modules,profile}),null,'o servidor não enviou o pedido a este perfil');
  assert.equal(holdFlowLink({hold:hold(),flows:undefined,user:attendant,modules,profile}),null);
  assert.equal(holdFlowLink({hold:hold({id:'outro'}),flows,user:attendant,modules,profile}),null);
});

test('the Agenda shows a hold as a provisional card without any appointment action, and the counts keep it apart',()=>{
  const main=read('main.jsx'),css=read('kodex-theme.css');
  const card=/const holdCard=[\s\S]*?const appointmentCard=/.exec(main)?.[0]||'';
  assert.ok(card.includes('agenda-hold')&&card.includes('holdBadgeText(h,d.today)')&&card.includes('HOLD_WAITING_TEXT')&&card.includes('hold-code')&&card.includes('<Clock')&&card.includes('<Hourglass'),'selo, código, texto de espera e ícones');
  assert.ok(card.includes('openFlow(link)')&&card.includes('Abrir pedido'),'o atalho abre o pedido');
  for(const forbidden of ['Reagendar','Concluir','Cancelar','openBooking','draggable','onDrag','/appointments','PATCH'])assert.ok(!card.includes(forbidden),'o cartão provisório não tem '+forbidden);
  assert.ok(main.includes('provisionalCount(holds.length)')&&main.includes("rows.length} {rows.length===1?'agendamento':'agendamentos'}"),'o contador de agendamentos não soma as reservas');
  assert.ok(main.includes('provisionalHolds(filter(d.holds||[])'),'o filtro real/demonstração vale para as reservas, como para os agendamentos');
  assert.ok(main.includes("title:'Provisórios'")&&main.includes('holds.length?[statusColumns[0]'),'a coluna aparece só quando há reservas');
  assert.ok(/\.agenda-card\.agenda-hold\{[^}]*dashed/.test(css),'borda tracejada');
  assert.ok(read('Overview.jsx').includes('provisionalCount(holdsToday.length)')&&read('Overview.jsx').includes('Ainda não são agendamentos confirmados'),'o resumo da operação mostra as reservas à parte');
  assert.ok(read('Overview.jsx').includes("today=appointments.filter(a=>a.day===d.today&&a.status==='confirmed')"),'os confirmados de hoje continuam vindo só de appointments');
});

test('the service flow screen shows the code, the reserved time and its end, and can highlight the request the Agenda opened',()=>{
  const flow=read('ServiceFlow.jsx'),components=read('components.jsx'),main=read('main.jsx');
  assert.ok(flow.includes('flowHold as HOLD_FLOW_STATE')&&flow.includes('"Pedido ",e.code')&&flow.includes('HOLD_FLOW_LINES'));
  assert.ok(flow.includes('focusFlow:HOLD_FOCUS_FLOW')&&flow.includes('"flow-"+e.id')&&components.includes('rowAttrs'));
  assert.ok(main.includes('openFlow:link=>{setFocusFlow(link.flowId);go(link.page);}'));
  assert.ok(!flow.includes('cliente ainda não avisado'));
});

// WCAG contrast of the colours the hold uses, read from the theme file, in both themes.
const channel=value=>{const v=value/255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);};
const luminance=hex=>{const n=parseInt(hex.slice(1),16);return 0.2126*channel(n>>16&255)+0.7152*channel(n>>8&255)+0.0722*channel(n&255);};
const ratio=(a,b)=>{const [x,y]=[luminance(a),luminance(b)].sort((p,q)=>q-p);return (x+.05)/(y+.05);};
const tokens=block=>Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})\s*;/g)].map(m=>[m[1],m[2]]));

test('the hold card and the request list keep 4.5:1 in the dark and in the light theme, with text and icon besides colour',()=>{
  const css=read('kodex-theme.css');
  const dark=tokens(/:root\{([\s\S]*?)\n\}/.exec(css)[1]),light={...dark,...tokens(/:root\[data-theme="light"\]\{([\s\S]*?)\n\}/.exec(css)[1])};
  for(const [name,theme] of [['escuro',dark],['claro',light]]){
    assert.ok(theme['hold-bg'],'--hold-bg no tema '+name);
    for(const [fg,bg] of [['warn','hold-bg'],['text','hold-bg'],['text-2','hold-bg'],['lime','hold-bg'],['warn','bg-surface'],['lime','bg-surface'],['text-2','bg-surface']])assert.ok(ratio(theme[fg],theme[bg])>=4.5,`${fg} sobre ${bg} no tema ${name}: ${ratio(theme[fg],theme[bg]).toFixed(2)}`);
  }
  assert.ok(/\.hold-badge\{[^}]*border:1px solid var\(--warn\)[^}]*color:var\(--warn\)/.test(css));
});