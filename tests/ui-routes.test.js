import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMasterPath,masterPath,isValidId,seg,MASTER_HOME} from '../src/masterRoutes.js';
import {safeUrl} from '../src/safeUrl.js';
import {isUnnamed,labelNames,UNNAMED_LABEL} from '../src/names.js';
import {getTheme,setTheme,toggleTheme} from '../src/theme.js';
import {auditLabel,auditActor,auditDetail,groupAudit} from '../src/auditLabels.js';
import {can,roleOf,ROLE_LABELS,ordersPageAvailable,catalogOnCompany,exportAvailable} from '../src/permissions.js';
import {ROUTES,pageFromPath,pathFor} from '../src/routes.js';
import {COMPANY_KEYS,HOURS_KEYS,companyPayload,validateCompany,formatClock,hoursForm,hoursPayload,parseClock} from '../src/companyForm.js';
import {api,failureMessage,fileNameFrom,downloadFile} from '../src/api.js';
import fs from 'node:fs';

const read=name=>fs.readFileSync(new URL('../src/'+name,import.meta.url),'utf8');

const UUID='3f2b8c1e-5a47-4d1b-9c0e-6a1d2b3c4d5e',BOT='0b9d7a52-1c3e-4f60-8a9b-7c6d5e4f3a2b';

test('master routes: every known path resolves and unknown or malformed ones are notfound',()=>{
  assert.deepEqual(parseMasterPath('/master'),{name:'workshops',nav:'workshops'});
  assert.deepEqual(parseMasterPath('/master/'),{name:'workshops',nav:'workshops'});
  assert.deepEqual(parseMasterPath('/master/empresas'),{name:'workshops',nav:'workshops'});
  assert.deepEqual(parseMasterPath('/master/empresas/'),{name:'workshops',nav:'workshops'});
  assert.equal(parseMasterPath('/master/cobrancas').name,'charges');
  assert.equal(parseMasterPath('/master/planos').name,'plans');
  assert.deepEqual(parseMasterPath('/master/empresas/'+UUID),{name:'company',nav:'workshops',id:UUID,tab:'summary'});
  assert.equal(parseMasterPath('/master/empresas/legacy').id,'legacy');
  assert.equal(parseMasterPath(`/master/empresas/${UUID}/bots`).tab,'bots');
  assert.equal(parseMasterPath(`/master/empresas/${UUID}/integracoes`).tab,'integrations');
  assert.deepEqual(parseMasterPath(`/master/empresas/${UUID}/bots/${BOT}/chaves`),{name:'keys',nav:'workshops',id:UUID,botId:BOT});
  for(const bad of [
    '/master/outra','/master/cobrancas/x','/master/planos/x','/master/empresas/'+UUID+'/x',
    `/master/empresas/${UUID}/bots/${BOT}`,`/master/empresas/${UUID}/bots/${BOT}/chaves/extra`,
    `/master/empresas/${UUID}/integracoes/extra`,`/master/empresas/${UUID}/bots/extra/chaves/y/z`,
    '/master/empresas/..%2Fplanos','/master/empresas/%2e%2e','/master/empresas/a b','/master/empresas/'+'a'.repeat(65),
    `/master/empresas/${UUID}/bots/${'<x>'}/chaves`,'/masterx','/other'
  ])assert.equal(parseMasterPath(bad).name,'notfound',bad);
});

test('master routes: ids are validated and encoded before they reach a URL or an API path',()=>{
  assert.ok(isValidId(UUID)&&isValidId('legacy'));
  for(const bad of ['','-a','a/b','a?b','a#b','..','a b','<script>',null,undefined,5])assert.equal(isValidId(bad),false,String(bad));
  assert.equal(seg('a/b?c=1'),'a%2Fb%3Fc%3D1');
  assert.equal(masterPath.company('a/b'),'/master/empresas/a%2Fb');
  assert.equal(masterPath.keys(UUID,BOT),`/master/empresas/${UUID}/bots/${BOT}/chaves`);
  assert.equal(parseMasterPath(masterPath.keys(UUID,BOT)).name,'keys');
  assert.equal(MASTER_HOME,'/master/empresas');
});

