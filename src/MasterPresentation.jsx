import React,{useCallback,useEffect,useId,useRef,useState} from 'react';
import {AlertCircle,ArrowUpRight,CheckCircle2,Copy,Plus,RefreshCw,Trash2} from 'lucide-react';
import {Badge,Button,ConfirmAction,Field,Panel} from './components';
import {api} from './api';
import {seg} from './masterRoutes';
import {safeUrl} from './safeUrl';
import {COLOR_HELP,COLOR_KEYS,COLOR_LABELS,LIMITS,addBenefit,contrastChecks,fieldId,formToPresentation,getIn,isHex,normalizeHex,presentationChanged,presentationToForm,problemLines,removeBenefit,setIn,validatePresentation} from './presentationForm';
import {EMPTY_RETAIL,RETAIL_NOTE,addArea,buildRetail,deliveryWarnings,fieldLabel,problemLines as retailProblemLines,removeArea,retailChanged,retailToForm,summarizeRetail} from './retailForm';

// "Apresentação pública" of a company of the Drogaria segment (master panel, tab Configuração). The server decides everything that matters:
// GET /presentation says whether the block exists (available), the models and the saved configuration; POST /presentation/preset applies a model;
// PATCH /settings {presentation} saves the whole version-1 object (null unpublishes). The checks in presentationForm.js only save a round trip
// and say what is wrong next to the field; whatever the server refuses is shown in the form as it was written (role="alert").

// A dialog closes on its own and gives the focus back to the control that opened it; when that control is gone (it was the Despublicar button) the focus goes here.
const focusLater=id=>setTimeout(()=>document.getElementById(id)?.focus(),60);

function PField({path,label,value,onChange,max,area=false,rows=3,help,error,inputMode}){
  const id=fieldId(path),errorId=id+'-erro',hint=[help,max?`Até ${max} caracteres.`:''].filter(Boolean).join(' ')||undefined;
  const shared={id,name:path,value,maxLength:max,autoComplete:'off','aria-invalid':error?true:undefined,'aria-describedby':error?errorId:undefined};
  return <Field label={label} hint={hint}>
    {area?<textarea {...shared} rows={rows} onChange={e=>onChange(path,e.target.value)}/>:<input {...shared} type="text" inputMode={inputMode} onChange={e=>onChange(path,e.target.value)}/>}
    {error&&<small id={errorId} className="field-error">{error}</small>}
  </Field>;
}

// The hex text is the field (it has the label); the colour picker next to it is a shortcut with its own name.
function ColorField({colorKey,value,onChange,error}){
  const path='brand.colors.'+colorKey,id=fieldId(path),errorId=id+'-erro',hex=normalizeHex(value),label=COLOR_LABELS[colorKey];
  return <Field label={label} hint={COLOR_HELP[colorKey]+' Formato #RRGGBB.'}>
    <div className="color-row">
      <input id={id} name={path} type="text" value={value} maxLength={7} autoComplete="off" spellCheck={false} aria-invalid={error?true:undefined} aria-describedby={error?errorId:undefined} onChange={e=>onChange(path,e.target.value)} onBlur={()=>{if(value!==hex)onChange(path,hex);}}/>
      <input type="color" className="color-picker" aria-label={`Escolher no seletor: ${label.toLowerCase()}`} value={isHex(hex)?hex.toLowerCase():'#000000'} onChange={e=>onChange(path,e.target.value.toUpperCase())}/>
    </div>
    {error&&<small id={errorId} className="field-error">{error}</small>}
  </Field>;
}

// One line per pair the page draws, measured here with the server's formula. A failed pair is written out (icon and words, never colour alone).
function ContrastList({colors}){
  const checks=contrastChecks(colors),failed=checks.filter(c=>c.state==='fail').length,pending=checks.filter(c=>c.state==='invalid').length,titleId=useId();
  const summary=failed?`${failed} ${failed===1?'par de cores reprovado':'pares de cores reprovados'}: o servidor vai recusar esta paleta. Escolha cores mais distantes.`:pending?'Informe todas as cores no formato #RRGGBB para medir o contraste.':'Todas as cores têm contraste suficiente.';
  return <div className="pres-contrast" role="group" aria-labelledby={titleId}>
    <b id={titleId}>Contraste das cores</b>
    <p role="status" className={failed?'pres-contrast-summary bad':'pres-contrast-summary'}>{summary}</p>
    <ul>{checks.map(c=><li key={c.id} className={c.state}>
      <span className="pres-swatch" aria-hidden="true" style={c.state==='invalid'?undefined:{background:c.background}}><i style={c.state==='invalid'?undefined:{background:c.foreground}}/></span>
      <span className="pres-contrast-text">{c.message}</span>
      <span className="pres-contrast-state">{c.state==='pass'?<><CheckCircle2 size={15}/> Aprovado</>:c.state==='fail'?<><AlertCircle size={15}/> Reprovado</>:'Sem medida'}</span>
    </li>)}</ul>
  </div>;
}

