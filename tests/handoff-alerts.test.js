import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {createStore,id,now} from '../server/db.js';
import {createCore} from '../server/core.js';
import {createRetailConversation,ensureRetailCatalog} from '../server/retail.js';
import {markHandoff,clearHandoff} from '../server/handoff.js';
import {handoffAlerts,shouldSystemNotify,shouldRepeatSound,shouldRequestPermission,alertUiState,systemTag,SOUND_MAX_REPEATS} from '../src/handoffAlerts.js';

function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-handoff-'));const store=createStore(dir,{env:{}});store.saveSettings({name:'Drogaria Nacional',business:{segment:'drogaria'}});ensureRetailCatalog(store);return {dir,store,close(){this.store.db.close();fs.rmSync(dir,{recursive:true,force:true});}};}
function conversation(store,{channel='whatsapp',isDemo=0,phone='5511999990000'}={}){const customer={id:id(),name:'Cliente Teste',phone,notes:'',is_demo:isDemo,created_at:now()};store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,?,?)',...Object.values(customer));const c={id:id(),customer_id:customer.id,channel,external_id:null,human:0,state_json:'{}',unread:0,updated_at:now()};store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,?,?,?,?)',...Object.values(c));return c;}
const row=(f,c)=>f.store.one('SELECT * FROM conversations WHERE id=?',c.id);

test('handoff drogaria: ATENDENTE marca motivo e horário; sintoma vira farmacêutico; filial vira filial',t=>{const f=fixture();t.after(()=>f.close());
 const bot=createRetailConversation(f.store,createCore(f.store));
 const c1=conversation(f.store);bot.respond(c1,'atendente');
 assert.equal(row(f,c1).human,1);assert.equal(row(f,c1).handoff_reason,'atendente');assert.ok(row(f,c1).handoff_at);
 const c2=conversation(f.store,{phone:'5511999990001'});
 assert.match(bot.respond(c2,'tô com uma dor de cabeça forte').text,/farmacêutico/);
 bot.respond(c2,'atendente');
 assert.equal(row(f,c2).handoff_reason,'sintoma');
 const c3=conversation(f.store,{phone:'5511999990002'});
 assert.match(bot.respond(c3,'quero um shampoo').text,/filial/);
 bot.respond(c3,'atendente');
 assert.equal(row(f,c3).handoff_reason,'filial');});

test('handoff: dedupe no episódio, limpar e reencaminhar dispara de novo',t=>{const f=fixture();t.after(()=>f.close());
 const c=conversation(f.store);
 assert.equal(markHandoff(f.store,c.id,'atendente'),true);
 const first=row(f,c).handoff_at,episode=row(f,c).handoff_episode;assert.ok(episode,'episódio tem identidade própria');
 assert.equal(markHandoff(f.store,c.id,'sintoma'),false,'já com a equipe não sobrescreve');
 assert.equal(row(f,c).handoff_at,first);assert.equal(row(f,c).handoff_episode,episode,'mesmo episódio mantém identidade');assert.equal(row(f,c).handoff_reason,'atendente');
 f.store.run('UPDATE conversations SET human=0 WHERE id=?',c.id);clearHandoff(f.store,c.id);
 assert.equal(row(f,c).handoff_at,null);assert.equal(row(f,c).handoff_episode,null,'devolver ao bot limpa o episódio');
 assert.equal(markHandoff(f.store,c.id,'filial'),true);
 assert.equal(row(f,c).handoff_reason,'filial');assert.ok(row(f,c).handoff_episode);assert.notEqual(row(f,c).handoff_episode,episode,'reencaminhar gera episódio novo');});

const data=(role,convs)=>({user:{id:'u1',role},conversations:convs});
const conv=(over={})=>({id:'c1',customer:'Maria',channel:'whatsapp',is_demo:0,human:1,handoff_at:'2026-12-17T16:00:00.000Z',handoff_reason:'sintoma',handoff_episode:'ep-1',...over});

test('popup: só quem atende, demo fora da operação real, visto não reaparece',()=>{
 assert.equal(handoffAlerts(data('attendant',[conv()])).length,1);
 assert.equal(handoffAlerts(data('manager',[conv()]))[0].reason,'Sintoma — encaminhar ao farmacêutico');
 assert.equal(handoffAlerts(data('mechanic',[conv()])).length,0);
 assert.equal(handoffAlerts(data('stock',[conv()])).length,0);
 assert.equal(handoffAlerts(data('attendant',[conv({is_demo:1,channel:'demo'})])).length,0,'demo não interrompe operação real');
 const demo=handoffAlerts(data('attendant',[conv({is_demo:1,channel:'demo'})]),{mode:'demo'});
 assert.equal(demo.length,1);assert.equal(demo[0].demo,true);
 const seen=new Set([handoffAlerts(data('attendant',[conv()]))[0].key]);
 assert.equal(handoffAlerts(data('attendant',[conv()]),{seen}).length,0,'dispensado não reaparece no polling');
 assert.equal(handoffAlerts(data('attendant',[conv({handoff_at:'2026-12-17T17:00:00.000Z'})]),{seen}).length,0,'horário atualizado no mesmo episódio não revive popup dispensado');
 assert.equal(handoffAlerts(data('attendant',[conv({handoff_episode:'ep-2',handoff_at:'2026-12-17T17:00:00.000Z'})]),{seen}).length,1,'novo episódio dispara de novo');
 assert.equal(handoffAlerts(data('attendant',[conv({human:0})])).length,0);
 assert.equal(handoffAlerts(data('attendant',[conv({handoff_at:null})])).length,0,'assumida pela equipe no painel não gera popup');});