test('master routes: users, configuration, learning and activity have their own deep-linkable tab',()=>{
  const tabs={usuarios:'users',configuracao:'settings',aprendizado:'learning',atividade:'activity'};
  for(const [segment,tab] of Object.entries(tabs)){
    assert.deepEqual(parseMasterPath(`/master/empresas/${UUID}/${segment}`),{name:'company',nav:'workshops',id:UUID,tab},segment);
    assert.deepEqual(parseMasterPath(`/master/empresas/${UUID}/${segment}/`),{name:'company',nav:'workshops',id:UUID,tab},segment+'/');
    assert.deepEqual(parseMasterPath(`/master/empresas/legacy/${segment}`),{name:'company',nav:'workshops',id:'legacy',tab},'legacy '+segment);
    assert.equal(parseMasterPath(`/master/empresas/${UUID}/${segment}/extra`).name,'notfound',segment+'/extra');
    assert.equal(parseMasterPath(`/master/empresas/${UUID}/${segment}/${BOT}/chaves`).name,'notfound',segment+' as a bot area');
    assert.equal(parseMasterPath(`/master/empresas/${'a b'}/${segment}`).name,'notfound','invalid id on '+segment);
    assert.equal(parseMasterPath(`/master/empresas/..%2Fplanos/${segment}`).name,'notfound','traversal id on '+segment);
  }
  assert.equal(masterPath.users(UUID),`/master/empresas/${UUID}/usuarios`);
  assert.equal(masterPath.settings(UUID),`/master/empresas/${UUID}/configuracao`);
  assert.equal(masterPath.learning(UUID),`/master/empresas/${UUID}/aprendizado`);
  assert.equal(masterPath.activity(UUID),`/master/empresas/${UUID}/atividade`);
  assert.equal(masterPath.users('a/b'),'/master/empresas/a%2Fb/usuarios');
  // Every generated path parses back to the tab it was built for.
  for(const [builder,tab] of [['users','users'],['settings','settings'],['learning','learning'],['activity','activity'],['bots','bots'],['integrations','integrations']])
    assert.equal(parseMasterPath(masterPath[builder](UUID)).tab,tab,builder);
  // Inherited object keys are never tab names.
  for(const bad of ['constructor','__proto__','toString','hasOwnProperty','valueOf'])assert.equal(parseMasterPath(`/master/empresas/${UUID}/${bad}`).name,'notfound',bad);
  // The existing tabs keep their URLs.
  assert.equal(parseMasterPath(`/master/empresas/${UUID}`).tab,'summary');
  assert.equal(masterPath.bots(UUID),`/master/empresas/${UUID}/bots`);
  assert.equal(masterPath.integrations(UUID),`/master/empresas/${UUID}/integracoes`);
});

test('audit trail: the new events have workshop-language labels and the actor name comes from the master panel',()=>{
  assert.equal(auditLabel('user_role_changed'),'Perfil de usuário alterado');
  assert.equal(auditLabel('user_password_reset'),'Senha de usuário redefinida pelo painel');
  assert.equal(auditLabel('setup_completed'),'Primeiro acesso concluído (gerente da oficina criado)');
  assert.equal(auditLabel('learning_review_approved'),'Orientação da assistente aprovada');
  assert.equal(auditLabel('something_unknown'),'Evento do sistema');
  assert.equal(auditActor('abc',[],'Ana (KodeX)'),'Ana (KodeX)');
  assert.equal(auditActor('abc',[{id:'abc',name:'Maria'}],'Ana (KodeX)'),'Maria');
  assert.equal(auditActor('abc',[],'abc'),'Usuário removido');
  assert.equal(auditActor('abc'),'Usuário removido');
  assert.equal(auditActor('system',[],'system'),'Sistema');
  assert.equal(auditActor('customer:1',[],'customer:1'),'Cliente');
  assert.equal(auditActor('',[],''),'Sistema');
  const rows=groupAudit([{action:'settings_saved',actor:'u1',created_at:'2026-01-02'},{action:'settings_saved',actor:'u1',created_at:'2026-01-01'},{action:'user_created',actor:'u1',created_at:'2026-01-01'}]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].count,2);
  assert.equal(rows[0].since,'2026-01-01');
});

test('safeUrl accepts only https and same-site paths',()=>{
  assert.equal(safeUrl('https://pay.example.com/x?a=1'),'https://pay.example.com/x?a=1');
  assert.equal(safeUrl('/w/oficina/ativar?token=abc'),'/w/oficina/ativar?token=abc');
  assert.equal(safeUrl('  /w/x  '),'/w/x');
  for(const bad of ['javascript:alert(1)','JaVaScRiPt:alert(1)','data:text/html,<b>x</b>','http://insecure.example.com','//evil.example.com','/\\evil.example.com','https://','ftp://x.example.com','vbscript:x','','   ',null,undefined,42,{},'/ok\u0000bad','https://x.example.com/\nSet','relative/path'])
    assert.equal(safeUrl(bad),null,String(bad));
  assert.equal(safeUrl('/relative',{allowRelative:false}),null);
  assert.equal(safeUrl('https://accounts.google.com/o/oauth2/auth?x=1',{allowRelative:false}),'https://accounts.google.com/o/oauth2/auth?x=1');
  assert.equal(safeUrl('x'.repeat(3000)),null);
});

