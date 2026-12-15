import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createStore} from '../server/db.js';
import {createApp} from '../server/app.js';

// settings.brand: the tenant's own brand (logo and colours) that themes the panel. It used to live
// inside the removed public-page configuration (settings.presentation.brand); reading old settings
// promotes it silently and the next save persists only the new shape. There is no public page any
// more: its old address answers the generic 404, like any unknown route.
const BRAND={name:'Drogaria Nacional',tagline:'Sua saúde em primeiro lugar',
  logo:{src:'/brand/drogaria-nacional/logo-drogaria-nacional-256.png',alt:'Logo da Drogaria Nacional',width:256,height:256},
  colors:{primary:'#094606',onPrimary:'#FFFFFF',accent:'#FCC705',accentOn:'#1A1A1A',ink:'#1A1A1A',bg:'#F7FAF5',link:'#094606',focus:'#092B7A'}};

function boot(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-brand-')),store=createStore(dir,{env:{}});
  t.after(()=>{try{store.db.close();}catch{}fs.rmSync(dir,{recursive:true,force:true});});
  const stored=()=>JSON.parse(store.one("SELECT value FROM settings WHERE key='workshop'").value);
  const seedRaw=value=>store.run("INSERT INTO settings(key,value) VALUES('workshop',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify(value));
  return {dir,store,stored,seedRaw};
}

test('old settings with presentation.brand are read as brand (logo and colours) and the old key disappears on save',t=>{
  const {store,stored,seedRaw}=boot(t);
  seedRaw({name:'Drogaria Nacional',business:{segment:'drogaria'},aiKey:'',
    presentation:{v:1,brand:BRAND,hero:{headline:'Página antiga'}},demoWhatsApp:true,demoCustomerId:'cliente-demo'});
  assert.deepEqual(store.settings().brand,BRAND,'a marca antiga é lida como settings.brand');
  assert.ok(!('presentation' in store.settings()),'a chave antiga não aparece na leitura');
  assert.deepEqual(store.publicSettings().brand,BRAND,'a marca chega à leitura pública (login/painel)');

  store.saveSettings({phone:'5561999990000'});
  const raw=stored();
  assert.deepEqual(raw.brand,BRAND,'a marca persiste no formato novo');
  assert.ok(!('presentation' in raw),'a chave antiga some do banco ao salvar');
  assert.ok(!('demoWhatsApp' in raw)&&!('demoCustomerId' in raw),'os campos do modo demo removido também somem');
  assert.equal(store.settings().phone,'5561999990000');
});

test('a new brand persists as settings.brand and survives a reopen',t=>{
  const {dir,store,stored}=boot(t);
  store.saveSettings({name:'Drogaria Nacional',business:{segment:'drogaria'},brand:BRAND});
  assert.deepEqual(store.settings().brand,BRAND);
  assert.deepEqual(stored().brand,BRAND);
  assert.ok(!('presentation' in stored()));
  store.db.close();
  const reopened=createStore(dir,{env:{}});
  t.after(()=>reopened.db.close());
  assert.deepEqual(reopened.settings().brand,BRAND,'a marca continua depois de reabrir');
  assert.deepEqual(reopened.publicSettings().brand.colors,BRAND.colors);
});

test('the removed public page address answers the generic 404, with no page',async t=>{
  const {store}=boot(t);
  store.saveSettings({name:'Drogaria Nacional',business:{segment:'drogaria'},brand:BRAND});
  const {app}=createApp(store),server=createServer(app);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}`;
  const gone=await fetch(base+'/apresentacao'),text=await gone.text();
  assert.equal(gone.status,404);
  assert.doesNotMatch(text,/Drogaria Nacional|logo-drogaria|FCC705|<h1/i,'nenhuma página é servida no endereço removido');
  const unknown=await fetch(base+'/rota-que-nao-existe');
  assert.equal(unknown.status,404,'o mesmo 404 de uma rota desconhecida');
});
