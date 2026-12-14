import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {PRESENTATION_LIMITS,contrastFailures as serverContrastFailures,contrastRatio as serverRatio,parsePresentation} from '../server/presentation-config.js';
import {PRESET_IDS,presetContent,presetList} from '../server/presentation-presets.js';
import {SEGMENT_IDS,segmentOptions} from '../server/segments.js';
import {auditDetail,auditLabel} from '../src/auditLabels.js';
import {COLOR_KEYS,LIMITS,addBenefit,contrastChecks,contrastFailures,contrastRatio,fieldId,fieldLabel,formToPresentation,getIn,normalizeHex,presentationChanged,presentationToForm,problemLines,removeBenefit,setIn,validatePresentation} from '../src/presentationForm.js';

const read=file=>fs.readFileSync(new URL('../'+file,import.meta.url),'utf8');
const clone=value=>JSON.parse(JSON.stringify(value));
// The two models of the server, already validated (the real thing, logo files included).
const MODELS=Object.fromEntries(PRESET_IDS.map(id=>[id,parsePresentation(presetContent(id,{name:'Drogaria Teste'}))]));
const verdict=raw=>{
  let server='';
  try{parsePresentation(raw);}catch(e){server=e.message;}
  return {server,client:validatePresentation(formToPresentation(presentationToForm(raw)))};
};

test('the limits of the editor are the limits of the server',()=>{
  assert.deepEqual({...LIMITS},{...PRESENTATION_LIMITS});
});

test('contrast: same ratio, same pairs and same verdict as the server, for models and for random palettes',()=>{
  for(const [id,model] of Object.entries(MODELS)){
    const colors=model.brand.colors;
    assert.deepEqual(contrastFailures(colors),[],id+': os modelos passam');
    assert.equal(contrastChecks(colors).length,7,'sete pares, como na página');
  }
  assert.equal(contrastRatio('#000000','#FFFFFF'),serverRatio('#000000','#FFFFFF'));
  let seed=20260101;
  const next=()=>{seed=(seed*1664525+1013904223)>>>0;return seed;};
  const hex=()=>'#'+(next()&0xFFFFFF).toString(16).padStart(6,'0').toUpperCase();
  let failedSomewhere=0,passedEverywhere=0;
  for(let i=0;i<300;i++){
    // Half of the palettes are a good model with one colour drawn at random (they pass or fail by a thin margin), half are fully random.
    const colors=i%2?{...MODELS.drogaria.brand.colors,[COLOR_KEYS[next()%COLOR_KEYS.length]]:hex()}:Object.fromEntries(COLOR_KEYS.map(key=>[key,hex()]));
    const mine=contrastFailures(colors),theirs=serverContrastFailures(colors);
    assert.equal(mine.length,theirs.length,JSON.stringify(colors));
    for(const check of contrastChecks(colors))assert.equal(check.ratio,serverRatio(check.foreground,check.background));
    if(mine.length)failedSomewhere++;else passedEverywhere++;
  }
  assert.ok(failedSomewhere>20&&passedEverywhere>5,`o sorteio exercita aprovados e reprovados: ${passedEverywhere}/${failedSomewhere}`);
});

