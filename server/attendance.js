// Bot vs human attendance, derived from the same messages shown in "Atendimento".
// An attendance is a session: messages in one conversation with gaps shorter than
// GAP_HOURS. It counts when the customer wrote and someone answered. "Started by"
// is who sent the first reply; "finished by" is who sent the last reply, and only
// closed sessions (silent for GAP_HOURS) are finished.
export const GAP_HOURS=12;
export const ATTENDANCE_DAYS=7;
const empty=()=>({startedBot:0,finishedBot:0,startedHuman:0,finishedHuman:0,open:0});

export function attendanceSummary(store,{days=ATTENDANCE_DAYS,gapHours=GAP_HOURS,now=Date.now()}={}){
  const gap=gapHours*3600000,since=now-days*86400000;
  const rows=store.all(
    'SELECT m.conversation_id cid,m.direction,m.engine,m.created_at,c.is_demo FROM messages m JOIN conversations co ON co.id=m.conversation_id JOIN customers c ON c.id=co.customer_id WHERE m.created_at>=? ORDER BY m.conversation_id,m.created_at,m.rowid',
    new Date(since-gap).toISOString());
  const result={real:empty(),demo:empty(),days,gapHours,since:new Date(since).toISOString()};
  let session=null,conversation='';
  const close=()=>{
    if(!session||session.start<since||!session.inbound||!session.firstOut)return;
    const bucket=session.demo?result.demo:result.real,human=engine=>engine==='equipe';
    if(human(session.firstOut))bucket.startedHuman++;else bucket.startedBot++;
    if(now-session.last>gap){if(human(session.lastOut))bucket.finishedHuman++;else bucket.finishedBot++;}
    else bucket.open++;
  };
  for(const row of rows){
    const at=Date.parse(row.created_at);
    if(!session||row.cid!==conversation||at-session.last>gap){close();session={start:at,last:at,inbound:false,firstOut:'',lastOut:'',demo:!!row.is_demo};conversation=row.cid;}
    session.last=at;
    if(row.direction==='in')session.inbound=true;
    else if(session.inbound){const engine=row.engine||'fluxo';session.firstOut||=engine;session.lastOut=engine;}
  }
  close();
  return result;
}