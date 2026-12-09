import {createHash,randomBytes} from 'node:crypto';
import {id,now} from './db.js';

const TZ='America/Sao_Paulo';
const AUTH_URL='https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL='https://oauth2.googleapis.com/token';
const REVOKE_URL='https://oauth2.googleapis.com/revoke';
const USERINFO_URL='https://openidconnect.googleapis.com/v1/userinfo';
const API='https://www.googleapis.com/calendar/v3';
const SCOPES=['openid','email','https://www.googleapis.com/auth/calendar.events','https://www.googleapis.com/auth/calendar.calendarlist.readonly'];
export const DIRECTIONS=['both','to_google','from_google'];
const MIN_INTERVAL_MS=2*60*1000;

const pad=n=>String(n).padStart(2,'0');
export const minutesToTime=m=>`${pad(Math.floor(m/60))}:${pad(m%60)}`;
const localStamp=(day,minutes)=>`${day}T${minutesToTime(minutes)}:00`;

// Converts an event instant to the company's local day and minutes; all-day events are ignored.
export function fromEvent(event){
  if(!event?.start?.dateTime||!event?.end?.dateTime)return null;
  const parts=value=>Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:TZ,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).formatToParts(new Date(value)).map(p=>[p.type,p.value]));
  const s=parts(event.start.dateTime),e=parts(event.end.dateTime);
  return {day:`${s.year}-${s.month}-${s.day}`,start:Number(s.hour)*60+Number(s.minute),end:Number(e.hour)*60+Number(e.minute)};
}

const STATUS_LABEL={confirmed:'Agendado',completed:'Concluído',no_show:'Não compareceu',cancelled:'Cancelado'};
const fingerprint=a=>createHash('sha1').update(JSON.stringify([a.day,a.start,a.end,a.status,a.service_id,a.vehicle_id,a.customer_id,a.notes])).digest('hex');
// Deterministic id: creating the same appointment twice can never produce two events.
const eventIdFor=(workshopId,appointmentId)=>'mb'+createHash('sha256').update(workshopId+':'+appointmentId).digest('hex').slice(0,30);

