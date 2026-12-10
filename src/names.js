// Customers that came from WhatsApp without giving a name are stored with their phone number as the
// name. The interface shows a clear label instead, and keeps the phone as secondary data.
export const UNNAMED_LABEL='Cliente sem nome';
// Only a phone number counts: digits and phone punctuation with at least 8 digits. Short numeric names stay.
export const isUnnamed=name=>{
  const text=String(name??'').trim();
  return /^\+?[\d\s().-]+$/.test(text)&&(text.match(/\d/g)||[]).length>=8;
};

export function labelNames(state){
  const unnamed=new Set((state.customers||[]).filter(c=>isUnnamed(c.name)).map(c=>c.id));
  if(!unnamed.size)return state;
  const next={...state};
  for(const [key,value] of Object.entries(state)){
    if(!Array.isArray(value))continue;
    next[key]=value.map(row=>row&&typeof row==='object'&&unnamed.has(key==='customers'?row.id:row.customer_id)?(key==='customers'?{...row,name:UNNAMED_LABEL,unnamed:true}:typeof row.customer==='string'?{...row,customer:UNNAMED_LABEL,customer_unnamed:true}:row):row);
  }
  return next;
}
