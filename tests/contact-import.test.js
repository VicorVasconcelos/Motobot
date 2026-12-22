import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import {createServer} from 'node:http';
import {createStore, id, now} from '../server/db.js';
import {createCore} from '../server/core.js';
import {createGrowth} from '../server/growth.js';
import {createApp} from '../server/app.js';
import {createAuth} from '../server/auth.js';
import {normalizeBrazilianPhone, parseContacts, previewContactImport, commitContactImport} from '../server/contact-import.js';

function fixture(segment = 'oficina') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motobot-contact-import-'));
  const store = createStore(dir, {env: {}});
  if (segment !== 'oficina') store.saveSettings({name: 'Loja Teste', business: {segment}});
  return {dir, store, close() { this.store.db.close(); fs.rmSync(dir, {recursive: true, force: true}); }};
}

test('normalização: telefone brasileiro com +55, DDD, parênteses, hífen e zero de tronco', () => {
  assert.equal(normalizeBrazilianPhone('+55 (61) 99345-3397'), '5561993453397');
  assert.equal(normalizeBrazilianPhone('61 99345-3397'), '5561993453397');
  assert.equal(normalizeBrazilianPhone('061993453397'), '5561993453397');
  assert.equal(normalizeBrazilianPhone('(11) 3456-7890'), '551134567890');
  assert.equal(normalizeBrazilianPhone('99345-3397'), null, 'sem DDD não entra');
  assert.equal(normalizeBrazilianPhone('123'), null);
  assert.equal(normalizeBrazilianPhone(''), null);
});

test('parser CSV brasileiro: separador ;, cabeçalhos em português e aspas', () => {
  const rows = parseContacts('nome;whatsapp\n"Ana; Maria";(61) 98888-1111\nBruno;+55 61 97777-2222', 'csv');
  assert.deepEqual(rows.map(r => [r.name, r.phone]), [['Ana; Maria', '(61) 98888-1111'], ['Bruno', '+55 61 97777-2222']]);
  const comma = parseContacts('cliente,celular\nCarla,61966665555', 'csv');
  assert.equal(comma[0].name, 'Carla');
  const noHeader = parseContacts('Diego;61955554444', 'csv');
  assert.deepEqual([noHeader[0].name, noHeader[0].phone], ['Diego', '61955554444']);
});

test('parser vCard: FN, N e vários TEL por cartão', () => {
  const vcf = ['BEGIN:VCARD', 'VERSION:3.0', 'FN:Elena Souza', 'TEL;TYPE=CELL:+55 61 94444-3333', 'TEL;TYPE=HOME:(61) 3333-2222', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:3.0', 'N:Prado;Felipe;;;', 'item1.TEL:61933332222', 'END:VCARD'].join('\n');
  const rows = parseContacts(vcf, 'vcard');
  assert.equal(rows.length, 3);
  assert.equal(rows[0].name, 'Elena Souza');
  assert.equal(rows[2].name, 'Felipe Prado');
});

test('prévia: válidos, duplicados no arquivo e na base, inválidos com motivo; nada gravado', t => {
  const f = fixture(); t.after(() => f.close());
  f.store.run('INSERT INTO customers(id,name,phone,notes,is_demo,created_at) VALUES(?,?,?,?,0,?)', id(), 'Já Existe', '5561988881111', '', now());
  const rows = parseContacts(['nome;telefone', 'Ana;(61) 98888-1111', 'Bruno;61977772222', 'Bruno de novo;+55 61 97777-2222', 'Sem DDD;966665555', ';61955554444'].join('\n'), 'csv');
  const preview = previewContactImport(f.store, rows);
  assert.deepEqual(preview.counts, {total: 5, valid: 1, duplicates: 2, invalid: 2});
  assert.match(preview.duplicates[0].reason, /Já está na base/);
  assert.match(preview.duplicates[1].reason, /Repetido no arquivo/);
  assert.ok(preview.invalid.every(r => r.reason));
  assert.equal(f.store.one('SELECT COUNT(*) n FROM customers').n, 1, 'prévia não grava');
});

test('confirmação: grava com origem importado, data e marketing desligado', t => {
  const f = fixture(); t.after(() => f.close());
  const result = commitContactImport(f.store, parseContacts('nome;telefone\nAna;61988881111\nBruno;61977772222', 'csv'));
  assert.equal(result.imported, 2);
  const rows = f.store.all('SELECT c.name,c.origin,c.imported_at,p.marketing,p.source FROM customers c JOIN contact_preferences p ON p.customer_id=c.id ORDER BY c.name');
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.origin === 'importado' && r.imported_at && r.marketing === 0 && r.source === 'importado'));
  const again = commitContactImport(f.store, parseContacts('nome;telefone\nAna;61988881111', 'csv'));
  assert.deepEqual([again.imported, again.duplicates], [0, 1], 'reimportar não duplica');
});

