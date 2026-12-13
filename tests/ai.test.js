import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {createAi,isNonChatModel} from '../server/ai.js';
import {assistantInstructions} from '../server/assistant.js';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';

function createTestAi(){
  const calls=[];
  const store={settings:()=>({aiProvider:'openai',aiKey:'local-test-key',aiModel:'test-model'})};
  const fetcher=async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith('/models'))return Response.json({data:[{id:'test-model'}]});
    if(url.endsWith('/chat/completions')){
      const request=JSON.parse(options.body);
      const userMessage=request.messages.findLast(message=>message.role==='user').content;
      const content=userMessage.includes('Quero agendar')
        ?JSON.stringify({action:'service_request',serviceId:'oil',vehicleId:'vehicle-qa'})
        :JSON.stringify({action:'reply',text:'OK'});
      return Response.json({choices:[{finish_reason:'stop',message:{content}}]});
    }
    throw Error(`Unexpected provider request: ${url}`);
  };
  return {ai:createAi(store,fetcher),calls};
}

test('model catalog uses the selected provider and API key',async()=>{
  const {ai,calls}=createTestAi();
  assert.deepEqual(await ai.models(undefined,'openai'),['test-model']);
  assert.equal(calls[0].options.headers.Authorization,'Bearer local-test-key');
});

test('selected model test validates an operational reply',async()=>{
  const {ai}=createTestAi();
  const result=await ai.test({provider:'openai',model:'test-model'});
  assert.equal(result.ok,true);
  assert.match(result.response,/Protocolo operacional validado/);
});

test('Claude Haiku 5.5 namespaced catalog ID is normalized for the Anthropic API',async()=>{
  const calls=[];
  const store={settings:()=>({aiProvider:'anthropic',aiKey:'local-test-key',aiModel:'claude-haiku-5-5'})};
  const ai=createAi(store,async(url,options)=>{
    calls.push({url,options});
    return Response.json({stop_reason:'end_turn',content:[{type:'text',text:'{"action":"reply","text":"OK"}'}]});
  });
  const result=await ai.test({provider:'anthropic',model:'anthropic/claude-haiku-5-5'});
  const request=JSON.parse(calls[0].options.body);
  assert.equal(result.ok,true);
  assert.equal(request.model,'claude-haiku-5-5');
  assert.equal('temperature' in request,false);
});

test('Anthropic requests use the current API version without removed temperature options',async()=>{
  const calls=[];
  const store={settings:()=>({aiProvider:'anthropic',aiKey:'local-test-key',aiModel:'claude-sonnet-5-5'})};
  const ai=createAi(store,async(url,options)=>{
    calls.push({url,options});
    return Response.json({stop_reason:'end_turn',content:[{type:'text',text:'{"action":"reply","text":"OK"}'}]});
  });

  const result=await ai.test({provider:'anthropic',model:'claude-sonnet-5-5'});
  const request=JSON.parse(calls[0].options.body);
  assert.equal(result.ok,true);
  assert.equal(calls[0].options.headers['anthropic-version'],'2026-10-21');
  assert.equal('temperature' in request,false);
});

test('Anthropic model catalog requests a broad list using the entered API key',async()=>{
  let call;
  const store={settings:()=>({aiProvider:'anthropic',aiKey:'',aiModel:''})};
  const ai=createAi(store,async(url,options)=>{
    call={url,options};
    return Response.json({data:[{id:'claude-haiku-5-5'}]});
  });

  assert.deepEqual(await ai.models('local-test-key','anthropic'),['claude-haiku-5-5']);
  assert.match(call.url,/\/models\?limit=1000$/);
  assert.equal(call.options.headers['x-api-key'],'local-test-key');
});

test('provider errors include a bounded actionable detail from Anthropic',async()=>{
  const ai=createAi(
    {settings:()=>({aiProvider:'anthropic',aiKey:'local-test-key',aiModel:'claude-haiku-5-5'})},
    async()=>Response.json({error:{message:'credit balance is too low'}},{status:400})
  );

  await assert.rejects(ai.test({provider:'anthropic',model:'claude-haiku-5-5'}),/credit balance is too low/);
});

