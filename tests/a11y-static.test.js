// Accessibility, static checks (WCAG 2.2 AA). Three independent nets, none of them needs a browser:
//  1. ESLint with the project's own config: every jsx-a11y rule (and the local "labelled-control" rule) is an error and src/ has no violation.
//  2. A scanner of its own over src/**/*.jsx (espree), so the result does not depend on the lint configuration: field without label, button/link
//     without a name, img without alt, positive tabindex, landmark main and skip link in each shell.
//  3. The HTML that the server renders for the public pages (/cadastro, /apresentacao, /consent, páginas legais): lang, title, viewport,
//     exactly one main and one h1, skip link with a real target, labels, names, alt, unique ids, aria-invalid pointing to its message.
// The behaviour in a real browser (axe-core, focus, dialogs, touch targets) is in the end-to-end script, which runs axe-core in both themes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import {ESLint} from 'eslint';
import * as espree from 'espree';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createPrivacy} from '../server/privacy.js';
import {registerLegalPages} from '../server/legal-pages.js';
import {renderPresentation} from '../server/presentation.js';
import {presetContent} from '../server/presentation-presets.js';
import {errorField,renderSignup,signupSchema} from '../server/signup.js';

const ROOT=path.resolve(import.meta.dirname,'..');
const read=file=>fs.readFileSync(path.join(ROOT,file),'utf8');
const walkFiles=(dir,extension)=>fs.readdirSync(path.join(ROOT,dir),{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?walkFiles(path.join(dir,entry.name),extension):entry.name.endsWith(extension)?[path.join(dir,entry.name)]:[]);

// ---------------------------------------------------------------- 1. ESLint
const CRITICAL=['control-has-associated-label','alt-text','anchor-has-content','anchor-is-valid','anchor-ambiguous-text','label-has-associated-control','click-events-have-key-events','no-noninteractive-element-interactions','no-static-element-interactions','interactive-supports-focus','heading-has-content','html-has-lang','iframe-has-title','tabindex-no-positive','aria-props','aria-role','aria-proptypes','role-has-required-aria-props','role-supports-aria-props','scope','no-autofocus','media-has-caption','img-redundant-alt','autocomplete-valid'].map(rule=>'jsx-a11y/'+rule);
test('eslint: as regras de acessibilidade críticas são erro (não aviso) e a regra de controle sem nome mantém as opções do plugin',async()=>{
  const eslint=new ESLint({cwd:ROOT}),config=await eslint.calculateConfigForFile(path.join(ROOT,'src/main.jsx'));
  const level=rule=>{const setting=config.rules[rule];return Array.isArray(setting)?setting[0]:setting;};
  for(const rule of [...CRITICAL,'motobot/labelled-control'])assert.equal(level(rule),2,rule+' deve ser erro');
  // Every jsx-a11y rule that the plugin itself recommends keeps at least the plugin's severity: nobody demotes one to "warn" or "off" again.
  for(const [rule,setting] of Object.entries(jsxA11y.flatConfigs.recommended.rules)){
    const recommended=Array.isArray(setting)?setting[0]:setting;
    if(recommended==='error'||recommended===2)assert.equal(level(rule),2,rule+' foi rebaixada');
  }
  const options=config.rules['jsx-a11y/control-has-associated-label'][1];
  for(const element of ['input','textarea'])assert.ok(options.ignoreElements.includes(element),'as opções do plugin (os campos são cobertos pela regra local) foram perdidas');
  assert.equal(config.rules['jsx-a11y/label-has-associated-control'][1].depth,3);
});

test('eslint: src/ não tem nenhuma violação de acessibilidade (nem aviso)',async()=>{
  const eslint=new ESLint({cwd:ROOT}),results=await eslint.lintFiles(['src']);
  const found=results.flatMap(result=>result.messages.filter(message=>/^(jsx-a11y|motobot)\//.test(message.ruleId||'')).map(message=>`${path.relative(ROOT,result.filePath)}:${message.line}:${message.column} ${message.ruleId} — ${message.message}`));
  assert.deepEqual(found,[]);
});

test('eslint: a regra local enxerga um campo sem nome e aceita campo dentro de <Field>/<label> ou com aria-label',async()=>{
  const eslint=new ESLint({cwd:ROOT,overrideConfigFile:path.join(ROOT,'eslint.config.js')});
  const lint=async code=>(await eslint.lintText(code,{filePath:path.join(ROOT,'src/__a11y_probe__.jsx')}))[0].messages.filter(message=>/^(jsx-a11y|motobot)\//.test(message.ruleId||'')).map(message=>message.ruleId);
  assert.deepEqual(await lint('export const A=()=><div><input name="x"/></div>;'),['motobot/labelled-control']);
  assert.deepEqual(await lint('export const A=()=><div><select/><textarea/></div>;'),['jsx-a11y/control-has-associated-label','motobot/labelled-control','motobot/labelled-control']);
  assert.deepEqual(await lint('export const A=()=><Field label="Nome"><input name="x"/></Field>;'),[]);
  assert.deepEqual(await lint('export const A=()=><label>Nome <input name="x"/></label>;'),[]);
  assert.deepEqual(await lint('export const A=()=><input aria-label="Busca"/>;'),[]);
  assert.deepEqual(await lint('export const A=()=><input type="hidden" name="t"/>;'),[]);
  assert.deepEqual(await lint('export const A=()=><button onClick={f}></button>;'),['jsx-a11y/control-has-associated-label']);
  // The lint cannot see inside a component (<X/> may render text), so an icon-only button is the job of the scanner below: it is not text for it.
  assert.deepEqual(await lint('export const A=()=><button onClick={f}><X/></button>;'),[]);
  assert.ok(scanCode('x.jsx','export const A=()=><button onClick={f}><X/></button>;').length===1);
  assert.deepEqual(await lint('export const A=()=><button onClick={f} aria-label="Fechar"><X/></button>;'),[]);
  assert.deepEqual(await lint('export const A=()=><img src="a.png"/>;'),['jsx-a11y/alt-text']);
  assert.ok((await lint('export const A=()=><a href="/x"></a>;')).includes('jsx-a11y/anchor-has-content'));
});

// ---------------------------------------------------------------- 2. scanner of its own over the React source
const parse=code=>espree.parse(code,{ecmaVersion:'latest',sourceType:'module',ecmaFeatures:{jsx:true},comment:true,loc:true});
function walk(node,ancestors,visit){
  if(!node||typeof node!=='object')return;
  if(Array.isArray(node)){for(const child of node)walk(child,ancestors,visit);return;}
  if(typeof node.type!=='string')return;
  visit(node,ancestors);
  for(const key of Object.keys(node)){if(key==='loc'||key==='range'||key==='start'||key==='end')continue;walk(node[key],[...ancestors,node],visit);}
}
const tagOf=opening=>opening.name.type==='JSXIdentifier'?opening.name.name:'';
const attrOf=(opening,name)=>opening.attributes.find(attribute=>attribute.type==='JSXAttribute'&&attribute.name.name===name);
const attrText=(opening,name)=>{const attribute=attrOf(opening,name);return attribute&&attribute.value&&attribute.value.type==='Literal'?String(attribute.value.value):undefined;};
// Has the element text a screen reader reads? Plain text or an expression counts; a lower-case child is looked into; a component (an icon) is not text.
function hasText(element){
  return element.children.some(child=>{
    if(child.type==='JSXText')return child.value.trim().length>0;
    if(child.type==='JSXExpressionContainer')return child.expression.type!=='JSXEmptyExpression';
    if(child.type==='JSXElement'){const opening=child.openingElement;if(attrText(opening,'aria-hidden')==='true')return false;if(attrOf(opening,'aria-label'))return true;return /^[a-z]/.test(tagOf(opening))&&hasText(child);}
    return false;
  });
}
function scanCode(file,code){
  const ast=parse(code),problems=[];
  const allowed=new Set(ast.comments.filter(comment=>/eslint-disable-next-line[^\n]*motobot\/labelled-control/.test(comment.value)).map(comment=>comment.loc.end.line+1));
  const at=node=>`${file}:${node.loc.start.line}`;
  walk(ast,[],(node,ancestors)=>{
    if(node.type!=='JSXElement')return;
    const opening=node.openingElement,tag=tagOf(opening);
    if(['input','select','textarea'].includes(tag)){
      const type=attrText(opening,'type'),named=attrOf(opening,'aria-label')||attrOf(opening,'aria-labelledby');
      const wrapped=ancestors.some(ancestor=>ancestor.type==='JSXElement'&&['label','Field'].includes(tagOf(ancestor.openingElement)));
      if(!(tag==='input'&&['hidden','submit','button','reset','image'].includes(type))&&!named&&!wrapped&&!allowed.has(opening.loc.start.line))problems.push(`${at(node)} <${tag}> sem rótulo (label/Field/aria-label)`);
    }
    if(tag==='button'&&!attrOf(opening,'aria-label')&&!attrOf(opening,'aria-labelledby')&&!attrOf(opening,'title')&&!hasText(node))problems.push(`${at(node)} <button> sem nome acessível`);
    if(tag==='a'&&attrOf(opening,'href')&&!attrOf(opening,'aria-label')&&!attrOf(opening,'aria-labelledby')&&!hasText(node))problems.push(`${at(node)} <a href> sem texto`);
    if(tag==='img'&&!attrOf(opening,'alt'))problems.push(`${at(node)} <img> sem alt`);
    if(['h1','h2','h3','h4'].includes(tag)&&!hasText(node))problems.push(`${at(node)} <${tag}> vazio`);
    const tabindex=attrOf(opening,'tabIndex');if(tabindex&&tabindex.value?.type==='JSXExpressionContainer'&&tabindex.value.expression.type==='Literal'&&tabindex.value.expression.value>0)problems.push(`${at(node)} tabIndex positivo`);
    if(attrOf(opening,'autoFocus'))problems.push(`${at(node)} autoFocus`);
    if(attrOf(opening,'accessKey'))problems.push(`${at(node)} accessKey`);
  });
  return problems;
}
const scanSource=file=>scanCode(file,read(file));
test('scanner próprio: nenhum campo sem rótulo, botão/link sem nome, img sem alt, tabindex positivo ou título vazio em src/**/*.jsx',()=>{
  const files=walkFiles('src','.jsx');assert.ok(files.length>=15,'arquivos .jsx não encontrados');
  assert.deepEqual(files.flatMap(scanSource),[]);
});

test('scanner próprio: enxerga os defeitos (o teste não passa em branco)',()=>{
  const bad=`import React from 'react';export const A=()=><div><input name="a"/><button onClick={f}><X size={1}/></button><img src="a.png"/><a href="/x"><Icon/></a><h2></h2><div tabIndex={3}/></div>;`;
  const found=scanCode('bad.jsx',bad).join('\n');
  for(const expected of ['<input> sem rótulo','<button> sem nome acessível','<img> sem alt','<a href> sem texto','<h2> vazio','tabIndex positivo'])assert.ok(found.includes(expected),'não achou: '+expected+'\n'+found);
  assert.deepEqual(scanCode('ok.jsx',`export const A=()=><div><Field label="x"><input/></Field><button aria-label="Fechar"><X/></button><button>Salvar</button><a href="/x">Ir <b>já</b></a><img alt="" src="a"/></div>;`),[]);
});

test('landmarks e atalho para o conteúdo: o painel, o painel mestre e o login têm <main> e skip link que aponta para ele',()=>{
  for(const [file,target] of [['src/AppShell.jsx','workspace'],['src/Master.jsx','workspace'],['src/Auth.jsx','acesso']]){
    const code=read(file);
    assert.ok(/<main[\s>]/.test(code),file+' sem <main>');
    assert.ok(new RegExp(`className="skip-link" href="#${target}"`).test(code),file+' sem skip link para #'+target);
    assert.ok(new RegExp(`id="${target}"`).test(code),file+' sem o alvo #'+target);
  }
  const shell=read('src/AppShell.jsx');
  assert.match(shell,/<nav aria-label="Áreas do sistema">/);assert.match(shell,/<aside[^>]*aria-label="Navegação principal"/);
  assert.match(read('index.html'),/<html lang="pt-BR">/);
  assert.doesNotMatch(read('index.html'),/user-scalable\s*=\s*no|maximum-scale/,'o zoom não pode ser bloqueado');
});

test('diálogo, aviso e movimento: <dialog> modal nomeado com Esc e retorno de foco; avisos em regiões ao vivo; prefers-reduced-motion respeitado',()=>{
  const components=read('src/components.jsx');
  for(const piece of ['showModal()','aria-labelledby={titleId}','aria-modal="true"','onCancel=','previous.focus','aria-label="Fechar janela"'])assert.ok(components.includes(piece),'Modal sem '+piece);
  assert.match(components,/<div role="status">[\s\S]*<div role="alert">/,'o Toast usa duas regiões ao vivo (status e alert)');
  assert.match(components,/<caption className="sr-only">/,'tabelas com <caption>');
  assert.match(components,/<th scope="col"/);
  assert.match(read('src/main.jsx'),/<MotionConfig reducedMotion="user">/);
  for(const file of ['src/styles.css','src/operations.css'])assert.match(read(file),/@media\s*\(prefers-reduced-motion:\s*reduce\)/,file);
});

test('axe-core fica só nas dependências de desenvolvimento e o Dockerfile não as leva para a imagem',()=>{
  const pkg=JSON.parse(read('package.json'));
  assert.ok(pkg.devDependencies['axe-core'],'axe-core deve ser devDependency');
  assert.equal(pkg.dependencies['axe-core'],undefined);assert.equal(pkg.dependencies.espree,undefined);assert.equal(pkg.dependencies.eslint,undefined);
  const docker=read('Dockerfile');
  assert.match(docker,/npm prune --omit=dev/);
  assert.match(docker,/COPY --from=build [^\n]*\/app\/node_modules/);
});

// ---------------------------------------------------------------- 3. HTML of the public pages
const attrs=text=>Object.fromEntries([...text.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map(match=>[match[1],match[2]??'']));
const strip=html=>html.replace(/<[^>]*>/g,'').replace(/&[#\w]+;/g,'x').trim();
function auditHtml(name,html){
  const problems=[],add=message=>problems.push(`${name}: ${message}`);
  if(!/^<!doctype html>/i.test(html))add('sem doctype');
  if(!/<html[^>]*\slang="pt-BR"/.test(html))add('html sem lang="pt-BR"');
  if(!/<title>[^<]+<\/title>/.test(html))add('sem <title>');
  const viewport=/<meta name="viewport" content="([^"]*)"/.exec(html)?.[1];
  if(!viewport)add('sem viewport');else if(/user-scalable\s*=\s*no|maximum-scale/.test(viewport))add('viewport bloqueia o zoom');
  if((html.match(/<main[\s>]/g)||[]).length!==1)add('deve ter exatamente um <main>');
  if((html.match(/<h1[\s>]/g)||[]).length!==1)add('deve ter exatamente um <h1>');
  const ids=[...html.matchAll(/\sid="([^"]+)"/g)].map(match=>match[1]);
  if(new Set(ids).size!==ids.length)add('ids repetidos: '+ids.filter((id,i)=>ids.indexOf(id)!==i).join(','));
  const skip=/<a class="skip" href="#([^"]+)"/.exec(html);
  if(!skip)add('sem skip link');else if(!ids.includes(skip[1]))add('o skip link aponta para #'+skip[1]+', que não existe');
  else if(html.indexOf('class="skip"')>html.indexOf('<main'))add('o skip link deve vir antes do conteúdo');
  for(const match of html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)){
    const a=attrs(match[2]);if(match[1]==='input'&&['hidden','submit','button'].includes(a.type))continue;
    const before=html.slice(0,match.index),insideLabel=before.lastIndexOf('<label')>before.lastIndexOf('</label>');
    const labelled=a['aria-label']||a['aria-labelledby']||(a.id&&new RegExp(`<label[^>]*\\sfor="${a.id}"`).test(html))||insideLabel;
    if(!labelled)add(`<${match[1]}> sem rótulo: ${match[2].slice(0,50)}`);
    if(a['aria-describedby'])for(const id of a['aria-describedby'].split(' '))if(!ids.includes(id))add(`aria-describedby aponta para #${id}, que não existe`);
    if(a.tabindex&&Number(a.tabindex)>0)add('tabindex positivo');
  }
  for(const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)){const a=attrs(match[1]);if(!a['aria-label']&&!strip(match[2]))add('<button> sem nome');}
  for(const match of html.matchAll(/<a\b([^>]*\shref="[^"]*"[^>]*)>([\s\S]*?)<\/a>/g)){const a=attrs(match[1]);if(!a['aria-label']&&!strip(match[2]))add('<a> sem texto: '+match[1].slice(0,50));}
  for(const match of html.matchAll(/<img\b([^>]*)>/g))if(!/\balt=/.test(match[1]))add('<img> sem alt');
  if(/\sonclick=|\sonchange=|javascript:/i.test(html))add('manipulador inline');
  return problems;
}
async function legalPage(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-a11y-legal-pages-'));fs.writeFileSync(path.join(dir,'privacidade.md'),'# Política de Privacidade\n\nTexto com [um link](https://exemplo.example/x).\n\n## Seção\n\n- item\n');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const app=express();registerLegalPages(app,{env:{LGPD_PUBLIC_PAGES:'1',LEGAL_PAGES_DIR:dir,LEGAL_COMPANY_NAME:'X',LEGAL_CNPJ:'1',LEGAL_DPO_NAME:'Y',PRIVACY_CONTACT_EMAIL:'a@b.co'},logger:{warn(){}}});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});t.after(()=>new Promise(resolve=>server.close(resolve)));
  return (await fetch(`http://127.0.0.1:${server.address().port}/privacidade`)).text();
}
test('páginas públicas: lang, título, viewport, um <main> e um <h1>, skip link, rótulos, nomes, alt e ids únicos',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-a11y-pages-')),store=createStore(dir);
  t.after(()=>{store.db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const core=createCore(store),privacy=createPrivacy(store,{basePath:'/w/oficina',publicUrl:'https://motobot.example.test'}),customer=core.createCustomer({name:'Cliente',phone:'5511999999999'});
  const token=new URL(privacy.invitation(customer.id)).pathname.split('/').at(-1);
  const legalLinks=[{href:'/privacidade',label:'Política de Privacidade'},{href:'/termos',label:'Termos de Uso'}];
  const pages={
    '/cadastro':renderSignup({trialDays:7,env:{}}),
    '/cadastro (com termos)':renderSignup({trialDays:7,env:{},terms:{label:'Li e aceito os Termos de Uso e a Política de Privacidade.',version:'1'},legalLinks}),
    '/cadastro (erro de senha)':renderSignup({trialDays:7,env:{},error:'A senha precisa ter pelo menos 12 caracteres.',values:{company:'Oficina',name:'Fulano',email:'f@x.co'}}),
    '/cadastro (erro geral)':renderSignup({trialDays:7,env:{},error:'Muitas tentativas. Tente novamente mais tarde.'}),
    '/apresentacao':renderPresentation({settings:{name:'Oficina X',phone:'(61) 99999-0000',address:'Rua A, 1',profile:{assistantName:'Duda'}},services:[{name:'Troca de óleo',duration:60,price:8000}]}),
    '/apresentacao (mínima)':renderPresentation({settings:{},services:[]}),
    '/apresentacao (links legais)':renderPresentation({settings:{name:'Oficina X'},services:[],legalLinks}),
    '/apresentacao (drogaria, modelo Drogaria Nacional)':renderPresentation({settings:{profile:{segment:'drogaria'},presentation:presetContent('drogaria-nacional')},services:[],base:'/w/drogaria-nacional'}),
    '/apresentacao (drogaria, modelo genérico, links legais)':renderPresentation({settings:{profile:{segment:'drogaria'},presentation:presetContent('drogaria',{name:'Drogaria Exemplo'})},services:[],legalLinks}),
    '/consent':privacy.renderConsent(token,store.settings()),
    '/consent/terms':privacy.renderTerms(token,store.settings()),
    '/consent (link indisponível)':privacy.unavailablePage(),
    '/consent (aceito)':privacy.resultPage('accepted',store.settings()),
    '/consent (recusado)':privacy.resultPage('declined',store.settings()),
    '/privacidade (página legal)':await legalPage(t)
  };
  const problems=Object.entries(pages).flatMap(([name,html])=>auditHtml(name,html));
  assert.deepEqual(problems,[]);
});

test('/cadastro: o campo do erro recebe aria-invalid, autofocus e aria-describedby para a mensagem (role=alert); erro geral não marca campo',()=>{
  const bad=renderSignup({trialDays:7,env:{},error:'A senha precisa ter pelo menos 12 caracteres.'});
  assert.match(bad,/<div class="err" id="signup-error" role="alert">/);
  assert.match(bad,/<input id="password"[^>]*aria-invalid="true" autofocus aria-describedby="signup-error password-hint">/);
  assert.equal((bad.match(/<input[^>]*aria-invalid/g)||[]).length,1);
  assert.match(bad,/<small id="password-hint">/);
  const general=renderSignup({trialDays:7,env:{},error:'Muitas tentativas. Tente novamente mais tarde.'});
  assert.equal((general.match(/<input[^>]*(?:aria-invalid|autofocus)/g)||[]).length,0);
  assert.doesNotMatch(renderSignup({trialDays:7,env:{}}),/<input[^>]*(?:aria-invalid|autofocus)|signup-error/);
});

test('/cadastro: toda mensagem do formulário aponta para o campo certo (errorField acompanha o schema)',()=>{
  const valid={company:'Oficina',name:'Fulano',email:'f@x.co',password:'uma-senha-longa-123'};
  const messageOf=patch=>{const result=signupSchema.safeParse({...valid,...patch});assert.equal(result.success,false);return result.error.issues[0].message;};
  assert.equal(errorField(messageOf({company:''})),'company');
  assert.equal(errorField(messageOf({name:''})),'name');
  assert.equal(errorField(messageOf({email:'nao-e-email'})),'email');
  assert.equal(errorField(messageOf({password:'curta'})),'password');
  assert.equal(errorField('Não foi possível criar a conta com este e-mail. Use outro endereço.'),'email');
  assert.equal(errorField('Para criar a conta, aceite os Termos de Uso e a Política de Privacidade.'),'acceptTerms');
  assert.equal(errorField('Os termos foram atualizados. Releia e aceite novamente.'),'acceptTerms');
  for(const general of ['Muitas tentativas. Tente novamente mais tarde.','Não foi possível concluir o cadastro.','Origem da solicitação inválida. Abra a página de cadastro e tente novamente.','O cadastro está temporariamente indisponível. Fale com a KodeX para contratar.','Não foi possível criar a conta agora. Tente novamente ou fale com a KodeX.',''])assert.equal(errorField(general),'',general);
});

test('o auditor de HTML enxerga os defeitos (o teste não passa em branco)',()=>{
  const broken='<!doctype html><html><head><title>x</title></head><body><a class="skip" href="#nada">pular</a><main><main><input id="a"><input id="a" aria-describedby="fantasma"><button></button><img src="x.png"><a href="/x"><svg></svg></a></main></body></html>';
  const found=auditHtml('quebrada',broken).join('\n');
  for(const expected of ['sem lang','viewport','exatamente um <main>','exatamente um <h1>','ids repetidos','que não existe','<input> sem rótulo','<button> sem nome','<img> sem alt','<a> sem texto'])assert.ok(found.includes(expected),'não achou: '+expected+'\n'+found);
});
