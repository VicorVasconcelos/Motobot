import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMasterPath,masterPath,isValidId,seg,MASTER_HOME} from '../src/masterRoutes.js';
import {safeUrl} from '../src/safeUrl.js';
import {isUnnamed,labelNames,UNNAMED_LABEL} from '../src/names.js';
import {getTheme,setTheme,toggleTheme} from '../src/theme.js';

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
