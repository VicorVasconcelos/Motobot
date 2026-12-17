import React,{useCallback,useEffect,useRef,useState} from 'react';
import {AlertCircle,RefreshCw} from 'lucide-react';
import {Button,Field,Panel} from './components';
import {api} from './api';
import {seg} from './masterRoutes';
import {EMPTY_RETAIL,RETAIL_NOTE,addArea,buildRetail,deliveryWarnings,fieldLabel,problemLines as retailProblemLines,removeArea,retailChanged,retailToForm,summarizeRetail} from './retailForm';

// "Regras da drogaria" of a company of the Drogaria segment (master panel, tab Configuração): delivery on/off, the default
// fee, the minimum order and the delivery areas, saved as the whole settings.retail object (PATCH /settings {retail}).
// The summary above the form also shows pickup and payment, which are not edited here. The checks in retailForm.js only
// save a round trip; whatever the server refuses is shown in the form as it was written (role="alert").

export function RetailRulesPanel({id,ctx}){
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
    {summary.length>0&&<dl className="detail-list compact retail-summary">{summary.map(item=><div key={item.key}><dt>{item.label}</dt><dd>{item.example?<strong className="retail-example">{item.value} — apenas exemplo</strong>:item.value}</dd></div>)}</dl>}
    <p className="muted">Ao salvar, a Lara passa a usar a entrega, a taxa padrão e as áreas cadastradas no atendimento; retirada e pagamento seguem o resumo acima.</p>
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
      <fieldset className="form-section"><legend>Pós-venda</legend>
        <label className="toggle"><input type="checkbox" checked={form.postSaleEnabled!==false} onChange={e=>set('postSaleEnabled',e.target.checked)}/><span><b>Mensagem de cuidado após a compra</b><small>Uma mensagem por pedido confirmado, só no WhatsApp real, perguntando como foi o tratamento. Quem enviar SAIR não recebe.</small></span></label>
        <Field label="Enviar depois de"><select value={form.postSaleDays||7} onChange={e=>set('postSaleDays',Number(e.target.value))}><option value={7}>7 dias</option><option value={14}>14 dias</option></select></Field>
      </fieldset>
      {error&&<p role="alert" className="error"><AlertCircle size={18}/>{error}</p>}
      {problems.length>0&&<div role="alert" className="error"><AlertCircle size={18}/><div><b>Corrija antes de salvar:</b><ul className="retail-problems">{problems.map(line=><li key={line}>{line}</li>)}</ul></div></div>}
      <div className="form-actions"><Button type="submit" busy={busy} disabled={!!loadError}>Salvar regras da drogaria</Button></div>
    </form>}
  </Panel>;
}
