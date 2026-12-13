import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {auditLabel,auditActor,auditDetail,groupAudit} from '../src/auditLabels.js';
import {labelNames,UNNAMED_LABEL,isUnnamed} from '../src/names.js';
import {renderSignup,signupHeaders} from '../server/signup.js';

const serverDir=path.resolve('server');

test('every audit event the server can write has a plain-language label',()=>{
  const codes=new Set();
  for(const file of fs.readdirSync(serverDir).filter(f=>f.endsWith('.js'))){
    const source=fs.readFileSync(path.join(serverDir,file),'utf8');
    for(const m of source.matchAll(/audit\((?:req|actor|userId|row\.user_id|u\.id|'[a-z]+'|[a-zA-Z.]+),\s*(?:[a-z]+\?\s*)?'([a-z_]+)'/g))codes.add(m[1]);
    for(const m of source.matchAll(/audit\([^)]*?,\s*'([a-z_]+_(?:by_console|failed|unresolved|fallback))'/g))codes.add(m[1]);
    // The same calls written with double quotes (service-flow.js is kept in that style): audit("system","service_stock_timeout",id).
    for(const m of source.matchAll(/audit\(\s*[^,()]+,\s*"([a-z_]+)"/g))codes.add(m[1]);
  }
  codes.delete('appointment_');codes.delete('order_');codes.delete('assistant_');codes.delete('service_flow_');
  const missing=[...codes].filter(code=>auditLabel(code)==='Evento do sistema');
  assert.deepEqual(missing,[],'eventos sem tradução: '+missing.join(', '));
  assert.equal(auditLabel('whatsapp_phone_unresolved'),'Número de WhatsApp não identificado');
  assert.equal(auditLabel('user_deleted_by_console'),'Usuário removido pelo painel do servidor');
  assert.equal(auditLabel('order_ready'),'Ordem de serviço: Pronta para retirada');
  assert.equal(auditLabel('algo_novo'),'Evento do sistema');
});

test('the stock check and every service flow step have their own plain label, and the master deadline field is named in the trail',()=>{
  assert.equal(auditLabel('service_stock_timeout'),'Prazo da conferência de estoque vencido');
  assert.notEqual(auditLabel('service_stock_review'),'Evento do sistema');
  // service-flow.js writes audit(...,"service_flow_"+action): every action the route accepts needs its own label.
  const flow=fs.readFileSync(path.join(serverDir,'service-flow.js'),'utf8');
  const actions=/enum\(\[("start"[^\]]*)\]/.exec(flow);
  assert.ok(actions,'a lista de ações do fluxo de serviço mudou: atualize este teste');
  const names=[...actions[1].matchAll(/"([a-z]+)"/g)].map(m=>m[1]);
  assert.ok(names.length>=6,'ações do fluxo: '+names.join(', '));
  for(const name of names)assert.notEqual(auditLabel('service_flow_'+name),'Evento do sistema','service_flow_'+name);
  assert.equal(auditLabel('service_flow_novo_passo'),'Etapa do serviço registrada pela equipe');
  assert.equal(auditDetail('settings_saved','stockCheckTimeoutMinutes'),'Campos alterados: Prazo da conferência de estoque');
  assert.equal(auditDetail('settings_saved','reminderHours,stockCheckTimeoutMinutes'),'Campos alterados: Aviso antes do agendamento, Prazo da conferência de estoque');
});

test('the provisional hold has a plain label for every code the server writes, under one prefix rule',async()=>{
  const {HOLD_AUDIT_CODES}=await import('../server/booking-hold.js');
  const expected={
    service_hold_created:'Horário reservado provisoriamente',
    service_hold_expired:'Reserva do horário vencida',
    service_hold_confirmed:'Lara confirmou o agendamento após a conferência',
    service_hold_released:'Reserva liberada',
    service_hold_slot_lost:'Horário não estava mais disponível na liberação'
  };
  assert.deepEqual([...HOLD_AUDIT_CODES].sort(),Object.keys(expected).sort(),'o servidor passou a gravar outro código de reserva: dê um rótulo a ele');
  for(const [code,label] of Object.entries(expected))assert.equal(auditLabel(code),label,code);
  assert.notEqual(auditLabel('service_hold_novo'),'Evento do sistema','um código novo com o prefixo continua legível');
  assert.equal(auditLabel('service_hold'),'Evento do sistema','sem o sublinhado final não é uma reserva');
  assert.equal(auditDetail('settings_saved','stockHoldMinutes'),'Campos alterados: Prazo de reserva do horário');
  assert.equal(auditDetail('settings_saved','stockCheckTimeoutMinutes,stockHoldMinutes'),'Campos alterados: Prazo da conferência de estoque, Prazo de reserva do horário');
});

test('the hours and closed-dates events keep the plain label and show the readable change, never an identifier',()=>{
  assert.equal(auditLabel('settings_saved'),'Configurações salvas');
  // The server writes these prefixes in `entity` of settings_saved; the trail reads them as they are.
  const app=fs.readFileSync(path.join(serverDir,'app.js'),'utf8');
  for(const prefix of ['Horário de funcionamento: ','Datas fechadas: '])assert.ok(app.includes(`'${prefix}'`),'o servidor deixou de escrever "'+prefix+'"');
  assert.equal(auditDetail('settings_saved','Horário de funcionamento: Seg a sex, 08:00–18:00; sáb e dom fechado'),'Horário de funcionamento: Seg a sex, 08:00–18:00; sáb e dom fechado');
  assert.equal(auditDetail('settings_saved','Datas fechadas: nenhuma'),'Datas fechadas: nenhuma');
  assert.equal(auditDetail('settings_saved','businessHours,closedDates'),'Campos alterados: Horário de funcionamento, Datas fechadas');
  assert.equal(auditDetail('settings_saved','7b0c2f9e-1111-4222-8333-944455556666'),'');
  assert.equal(auditDetail('user_created','Horário de funcionamento: x'),'');
});

test('repeated audit events collapse into one row with a counter, keeping the original codes',()=>{
  const rows=[
    {id:'5',action:'whatsapp_phone_unresolved',actor:'system',created_at:'2026-12-09T12:00:00Z'},
    {id:'4',action:'whatsapp_phone_unresolved',actor:'system',created_at:'2026-12-09T11:00:00Z'},
    {id:'3',action:'whatsapp_phone_unresolved',actor:'system',created_at:'2026-12-09T10:00:00Z'},
    {id:'2',action:'settings_saved',actor:'u1',created_at:'2026-12-09T09:00:00Z'},
    {id:'1',action:'whatsapp_phone_unresolved',actor:'system',created_at:'2026-12-09T08:00:00Z'}
  ];
  const groups=groupAudit(rows);
  assert.deepEqual(groups.map(g=>[g.action,g.count]),[['whatsapp_phone_unresolved',3],['settings_saved',1],['whatsapp_phone_unresolved',1]]);
  assert.equal(groups[0].since,'2026-12-09T10:00:00Z');
  assert.equal(auditActor('u1',[{id:'u1',name:'Ana'}]),'Ana');
  assert.equal(auditActor('system'),'Sistema');
  assert.equal(auditActor('customer:abc'),'Cliente');
});

test('customers stored with their phone as name are shown as "Cliente sem nome" everywhere',()=>{
  assert.equal(isUnnamed('5561982775972'),true);
  assert.equal(isUnnamed('+55 (61) 98277-5972'),true);
  assert.equal(isUnnamed('Cliente Real'),false);
  assert.equal(isUnnamed('Moto 125'),false);
  const state={customers:[{id:'a',name:'5561982775972',phone:'5561982775972'},{id:'b',name:'Maria Souza',phone:'5511999999999'}],
    appointments:[{id:'1',customer_id:'a',customer:'5561982775972'},{id:'2',customer_id:'b',customer:'Maria Souza'}],
    conversations:[{id:'c1',customer_id:'a',customer:'5561982775972',phone:'5561982775972'}],modules:['inbox']};
  const out=labelNames(state);
  assert.equal(out.customers[0].name,UNNAMED_LABEL);
  assert.equal(out.customers[0].phone,'5561982775972','o telefone continua como dado secundário');
  assert.equal(out.customers[1].name,'Maria Souza');
  assert.equal(out.appointments[0].customer,UNNAMED_LABEL);
  assert.equal(out.appointments[1].customer,'Maria Souza');
  assert.equal(out.conversations[0].customer,UNNAMED_LABEL);
  assert.deepEqual(out.modules,['inbox']);
  assert.equal(state.customers[0].name,'5561982775972','o dado original não é alterado');
});

test('the public signup page allows only its own theme script and offers a single theme button',()=>{
  const html=renderSignup({trialDays:7}),csp=signupHeaders['Content-Security-Policy'];
  const script=/<script>([\s\S]*?)<\/script>/.exec(html)[1];
  assert.ok(csp.includes(`'sha256-${createHash('sha256').update(script).digest('base64')}'`),'o hash da política deve ser o do script embutido');
  assert.equal([...html.matchAll(/<script/g)].length,1);
  assert.equal([...html.matchAll(/id="theme-toggle"/g)].length,1);
  assert.ok(html.includes('data-theme="dark"'),'o tema padrão é escuro');
  assert.ok(html.includes(':root[data-theme="light"]'));
  assert.ok(!/default-src (?!'none')/.test(csp));
});
