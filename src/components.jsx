import React,{useEffect,useId,useRef,useState} from 'react';
import {X,ArrowUpRight,Inbox,Eye,EyeOff,AlertCircle,CheckCircle2} from 'lucide-react';
import {m} from 'motion/react';
import {labels} from './api';
export function Button({children,secondary=false,small=false,busy=false,disabled=false,reason='',className='',...props}){
  const reasonId=useId(),why=disabled&&!busy&&reason?reason:undefined;
  return <button className={`button ${secondary?'secondary':''} ${small?'small':''} ${className}`} disabled={busy||disabled} aria-busy={busy||undefined} title={why||props.title} aria-describedby={why?reasonId:props['aria-describedby']} {...props}>{busy&&<span className="busy-dots" aria-hidden="true"><i/><i/><i/></span>}{children}{why&&<span id={reasonId} className="sr-only">{why}</span>}</button>;
}
export function Badge({value,children}){return <span className={`badge b-${value}`}><i aria-hidden="true"/>{children||labels[value]||value}</span>;}
export function Demo({value}){return value?<span className="demo-tag">Demonstração</span>:null;}
export function Field({label,children,hint}){
  const id=useId();let linked=false,controlId=id;
  function bind(nodes){return React.Children.map(nodes,node=>{
    if(!React.isValidElement(node))return node;
    if(!linked&&(['input','select','textarea'].includes(node.type)||node.type===SecretInput)){linked=true;controlId=node.props.id||id;return React.cloneElement(node,{id:controlId,'aria-describedby':hint?id+'-hint':node.props['aria-describedby']});}
    if(node.props.children)return React.cloneElement(node,{},bind(node.props.children));return node;
  });}
  const controls=bind(children);
  return <div className="field"><label htmlFor={linked?controlId:undefined}>{label}</label>{controls}{hint&&<small id={id+'-hint'}>{hint}</small>}</div>;
}
export function SecretInput({autoComplete='new-password',...props}){
  const [visible,setVisible]=useState(false),[caps,setCaps]=useState(false);
  return <><div className="secret-input"><input {...props} type={visible?'text':'password'} autoComplete={autoComplete} onKeyUp={e=>setCaps(e.getModifierState('CapsLock'))} onBlur={()=>setCaps(false)}/><button type="button" className="icon-button" aria-label={visible?'Ocultar senha':'Mostrar senha'} aria-pressed={visible} onClick={()=>setVisible(!visible)}>{visible?<EyeOff size={18}/>:<Eye size={18}/>}</button></div>{caps&&<small className="caps-note" role="status">Caps Lock está ativado.</small>}</>;
}
export function Empty({title='Nenhum registro por aqui',children,action}){return <div className="empty"><span className="empty-art" aria-hidden="true"><Inbox size={27} strokeWidth={1.5}/></span><h3>{title}</h3><p>{children||'Os registros aparecerão aqui conforme sua oficina receber novos atendimentos.'}</p>{action}</div>;}
export function Panel({title,detail,action,children,className=''}){return <section className={'panel '+className}><div className="panel-head"><div><h2>{title}</h2>{detail&&<p>{detail}</p>}</div>{action}</div>{children}</section>;}
export function Table({columns,rows,empty='Nenhum registro encontrado.'}){if(!rows.length)return <Empty title={empty}/>;return <div className="table-scroll"><table><thead><tr>{columns.map(c=><th scope="col" key={c[0]}>{c[0]}</th>)}</tr></thead><tbody>{rows.map((row,i)=><tr key={row.id||i}>{columns.map(([name,render])=><td data-label={name} key={name}><div className="cell-content">{render(row)}</div></td>)}</tr>)}</tbody></table></div>;}
export function Modal({title,children,close}){
  const ref=useRef(null),titleId=useId();
  useEffect(()=>{const previous=document.activeElement,dialog=ref.current;dialog.showModal();return()=>{dialog.close();previous?.focus?.();};},[]);
  return <dialog ref={ref} aria-labelledby={titleId} onCancel={close} onClick={e=>{if(e.target===e.currentTarget){const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();}}}><header><div><span className="eyebrow">MotoBot · Oficina</span><h2 id={titleId}>{title}</h2></div><button type="button" className="icon-button" onClick={close} aria-label="Fechar janela"><X size={20}/></button></header>{children}</dialog>;
}
export function Form({fields,initial={},onSubmit,label='Salvar',children}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  return <form onSubmit={async e=>{e.preventDefault();setError('');const data=Object.fromEntries(new FormData(e.currentTarget));for(const f of fields){if(f.type==='number'||f.type==='money')data[f.key]=Math.round(Number(data[f.key])*(f.type==='money'?100:1));if(f.type==='checkbox')data[f.key]=data[f.key]==='on';}setBusy(true);try{await onSubmit(data);}catch(e){setError(e.message);}finally{setBusy(false);}}}>
    <div className="form-grid">{fields.map(f=>{const props={name:f.key,required:f.required!==false,maxLength:f.maxLength||500,defaultValue:f.type==='money'?(initial[f.key]||0)/100:initial[f.key]??f.default??'',placeholder:f.placeholder,autoComplete:f.autoComplete};return <Field key={f.key} label={f.label} hint={f.hint}>{f.options?<select {...props}>{f.options.map(o=><option key={typeof o==='string'?o:o.value} value={typeof o==='string'?o:o.value}>{typeof o==='string'?o:o.label}</option>)}</select>:f.type==='textarea'?<textarea {...props} rows={3} required={!!f.required} maxLength={f.max||3000}/>:f.type==='checkbox'?<input name={f.key} type="checkbox" defaultChecked={!!initial[f.key]}/>:f.type==='password'?<SecretInput {...props}/>:<input {...props} type={f.type==='money'?'number':f.type||'text'} step={f.type==='money'?'0.01':f.step} min={f.min??(f.type==='money'?0:undefined)} max={f.max}/>}</Field>;})}</div>
    {children}{error&&<p role="alert" className="error"><AlertCircle size={18}/>{error}</p>}<div className="form-actions"><Button type="submit" busy={busy}>{label}</Button></div>
  </form>;
}
export function Toast({value,close}){const error=value?.tone==='error';return <m.div initial={{opacity:0,y:10}} animate={{opacity:1,y:0}} className={'toast '+(error?'toast-error':'')} role={error?'alert':'status'}>{error?<AlertCircle size={20}/>:<CheckCircle2 size={20}/>}<span>{typeof value==='string'?value:value.message}</span><button type="button" className="icon-button" onClick={close} aria-label="Fechar aviso"><X size={18}/></button></m.div>;}
export function LoadingScreen({error,retry}){return <div className="loading"><div className="loading-card" role={error?'alert':'status'} aria-busy={!error}><span className="eyebrow">MotoBot</span><h2>{error?'Não foi possível carregar':'Preparando sua oficina'}</h2><p>{error||'Estamos organizando os dados da sua operação.'}</p>{error?<Button onClick={retry}>Tentar novamente</Button>:<div className="skeleton-stack" aria-hidden="true"><i/><i/><i/></div>}</div></div>;}
export const Option=(value,label)=>({value,label});
export const Jump=({children,onClick})=><button type="button" className="text-button" onClick={onClick}>{children}<ArrowUpRight size={16}/></button>;