test('campanha: importado sem compra, conversa ou autorização fica fora; com conversa e aceite entra', t => {
  const f = fixture('drogaria'); t.after(() => f.close());
  const growth = createGrowth(f.store, createCore(f.store));
  commitContactImport(f.store, parseContacts('nome;telefone\nImportada;61988881111\nConversou;61977772222', 'csv'));
  const imported = f.store.one("SELECT * FROM customers WHERE name='Importada'");
  const talked = f.store.one("SELECT * FROM customers WHERE name='Conversou'");
  // Mesmo ligando o marketing na mão, sem compra/conversa/autorização a importada não entra.
  f.store.run("UPDATE contact_preferences SET marketing=1 WHERE customer_id IN (?,?)", imported.id, talked.id);
  f.store.run('INSERT INTO conversations(id,customer_id,channel,external_id,human,state_json,unread,updated_at) VALUES(?,?,?,?,0,?,0,?)',
    id(), talked.id, 'whatsapp', null, '{}', now());
  const campaign = growth.saveCampaign({title: 'Promo teste', body: 'Olá {nome}, oferta da loja.', segment: 'consenting'});
  const recipients = growth.preview(campaign.id).recipients.map(r => r.name);
  assert.deepEqual(recipients, ['Conversou']);
});

class FakeClient extends EventEmitter { async initialize() {} async destroy() {} async logout() {} }

test('rota: gerente importa com prévia; atendente recebe 403', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motobot-contact-import-http-'));
  const store = createStore(dir, {env: {}}), auth = createAuth(store);
  auth.createUser({name: 'Gerente', email: 'gerente@teste.local', password: 'senha-teste-123', role: 'manager'});
  auth.createUser({name: 'Atendente', email: 'atendente@teste.local', password: 'senha-teste-123', role: 'attendant'});
  const runtime = createApp(store, {clientFactory: () => new FakeClient()}), server = createServer(runtime.app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await runtime.wa.stop(); await new Promise(resolve => server.close(resolve)); store.db.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  async function as(email) {
    const login = await fetch(base + '/api/login', {method: 'POST', headers: {'Content-Type': 'application/json', Origin: base}, body: JSON.stringify({email, password: 'senha-teste-123'})});
    assert.equal(login.status, 200, email);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    return (url, body) => fetch(base + url, {method: 'POST', headers: {Cookie: cookie, Origin: base, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  }
  const payload = {content: 'nome;telefone\nAna;61988881111', format: 'csv'};
  const attendant = await as('atendente@teste.local');
  assert.equal((await attendant('/api/customers/import/preview', payload)).status, 403);
  assert.equal((await attendant('/api/customers/import', payload)).status, 403);
  const manager = await as('gerente@teste.local');
  const preview = await (await manager('/api/customers/import/preview', payload)).json();
  assert.equal(preview.counts.valid, 1);
  const done = await (await manager('/api/customers/import', payload)).json();
  assert.equal(done.imported, 1);
  assert.equal(store.one("SELECT origin FROM customers WHERE phone='5561988881111'").origin, 'importado');
});