test('Lara flow validates the synthetic service request',async()=>{
  const {ai}=createTestAi();
  const result=await ai.flowTest({provider:'openai',model:'test-model'});
  assert.equal(result.ok,true);
  assert.match(result.response,/solicitou conferência humana/);
});

test('model catalog reports when no provider API key is configured',async()=>{
  const ai=createAi({settings:()=>({aiProvider:'openai',aiKey:''})},async()=>{throw Error('Network access should not be used');});
  await assert.rejects(ai.models(undefined,'openai'),/Cadastre uma chave da API OpenAI/);
});

test('invalid legacy provider settings fail before any provider request',async()=>{
  const ai=createAi({settings:()=>({aiProvider:'NVIDIA',aiKey:'local-test-key'})},async()=>{throw Error('Network access should not be used');});
  await assert.rejects(ai.models(),/provedor de IA salvo ou informado é inválido/);
});

test('safety classifiers and embedding models are rejected as chat models',async()=>{
  assert.equal(isNonChatModel('meta/llama-guard-4-12b'),true);
  assert.equal(isNonChatModel('nvidia/nv-embedqa-e5-v5'),true);
  assert.equal(isNonChatModel('meta/llama-3.3-70b-instruct'),false);
  assert.equal(isNonChatModel('gpt-5.3-codex'),false);
  const ai=createAi({settings:()=>({aiProvider:'openai',aiKey:'local-test-key',aiModel:'meta/llama-guard-4-12b'})},async()=>{throw Error('Network access should not be used');});
  await assert.rejects(ai.test({}),/classificador de segurança ou de embeddings/);
});

function planSetup(t,answers){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-ai-'));
  const store=createStore(directory),core=createCore(store),requests=[];
  t.after(()=>{store.db.close();fs.rmSync(directory,{recursive:true,force:true});});
  store.saveSettings({aiEnabled:true,aiProvider:'openai',aiKey:'local-test-key',aiModel:'chat-model'});
  const customer=core.createCustomer({name:'Cliente',phone:'5511999999999'});
  const ai=createAi(store,async(url,options)=>{
    requests.push(JSON.parse(options.body));
    return Response.json({choices:[{finish_reason:'stop',message:{content:answers[requests.length-1]}}]});
  });
  return {ai,core,requests,conversation:{id:'conversation-1',customer_id:customer.id}};
}

test('an answer that is not valid JSON is retried once with the rejection reason',async t=>{
  const {ai,core,requests,conversation}=planSetup(t,['Claro, posso ajudar!',JSON.stringify({action:'reply',text:'Olá! Como posso ajudar?'})]);
  const plan=await ai.plan(conversation,'oi',core,null);

  assert.equal(plan.action,'reply');
  assert.equal(requests.length,2);
  const retry=requests[1].messages;
  assert.equal(retry.at(-2).content,'Claro, posso ajudar!');
  assert.match(retry.at(-1).content,/Sua resposta anterior foi rejeitada: a resposta não era um JSON válido/);
});

test('a second invalid answer is reported as a retried failure with the field issues',async t=>{
  const {ai,core,requests,conversation}=planSetup(t,[JSON.stringify({action:'dança'}),JSON.stringify({action:'reply'})]);
  await assert.rejects(ai.plan(conversation,'oi',core,null),error=>error.retried===true&&Array.isArray(error.issues));
  assert.equal(requests.length,2);
  assert.match(requests[1].messages.at(-1).content,/campos inválidos/);
});

test('the prompt teaches the three learning scopes and the motorcycle rules',()=>{
  // M11 (owner decision): general learning that touches price, rule or commercial fact waits for a person; only simple preferences are approved automatically.
  assert.match(assistantInstructions,/scope general:[^.]*pendente de revisão humana[^.]*NUNCA é usado antes da aprovação[^.]*aprovadas automaticamente/);
  assert.match(assistantInstructions,/scope customer:[^.]*pendente de aprovação humana/);
  assert.match(assistantInstructions,/scope review:[^.]*pendente de revisão humana/);
  assert.match(assistantInstructions,/placa identifica uma moto/);
  assert.match(assistantInstructions,/até 3 motos/);
});