test('contrast: a failed pair is named in words, a half-typed colour is "sem medida" and a lower-case hex is understood',()=>{
  const colors={...MODELS.drogaria.brand.colors,ink:'#CCCCCC',bg:'#FFFFFF'};
  const failed=contrastFailures(colors);
  assert.deepEqual(failed.map(check=>check.id),['ink-bg']);
  assert.match(failed[0].message,/^Texto principal sobre o fundo: 1,6\d:1 \(mínimo 4,5:1\)$/);
  assert.throws(()=>parsePresentation({...MODELS.drogaria,brand:{...MODELS.drogaria.brand,colors}}),/falta de contraste/);
  const half=contrastChecks({...colors,link:'#12'});
  assert.equal(half.find(check=>check.id==='link-bg').state,'invalid');
  assert.match(half.find(check=>check.id==='link-bg').message,/#RRGGBB/);
  assert.equal(normalizeHex(' 0b5d3b '),'#0B5D3B');
  assert.equal(normalizeHex('#0b5d3b'),'#0B5D3B');
  assert.equal(normalizeHex('abc'),'ABC');
  assert.equal(normalizeHex(undefined),'');
  assert.deepEqual(contrastFailures({...MODELS.drogaria.brand.colors,primary:'#0b5d3b'}),[]);
});

test('form <-> object: every model survives the round trip unchanged and is valid for the editor and for the server',()=>{
  for(const [id,model] of Object.entries(MODELS)){
    const form=presentationToForm(model),back=formToPresentation(form);
    assert.deepEqual(back,model,id+': o objeto salvo volta igual');
    assert.deepEqual(validatePresentation(back).errors,{},id);
    assert.equal(presentationChanged(model,form),false,id+': nada mudou');
    assert.equal(parsePresentation(back).v,1,'o servidor aceita o que o formulário envia');
    assert.ok(form.benefits.every(item=>/^b\d+$/.test(item.id)),'cada benefício tem uma chave estável');
    assert.ok(!JSON.stringify(back).includes('"id"'),'a chave do item não vai para o servidor');
  }
  const nacional=presentationToForm(MODELS['drogaria-nacional']),generic=presentationToForm(MODELS.drogaria);
  assert.ok(nacional.brand.logo&&nacional.client,'o modelo com marca tem logo e Instagram do cliente');
  assert.ok(!generic.brand.logo&&!generic.client,'o modelo genérico não tem');
  assert.equal(nacional.steps.length,3);
});

test('form -> object tidies exactly like the server: spaces, quebras de linha, caracteres invisíveis, hex em minúsculas, frase vazia some',()=>{
  const form=presentationToForm(MODELS.drogaria);
  form.brand.name='  Drogaria\n  Teste\u200B  ';
  form.brand.tagline='   ';
  form.brand.colors.primary=' #0b5d3b ';
  form.hero.cta.url='  https://wa.me/5561982775972  ';
  form.robots='qualquer';
  const out=formToPresentation(form);
  assert.equal(out.brand.name,'Drogaria Teste');
  assert.ok(!('tagline' in out.brand),'frase vazia não é enviada (o servidor recusaria texto vazio)');
  assert.equal(out.brand.colors.primary,'#0B5D3B');
  assert.equal(out.hero.cta.url,'https://wa.me/5561982775972');
  assert.equal(out.robots,'noindex','só noindex ou index');
  assert.deepEqual(validatePresentation(out).errors,{});
  assert.equal(parsePresentation(out).brand.name,'Drogaria Teste');
  // The same tidying: what the server stores equals what the form sends.
  assert.deepEqual(parsePresentation(out),out);
});

test('changed: only a real edit counts, and it is compared after tidying',()=>{
  const saved=MODELS['drogaria-nacional'],form=presentationToForm(saved);
  assert.equal(presentationChanged(saved,form),false);
  assert.equal(presentationChanged(saved,setIn(form,'brand.colors.primary',saved.brand.colors.primary.toLowerCase())),false,'maiúscula/minúscula não é mudança');
  assert.equal(presentationChanged(saved,setIn(form,'brand.name','  '+saved.brand.name+'  ')),false,'espaços nas pontas não são mudança');
  assert.equal(presentationChanged(saved,setIn(form,'robots','index')),true);
  assert.equal(presentationChanged(saved,setIn(form,'footer.text','Outro rodapé')),true);
  assert.equal(presentationChanged(saved,addBenefit(form)),true);
  assert.equal(presentationChanged(saved,setIn(form,'brand.logo.alt','Outra descrição')),true);
});

test('validation: same verdict as the server for each kind of mistake, with the message next to the field',()=>{
  const base=MODELS['drogaria-nacional'];
  const cases=[
    ['nome vazio',p=>{p.brand.name='';},'brand.name','preencha este campo'],
    ['nome longo',p=>{p.brand.name='x'.repeat(61);},'brand.name','máximo 60 caracteres'],
    ['HTML no título',p=>{p.hero.headline='Olá <b>mundo</b>';},'hero.headline','marcação HTML'],
    ['alt do logo vazio',p=>{p.brand.logo.alt='';},'brand.logo.alt','preencha este campo'],
    ['cor sem #',p=>{p.brand.colors.accent='FCC70';},'brand.colors.accent','#RRGGBB'],
    ['link do botão com http',p=>{p.hero.cta.url='http://exemplo.com.br';},'hero.cta.url','link https'],
    ['link do botão com javascript',p=>{p.hero.cta.url='javascript:alert(1)';},'hero.cta.url','link https'],
    ['link do botão com usuário e senha',p=>{p.hero.cta.url='https://a:b@exemplo.com.br/';},'hero.cta.url','link https'],
    ['WhatsApp sem número',p=>{p.contact.whatsappUrl='https://wa.me/abc';},'contact.whatsappUrl','wa.me'],
    ['Instagram sem arroba',p=>{p.contact.instagram='kodex';},'contact.instagram','@usuario'],
    ['link do Instagram de outro site',p=>{p.contact.instagramUrl='https://exemplo.com/kodex/';},'contact.instagramUrl','instagram.com'],
    ['Instagram do cliente inválido',p=>{p.client.instagram='@';},'client.instagram','@usuario'],
    ['só 2 passos',p=>{p.steps.pop();},'steps.2.title','preencha este campo'],
    ['nenhum benefício',p=>{p.benefits=[];},'benefits','de 1 a 8'],
    ['nove benefícios',p=>{while(p.benefits.length<9)p.benefits.push({title:'Mais um',text:'Mais um texto'});},'benefits','de 1 a 8'],
    ['texto de benefício vazio',p=>{p.benefits[1].text='';},'benefits.1.text','preencha este campo'],
    ['rodapé longo',p=>{p.footer.text='y'.repeat(201);},'footer.text','máximo 200 caracteres']
  ];
  for(const [name,mutate,path,piece] of cases){
    const raw=clone(base);mutate(raw);
    const {server,client}=verdict(raw);
    assert.ok(server,name+': o servidor recusa');
    assert.ok(client.count>0,name+': o editor também recusa');
    assert.ok(Object.hasOwn(client.errors,path),name+': erro no campo '+path+' → '+JSON.stringify(client.errors));
    assert.ok(client.errors[path].includes(piece),name+': '+client.errors[path]);
  }
  // And what the server accepts is accepted here (a null optional field, a longer-but-valid text, the other robots value).
  for(const mutate of [p=>{p.robots='index';},p=>{delete p.brand.tagline;},p=>{p.hero.subtitle='z'.repeat(400);},p=>{p.benefits.push({title:'Mais um',text:'Mais um texto'});}]){
    const raw=clone(base);mutate(raw);
    const {server,client}=verdict(raw);
    assert.equal(server,'');assert.equal(client.count,0);
  }
});

test('problem lines name the field in plain words (steps and benefits are counted from 1) and the form ids are stable',()=>{
  assert.deepEqual(problemLines({'brand.name':'preencha este campo','benefits.1.title':'texto longo demais (máximo 80 caracteres)','brand.colors.onPrimary':'use uma cor no formato #RRGGBB',steps:'Como funciona: informe exatamente 3 passos.'}),[
    'Nome da marca: preencha este campo',
    'Benefício 2: título: texto longo demais (máximo 80 caracteres)',
    'Cor: Texto sobre a cor principal: use uma cor no formato #RRGGBB',
    'Como funciona: informe exatamente 3 passos.'
  ]);
  assert.equal(fieldLabel('steps.0.text'),'Passo 1: texto');
  assert.equal(fieldLabel('hero.cta.url'),'Link do botão principal');
  assert.equal(fieldId('benefits.2.title'),'pres-benefits-2-title');
  assert.equal(fieldId('brand.colors.onPrimary'),'pres-brand-colors-onPrimary');
});

test('edits are immutable, reject prototype paths and the benefit list stays between 1 and 8',()=>{
  const form=presentationToForm(MODELS.drogaria),before=JSON.stringify(form);
  const next=setIn(form,'steps.1.title','Novo');
  assert.equal(next.steps[1].title,'Novo');assert.equal(JSON.stringify(form),before,'o original não muda');
  assert.equal(getIn(next,'hero.cta.label'),form.hero.cta.label);assert.equal(getIn(next,'a.b.c'),undefined);
  for(const path of ['__proto__.x','hero.__proto__.polluted','constructor.prototype.x'])assert.throws(()=>setIn(form,path,1),/Caminho inválido/);
  assert.equal({}.polluted,undefined);
  let grown=form;
  for(let i=0;i<20;i++)grown=addBenefit(grown);
  assert.equal(grown.benefits.length,LIMITS.benefits);
  assert.equal(new Set(grown.benefits.map(item=>item.id)).size,grown.benefits.length,'chaves únicas');
  const [first]=grown.benefits;
  let shrunk=grown;
  for(const item of grown.benefits)shrunk=removeBenefit(shrunk,item.id);
  assert.equal(shrunk.benefits.length,1,'sempre sobra 1');
  assert.ok(!shrunk.benefits.some(item=>item.id===first.id)||shrunk.benefits.length===1);
  const reused=addBenefit(removeBenefit(grown,grown.benefits[2].id));
  assert.equal(new Set(reused.benefits.map(item=>item.id)).size,reused.benefits.length);
});

test('audit: every code of the presentation has a plain label (the codes are read from the server, constants included)',()=>{
  const source=read('server/master-admin.js'),block=/const PRESENTATION_AUDIT=\{([^}]*)\}/.exec(source);
  assert.ok(block,'o servidor deixou de declarar PRESENTATION_AUDIT: atualize este teste');
  const codes=[...block[1].matchAll(/:'([a-z_]+)'/g)].map(m=>m[1]);
  assert.deepEqual(codes.sort(),['presentation_preset_applied','presentation_saved','presentation_unpublished']);
  // Any other presentation_* code written anywhere on the server needs a label too.
  const all=new Set(codes);
  for(const file of fs.readdirSync(new URL('../server/',import.meta.url)).filter(name=>name.endsWith('.js')))for(const m of read('server/'+file).matchAll(/'(presentation_[a-z_]+)'/g))all.add(m[1]);
  for(const code of all)assert.notEqual(auditLabel(code),'Evento do sistema',code+' sem tradução');
  assert.equal(auditLabel('presentation_saved'),'Apresentação pública salva');
  assert.equal(auditLabel('presentation_unpublished'),'Apresentação pública removida');
  assert.equal(auditLabel('presentation_preset_applied'),'Modelo de apresentação aplicado');
});