// Google Calendar integration, configured per company from the master panel only. Credentials come
// from GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET; the refresh token is stored encrypted.
export function createGoogleCalendar({masterStore,getRuntime,env=process.env,fetcher=fetch}){
  const {one,all,run}=masterStore;
  masterStore.db.exec(`CREATE TABLE IF NOT EXISTS gcal_connections(workshop_id TEXT PRIMARY KEY REFERENCES workshops(id),account_email TEXT NOT NULL,calendar_id TEXT NOT NULL DEFAULT 'primary',calendar_name TEXT NOT NULL DEFAULT 'Agenda principal',direction TEXT NOT NULL DEFAULT 'both',refresh_token_enc TEXT NOT NULL,connected_at TEXT NOT NULL,connected_by TEXT NOT NULL,last_sync_at TEXT,last_pull_at TEXT,last_error TEXT);`);

  const clientId=String(env.GOOGLE_CLIENT_ID||'').trim(),clientSecret=String(env.GOOGLE_CLIENT_SECRET||'').trim();
  const configured=()=>!!clientId&&!!clientSecret;
  const redirectUri=()=>String(env.GOOGLE_REDIRECT_URI||'').trim()||`${env.PUBLIC_URL?new URL(env.PUBLIC_URL).origin:'http://127.0.0.1:3000'}/master/api/google/callback`;
  const pending=new Map(),tokens=new Map();

  const connection=workshopId=>one('SELECT * FROM gcal_connections WHERE workshop_id=?',workshopId);
  const view=c=>c?{connected:true,account:c.account_email,calendar_id:c.calendar_id,calendar:c.calendar_name,direction:c.direction,connected_at:c.connected_at,last_sync_at:c.last_sync_at,last_error:c.last_error}:{connected:false};
  const status=workshopId=>({configured:configured(),redirect_uri:redirectUri(),...view(connection(workshopId))});
  // What the company itself may see: no tokens, no credentials.
  const publicStatus=workshopId=>{const c=connection(workshopId);return {connected:!!c,account:c?.account_email||null,calendar:c?.calendar_name||null,direction:c?.direction||null,last_sync_at:c?.last_sync_at||null,last_error:c?.last_error?'Falha na última sincronização.':null};};

  async function tokenRequest(params){
    const response=await fetcher(TOKEN_URL,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,...params}),signal:AbortSignal.timeout(20000)});
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(body.error==='invalid_grant'?'O acesso à conta Google foi revogado. Conecte novamente.':'O Google recusou a autorização.');
    return body;
  }

  async function accessToken(workshopId){
    const cached=tokens.get(workshopId);if(cached&&cached.exp>Date.now()+30000)return cached.token;
    const c=connection(workshopId);if(!c)throw Error('Google Calendar não conectado.');
    const body=await tokenRequest({grant_type:'refresh_token',refresh_token:masterStore.decrypt(c.refresh_token_enc)});
    tokens.set(workshopId,{token:body.access_token,exp:Date.now()+(Number(body.expires_in)||3600)*1000});
    return body.access_token;
  }

  async function call(workshopId,method,url,body,{retry=true}={}){
    const response=await fetcher(url,{method,headers:{Authorization:'Bearer '+await accessToken(workshopId),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});
    if(response.status===401&&retry){tokens.delete(workshopId);return call(workshopId,method,url,body,{retry:false});}
    if(response.status===204)return {};
    const data=await response.json().catch(()=>({}));
    if(!response.ok){const error=Error(`Google Calendar respondeu com erro ${response.status}.`);error.status=response.status;throw error;}
    return data;
  }

  function authUrl(workshopId,userId){
    if(!configured())throw Error('Credenciais do Google não configuradas no servidor (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET).');
    const state=randomBytes(24).toString('hex');
    for(const [k,v] of pending)if(v.exp<Date.now())pending.delete(k);
    pending.set(state,{workshopId,userId,exp:Date.now()+10*60000});
    return `${AUTH_URL}?${new URLSearchParams({client_id:clientId,redirect_uri:redirectUri(),response_type:'code',scope:SCOPES.join(' '),access_type:'offline',prompt:'consent',include_granted_scopes:'true',state})}`;
  }

  async function handleCallback(code,state,userId){
    const entry=pending.get(state);pending.delete(state);
    if(!entry||entry.exp<Date.now()||entry.userId!==userId)throw Error('Autorização expirada ou inválida. Tente conectar novamente.');
    const body=await tokenRequest({grant_type:'authorization_code',code,redirect_uri:redirectUri()});
    if(!body.refresh_token)throw Error('O Google não devolveu permissão de acesso contínuo. Remova o acesso do MotoBot na conta Google e conecte de novo.');
    const info=await (await fetcher(USERINFO_URL,{headers:{Authorization:'Bearer '+body.access_token},signal:AbortSignal.timeout(20000)})).json().catch(()=>({}));
    const stamp=now();
    run('INSERT INTO gcal_connections(workshop_id,account_email,refresh_token_enc,connected_at,connected_by,last_pull_at) VALUES(?,?,?,?,?,?) ON CONFLICT(workshop_id) DO UPDATE SET account_email=excluded.account_email,refresh_token_enc=excluded.refresh_token_enc,connected_at=excluded.connected_at,connected_by=excluded.connected_by,last_error=NULL',entry.workshopId,String(info.email||'conta Google'),masterStore.encrypt(body.refresh_token),stamp,userId,stamp);
    tokens.set(entry.workshopId,{token:body.access_token,exp:Date.now()+(Number(body.expires_in)||3600)*1000});
    masterStore.audit(userId,'google_calendar_connected',entry.workshopId);
    return entry.workshopId;
  }

  async function calendars(workshopId){
    const data=await call(workshopId,'GET',`${API}/users/me/calendarList?minAccessRole=writer&maxResults=100`);
    return (data.items||[]).map(c=>({id:c.id,name:c.summaryOverride||c.summary||c.id,primary:!!c.primary}));
  }

  function configure(workshopId,{calendar_id,calendar_name,direction},userId){
    if(!connection(workshopId))throw Error('Conecte uma conta Google antes de configurar.');
    if(direction!==undefined&&!DIRECTIONS.includes(direction))throw Error('Direção de sincronização inválida.');
    const c=connection(workshopId),changedCalendar=calendar_id!==undefined&&calendar_id!==c.calendar_id;
    run('UPDATE gcal_connections SET calendar_id=?,calendar_name=?,direction=?,last_pull_at=? WHERE workshop_id=?',calendar_id??c.calendar_id,calendar_name??c.calendar_name,direction??c.direction,changedCalendar?now():c.last_pull_at,workshopId);
    if(changedCalendar)getRuntime(workshopId).store.run('DELETE FROM calendar_links');
    masterStore.audit(userId,'google_calendar_configured',workshopId);
    return status(workshopId);
  }

  async function disconnect(workshopId,userId){
    const c=connection(workshopId);if(!c)return status(workshopId);
    await fetcher(REVOKE_URL,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:masterStore.decrypt(c.refresh_token_enc)}),signal:AbortSignal.timeout(20000)}).catch(()=>{});
    run('DELETE FROM gcal_connections WHERE workshop_id=?',workshopId);tokens.delete(workshopId);
    getRuntime(workshopId).store.run('DELETE FROM calendar_links');
    masterStore.audit(userId,'google_calendar_disconnected',workshopId);
    return status(workshopId);
  }

  const eventUrl=(c,eventId='')=>`${API}/calendars/${encodeURIComponent(c.calendar_id)}/events${eventId?'/'+eventId:''}`;
  const eventBody=(workshopId,a)=>({summary:`${a.service} · ${a.customer}`,description:[`Moto: ${a.vehicle}${a.plate?' · '+a.plate:''}`,`Situação: ${STATUS_LABEL[a.status]||a.status}`,a.notes?`Observações: ${a.notes}`:'',`Agendamento MotoBot ${a.code}`].filter(Boolean).join('\n'),start:{dateTime:localStamp(a.day,a.start),timeZone:TZ},end:{dateTime:localStamp(a.day,a.end),timeZone:TZ},extendedProperties:{private:{motobotAppointmentId:a.id}},reminders:{useDefault:true}});

  async function pull(workshopId,c,runtime,startedAt){
    const {store,core}=runtime;let pulled=0,conflicts=0,pageToken='',pages=0;
    do{
      const query=new URLSearchParams({updatedMin:c.last_pull_at||c.connected_at,showDeleted:'true',singleEvents:'true',maxResults:'250',...(pageToken?{pageToken}:{})});
      const data=await call(workshopId,'GET',`${eventUrl(c)}?${query}`);
      for(const event of data.items||[]){
        const link=store.one('SELECT * FROM calendar_links WHERE event_id=?',event.id);
        if(!link||(link.remote_updated&&event.updated<=link.remote_updated))continue;
        const appointment=store.one('SELECT * FROM appointments WHERE id=?',link.appointment_id);
        if(!appointment)continue;
        if(fingerprint(appointment)!==link.fingerprint){conflicts++;continue;}
        let current=appointment;
        if(event.status==='cancelled'){
          if(appointment.status==='confirmed'){store.run("UPDATE appointments SET status='cancelled' WHERE id=?",appointment.id);store.run("UPDATE service_flows SET status='closed',revision=revision+1,updated_at=? WHERE appointment_id=? AND status='awaiting_arrival'",now(),appointment.id);current=store.one('SELECT * FROM appointments WHERE id=?',appointment.id);pulled++;}
        }else{
          const moved=fromEvent(event);
          if(moved&&appointment.status==='confirmed'&&(moved.day!==appointment.day||moved.start!==appointment.start)){
            try{core.book({customer_id:appointment.customer_id,vehicle_id:appointment.vehicle_id,service_id:appointment.service_id,day:moved.day,time:minutesToTime(moved.start),notes:appointment.notes},appointment.id);current=store.one('SELECT * FROM appointments WHERE id=?',appointment.id);pulled++;}
            catch{conflicts++;store.run("UPDATE calendar_links SET fingerprint='',remote_updated=? WHERE event_id=?",event.updated,event.id);continue;}
          }
        }
        store.run('UPDATE calendar_links SET fingerprint=?,remote_updated=?,synced_at=? WHERE event_id=?',fingerprint(current),event.updated,now(),event.id);
      }
      pageToken=data.nextPageToken||'';pages++;
    }while(pageToken&&pages<10);
    run('UPDATE gcal_connections SET last_pull_at=? WHERE workshop_id=?',startedAt,workshopId);
    return {pulled,conflicts};
  }

  async function push(workshopId,c,runtime){
    const {store}=runtime;let pushed=0;
    const since=new Date(Date.now()-7*86400000).toLocaleDateString('en-CA',{timeZone:TZ});
    const rows=store.all('SELECT a.*,c.name customer,v.model vehicle,v.plate,s.name service FROM appointments a JOIN customers c ON c.id=a.customer_id JOIN vehicles v ON v.id=a.vehicle_id JOIN services s ON s.id=a.service_id WHERE a.is_demo=0 AND a.day>=? ORDER BY a.day,a.start',since);
    for(const a of rows){
      const link=store.one('SELECT * FROM calendar_links WHERE appointment_id=?',a.id),fp=fingerprint(a),eventId=link?.event_id||eventIdFor(workshopId,a.id),dead=a.status==='cancelled';
      if(link&&link.fingerprint===fp)continue;
      if(!link&&dead)continue;
      let remote;
      if(dead){
        await call(workshopId,'DELETE',eventUrl(c,eventId)).catch(e=>{if(![404,410].includes(e.status))throw e;});
        remote={updated:''};
      }else if(!link){
        try{remote=await call(workshopId,'POST',eventUrl(c),{id:eventId,...eventBody(workshopId,a)});}
        catch(e){if(e.status!==409)throw e;remote=await call(workshopId,'PATCH',eventUrl(c,eventId),eventBody(workshopId,a));}
      }else{
        try{remote=await call(workshopId,'PATCH',eventUrl(c,eventId),eventBody(workshopId,a));}
        catch(e){if(![404,410].includes(e.status))throw e;remote=await call(workshopId,'POST',eventUrl(c),{id:eventIdFor(workshopId,a.id)+id().replaceAll('-','').slice(0,6),...eventBody(workshopId,a)});}
      }
      store.run('INSERT INTO calendar_links(appointment_id,event_id,fingerprint,remote_updated,synced_at) VALUES(?,?,?,?,?) ON CONFLICT(appointment_id) DO UPDATE SET event_id=excluded.event_id,fingerprint=excluded.fingerprint,remote_updated=excluded.remote_updated,synced_at=excluded.synced_at',a.id,remote.id||eventId,fp,remote.updated||'',now());
      pushed++;
    }
    return {pushed};
  }

  // Pull first (changes made in Google), then push (local changes). When both sides changed the
  // same appointment, the MotoBot version wins. Google events that MotoBot did not create are never imported.
  async function sync(workshopId,{force=false}={}){
    const c=connection(workshopId);if(!c)return {skipped:true};
    if(!force&&c.last_sync_at&&Date.now()-new Date(c.last_sync_at).getTime()<MIN_INTERVAL_MS)return {skipped:true};
    const runtime=getRuntime(workshopId),startedAt=now();let result={pulled:0,conflicts:0,pushed:0};
    try{
      if(c.direction!=='to_google')result={...result,...await pull(workshopId,c,runtime,startedAt)};
      if(c.direction!=='from_google')result={...result,...await push(workshopId,c,runtime)};
      run('UPDATE gcal_connections SET last_sync_at=?,last_error=NULL WHERE workshop_id=?',now(),workshopId);
      return result;
    }catch(e){
      run('UPDATE gcal_connections SET last_error=?,last_sync_at=? WHERE workshop_id=?',String(e.message||'Falha na sincronização.').slice(0,300),now(),workshopId);
      throw e;
    }
  }

  const connectedWorkshops=()=>all('SELECT workshop_id FROM gcal_connections').map(r=>r.workshop_id);
  return {configured,status,publicStatus,authUrl,handleCallback,calendars,configure,disconnect,sync,connectedWorkshops};
}
