import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {OVERDUE_PENDING_TEXT,OVERDUE_TEXT,STOCK_CHECK_HINT,STOCK_CHECK_LABEL,STOCK_HOLD_DEFAULT,STOCK_HOLD_HINT,STOCK_HOLD_MAX,STOCK_HOLD_MIN,STOCK_TIMEOUT_HINT,flowNotification,flowTimeout,prioritizeFlows,requiresStockCheck,sortNotifications,stockCheckTag,validateStockHold,validateStockTimeout} from '../src/stockCheck.js';

const read=file=>fs.readFileSync(new URL('../src/'+file,import.meta.url),'utf8');

test('a service asks for the stock check only when the server flag is on (0/1 or boolean); new services default to off',()=>{
  for(const on of [1,true,'1'])assert.equal(requiresStockCheck({requires_stock_check:on}),true,String(on));
  for(const off of [0,false,null,undefined,'0','',NaN])assert.equal(requiresStockCheck({requires_stock_check:off}),false,String(off));
  assert.equal(requiresStockCheck(undefined),false);
  assert.equal(requiresStockCheck({}),false);
  assert.deepEqual(stockCheckTag({requires_stock_check:1}),{on:true,text:'Conferência de estoque'});
  assert.deepEqual(stockCheckTag({requires_stock_check:0}),{on:false,text:'Agenda direto'});
  assert.deepEqual(stockCheckTag({}),{on:false,text:'Agenda direto'});
});

test('the catalogue form offers the switch (off for a new service) and sends the boolean',()=>{
  const catalog=read('ServiceCatalog.jsx'),forms=read('components.jsx');
  assert.equal(STOCK_CHECK_LABEL,'Exige conferência de estoque pela equipe');
  assert.equal(STOCK_CHECK_HINT,'Ligue só para serviços com peça ou compatibilidade (ex.: troca de óleo, pneus). Desligado, a Lara agenda direto, sem esperar o atendente.');
  assert.ok(catalog.includes("key:'requires_stock_check',label:STOCK_CHECK_LABEL,type:'switch',hint:STOCK_CHECK_HINT"),'o formulário tem o interruptor');
  assert.ok(catalog.includes('{active:true,duration:60}'),'serviço novo começa sem requires_stock_check (desligado)');
  assert.ok(forms.includes("f.type==='checkbox'||f.type==='switch')data[f.key]=data[f.key]==='on'"),'o formulário envia boolean, nunca "on"');
  assert.ok(catalog.includes('stockCheckTag(s)'),'a lista mostra o selo');
  assert.ok(!/recurso/i.test(catalog));
});

test('the deadline accepts whole minutes from 5 to 1440 only',()=>{
  for(const ok of [5,30,1440,'5','1440',' 60 '])assert.equal(validateStockTimeout(ok),'',String(ok));
  for(const bad of [4,1441,0,-1,30.5,'abc','',' ',null,undefined,NaN,Infinity,'30.5'])assert.notEqual(validateStockTimeout(bad),'',String(bad));
  assert.match(validateStockTimeout(4),/entre 5 e 1440 minutos/);
  assert.match(validateStockTimeout(30.5),/número inteiro/);
  assert.match(validateStockTimeout(''),/Informe/);
});

test('the master settings form sends the deadline only when it changed and keeps it out of the manager page',()=>{
  const forms=read('MasterForms.jsx'),company=read('Company.jsx'),master=read('MasterCompany.jsx');
  assert.ok(/SETTING_KEYS=\[[^\]]*'stockCheckTimeoutMinutes'/.test(forms),'o prazo entra no patch só quando muda');
  assert.ok(forms.includes('label="Prazo da conferência de estoque (minutos)"'));
  assert.equal(STOCK_TIMEOUT_HINT,'Depois deste prazo a equipe é alertada no painel.');
  assert.ok(!/cliente|Lara/.test(STOCK_TIMEOUT_HINT),'o prazo de conferência só alerta a equipe: o cliente é avisado quando a reserva vence');
  assert.ok(forms.includes('validateStockTimeout(patch.stockCheckTimeoutMinutes)'));
  assert.ok(master.includes('data.stockCheckTimeoutMinutes'),'o formulário é recriado com o valor salvo');
  assert.ok(!/stockCheck|stockHold/i.test(company),'a página Empresa do gerente não tem os prazos');
});