test('audit detail: the model that was applied is named (company trail "id", master trail "company:id"); nothing else leaks',()=>{
  const names=Object.fromEntries(presetList().map(p=>[p.id,p.label]));
  for(const id of PRESET_IDS){
    assert.equal(auditDetail('presentation_preset_applied',id),'Modelo: '+names[id]);
    assert.equal(auditDetail('presentation_preset_applied','7b0c2f9e-1111-4222-8333-944455556666:'+id),'Modelo: '+names[id]);
  }
  assert.equal(auditDetail('presentation_preset_applied','modelo-que-nao-existe'),'');
  assert.equal(auditDetail('presentation_preset_applied',''),'');
  assert.equal(auditDetail('presentation_saved','v1'),'');
  assert.equal(auditDetail('settings_saved','presentation'),'Campos alterados: Apresentação pública');
  assert.equal(auditDetail('settings_saved','retail'),'Campos alterados: Regras da drogaria');
});

test('master panel: the new company form offers every segment the server has (Oficina first, as before) and the edit form says the segment is set at creation',()=>{
  const forms=read('src/MasterForms.jsx');
  assert.ok(forms.includes("data.segments.map(s=>Option(s.id,s.label))"),'a lista de segmentos vem do servidor');
  assert.ok(forms.includes("segment:'oficina',plan_id:plans[0]?.id"),'Oficina continua sendo o padrão da empresa nova');
  assert.ok(forms.includes('Drogaria: página de apresentação e (em breve) fluxo de pedidos.'));
  assert.ok(forms.includes("workshop?'O segmento é definido ao criar a empresa.'"));
  assert.deepEqual(segmentOptions().map(s=>s.id),SEGMENT_IDS);
  assert.ok(SEGMENT_IDS.includes('drogaria')&&SEGMENT_IDS[0]==='oficina');
});