test('unnamed customers: only phone-like names (8+ digits) are relabelled',()=>{
  for(const phone of ['5561999999999','+55 (61) 99999-9999','61 9999-9999','12345678'])assert.equal(isUnnamed(phone),true,phone);
  for(const name of ['1234567','12 34','2000','(...)','........','João 12345678','Moto 2000 Lda','',null,undefined])assert.equal(isUnnamed(name),false,String(name));
  const state=labelNames({customers:[{id:'c1',name:'5561999999999',phone:'5561999999999'},{id:'c2',name:'Maria',phone:'1'}],conversations:[{id:'v1',customer_id:'c1',customer:'5561999999999',phone:'5561999999999'},{id:'v2',customer_id:'c2',customer:'Maria'}]});
  assert.equal(state.customers[0].name,UNNAMED_LABEL);
  assert.equal(state.conversations[0].customer,UNNAMED_LABEL);
  assert.equal(state.conversations[0].customer_unnamed,true);
  assert.equal(state.conversations[0].phone,'5561999999999');
  assert.equal(state.conversations[1].customer,'Maria');
});

test('AI configuration lives only in the master panel: the workshop settings screen never reads or sends it',()=>{
  const source=fs.readFileSync(new URL('../src/settings.jsx',import.meta.url),'utf8');
  for(const field of ['aiProvider','aiModel','aiKey','hasApiKey','aiEnabled','autoReply','replyScope','testPhone','personality','AI_PROVIDERS','/ai/models','/ai/test'])assert.ok(!source.includes(field),`settings.jsx ainda cita ${field}`);
  assert.ok(!source.includes('Configurar provedor de IA'));
  assert.ok(source.includes('A assistente já vem configurada para a sua empresa.'),'texto neutro, sem bastidor do fornecedor');assert.ok(!source.includes('configurada pela KodeX no Painel mestre'));
  assert.equal(auditLabel('bot_provider_tested'),'Conexão com a IA testada');
  assert.equal(auditLabel('bot_flow_tested'),'Fluxo da assistente testado');
});

