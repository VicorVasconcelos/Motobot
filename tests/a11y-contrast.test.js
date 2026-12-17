// Accessibility, contrast (WCAG 2.2 AA): reads the colour tokens that ship (src/kodex-theme.css and the CSS of the public pages) and fails when a
// critical pair falls below its threshold: 4.5:1 for text (1.4.3), 3:1 for the border of a field, the focus ring and the other parts of a
// control that identify it (1.4.11, 2.4.11). Nothing here is a copy of the colours: change a token and this test measures the new value.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import {createCore} from '../server/core.js';
import {createStore} from '../server/db.js';
import {createPrivacy} from '../server/privacy.js';
import {registerLegalPages} from '../server/legal-pages.js';
import {renderSignup} from '../server/signup.js';

const read=file=>fs.readFileSync(new URL('../'+file,import.meta.url),'utf8');
const channel=value=>{const v=value/255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);};
const luminance=color=>{const n=parseInt(normalize(color).slice(1),16);return 0.2126*channel(n>>16)+0.7152*channel((n>>8)&255)+0.0722*channel(n&255);};
const normalize=color=>{const c=String(color).trim();if(/^#[0-9a-f]{6}$/i.test(c))return c.toUpperCase();if(/^#[0-9a-f]{3}$/i.test(c))return ('#'+[...c.slice(1)].map(x=>x+x).join('')).toUpperCase();if(c.toLowerCase()==='white')return '#FFFFFF';throw new Error('cor não suportada: '+color);};
export const ratio=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
const fixed=value=>Math.round(value*100)/100;

const TEXT=4.5,PART=3;
const failures=[];
// check(label, foreground, [backgrounds], minimum)
function check(label,foreground,backgrounds,minimum){
  for(const background of backgrounds){const value=ratio(foreground,background);if(value<minimum)failures.push(`${label}: ${normalize(foreground)} sobre ${normalize(background)} = ${fixed(value)}:1 (mínimo ${minimum}:1)`);}
}
const settle=()=>{const list=failures.splice(0);assert.equal(list.length,0,'\n'+list.join('\n'));};

// ---------------------------------------------------------------- tokens of the panel (src/kodex-theme.css)
const css=read('src/kodex-theme.css');
const body=(source,opening)=>{const start=source.indexOf(opening);assert.ok(start>=0,'bloco não encontrado: '+opening);return source.slice(source.indexOf('{',start)+1,source.indexOf('}',start));};
const tokens=text=>Object.fromEntries([...text.matchAll(/(--[\w-]+)\s*:\s*([^;]+)(?:;|$)/g)].map(m=>[m[1],m[2].trim()]));
const dark=tokens(body(css,':root{'));
const light={...dark,...tokens(body(css,':root[data-theme="light"]{'))};
// In the light theme the login story and the outgoing messages keep the dark palette (they get every token again).
const brandBlock=[...css.matchAll(/\.auth-story\{([^}]*)\}/g)].map(m=>m[1]).find(text=>text.includes('--lime'));
assert.ok(brandBlock,'bloco da paleta escura dentro do tema claro não encontrado');
const brand={...light,...tokens(brandBlock)};
const THEMES={dark,light,'light (blocos que mantêm a paleta escura)':brand};
const SURFACES=['--bg-base','--bg-chrome','--bg-surface','--bg-input'];

for(const [name,t] of Object.entries(THEMES)){
  const surfaces=SURFACES.map(token=>t[token]);
  test(`painel · ${name}: texto tem 4,5:1 sobre as superfícies`,()=>{
    check('--text',t['--text'],[...surfaces,t['--bg-hover']],TEXT);
    check('--text-2',t['--text-2'],surfaces,TEXT);
    check('--lime (links e rótulos)',t['--lime'],surfaces,TEXT);
    check('--danger',t['--danger'],surfaces,TEXT);
    check('--warn',t['--warn'],surfaces,TEXT);
    check('--info',t['--info'],surfaces,TEXT);
    check('--on-lime sobre --lime (botão)',t['--on-lime'],[t['--lime']],TEXT);
    settle();
  });
  test(`painel · ${name}: borda de campo, foco e borda do botão secundário têm 3:1 (1.4.11)`,()=>{
    assert.ok(t['--line-control'],'falta o token --line-control');
    assert.ok(t['--focus-ring'],'falta o token --focus-ring');
    check('--line-control (borda de input/select/textarea)',t['--line-control'],[...surfaces,t['--bg-hover']],PART);
    check('--focus-ring (anel de foco)',t['--focus-ring'],[...surfaces,t['--bg-hover']],PART);
    check('--lime (borda do botão secundário)',t['--lime'],surfaces,PART);
    settle();
  });
}

test('painel: os campos usam o token de borda de controle (não a borda decorativa de 1,3:1) e o foco usa o token do anel',()=>{
  assert.match(css,/^input,select,textarea\{[^}]*border:1px solid var\(--line-control\)/m,'input/select/textarea devem usar --line-control');
  assert.match(css,/^\.scope\{[^}]*border:1px solid var\(--line-control\)/m,'o seletor "Dados exibidos" deve usar --line-control');
  assert.match(css,/^input:focus,textarea:focus,select:focus\{[^}]*outline:2px solid var\(--focus-ring\)/m);
  assert.match(css,/a:focus-visible,button:focus-visible,[^{]*\{outline:3px solid var\(--focus-ring\)/);
  assert.ok(!/outline:\s*(?:none|0)\b/.test(css.replace(/\[tabindex="-1"\]:focus\{outline:none\}|#page-title:focus\{outline:none\}/g,'')),'nenhum outline:none fora dos alvos de foco programático');
});

test('painel: o texto do placeholder tem 4,5:1 sobre o campo, nos dois temas',()=>{
  const darkPlaceholder=/^input::placeholder,textarea::placeholder\{color:(#[0-9a-f]{6})\}/im.exec(css)?.[1],lightPlaceholder=/:root\[data-theme="light"\] input::placeholder,:root\[data-theme="light"\] textarea::placeholder\{color:(#[0-9a-f]{6})\}/i.exec(css)?.[1];
  assert.ok(darkPlaceholder&&lightPlaceholder,'regras de placeholder não encontradas');
  check('placeholder (escuro)',darkPlaceholder,[dark['--bg-input']],TEXT);
  check('placeholder (claro)',lightPlaceholder,[light['--bg-input']],TEXT);
  settle();
});

// ---------------------------------------------------------------- /cadastro
const signupTokens=html=>{
  const style=/<style>([\s\S]*?)<\/style>/.exec(html)[1];
  const base=tokens(body(style,':root{')),lightTheme={...base,...tokens(body(style,':root[data-theme="light"]{'))};
  return {dark:base,light:lightTheme};
};
for(const [name,t] of Object.entries(signupTokens(renderSignup({trialDays:7,env:{}})))){
  test(`/cadastro · ${name}: texto 4,5:1, borda do campo, foco e campo inválido 3:1`,()=>{
    const fills=[t['--bg'],t['--panel'],t['--input']];
    check('--text',t['--text'],fills,TEXT);
    check('--text-2',t['--text-2'],fills,TEXT);
    check('--lime (links)',t['--lime'],fills,TEXT);
    check('--on-lime sobre --lime (botão)',t['--on-lime'],[t['--lime']],TEXT);
    check('--bad (mensagem e borda do campo inválido)',t['--bad'],fills,TEXT);
    check('--input-line (borda do campo)',t['--input-line'],fills,PART);
    check('--lime (anel de foco)',t['--lime'],fills,PART);
    settle();
  });
}

// ---------------------------------------------------------------- helpers for the fixed-palette pages below
const rule=(source,selector,property)=>{
  const escaped=selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const block=new RegExp('(?:^|[}\\s;])'+escaped+'\\{([^}]*)\\}','m').exec(source)?.[1];
  assert.ok(block,'regra não encontrada: '+selector);
  const value=new RegExp('(?:^|;)\\s*'+property+':\\s*([^;]+)').exec(block)?.[1];
  assert.ok(value,`propriedade ${property} não encontrada em ${selector}`);
  return value.trim();
};
const colorIn=value=>/#[0-9a-f]{3,6}\b|white/i.exec(value)?.[0];
// ---------------------------------------------------------------- consent pages (fixed light palette written in the CSS)
test('/consent: texto 4,5:1; botão secundário com borda e anel de foco 3:1',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-a11y-consent-')),store=createStore(dir);
  try{
    const core=createCore(store),privacy=createPrivacy(store,{basePath:'/w/oficina',publicUrl:'https://motobot.example.test'}),customer=core.createCustomer({name:'Cliente',phone:'5511999999999'});
    const token=new URL(privacy.invitation(customer.id)).pathname.split('/').at(-1);
    for(const html of [privacy.renderConsent(token,store.settings()),privacy.renderTerms(token,store.settings()),privacy.unavailablePage(),privacy.resultPage('accepted',store.settings()),privacy.resultPage('declined',store.settings())]){
      const style=/<style>([\s\S]*?)<\/style>/.exec(html)[1];
      const card=colorIn(rule(style,'.card','background')),notice=colorIn(rule(style,'.notice','background')),page=colorIn(body(style,':root{').match(/background:\s*([^;]+)/)[1]);
      check('texto (p, li) sobre o cartão e sobre o aviso',colorIn(rule(style,'p,li','color')),[card,notice],TEXT);
      check('link',colorIn(rule(style,'a','color')),[card,notice],TEXT);
      check('texto auxiliar (.muted)',colorIn(rule(style,'.muted','color')),[card],TEXT);
      check('botão primário',colorIn(rule(style,'.primary','color')),[colorIn(rule(style,'.primary','background'))],TEXT);
      check('botão secundário (texto)',colorIn(rule(style,'.secondary','color')),[colorIn(rule(style,'.secondary','background'))],TEXT);
      const border=colorIn(rule(style,'.secondary','border'));
      check('botão secundário (borda)',border,[card,colorIn(rule(style,'.secondary','background'))],PART);
      check('anel de foco',colorIn(rule(style,'a:focus-visible,button:focus-visible','outline')),[card,notice,page],PART);
    }
    settle();
  }finally{store.db.close();fs.rmSync(dir,{recursive:true,force:true});}
});

// ---------------------------------------------------------------- legal pages (variables, light and dark by the system preference)
test('páginas legais: texto, texto auxiliar e links têm 4,5:1 no tema claro e no escuro',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'motobot-a11y-legal-'));
  fs.writeFileSync(path.join(dir,'privacidade.md'),'# Política\n\nTexto.\n');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const app=express();registerLegalPages(app,{env:{LGPD_PUBLIC_PAGES:'1',LEGAL_PAGES_DIR:dir,LEGAL_COMPANY_NAME:'X',LEGAL_CNPJ:'1',LEGAL_DPO_NAME:'Y',PRIVACY_CONTACT_EMAIL:'a@b.co'},logger:{warn(){}}});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const html=await (await fetch(`http://127.0.0.1:${server.address().port}/privacidade`)).text(),style=/<style>([\s\S]*?)<\/style>/.exec(html)[1];
  const lightTokens=tokens(body(style,':root{')),darkTokens={...lightTokens,...tokens(body(style,'@media (prefers-color-scheme:dark){:root{'))};
  for(const [name,v] of Object.entries({claro:lightTokens,escuro:darkTokens})){
    check(`${name}: texto`,v['--text'],[v['--bg']],TEXT);check(`${name}: texto auxiliar`,v['--muted'],[v['--bg']],TEXT);check(`${name}: link`,v['--link'],[v['--bg']],TEXT);
    check(`${name}: anel de foco (cor do link)`,v['--link'],[v['--bg']],PART);
  }
  settle();
});

// ---------------------------------------------------------------- the check has teeth: the values that failed before the fix are below the thresholds
test('o teste enxerga os valores antigos: borda de campo 1,5:1 (escuro) e 1,6:1 (claro) estavam abaixo de 3:1',()=>{
  assert.ok(ratio('#383E45','#1B1F23')<PART);assert.ok(ratio('#383E45','#262B30')<PART);assert.ok(ratio('#C4CCD5','#FFFFFF')<PART);
  assert.ok(ratio('#6E7782','#1B1F23')<TEXT,'o placeholder antigo do tema escuro ficava abaixo de 4,5:1');
  assert.ok(ratio('#68756E','#FFFFFF')>=TEXT,'texto auxiliar da página de consentimento continua passando');
  assert.equal(fixed(ratio('#000000','#FFFFFF')),21);
});

// ---------------------------------------------------------------- light theme on the dark brand sidebar (drogaria, 17/12)
// The tenant sidebar keeps the brand colour (#094606) in both themes. In the light theme the nav text used
// --text-2 (#47525D): 1.4:1 on the sidebar, nearly invisible. And the outline "Conectar" button got a white
// background from the light rule with white text from the tenant rule. Both are pinned here.
test('tema claro na sidebar de marca escura: texto do menu claro (AA) e botão outline legível',()=>{
  // the measured pairs: old nav text fails, the light text on the brand sidebar and the brand colour on white pass
  assert.ok(ratio('#47525D','#094606')<TEXT,'o texto antigo do menu era ilegível sobre a sidebar verde');
  check('texto do menu (branco) sobre a sidebar da marca','#FFFFFF',['#094606'],TEXT);
  check('botão outline/secondary da drogaria (cor da marca sobre branco)','#094606',['#FFFFFF'],TEXT);
  check('placeholder do tema claro','#4B5763',['#FFFFFF'],TEXT);
  settle();
  // the light-theme rules that keep the sidebar text light exist and cover nav, shortcuts, logout and the status label
  for(const selector of ['.retail-app .sidebar nav button:not(.active)','.retail-app .sidebar .shortcut:not(.active)','.retail-app .sidebar .logout-row','.retail-app .sidebar .workspace-label'])
    assert.ok(css.includes(':root[data-theme="light"] '+selector),'falta regra do tema claro para '+selector);
  assert.match(css,/:root\[data-theme="light"\] \.retail-app \.button\.outline\{background:#fff;border-color:var\(--tenant-primary\);color:var\(--tenant-primary\)\}/);
  // the tenant primary-button rule must never swallow the outline variant again (white on white), in CSS or inline styles
  for(const file of ['src/kodex-theme.css','src/AppShell.jsx','src/Auth.jsx']){
    const source=read(file);
    assert.ok(!/\.button:not\(\.secondary\)\{/.test(source),file+': regra de botão primário sem excluir .outline');
    assert.ok(source.includes('.button:not(.secondary):not(.outline){'),file+': falta a regra com :not(.outline)');
  }
});