test('presentation block: it exists only in the master company page, asks the server, and uses the existing routes and the confirmation texts',()=>{
  const block=read('src/MasterPresentation.jsx'),company=read('src/MasterCompany.jsx');
  assert.ok(company.includes("import {PresentationPanel} from './MasterPresentation';")&&company.includes('<PresentationPanel '));
  for(const other of ['Company.jsx','settings.jsx','AppShell.jsx','main.jsx','Overview.jsx','ServiceCatalog.jsx'])assert.ok(!/MasterPresentation|PresentationPanel|presentationForm/.test(read('src/'+other)),other+' não pode conhecer a apresentação pública');
  assert.ok(block.includes('if(!view.available)return null;'),'sem segmento Drogaria o bloco não existe');
  assert.ok(block.includes("api(base+'/preset',{preset:preset.id})")&&block.includes("{presentation:next},'PATCH'")&&block.includes("{presentation:null},'PATCH'"));
  assert.ok(block.includes('Aplicar o modelo substitui a configuração atual da apresentação.'));
  assert.ok(block.includes('Permitir indexação por buscadores')&&block.includes('Ligue somente depois da autorização do dono da marca.'));
  assert.ok(block.includes('target="_blank" rel="noopener noreferrer"'),'a página abre em outra aba, sem ligação com esta');
  assert.ok(!/<iframe/i.test(block),'sem iframe: só o link Abrir página');
  assert.ok(!/dangerouslySetInnerHTML/.test(block));
  assert.ok(block.includes('safeUrl(view.url)'),'o endereço do servidor passa pelo safeUrl');
  assert.ok(block.includes('role="alert"'),'os erros ficam em role=alert');
  assert.ok(!/localStorage|sessionStorage/.test(block));
  // Only what the server needs: the editor sends the whole version-1 object, and only when something changed.
  assert.ok(block.includes('presentationChanged(saved,form)')&&block.includes('Nenhuma alteração para salvar.'));
});