test('theme: the attribute on <html> is the source of truth, so it works when localStorage fails',()=>{
  const attrs={},root={dataset:{},setAttribute(name,value){attrs[name]=value;if(name==='data-theme')this.dataset.theme=value;}};
  const meta={content:'',setAttribute(name,value){if(name==='content')this.content=value;}};
  const events=[];
  const original=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const useStorage=value=>Object.defineProperty(globalThis,'localStorage',{value,configurable:true,writable:true});
  globalThis.document={documentElement:root,querySelector:()=>meta};
  globalThis.window={dispatchEvent:e=>events.push(e.type)};
  useStorage({getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');}});
  try{
    assert.equal(getTheme(),'dark','no attribute and no storage: dark');
    assert.equal(toggleTheme(),'light');
    assert.equal(getTheme(),'light');
    assert.equal(toggleTheme(),'dark','toggles back even though storage throws');
    assert.equal(setTheme('weird'),'dark');
    assert.equal(setTheme('light'),'light');
    assert.equal(meta.content,'#F3F5F7');
    assert.ok(events.includes('motobot-theme'));
    root.dataset.theme='';
    useStorage({getItem:()=>'light',setItem(){}});
    assert.equal(getTheme(),'light','storage is the fallback when the attribute is missing');
  }finally{
    delete globalThis.document;delete globalThis.window;
    if(original)Object.defineProperty(globalThis,'localStorage',original);else delete globalThis.localStorage;
  }
});

const profile=(role,kodex=false)=>({id:'u1',name:'Pessoa',role,kodex});
const ACTIONS=['whatsappConnect','companyView','companyEdit','activityView','serviceEdit','customerEdit','partEdit','kodexArea','frontDesk','management'];
const grants=user=>ACTIONS.filter(action=>can(user,action));

test('permissions: each profile gets exactly the actions of the product matrix',()=>{
  assert.deepEqual(grants(profile('admin',true)),ACTIONS,'KodeX: everything inside the workshop plus the KodeX area');
  assert.deepEqual(grants(profile('manager')),['whatsappConnect','companyView','companyEdit','activityView','serviceEdit','customerEdit','partEdit','frontDesk','management']);
  assert.deepEqual(grants(profile('attendant')),['whatsappConnect','companyView','serviceEdit','customerEdit','partEdit','frontDesk']);
  assert.deepEqual(grants(profile('mechanic')),['companyView']);
  assert.deepEqual(grants(profile('stock')),['companyView','partEdit']);
});

test('permissions: whatsapp, company, services, parts and the KodeX area per profile',()=>{
  for(const role of ['manager','attendant'])assert.equal(can(profile(role),'whatsappConnect'),true,role+' reads the QR code');
  for(const role of ['mechanic','stock'])assert.equal(can(profile(role),'whatsappConnect'),false,role+' does not connect WhatsApp');
  assert.equal(can(profile('admin',true),'whatsappConnect'),true);
  for(const role of ['manager','attendant'])assert.equal(can(profile(role),'whatsappConnect'),true,role+' disconnects WhatsApp too');
  for(const role of ['admin','manager','attendant','mechanic','stock'])assert.equal(can(profile(role,role==='admin'),'companyView'),true,role+' sees the company page');
  for(const role of ['attendant','mechanic','stock']){assert.equal(can(profile(role),'companyEdit'),false,role);assert.equal(can(profile(role),'activityView'),false,role);}
  for(const role of ['manager'])assert.equal(can(profile(role),'companyEdit')&&can(profile(role),'activityView'),true);
  for(const role of ['admin','manager','attendant'])assert.equal(can(profile(role,role==='admin'),'serviceEdit'),true,role+' edits services');
  for(const role of ['mechanic','stock'])assert.equal(can(profile(role),'serviceEdit'),false,role+' only reads services');
  for(const role of ['admin','manager','attendant','stock'])assert.equal(can(profile(role,role==='admin'),'partEdit'),true,role+' edits parts');
  assert.equal(can(profile('mechanic'),'partEdit'),false);
  for(const role of ['manager','attendant','mechanic','stock'])assert.equal(can(profile(role),'kodexArea'),false,role+' never sees the KodeX area');
});

test('permissions: a manager never has less than an attendant, and KodeX never less than a manager',()=>{
  const attendant=grants(profile('attendant')),manager=grants(profile('manager')),kodex=grants(profile('admin',true));
  for(const action of attendant)assert.ok(manager.includes(action),'manager lacks '+action);
  for(const action of manager)assert.ok(kodex.includes(action),'KodeX lacks '+action);
  assert.ok(manager.length>attendant.length,'the manager also has the management actions');
});

test('permissions: an admin who is not KodeX acts as manager; unknown input is denied',()=>{
  assert.equal(roleOf(profile('admin',false)),'manager');
  assert.equal(roleOf({role:'admin'}),'manager');
  assert.deepEqual(grants(profile('admin',false)),grants(profile('manager')));
  assert.equal(can(profile('admin',false),'kodexArea'),false);
  assert.equal(can(profile('admin',false),'whatsappUnlink'),false);
  assert.equal(can({role:'manager',kodex:true},'kodexArea'),true,'kodex flag from the server decides the KodeX area');
  for(const user of [null,undefined,{},{role:5},{role:'owner'},{role:'__proto__'},'admin'])for(const action of ACTIONS)assert.equal(can(user,action),false,JSON.stringify(user)+' '+action);
  for(const action of ['','nope','constructor','__proto__','toString','hasOwnProperty',null,undefined,5])assert.equal(can(profile('admin',true),action),false,String(action));
  assert.equal(ROLE_LABELS.manager,'Gerente');
  assert.equal(ROLE_LABELS.admin,'Administrador (equipe KodeX)');
  assert.equal(ROLE_LABELS.attendant,'Atendente');
});

test('routes: Empresa has its own URL, with and without a tenant prefix',()=>{
  assert.equal(ROUTES.company,'/empresa');
  assert.equal(pageFromPath('/empresa'),'company');
  assert.equal(pageFromPath('/empresa/'),'company');
  assert.equal(pageFromPath('/w/oficina/empresa','/w/oficina'),'company');
  assert.equal(pathFor('company','/w/oficina'),'/w/oficina/empresa');
  assert.equal(pageFromPath('/configuracoes'),'settings');
  assert.equal(pageFromPath('/whatsapp-ia'),'connections');
  assert.equal(pageFromPath('/servicos'),'orders');
  assert.equal(pageFromPath('/empresa/outra'),'overview');
});

test('company form: the data form sends only name, phone and address; the hours travel in their own body',()=>{
  assert.deepEqual(COMPANY_KEYS,['name','phone','address']);
  assert.deepEqual(HOURS_KEYS,['businessHours','closedDates']);
  const full={id:'x',name:'  Oficina Boa  ',phone:' 6133334444 ',address:' Rua 1 ',opening:480,closing:1080,lunchStart:720,lunchEnd:780,workingDays:[5,1,1,3],welcome:'oi',automations:true,reminderHours:5,business:{segment:'x'},profile:{},aiKey:'secret'};
  const payload=companyPayload(full);
  assert.deepEqual(Object.keys(payload),COMPANY_KEYS);
  assert.deepEqual(payload,{name:'Oficina Boa',phone:'6133334444',address:'Rua 1'});
  assert.deepEqual(full.workingDays,[5,1,1,3],'the source is not changed');
  assert.equal(companyPayload({name:null}).name,'');
  assert.deepEqual(Object.keys(hoursPayload(hoursForm({}))),HOURS_KEYS,'the hours body carries only the two hours fields');
});

test('company form: problems are reported in plain Portuguese before anything is sent',()=>{
  const ok={name:'Oficina',phone:'',address:''};
  assert.equal(validateCompany(ok),'');
  assert.match(validateCompany({...ok,name:' a '}),/nome da empresa/);
  assert.match(validateCompany({}),/nome da empresa/);
});

test('workshop screens: no leftovers of what moved to the master panel, and every label says "tipo de agendamento"',()=>{
  const read=name=>fs.readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
  const settings=read('settings.jsx');
  for(const gone of ['BusinessPanel','LearningManager','SettingsTabs','/memory','/users','/backup','/demo','Modo demonstração','Pessoas e acessos','Aprendizado da Lara'])assert.ok(!settings.includes(gone),'settings.jsx ainda cita '+gone);
  for(const kept of ['Abrir Painel mestre','Desconectar WhatsApp','/whatsapp/disconnect','ConfirmAction','/master/','Sincronizando conversas','/whatsapp/resume','Reativar atendimento','Atendimento pausado por segurança','/whatsapp/activate','Ativar atendimento','Aguardando ativação'])assert.ok(settings.includes(kept),'settings.jsx perdeu '+kept);
    // WhatsApp status truth: the screen polls the backend, surfaces poll
  // failures instead of silently going stale, accepts fresher app-state
  // status, and names every backend state explicitly.
  for(const kept of ['delay=Math.min(delay*2,15000)','pollError','pode estar desatualizado','d.whatsapp?.updatedAt','WhatsApp desconectado','Falha na conexão','Aguardando leitura do QR','Sincronizando conversas','60 segundos sem chegar nenhuma mensagem antiga','mensagens antigas já ignoradas','conversas reconhecidas'])assert.ok(settings.includes(kept),'settings.jsx perdeu status vivo: '+kept);
const apiSource=read('api.js'),mainSource=read('main.jsx');
  assert.ok(apiSource.includes('Não foi possível falar com o servidor agora'),'api.js traduz falha de rede, sem Failed to fetch cru');
  // One true message per sync path (production 22/12: the cap screen said
  // loading had finished and was still arriving at the same time), force
  // activation only as an explicit warned choice, and polling requests
  // with deadlines so a busy server cannot freeze the screen.
  for(const kept of ['syncLong','Ativar mesmo assim','force:true','continuam chegando','passaram 60 segundos sem chegar mensagem antiga','Mantenha o WhatsApp aberto no celular até terminar de sincronizar'])assert.ok(settings.includes(kept),'settings.jsx perdeu caminho de sincronização: '+kept);
  assert.ok(!settings.includes("wa.syncError?' '+wa.syncError"),'settings.jsx não mistura aviso de carregamento longo com pronto para ativar');
  assert.ok(apiSource.includes('AbortSignal.timeout'),'api.js tem prazo por requisição');
  assert.ok(mainSource.includes('loadRef'),'main.jsx não empilha cargas de /state');
  assert.ok(mainSource.includes('serverStartedAt')&&mainSource.includes('Recarregar página'),'aba antiga detecta deploy novo e pede recarregar');
for(const file of ['main.jsx','AppShell.jsx','Inbox.jsx','Overview.jsx','Notifications.jsx','settings.jsx','Company.jsx','ServiceCatalog.jsx'])assert.ok(!/canAdmin/.test(read(file)),file+' ainda usa canAdmin');
  for(const file of ['Company.jsx','ServiceCatalog.jsx','settings.jsx'])assert.ok(!/recurso/i.test(read(file)),file+' usa a palavra recurso');
  const shell=read('AppShell.jsx');
  assert.ok(shell.includes("['company','Empresa'"),'o menu tem o item Empresa');
  assert.ok(shell.includes("can(data.user,'kodexArea')")&&shell.includes("can(data.user,'whatsappConnect')"),'o menu usa as permissões por perfil');
  const company=read('Company.jsx');
  assert.ok(company.includes('As demais configurações da oficina são feitas pela KodeX'));
  assert.ok(company.includes('role="tablist"'));
  assert.ok(company.includes("can(d.user,'activityView')")&&company.includes("tab==='atividade'&&showActivity"),'a aba Atividade só existe para quem pode ver');
  assert.ok(company.includes("companyPayload(form)"),'o formulário envia só os campos permitidos');
  const catalog=read('ServiceCatalog.jsx');
  for(const route of ["'/services'","'/resources'","'/resources/'+type.id"])assert.ok(catalog.includes(route),'ServiceCatalog.jsx perdeu '+route);
  assert.ok(!/DELETE/.test(catalog),'serviços e tipos de agendamento nunca são excluídos');
  assert.ok(read('Auth.jsx').includes('o gerente da oficina'),'o texto atual da oficina permanece disponível no ramo do segmento oficina');
  assert.ok(read('Auth.jsx').includes("a equipe da ${tenant.name||(confeitaria?'confeitaria':'drogaria')}"),'o acesso da drogaria/confeitaria usa o contexto da empresa');
  assert.ok(!read('Auth.jsx').includes('Crie seu administrador'));
});

test('tenant identity: login, navigation, title and loading use the Drogaria brand/configuration',()=>{
  const read=name=>fs.readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
  const auth=read('Auth.jsx'),shell=read('AppShell.jsx'),components=read('components.jsx'),main=read('main.jsx');
  assert.ok(auth.includes('tenant.brand')&&auth.includes('brandLogo'),'login consumes the configured company logo');
  assert.ok(auth.includes("Acesso da ${tenant.name||(tenant.profile?.segment==='confeitaria'?'confeitaria':'drogaria')}")&&auth.includes("retail?'Entrar':'Entrar na oficina'"),'login labels follow tenant segment and company name');
  assert.ok(auth.includes('pedidos')||auth.includes('Pedidos, entrega e clientes'),'login copy is retail-specific');
  assert.ok(shell.includes("applyBrand({name:data.settings.name,profile,brand},{base:APP_BASE,title:`${data.settings.name}"),'tenant title updates on every page (and caches the brand for the first paint)');
  assert.ok(shell.includes('brand?.colors?.primary')&&shell.includes('brand?.colors?.accent'),'tenant palette drives the operation theme');
  assert.ok(shell.includes("profile?.segment==='drogaria'&&group.id==='shop'?'Estoque'"),'drogaria navigation uses its own group label');
  assert.ok(components.includes('Preparando ${name}')&&main.includes('tenant={session.tenant}'),'loading screen receives tenant identity');
});

test('hours: 24:00 is a real closing time (1440 minutes) in the text fields, and nothing is clamped to 23:59',()=>{
  assert.equal(formatClock(1440),'24:00');
  assert.equal(formatClock(1020),'17:00');
  assert.equal(formatClock(0),'00:00');
  assert.equal(formatClock(-5),'');
  assert.equal(formatClock(undefined),'');
  assert.equal(parseClock('24:00'),1440);
  assert.equal(parseClock('09:30'),570);
  // A day stored as closing at midnight is edited and sent back as 1440.
  const form=hoursForm({businessHours:[0,1,2,3,4,5,6].map(day=>({day,open:day!==0,opening:day===0?null:480,closing:day===0?null:1440,lunchStart:null,lunchEnd:null}))});
  assert.equal(form.days[0].closing,'24:00');
  assert.equal(hoursPayload(form).businessHours.find(entry=>entry.day===1).closing,1440);
  const company=read('Company.jsx'),master=read('MasterForms.jsx'),shared=read('BusinessHours.jsx');
  assert.ok(company.includes("from './BusinessHours'")&&master.includes("from './BusinessHours'"),'Empresa e Painel mestre usam o mesmo componente de horário');
  assert.ok(shared.includes("type:'text'")&&!shared.includes('type="time"'),'o campo de hora é texto HH:MM, para aceitar 24:00');
  assert.ok(company.includes('hoursPayload(form)')&&company.includes('companyPayload(form)'),'cada formulário envia só os seus campos');
  assert.ok(!/workingDays|lunchStart/.test(company+master),'as telas não usam mais os campos globais antigos de horário');
});

test('audit trail: the hours and closed dates changes are readable, and different changes are never merged into one row',()=>{
  const hours='Horário de funcionamento: Seg a sex, 08:00–18:00 (almoço 12:00–13:00); sáb 08:00–12:00; dom fechado';
  assert.equal(auditDetail('settings_saved',hours),hours);
  assert.equal(auditDetail('settings_saved','Datas fechadas: 25/12 (Natal), 01/01'),'Datas fechadas: 25/12 (Natal), 01/01');
  assert.equal(auditDetail('settings_saved','name,businessHours,closedDates,opening'),'Campos alterados: Nome da empresa, Horário de funcionamento, Datas fechadas');
  for(const hidden of [['settings_saved',''],['settings_saved',undefined],['settings_saved','3f2b8c1e-5a47-4d1b-9c0e-6a1d2b3c4d5e'],['settings_saved','naoExiste'],['part_saved','Horário de funcionamento: x']])assert.equal(auditDetail(...hidden),'','sem identificadores crus: '+hidden.join(' | '));
  const rows=[
    {id:'3',action:'settings_saved',actor:'u1',entity:'Datas fechadas: 25/12 (Natal)',created_at:'2026-12-09T09:00:02Z'},
    {id:'2',action:'settings_saved',actor:'u1',entity:hours,created_at:'2026-12-09T09:00:01Z'},
    {id:'1',action:'settings_saved',actor:'u1',entity:hours,created_at:'2026-12-09T09:00:00Z'}
  ];
  assert.deepEqual(groupAudit(rows).map(g=>[g.count,auditDetail(g.action,g.entity).split(':')[0]]),[[1,'Datas fechadas'],[2,'Horário de funcionamento']]);
});

test('service catalogue: the Company page offers it only where the Serviços page does not exist',()=>{
  const attendant={role:'attendant'},manager={role:'manager'},mechanic={role:'mechanic'},stock={role:'stock'},kodex={role:'admin',kodex:true};
  const full=['inbox','agenda','workshop','stock','export'],noWorkshop=['inbox','agenda','stock','export'];
  const oficina={navigation:{}},semOrders={navigation:{orders:false}};
  // The page exists: the catalogue stays there and the Company page does not repeat it.
  assert.equal(ordersPageAvailable({modules:full,profile:oficina}),true);
  for(const user of [attendant,manager,kodex])assert.equal(catalogOnCompany({user,modules:full,profile:oficina}),false);
  // No 'workshop' module, or the segment hides the page: the front desk, managers and KodeX get the tab.
  assert.equal(ordersPageAvailable({modules:noWorkshop,profile:oficina}),false);
  assert.equal(ordersPageAvailable({modules:full,profile:semOrders}),false);
  for(const user of [attendant,manager,kodex]){
    assert.equal(catalogOnCompany({user,modules:noWorkshop,profile:oficina}),true,roleOf(user));
    assert.equal(catalogOnCompany({user,modules:full,profile:semOrders}),true,roleOf(user)+' sem Serviços no segmento');
  }
  // The shop floor only reads: no tab, and a missing/unknown user never gets one.
  for(const user of [mechanic,stock,null,undefined,{}])assert.equal(catalogOnCompany({user,modules:noWorkshop,profile:semOrders}),false);
  // A stale non-KodeX 'admin' acts as manager, so it also gets the tab.
  assert.equal(catalogOnCompany({user:{role:'admin'},modules:noWorkshop,profile:oficina}),true);
  // Modules not sent yet behave like the menu: nothing is hidden.
  assert.equal(ordersPageAvailable({modules:undefined,profile:oficina}),true);
  assert.equal(catalogOnCompany({user:attendant,modules:undefined,profile:oficina}),false);
  assert.equal(catalogOnCompany(),false);
  const company=read('Company.jsx');
  assert.ok(company.includes("['servicos','Serviços']")&&company.includes('<ServiceCatalog d={d} mutate={mutate} setModal={setModal}/>'),'aba Serviços na Empresa');
  assert.ok(company.includes("tab==='servicos'&&showCatalog"),'a aba só renderiza para quem pode');
  assert.ok(read('main.jsx').includes("page==='orders'&&<ServiceCatalog {...context}/>"),'a página /servicos continua com o catálogo');
  const catalog=read('ServiceCatalog.jsx');
  for(const title of ['Serviços oferecidos','Tipos de agendamento e capacidade'])assert.ok(catalog.includes(title),title);
});

test('data export: only managers and KodeX, and only when the plan includes the export module',()=>{
  const modules=['inbox','agenda','export'];
  for(const user of [{role:'manager'},{role:'admin',kodex:true},{role:'admin'}])assert.equal(exportAvailable({user,modules}),true,roleOf(user));
  for(const user of [{role:'attendant'},{role:'mechanic'},{role:'stock'},null,undefined,{}])assert.equal(exportAvailable({user,modules}),false,String(roleOf(user)));
  for(const without of [['inbox','agenda'],[],undefined,null,'export'])assert.equal(exportAvailable({user:{role:'manager'},modules:without}),false,String(without));
  assert.equal(exportAvailable(),false);
  const company=read('Company.jsx');
  assert.ok(company.includes('exportAvailable({user:d.user,modules:d.modules})'),'o painel só aparece pela regra exportAvailable');
  assert.ok(company.includes('<DownloadLink path="/export"')&&company.includes('Exportar dados (JSON)'),'botão Exportar dados (JSON) aponta para /export');
});

test('server refusals are readable: 429 and 403 messages come from the JSON, with a fallback sentence',async()=>{
  assert.equal(failureMessage(429,{error:'Muitos backups seguidos. Aguarde alguns minutos e tente novamente.'}),'Muitos backups seguidos. Aguarde alguns minutos e tente novamente.');
  assert.match(failureMessage(429,null),/Aguarde alguns minutos/);
  assert.match(failureMessage(429,{}),/Aguarde alguns minutos/);
  assert.equal(failureMessage(403,{error:'Este módulo não está incluído no plano da oficina.'}),'Este módulo não está incluído no plano da oficina.');
  assert.equal(failureMessage(500,{}),'Não foi possível concluir.');
  assert.equal(failureMessage(500,{error:42}),'Não foi possível concluir.');
  const original=globalThis.fetch;
  try{
    // JSON body: the server's message is the Error message.
    globalThis.fetch=async()=>({ok:false,status:429,json:async()=>({error:'Muitas consultas seguidas. Aguarde alguns minutos e tente novamente.'})});
    await assert.rejects(()=>api('/workshops/x/audit'),{message:'Muitas consultas seguidas. Aguarde alguns minutos e tente novamente.'});
    // Not JSON (a proxy's plain 429): still a readable sentence, not "o servidor não respondeu".
    globalThis.fetch=async()=>({ok:false,status:429,json:async()=>{throw SyntaxError('Unexpected token');}});
    await assert.rejects(()=>api('/state'),/Aguarde alguns minutos/);
    globalThis.fetch=async()=>({ok:false,status:502,json:async()=>{throw SyntaxError('Unexpected token');}});
    await assert.rejects(()=>api('/state'),{message:'O servidor não respondeu. Tente novamente.'});
    // Downloads: a refusal is thrown (and shown by DownloadLink), never saved as a file.
    globalThis.fetch=async()=>({ok:false,status:429,json:async()=>({error:'Muitos backups seguidos. Aguarde alguns minutos e tente novamente.'}),blob:async()=>assert.fail('não deve baixar o erro')});
    await assert.rejects(()=>downloadFile('/workshops/x/backup','b.sqlite'),{message:'Muitos backups seguidos. Aguarde alguns minutos e tente novamente.'});
    globalThis.fetch=async()=>({ok:false,status:403,json:async()=>({error:'Este módulo não está incluído no plano da oficina.'})});
    await assert.rejects(()=>downloadFile('/export','motobot-export.json'),{message:'Este módulo não está incluído no plano da oficina.'});
    globalThis.fetch=async()=>({ok:false,status:429,json:async()=>{throw SyntaxError('x');}});
    await assert.rejects(()=>downloadFile('/export','motobot-export.json'),/Aguarde alguns minutos/);
  }finally{globalThis.fetch=original;}
  assert.equal(fileNameFrom('attachment; filename="motobot-oficina.sqlite"','x'),'motobot-oficina.sqlite');
  assert.equal(fileNameFrom("attachment; filename*=UTF-8''motobot%20export.json",'x'),'motobot export.json');
  assert.equal(fileNameFrom('attachment; filename="../../etc/passwd"','x'),'.._.._etc_passwd');
  assert.equal(fileNameFrom(null,'fallback.json'),'fallback.json');
  assert.equal(fileNameFrom("attachment; filename*=UTF-8''%E0%A4%A",'fallback.json'),'fallback.json');
});

test('master panel: roles come from effective_role, 429 errors reach role=alert and the backup link reports a failure',()=>{
  const forms=read('MasterForms.jsx'),company=read('MasterCompany.jsx');
  assert.ok(forms.includes('user.effective_role||user.role'),'roleKey usa effective_role');
  assert.ok(!/roleKey=[^\r\n]*counts_seat/.test(forms),'roleKey não infere pelo counts_seat');
  assert.ok(company.includes("roleKey(u)==='manager'"),'o rótulo de perfil antigo usa o perfil efetivo');
  assert.ok(company.includes('u.counts_seat'),'a vaga do plano continua pelo counts_seat');
  assert.ok(company.includes('<DownloadLink path={`/workshops/${seg(id)}/backup`}'),'o link de backup avisa se falhar');
  assert.ok(!company.includes('${API_BASE}/workshops'),'sem link de backup cru');
  const components=read('components.jsx');
  assert.ok(/<a className=\{className\} href=\{API_BASE\+path\} download=\{filename\}/.test(components),'continua sendo um <a href download>');
  assert.ok(components.includes('role="alert" className="error"><AlertCircle size={18}/>{error}'),'o erro do download aparece em role=alert');
  // The shell shows only the role label: no dead " · KodeX" suffix.
  const shell=read('AppShell.jsx');
  assert.ok(shell.includes('<small>{ROLE_LABELS[data.user.role]}</small>')&&!shell.includes('· KodeX'));
  assert.equal(ROLE_LABELS.admin,'Administrador (equipe KodeX)');
  assert.equal(ROLE_LABELS.manager,'Gerente');
  assert.equal(ROLE_LABELS.attendant,'Atendente');
});

test('rotas drogaria: pedidos/produtos por segmento, oficina inalterada e aliases antigos vivos',()=>{
  assert.equal(pathFor('agenda','/w/drogaria-nacional','drogaria'),'/w/drogaria-nacional/pedidos');
  assert.equal(pathFor('orders','/w/drogaria-nacional','drogaria'),'/w/drogaria-nacional/produtos');
  assert.equal(pathFor('agenda','/w/oficina','oficina'),'/w/oficina/agenda');
  assert.equal(pathFor('orders','/w/oficina'),'/w/oficina/servicos');
  assert.equal(pageFromPath('/w/drogaria-nacional/pedidos','/w/drogaria-nacional'),'agenda');
  assert.equal(pageFromPath('/w/drogaria-nacional/produtos','/w/drogaria-nacional'),'orders');
  assert.equal(pageFromPath('/w/drogaria-nacional/agenda','/w/drogaria-nacional'),'agenda','link antigo continua abrindo');
  assert.equal(pageFromPath('/w/drogaria-nacional/servicos','/w/drogaria-nacional'),'orders','link antigo continua abrindo');
});

test('simulador drogaria reusa o oficial e identidade sem resíduo de oficina no carregamento',()=>{
  const main=read('main.jsx'),inbox=read('Inbox.jsx'),shell=read('AppShell.jsx'),components=read('components.jsx');
  const index=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
  assert.ok(main.includes("page==='inbox'&&<InboxPage"),'drogaria usa o mesmo InboxPage da oficina');
  assert.ok(!main.includes('RetailInbox'),'simulador simplificado fora de uso');
  assert.ok(!inbox.includes('Fluxo aprovado')&&!inbox.includes('retail-flow-block'),'sem banner interno no Atendimento do cliente');
  assert.ok(inbox.includes('Pedidos recentes')&&inbox.includes("retail||confeitaria?'Lara':'MotoBot'"));
  assert.ok(shell.includes('ShoppingBag')&&shell.includes('Pill'),'ícones de pedido/produto no segmento drogaria');
  assert.ok(!index.includes('Oficina conectada')&&components.includes('loading-logo'),'aba e carregamento sem marca de oficina');
});