test('the reservation time accepts whole minutes from 30 to 1440 only (default 120)',()=>{
  assert.deepEqual([STOCK_HOLD_MIN,STOCK_HOLD_MAX,STOCK_HOLD_DEFAULT],[30,1440,120]);
  for(const ok of [30,120,1440,'30','1440',' 90 '])assert.equal(validateStockHold(ok),'',String(ok));
  for(const bad of [29,1441,0,-1,120.5,'abc','',' ',null,undefined,NaN,Infinity,'120.5'])assert.notEqual(validateStockHold(bad),'',String(bad));
  assert.equal(validateStockHold(29),'O prazo de reserva do horário deve ficar entre 30 e 1440 minutos.');
  assert.equal(validateStockHold(1441),'O prazo de reserva do horário deve ficar entre 30 e 1440 minutos.');
  assert.equal(validateStockHold(120.5),'O prazo de reserva do horário deve ser um número inteiro de minutos.');
  assert.equal(validateStockHold(''),'Informe o prazo de reserva do horário em minutos.');
  // The conferência deadline keeps its own range (5 to 1440) and messages.
  assert.equal(validateStockTimeout(5),'');
  assert.equal(validateStockTimeout(4),'O prazo da conferência de estoque deve ficar entre 5 e 1440 minutos.');
});

test('the master settings form has the reservation field next to the deadline, sends it only when changed and the server schema agrees',()=>{
  const forms=read('MasterForms.jsx'),master=read('MasterCompany.jsx');
  assert.equal(STOCK_HOLD_HINT,'Quanto tempo o horário fica reservado enquanto a equipe confere o estoque. Ao vencer, a Lara libera o horário e avisa o cliente.');
  assert.ok(/SETTING_KEYS=\[[^\]]*'stockHoldMinutes'/.test(forms),'a reserva entra no patch só quando muda');
  assert.ok(forms.includes('label="Prazo de reserva do horário (minutos)"')&&forms.includes('STOCK_HOLD_HINT'));
  assert.ok(forms.includes('validateStockHold(patch.stockHoldMinutes)'));
  assert.ok(forms.indexOf('label="Prazo da conferência de estoque (minutos)"')<forms.indexOf('label="Prazo de reserva do horário (minutos)"'),'a reserva fica ao lado do prazo de conferência');
  assert.ok(master.includes('data.stockHoldMinutes'),'o formulário é recriado com o valor salvo');
  const server=fs.readFileSync(new URL('../server/master-admin.js',import.meta.url),'utf8');
  assert.ok(server.includes('stockHoldMinutes:z.number().int().min(30).max(1440)'),'o servidor recusa o que o formulário recusa');
});

test('a hold that expired is flagged as customer-informed even without the older field, and the bell item carries the request code and the reservation',()=>{
  const base={id:'f9',status:'stock_pending',service_name:'Troca de óleo',customer:'Bia',code:'PD-ABC12345',updated_at:'2026-12-12T10:00:00.000Z'};
  const expired={...base,hold_state:'expired',hold_notified_at:'2026-12-12T12:00:00.000Z'};
  assert.deepEqual(flowTimeout(expired),{informed:true,waiting:false,text:'Prazo vencido — cliente já avisado',detail:''},'reserva vencida: o cliente foi avisado');
  assert.equal(flowTimeout({...expired,wait_reply_at:'2026-12-12T12:05:00.000Z'}).waiting,true);
  assert.equal(flowTimeout({...base,hold_state:'active'}),null,'reserva vigente, sem alerta: sem selo');
  assert.equal(OVERDUE_PENDING_TEXT,'Prazo vencido — equipe alertada','o limiar de 30 minutos só alerta a equipe');
  assert.equal(flowTimeout({...base,timed_out_at:'2026-12-12T10:30:00.000Z'}).text,'Prazo vencido — equipe alertada');
  assert.equal(flowNotification(expired).detail,'PD-ABC12345 · Troca de óleo · Bia');
  assert.equal(flowNotification(expired).at,'2026-12-12T12:00:00.000Z');
  const held={...base,hold_state:'active',hold_day:'2026-12-13',hold_start:540,hold_end:600,hold_until:'2026-12-12T15:30:00.000Z',hold_active:true};
  const item=flowNotification(held,Date.parse('2026-12-12T13:30:00.000Z'));
  assert.equal(item.title,'Conferir estoque (atendente humano)');
  assert.equal(item.detail,'PD-ABC12345 · Troca de óleo · Bia · reservado até 12:30','12:30 em Brasília (UTC-3)');
  assert.equal(flowNotification(held,Date.parse('2026-12-12T16:00:00.000Z')).detail,'PD-ABC12345 · Troca de óleo · Bia','reserva vencida: não promete horário');
});

