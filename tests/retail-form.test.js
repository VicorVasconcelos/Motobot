import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseRetail} from '../server/retail-config.js';
import {EMPTY_RETAIL,addArea,buildRetail,deliveryWarnings,retailChanged,retailToForm,summarizeRetail} from '../src/retailForm.js';

const read=path=>fs.readFileSync(fileURLToPath(new URL('../'+path,import.meta.url)),'utf8');

test('default rules keep delivery off and identify the R$ 6,00 fee as an example',()=>{
  const form=retailToForm(EMPTY_RETAIL),built=buildRetail(form,EMPTY_RETAIL);
  assert.deepEqual(built.errors,{});
  assert.deepEqual(parseRetail(built.retail),EMPTY_RETAIL);
  assert.deepEqual(deliveryWarnings(form),[]);
  assert.deepEqual(summarizeRetail(EMPTY_RETAIL).find(row=>row.key==='fee'),{
    key:'fee',label:'Taxa de entrega',value:'Exemplo: R$ 6,00',example:true
  });
  assert.equal(retailChanged(EMPTY_RETAIL,form),false);
});

test('delivery can only be enabled with a real fee and at least one uniquely named area',()=>{
  let form=retailToForm(EMPTY_RETAIL);
  form={...form,enabled:true,feeText:'8,50',feeExample:false};
  form=addArea(form);
  form={...form,areas:form.areas.map(area=>({...area,name:'Centro',feeText:'8,50'}))};
  const built=buildRetail(form,EMPTY_RETAIL);
  assert.deepEqual(built.errors,{});
  assert.deepEqual(deliveryWarnings(form),[]);
  assert.equal(parseRetail(built.retail).delivery.enabled,true);

  const example=buildRetail({...form,feeExample:true},EMPTY_RETAIL);
  assert.match(deliveryWarnings({...form,feeExample:true}).join(' '),/taxa de exemplo/i);
  assert.throws(()=>parseRetail(example.retail),/taxa de exemplo/i);

  const noAreas=buildRetail({...form,areas:[]},EMPTY_RETAIL);
  assert.match(deliveryWarnings({...form,areas:[]}).join(' '),/pelo menos uma área/i);
  assert.throws(()=>parseRetail(noAreas.retail),/pelo menos uma área/i);
});

test('the master panel loads and saves only the current tenant retail settings',()=>{
  const source=read('src/MasterPresentation.jsx');
  const master=read('src/Master.jsx'),demo=read('src/MasterDemo.jsx');
  assert.ok(source.includes("api(settingsPath,{retail:result.retail},'PATCH')"));
  assert.ok(source.includes("const retail=settings.retail||EMPTY_RETAIL"));
  assert.ok(source.includes('Regras da drogaria')&&source.includes('Esta taxa é só um exemplo'));
  assert.ok(source.includes('Estas regras ficam salvas por empresa, mas ainda não alteram as respostas da Lara.'));
  assert.ok(source.includes('role="alert"'));
  assert.ok(master.includes('<MasterDemo go={go} setModal={setModal}/>'));
  assert.ok(demo.includes('setModal?.({title:')&&demo.includes('onClick={confirmReapply}'));
  assert.ok(demo.includes('Criar Drogaria Nacional (demonstração)'));
});