function PresentationEditor({saved,onSave}){
  const [form,setForm]=useState(()=>presentationToForm(saved)),[showErrors,setShowErrors]=useState(false),[problems,setProblems]=useState([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[announce,setAnnounce]=useState('');
  const focusAfter=useRef(null),robotsHelp=useId(),set=useCallback((path,value)=>setForm(current=>setIn(current,path,value)),[]);
  const {errors}=validatePresentation(formToPresentation(form)),shown=showErrors?errors:{};
  // After adding a benefit the focus goes to its first field; after removing one, to the "Adicionar benefício" button.
  useEffect(()=>{if(focusAfter.current){document.getElementById(focusAfter.current)?.focus();focusAfter.current=null;}},[form.benefits.length]);
  const pf=(path,label,options={})=><PField key={path} path={path} label={label} value={getIn(form,path)??''} onChange={set} error={shown[path]} {...options}/>;
  async function submit(event){
    event.preventDefault();setError('');
    const next=formToPresentation(form),{errors:found}=validatePresentation(next),paths=Object.keys(found);
    if(paths.length){
      setShowErrors(true);setProblems(problemLines(found));
      const first=paths.map(fieldId).find(id=>document.getElementById(id));
      if(first)document.getElementById(first).focus();
      return;
    }
    setProblems([]);
    if(!presentationChanged(saved,form)){setError('Nenhuma alteração para salvar.');return;}
    setBusy(true);
    try{await onSave(next);}catch(e){setError(e.message);}finally{setBusy(false);}
  }
  function add(){
    if(form.benefits.length>=LIMITS.benefits)return;
    focusAfter.current=fieldId(`benefits.${form.benefits.length}.title`);
    setForm(current=>addBenefit(current));setAnnounce(`Benefício ${form.benefits.length+1} adicionado.`);
  }
  function remove(item,index){
    if(form.benefits.length<=1)return;
    focusAfter.current='pres-add-benefit';
    setForm(current=>removeBenefit(current,item.id));setAnnounce(`Benefício ${index+1} removido. Restam ${form.benefits.length-1}.`);
  }
  const L=LIMITS;
  return <form onSubmit={submit} aria-label="Conteúdo da apresentação pública" noValidate>
    <p className="quiet-note">Os textos são de uma linha só (quebras de linha viram espaço) e não aceitam os sinais &lt; e &gt;. A página só muda depois de “Salvar apresentação”.</p>
    <fieldset className="form-section"><legend>Marca</legend>
      <div className="form-grid">
        {pf('brand.name','Nome da marca',{max:L.name})}
        {pf('brand.tagline','Frase da marca (opcional)',{max:L.tagline})}
      </div>
      {form.brand.logo&&<>
        {pf('brand.logo.alt','Descrição do logotipo (texto alternativo)',{max:L.alt,help:'Lido por leitores de tela no lugar da imagem.'})}
        <p className="muted">Arquivo do logotipo: <code className="mono">{form.brand.logo.src}</code> (vem do modelo e não é editado aqui).</p>
      </>}
    </fieldset>
    <fieldset className="form-section"><legend>Cores</legend>
      <div className="form-grid">{COLOR_KEYS.map(key=><ColorField key={key} colorKey={key} value={form.brand.colors[key]} onChange={set} error={shown['brand.colors.'+key]}/>)}</div>
      <ContrastList colors={form.brand.colors}/>
    </fieldset>
    <fieldset className="form-section"><legend>Chamada principal</legend>
      {pf('hero.headline','Título',{max:L.headline,area:true,rows:2})}
      {pf('hero.subtitle','Subtítulo',{max:L.subtitle,area:true})}
      <div className="form-grid">
        {pf('hero.cta.label','Texto do botão',{max:L.label})}
        {pf('hero.cta.url','Link do botão',{max:L.url,inputMode:'url',help:'Começa com https://.'})}
      </div>
    </fieldset>
    <fieldset className="form-section"><legend>Como funciona (3 passos)</legend>
      <div className="pres-list">{form.steps.map((step,i)=><fieldset className="pres-item" key={'step'+i}><legend>Passo {i+1}</legend>
        {pf(`steps.${i}.title`,'Título',{max:L.itemTitle})}
        {pf(`steps.${i}.text`,'Texto',{max:L.itemText,area:true})}
      </fieldset>)}</div>
    </fieldset>
    <fieldset className="form-section"><legend>Benefícios (de 1 a {L.benefits})</legend>
      <div className="pres-list">{form.benefits.map((item,i)=><fieldset className="pres-item" key={item.id}><legend>Benefício {i+1}</legend>
        {pf(`benefits.${i}.title`,'Título',{max:L.itemTitle})}
        {pf(`benefits.${i}.text`,'Texto',{max:L.itemText,area:true})}
        <div className="row-actions"><Button type="button" small secondary disabled={form.benefits.length<=1} reason="A página precisa de pelo menos 1 benefício." aria-label={`Remover benefício ${i+1}`} onClick={()=>remove(item,i)}><Trash2 size={15}/> Remover</Button></div>
      </fieldset>)}</div>
      {errors.benefits&&<p className="field-error">{errors.benefits}</p>}
      <div className="row-actions"><Button id="pres-add-benefit" type="button" small secondary disabled={form.benefits.length>=L.benefits} reason={`Limite de ${L.benefits} benefícios.`} onClick={add}><Plus size={15}/> Adicionar benefício</Button></div>
      <p role="status" className="sr-only">{announce}</p>
    </fieldset>
    <fieldset className="form-section"><legend>Segurança e responsabilidade</legend>
      {pf('safety.title','Título',{max:L.longTitle})}
      {pf('safety.text','Texto',{max:L.longText,area:true,rows:4})}
    </fieldset>
    <fieldset className="form-section"><legend>Oferta</legend>
      {pf('offer.title','Título',{max:L.longTitle})}
      {pf('offer.text','Texto',{max:L.longText,area:true,rows:4})}
    </fieldset>
    <fieldset className="form-section"><legend>Contato</legend>
      <div className="form-grid">
        {pf('contact.whatsappLabel','Texto do WhatsApp',{max:L.whatsappLabel})}
        {pf('contact.whatsappUrl','Link do WhatsApp',{max:L.url,inputMode:'url',help:'Formato https://wa.me/ com o número, com DDI e DDD.'})}
        {pf('contact.instagram','Instagram (usuário)',{max:L.handle,help:'Formato @usuario.'})}
        {pf('contact.instagramUrl','Instagram (link)',{max:L.url,inputMode:'url',help:'Formato https://www.instagram.com/usuario/.'})}
      </div>
      {form.client&&<div className="form-grid">
        {pf('client.instagram','Instagram do cliente (usuário)',{max:L.handle,help:'Formato @usuario.'})}
        {pf('client.instagramUrl','Instagram do cliente (link)',{max:L.url,inputMode:'url',help:'Formato https://www.instagram.com/usuario/.'})}
      </div>}
    </fieldset>
    <fieldset className="form-section"><legend>Rodapé</legend>
      {pf('footer.text','Texto do rodapé',{max:L.footer})}
    </fieldset>
    <fieldset className="form-section"><legend>Buscadores</legend>
      <label className="toggle"><input type="checkbox" name="robots" checked={form.robots==='index'} aria-describedby={robotsHelp} onChange={e=>set('robots',e.target.checked?'index':'noindex')}/><span><b>Permitir indexação por buscadores</b><small id={robotsHelp}>Desligado, a página não aparece em buscas como o Google (noindex). Ligue somente depois da autorização do dono da marca.</small></span></label>
      {form.robots==='index'&&<p className="key-warning"><b>Atenção:</b> com a indexação ligada, qualquer pessoa pode encontrar esta página em buscas. Confirme antes a autorização do dono da marca.</p>}
    </fieldset>
    {errors.total&&<p className="field-error">{errors.total}</p>}
    {problems.length>0&&<div role="alert" className="error"><AlertCircle size={18}/><div><b>Corrija antes de salvar:</b><ul className="pres-problems">{problems.map(line=><li key={line}>{line}</li>)}</ul></div></div>}
    {error&&<p role="alert" className="error"><AlertCircle size={18}/>{error}</p>}
    <div className="form-actions"><Button type="submit" busy={busy}>Salvar apresentação</Button></div>
  </form>;
}

// Link to the public page (a new tab, never an iframe) and a copy button whose result is announced and written.
function PageLink({href,full,onUnpublish}){
  const [copied,setCopied]=useState(false),[failed,setFailed]=useState(false),code=useRef(null);
  useEffect(()=>{if(!copied)return;const timer=setTimeout(()=>setCopied(false),4000);return()=>clearTimeout(timer);},[copied]);
  function selectLink(){
    const selection=window.getSelection?.();
    if(!selection||!code.current)return;
    const range=document.createRange();range.selectNodeContents(code.current);selection.removeAllRanges();selection.addRange(range);
  }
  async function copy(){
    try{await navigator.clipboard.writeText(full);setCopied(true);setFailed(false);}
    catch{setCopied(false);setFailed(true);selectLink();}
  }
  return <>
    <dl className="detail-list compact"><div><dt>Endereço da página</dt><dd><code ref={code} className="mono pres-url">{full}</code></dd></div></dl>
    <div className="row-actions">
      <a className="button small" href={href} target="_blank" rel="noopener noreferrer">Abrir página<span className="sr-only"> (abre em uma nova aba)</span><ArrowUpRight size={15}/></a>
      <Button type="button" small secondary onClick={copy}><Copy size={15}/> {copied?'Link copiado':'Copiar link'}</Button>
      <Button type="button" small secondary onClick={onUnpublish}>Despublicar</Button>
    </div>
    <p role="status" className="sr-only">{copied?'Link copiado.':''}</p>
    {failed&&<p role="alert" className="error"><AlertCircle size={18}/>Não foi possível copiar automaticamente. O link está selecionado: copie com Ctrl+C.</p>}
    <p className="muted">Para conferir uma mudança, salve e abra a página: ela mostra o que está salvo.</p>
  </>;
}

function ModelForm({view,onApply}){
  const [choice,setChoice]=useState(view.presets[0]?.id||''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const preset=view.presets.find(p=>p.id===choice);
  async function submit(event){
    event.preventDefault();setError('');
    if(!preset)return;
    setBusy(true);
    try{await onApply(preset);}catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <form onSubmit={submit} aria-label="Modelo da apresentação">
    <div className="form-grid">
      <Field label="Modelo" hint={preset?.description}>
        <select id="pres-model" name="preset" value={choice} onChange={e=>setChoice(e.target.value)}>{view.presets.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select>
      </Field>
    </div>
    {error&&<p role="alert" className="error"><AlertCircle size={18}/>{error}</p>}
    <div className="form-actions"><Button type="submit" secondary={view.published} busy={busy} disabled={!preset}>Aplicar modelo</Button></div>
  </form>;
}

function RetailRulesPanel({id,ctx}){
  const {act}=ctx,settingsPath=`/workshops/${seg(id)}/settings`;
  const [saved,setSaved]=useState(null),[form,setForm]=useState(()=>retailToForm(EMPTY_RETAIL)),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[busy,setBusy]=useState(false);
  const latest=useRef(0);
  const reload=useCallback(async()=>{
    const mine=++latest.current;
    try{
      const settings=await api(settingsPath);
      if(mine===latest.current){const retail=settings.retail||EMPTY_RETAIL;setSaved(retail);setForm(retailToForm(retail));setLoadError('');}
    }catch(e){if(mine===latest.current)setLoadError(e.message);}
  },[settingsPath]);
  useEffect(()=>{reload();return()=>{latest.current+=1;};},[reload]);
  const result=buildRetail(form,saved||EMPTY_RETAIL),warnings=deliveryWarnings(form),problems=retailProblemLines(result.errors);
  const set=(key,value)=>setForm(current=>({...current,[key]:value}));
  const setArea=(id,key,value)=>setForm(current=>({...current,areas:current.areas.map(area=>area.id===id?{...area,[key]:value}:area)}));
  async function submit(event){
    event.preventDefault();setError('');
    if(problems.length){setError('Corrija os campos destacados antes de salvar.');return;}
    if(warnings.length){setError(warnings.join(' '));return;}
    if(!retailChanged(saved||EMPTY_RETAIL,form)){setError('Nenhuma alteração para salvar.');return;}
    setBusy(true);
    try{await act(()=>api(settingsPath,{retail:result.retail},'PATCH'),'Regras da drogaria salvas',false);await reload();}
    catch(e){setError(e.message);}
    finally{setBusy(false);}
  }
  const summary=summarizeRetail(saved);
  return <Panel title="Regras da drogaria" detail={RETAIL_NOTE}>
    {loadError&&<div role="alert" className="error"><AlertCircle size={18}/><span>{loadError}</span><Button type="button" small secondary onClick={reload}><RefreshCw size={15}/> Tentar novamente</Button></div>}
    {summary.length>0&&<dl className="detail-list compact retail-summary">{summary.map(item=><div key={item.key}><dt>{item.label}</dt><dd>{item.example?<strong className="retail-example">{item.value} — apenas demonstração</strong>:item.value}</dd></div>)}</dl>}
    <p className="muted">Estas regras ficam salvas por empresa, mas ainda não alteram as respostas da Lara. O fluxo operacional entra na Fatia 1.</p>
    {!loadError&&<form onSubmit={submit} aria-label="Regras de entrega da drogaria" className="retail-rules-form">
      <fieldset className="form-section"><legend>Entrega</legend>
        <label className="toggle"><input type="checkbox" checked={form.enabled} onChange={e=>set('enabled',e.target.checked)}/><span><b>Ativar entrega por área</b><small>Deixe desligado até cadastrar bairros e taxas reais. Uma taxa marcada como exemplo não pode ser usada para entrega ativa.</small></span></label>
        <div className="form-grid">
          <Field label="Taxa de entrega padrão" hint={result.errors.feeText||'Valor em reais, por exemplo 6,00.'}><input type="text" inputMode="decimal" value={form.feeText} aria-invalid={!!result.errors.feeText} onChange={e=>set('feeText',e.target.value)}/></Field>
          <Field label="Pedido mínimo" hint={result.errors.minText||'Use 0,00 se não houver pedido mínimo.'}><input type="text" inputMode="decimal" value={form.minText} aria-invalid={!!result.errors.minText} onChange={e=>set('minText',e.target.value)}/></Field>
        </div>
        <label className="toggle"><input type="checkbox" checked={form.feeExample} onChange={e=>set('feeExample',e.target.checked)}/><span><b>Esta taxa é só um exemplo</b><small>Marcada como exemplo, ela será exibida como “Exemplo: R$ …” e não poderá ativar a entrega.</small></span></label>
        {result.errors.feeText&&<p className="field-error">{fieldLabel('feeText')}: {result.errors.feeText}</p>}
        {result.errors.minText&&<p className="field-error">{fieldLabel('minText')}: {result.errors.minText}</p>}
        {form.areas.map((area,index)=><fieldset className="retail-area" key={area.id}>
          <legend>Área de entrega {index+1}</legend>
          <div className="form-grid">
            <Field label={`Nome da área ${index+1}`} hint={result.errors[`areas.${index}.name`]}><input type="text" maxLength="60" value={area.name} aria-invalid={!!result.errors[`areas.${index}.name`]} onChange={e=>setArea(area.id,'name',e.target.value)}/></Field>
            <Field label={`Taxa da área ${index+1}`} hint={result.errors[`areas.${index}.feeText`]||'Valor em reais.'}><input type="text" inputMode="decimal" value={area.feeText} aria-invalid={!!result.errors[`areas.${index}.feeText`]} onChange={e=>setArea(area.id,'feeText',e.target.value)}/></Field>
          </div>
          <Button type="button" small secondary onClick={()=>setForm(current=>removeArea(current,area.id))}>Remover área {index+1}</Button>
        </fieldset>)}
        {result.errors.areas&&<p className="field-error">{result.errors.areas}</p>}
        <Button type="button" small secondary disabled={form.areas.length>=50} onClick={()=>setForm(addArea)}>Adicionar área</Button>
        {warnings.length>0&&<p className="key-warning">{warnings.join(' ')}</p>}
      </fieldset>
      {error&&<p role="alert" className="error"><AlertCircle size={18}/>{error}</p>}
      {problems.length>0&&<div role="alert" className="error"><AlertCircle size={18}/><div><b>Corrija antes de salvar:</b><ul className="pres-problems">{problems.map(line=><li key={line}>{line}</li>)}</ul></div></div>}
      <div className="form-actions"><Button type="submit" busy={busy} disabled={!!loadError}>Salvar regras da drogaria</Button></div>
    </form>}
  </Panel>;
}

export function PresentationPanel({id,ctx}){
  const {act,setModal}=ctx,base=`/workshops/${seg(id)}/presentation`,settingsPath=`/workshops/${seg(id)}/settings`;
  const [view,setView]=useState(null),[error,setError]=useState(''),[revision,setRevision]=useState(0),latest=useRef(0);
  const reload=useCallback(()=>{
    const mine=++latest.current;
    return api(base).then(next=>{if(mine===latest.current){setView(next);setError('');}}).catch(e=>{if(mine===latest.current)setError(e.message);});
  },[base]);
  useEffect(()=>{reload();return()=>{latest.current+=1;};},[reload]);
  // Saving and unpublishing answer with the full settings; the block reads its own state again.
  const refresh=useCallback(async()=>{const next=await api(base);latest.current+=1;setView(next);setError('');},[base]);
  if(!view)return error?<div role="alert" className="error load-error"><span>{error}</span><Button small secondary onClick={reload}><RefreshCw size={15}/> Tentar novamente</Button></div>:null;
  // 15/12/2026: a drogaria não tem página pública de apresentação — sem editor nem link no mestre.
  // As regras da drogaria continuam editáveis aqui; para qualquer outro segmento, o bloco não existe.
  if(!view.available)return view.segment==='drogaria'?<RetailRulesPanel id={id} ctx={ctx}/>:null;
  const href=safeUrl(view.url),full=href?new URL(href,location.origin).href:'';
  const save=next=>act(async()=>{await api(settingsPath,{presentation:next},'PATCH');await refresh();},'Apresentação salva',false);
  const apply=preset=>{
    const run=()=>act(async()=>{const next=await api(base+'/preset',{preset:preset.id});setView(next);setError('');setRevision(n=>n+1);},'Modelo aplicado: '+preset.label);
    if(!view.presentation)return run();
    // A model replaces the whole configuration: ask first.
    setModal({title:'Aplicar modelo',body:<ConfirmAction label="Aplicar modelo" onConfirm={run}><p>Aplicar o modelo substitui a configuração atual da apresentação.</p><p>Modelo escolhido: <b>{preset.label}</b></p></ConfirmAction>});
    return undefined;
  };
  const unpublish=()=>setModal({title:'Despublicar apresentação',body:<ConfirmAction label="Despublicar" onConfirm={async()=>{await act(async()=>{await api(settingsPath,{presentation:null},'PATCH');await refresh();},'Apresentação despublicada');focusLater('pres-model');}}><p>Despublicar apaga a configuração da apresentação da drogaria. O endereço da página passa a mostrar a apresentação padrão do sistema (pensada para oficinas). Para publicar de novo, aplique um modelo.</p></ConfirmAction>});
  return <>
    <Panel title="Apresentação pública" detail="Página aberta ao público (sem login) para apresentar a Lara à drogaria. Só o painel mestre edita.">
    <div className="pres-block">
      <dl className="detail-list compact"><div><dt>Situação</dt><dd><Badge value={view.published?'active':'pending'}>{view.published?'Publicada':'Não publicada'}</Badge></dd></div></dl>
      {view.published
        ?(href?<PageLink href={href} full={full} onUnpublish={unpublish}/>:<p role="alert" className="error"><AlertCircle size={18}/>O servidor devolveu um endereço de página inválido.</p>)
        :<p className="muted">A página da drogaria ainda não existe. Aplique um modelo para publicá-la; depois é possível ajustar os textos e as cores. Enquanto isso, o endereço da página mostra a apresentação padrão do sistema (pensada para oficinas).</p>}
    </div>
    <ModelForm key={view.presets.map(p=>p.id).join()} view={view} onApply={apply}/>
    {view.published&&view.presentation&&<PresentationEditor key={revision} saved={view.presentation} onSave={save}/>}
    </Panel>
    <RetailRulesPanel id={id} ctx={ctx}/>
  </>;
}