test('a flow past its deadline is flagged only while it still waits for the human check',()=>{
  const late={status:'stock_pending',timed_out_at:'2026-12-12T10:30:00.000Z',timeout_informed_at:'2026-12-12T10:31:00.000Z'};
  assert.deepEqual(flowTimeout(late),{informed:true,waiting:false,text:'Prazo vencido — cliente já avisado',detail:''});
  assert.equal(OVERDUE_TEXT,'Prazo vencido — cliente já avisado');
  assert.deepEqual(flowTimeout({...late,timeout_informed_at:null}),{informed:false,waiting:false,text:OVERDUE_PENDING_TEXT,detail:''});
  assert.equal(OVERDUE_PENDING_TEXT,'Prazo vencido — equipe alertada');
  assert.equal(flowTimeout({...late,wait_reply_at:'2026-12-12T10:40:00.000Z'}).waiting,true,'AGUARDAR depois do aviso');
  assert.equal(flowTimeout({...late,wait_reply_at:'2026-12-12T10:20:00.000Z'}).waiting,false,'AGUARDAR antes do aviso não conta');
  assert.equal(flowTimeout({status:'stock_pending',timed_out_at:null}),null);
  assert.equal(flowTimeout({status:'awaiting_booking',timed_out_at:late.timed_out_at}),null,'liberado ou encerrado: sem selo');
  assert.equal(flowTimeout(undefined),null);
});

test('overdue flows come first in the list without reshuffling the rest',()=>{
  const late={status:'stock_pending',timed_out_at:'2026-12-12T10:30:00.000Z'};
  const flows=[{id:'a',status:'stock_pending'},{id:'b',...late},{id:'c',status:'in_service'},{id:'d',...late}];
  assert.deepEqual(prioritizeFlows(flows).map(f=>f.id),['b','d','a','c']);
  assert.deepEqual(flows.map(f=>f.id),['a','b','c','d'],'a lista original não é alterada');
  assert.deepEqual(prioritizeFlows([]),[]);
});

test('the bell item of an overdue flow is urgent and replaces the ordinary one; the list puts urgent items first',()=>{
  const ordinary={id:'f2',status:'stock_pending',service_name:'Pneus',customer:'Ana',updated_at:'2026-12-12T11:00:00.000Z'};
  const late={id:'f1',status:'stock_pending',service_name:'Troca de óleo',customer:'João',updated_at:'2026-12-12T08:00:00.000Z',timed_out_at:'2026-12-12T08:40:00.000Z',timeout_informed_at:'2026-12-12T08:41:00.000Z'};
  assert.deepEqual(flowNotification(ordinary),{key:'review:f2',page:'inbox',title:'Conferir estoque (atendente humano)',detail:'Pneus · Ana',at:ordinary.updated_at});
  const urgent=flowNotification(late);
  assert.deepEqual(urgent,{key:'timeout:f1:informed',page:'inbox',urgent:true,title:'Prazo vencido — cliente já avisado',detail:'Troca de óleo · João',at:late.timed_out_at});
  assert.equal(flowNotification({...late,timeout_informed_at:null}).key,'timeout:f1:pending','um aviso novo quando o cliente é avisado');
  assert.match(flowNotification({...late,wait_reply_at:'2026-12-12T09:00:00.000Z'}).detail,/pediu para aguardar/);
  const items=[{key:'unread:c1:2',at:'2026-12-12T12:00:00.000Z'},flowNotification(ordinary),urgent];
  assert.deepEqual(sortNotifications(items).map(i=>i.key),['timeout:f1:informed','unread:c1:2','review:f2']);
  assert.deepEqual(sortNotifications([{key:'a',at:'2'},{key:'b',at:'1',urgent:true},{key:'c',at:'3'}]).map(i=>i.key),['b','c','a']);
  assert.ok(read('Notifications.jsx').includes('items.push(flowNotification(f))')&&read('Notifications.jsx').includes("x.status==='stock_pending'&&!x.is_demo"),'o sino usa o item e continua ignorando DEMO');
});

test('the service flow screen and the bell show the overdue notice with text and icon, and the theme defines it for both themes',()=>{
  const flow=read('ServiceFlow.jsx'),bell=read('Notifications.jsx'),css=read('kodex-theme.css');
  assert.ok(flow.includes('prioritizeFlows as PF')&&flow.includes('flowTimeout as FT')&&flow.includes('"urgent-tag"'));
  assert.ok(bell.includes("(item.urgent?' urgent':'')"));
  assert.ok(/\.urgent-tag\{[^}]*var\(--danger\)/.test(css)&&/:root\[data-theme="light"\] \.urgent-tag/.test(css));
});