test('notificação do sistema: só aba oculta e com permissão; tag por conversa; som repete limitado',()=>{
 assert.equal(shouldSystemNotify({hidden:true,permission:'granted'}),true);
 assert.equal(shouldSystemNotify({hidden:false,permission:'granted'}),false,'visível usa popup, sem duplicar');
 assert.equal(shouldSystemNotify({hidden:true,permission:'denied'}),false);
 assert.equal(shouldSystemNotify({hidden:true,permission:'default'}),false);
 assert.equal(systemTag({conversationId:'c1'}),'handoff-c1');
 assert.equal(shouldRepeatSound({enabled:true,pending:1,repeats:0}),true);
 assert.equal(shouldRepeatSound({enabled:true,pending:1,repeats:SOUND_MAX_REPEATS}),false,'para no limite');
 assert.equal(shouldRepeatSound({enabled:true,pending:0,repeats:0}),false,'abrir/dispensar para o som');
 assert.equal(shouldRepeatSound({enabled:false,pending:1,repeats:0}),false);});

test('popup dispensado não volta ao navegar/reload; devolve ao bot e reencaminha, volta',()=>{
 const seen=new Set();
 const first=handoffAlerts(data('manager',[conv()]),{seen});
 assert.equal(first.length,1);
 seen.add(first[0].key); // Dispensar: chave gravada por episódio+usuário (localStorage)
 // Navegar Operação -> Atendimento / reload: mesmos dados, horário até atualizado.
 assert.equal(handoffAlerts(data('manager',[conv()]),{seen}).length,0,'navegar não revive');
 assert.equal(handoffAlerts(data('manager',[conv({handoff_at:'2026-12-17T16:05:00.000Z'})]),{seen}).length,0,'horário novo, mesmo episódio, não revive');
 // Devolver ao bot encerra o episódio; novo ATENDENTE é episódio novo e alerta outra vez.
 assert.equal(handoffAlerts(data('manager',[conv({human:0,handoff_at:null,handoff_episode:null})]),{seen}).length,0);
 assert.equal(handoffAlerts(data('manager',[conv({handoff_episode:'ep-2',handoff_at:'2026-12-17T16:10:00.000Z'})]),{seen}).length,1,'novo encaminhamento dispara de novo');});

test('migração: conversa já aguardando ganha episódio estável ao reabrir o banco',t=>{const f=fixture();
 const c=conversation(f.store);
 f.store.run("UPDATE conversations SET human=1,handoff_at=?,handoff_reason='atendente',handoff_episode=NULL WHERE id=?",now(),c.id);
 f.store.db.close();
 const reopened=createStore(f.dir,{env:{}});t.after(()=>{reopened.db.close();fs.rmSync(f.dir,{recursive:true,force:true});});
 const episode=reopened.one('SELECT handoff_episode FROM conversations WHERE id=?',c.id).handoff_episode;
 assert.ok(episode,'linha antiga recebe episódio na migração');});

test('permissão de notificação: default pede no clique, denied explica, granted+som ativado',()=>{
 assert.equal(shouldRequestPermission('default'),true,'nunca perguntou: clique abre o prompt');
 assert.equal(shouldRequestPermission('denied'),false,'negada não reabre prompt');
 assert.equal(shouldRequestPermission('granted'),false);
 assert.deepEqual(alertUiState({permission:'default',sound:false}),{state:'not-activated',canRequest:true,blocked:false});
 assert.deepEqual(alertUiState({permission:'denied',sound:true}),{state:'blocked',canRequest:false,blocked:true});
 // Liberou manualmente no navegador e voltou o foco: reler a permissão muda o estado, aviso some.
 assert.equal(alertUiState({permission:'granted',sound:true}).state,'activated');
 assert.equal(alertUiState({permission:'granted',sound:false}).state,'sound-off');
 assert.equal(alertUiState({permission:'unsupported',sound:false}).state,'unsupported');
 // Disparo do sistema continua só com aba oculta/minimizada e permissão concedida.
 assert.equal(shouldSystemNotify({hidden:true,permission:'granted'}),true);
 assert.equal(shouldSystemNotify({hidden:true,permission:'default'}),false,'sem autorização não dispara');});
