import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {createStore,id,now} from '../server/db.js';
import {createCore} from '../server/core.js';
import {createRetailConversation,ensureRetailCatalog} from '../server/retail.js';
import {markHandoff,clearHandoff} from '../server/handoff.js';
import {handoffAlerts,shouldSystemNotify,shouldRepeatSound,systemTag,SOUND_MAX_REPEATS} from '../src/handoffAlerts.js';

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
 const first=row(f,c).handoff_at;
 assert.equal(markHandoff(f.store,c.id,'sintoma'),false,'já com a equipe não sobrescreve');
 assert.equal(row(f,c).handoff_at,first);assert.equal(row(f,c).handoff_reason,'atendente');
 f.store.run('UPDATE conversations SET human=0 WHERE id=?',c.id);clearHandoff(f.store,c.id);
 assert.equal(row(f,c).handoff_at,null);
 assert.equal(markHandoff(f.store,c.id,'filial'),true);
 assert.equal(row(f,c).handoff_reason,'filial');});

const data=(role,convs)=>({user:{id:'u1',role},conversations:convs});
const conv=(over={})=>({id:'c1',customer:'Maria',channel:'whatsapp',is_demo:0,human:1,handoff_at:'2026-12-17T16:00:00.000Z',handoff_reason:'sintoma',...over});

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
 assert.equal(handoffAlerts(data('attendant',[conv({handoff_at:'2026-12-17T17:00:00.000Z'})]),{seen}).length,1,'novo episódio dispara de novo');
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
