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
// Closed list of reasons the OAuth callback hands to the browser (?google_erro=<code>); the front end maps each to a fixed message.
export const GOOGLE_ERROR_CODES=['cancelado','estado_invalido','sem_codigo','revogado','recusado','sem_acesso_continuo','conta_nao_identificada','falha'];
const MIN_INTERVAL_MS=2*60*1000;
// The pull asks Google for events changed since the watermark minus this margin, so a change made
// while the previous round was running (or a clock skew) is never missed; the link's remote_updated makes re-reading harmless.
const PULL_MARGIN_MS=5*60*1000;
// A watermark that cannot advance (an event that keeps failing) would otherwise make every round re-read an ever longer window: the
// pull never reaches back further than this, so a poisoned event leaves the window after a month instead of being re-read forever.
const PULL_MAX_LOOKBACK_MS=30*24*60*60*1000;
const SYNC_BUSY='Sincronização em andamento, tente em instantes.';
const SYNC_TIMEOUT_MS=5*60*1000;
const CALENDAR_LIST_PAGES=20;

const pad=n=>String(n).padStart(2,'0');
export const minutesToTime=m=>`${pad(Math.floor(m/60))}:${pad(m%60)}`;
const nextDay=day=>{const date=new Date(day+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+1);return date.toISOString().slice(0,10);};
// RFC 3339 has no 24:00: a time at or after midnight (an appointment that ends at 24:00) becomes 00:00 of the next day.
export const localStamp=(day,minutes)=>minutes>=1440?`${nextDay(day)}T${minutesToTime(minutes-1440)}:00`:`${day}T${minutesToTime(minutes)}:00`;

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
// An error whose message is written for the operator and safe to show on screen; any other error is shown generically.
const safeError=(message,extra={})=>Object.assign(Error(message),{expose:true},extra);
const safeReason=value=>/^[A-Za-z0-9_.-]{1,60}$/.test(String(value||''))?String(value):'';
// Errors that make every remaining item fail too (credentials, scope): the round stops instead of trying each item.
const globalError=e=>!!e.global||e.status===401||e.status===403;
// Errors that say nothing about the item itself (Google down, rate limited, network): a few in a row stop the round.
const transientError=e=>e.status>=500||e.status===429||['TimeoutError','AbortError'].includes(e.name)||e.message==='fetch failed';
const failureText=e=>String(e?.message||'Falha na sincronização.').slice(0,300);

// Google Calendar integration, configured per company from the master panel only. Credentials come
// from GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET; the refresh token is stored encrypted.
export function createGoogleCalendar({masterStore,getRuntime,env=process.env,fetcher=fetch}){
  const {one,all,run}=masterStore;
  masterStore.db.exec(`CREATE TABLE IF NOT EXISTS gcal_connections(workshop_id TEXT PRIMARY KEY REFERENCES workshops(id),account_email TEXT NOT NULL,calendar_id TEXT NOT NULL DEFAULT 'primary',calendar_name TEXT NOT NULL DEFAULT 'Agenda principal',direction TEXT NOT NULL DEFAULT 'both',refresh_token_enc TEXT NOT NULL,connected_at TEXT NOT NULL,connected_by TEXT NOT NULL,last_sync_at TEXT,last_pull_at TEXT,last_error TEXT);`);

  // Additive, idempotent migration: last_attempt_at (every round) is kept apart from last_sync_at (successful rounds only).
  if(!masterStore.db.prepare('PRAGMA table_info(gcal_connections)').all().some(column=>column.name==='last_attempt_at'))masterStore.db.exec('ALTER TABLE gcal_connections ADD COLUMN last_attempt_at TEXT');

  const clientId=String(env.GOOGLE_CLIENT_ID||'').trim(),clientSecret=String(env.GOOGLE_CLIENT_SECRET||'').trim();
  const maxPages=Math.max(1,Number(env.GOOGLE_PULL_MAX_PAGES)||200);
  // A watermark that already counts the pull margin: the next pull starts exactly at this moment (used when old Google edits must not be applied).
  const freshWatermark=()=>new Date(Date.now()+PULL_MARGIN_MS).toISOString();
  const configured=()=>!!clientId&&!!clientSecret;
  const redirectUri=()=>String(env.GOOGLE_REDIRECT_URI||'').trim()||`${env.PUBLIC_URL?new URL(env.PUBLIC_URL).origin:'http://127.0.0.1:3000'}/master/api/google/callback`;
  const pending=new Map(),tokens=new Map();

  const connection=workshopId=>one('SELECT * FROM gcal_connections WHERE workshop_id=?',workshopId);
  const view=c=>c?{connected:true,account:c.account_email,calendar_id:c.calendar_id,calendar:c.calendar_name,direction:c.direction,connected_at:c.connected_at,last_sync_at:c.last_sync_at,last_attempt_at:c.last_attempt_at||null,last_error:c.last_error}:{connected:false};
  const status=workshopId=>({configured:configured(),redirect_uri:redirectUri(),...view(connection(workshopId))});
  // What the company itself may see: no tokens, no credentials.
  const publicStatus=workshopId=>{const c=connection(workshopId);return {connected:!!c,account:c?.account_email||null,calendar:c?.calendar_name||null,direction:c?.direction||null,last_sync_at:c?.last_sync_at||null,last_error:c?.last_error?'Falha na última sincronização.':null};};

  async function tokenRequest(params){
    const response=await fetcher(TOKEN_URL,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,...params}),signal:AbortSignal.timeout(20000)});
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw safeError(body.error==='invalid_grant'?'O acesso à conta Google foi revogado. Conecte novamente.':'O Google recusou a autorização.',{global:true,code:body.error==='invalid_grant'?'revogado':'recusado'});
    return body;
  }

  async function accessToken(workshopId){
    const cached=tokens.get(workshopId);if(cached&&cached.exp>Date.now()+30000)return cached.token;
    const c=connection(workshopId);if(!c)throw safeError('Google Calendar não conectado.',{global:true});
    const body=await tokenRequest({grant_type:'refresh_token',refresh_token:masterStore.decrypt(c.refresh_token_enc)});
    tokens.set(workshopId,{token:body.access_token,exp:Date.now()+(Number(body.expires_in)||3600)*1000});
    return body.access_token;
  }

  async function call(workshopId,method,url,body,{retry=true}={}){
    const response=await fetcher(url,{method,headers:{Authorization:'Bearer '+await accessToken(workshopId),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});
    if(response.status===401&&retry){tokens.delete(workshopId);return call(workshopId,method,url,body,{retry:false});}
    if(response.status===204)return {};
    const data=await response.json().catch(()=>({}));
    if(!response.ok){const reason=safeReason(data?.error?.errors?.[0]?.reason||(typeof data?.error==='string'?data.error:data?.error?.status));throw safeError(`Google Calendar respondeu com erro ${response.status}${reason?` (${reason})`:''}.`,{status:response.status,reason});}
    return data;
  }

  function authUrl(workshopId,userId){
    if(!configured())throw Error('Credenciais do Google não configuradas no servidor (GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET).');
    const state=randomBytes(24).toString('hex');
    for(const [k,v] of pending)if(v.exp<Date.now())pending.delete(k);
    pending.set(state,{workshopId,userId,exp:Date.now()+10*60000});
    return `${AUTH_URL}?${new URLSearchParams({client_id:clientId,redirect_uri:redirectUri(),response_type:'code',scope:SCOPES.join(' '),access_type:'offline',prompt:'consent',include_granted_scopes:'true',state})}`;
  }

  // The Google redirect arrives without the master cookie (it is SameSite=Strict), so the callback is authenticated only by
  // the state: random, single use, valid for 10 minutes and already tied to one company and to the user who started it.
  async function handleCallback(code,state){
    const entry=pending.get(state);pending.delete(state);
    if(!entry||entry.exp<Date.now())throw safeError('Autorização expirada ou inválida. Tente conectar novamente.',{code:'estado_invalido'});
    if(!code)throw safeError('O Google não devolveu o código de autorização. Tente conectar novamente.',{code:'sem_codigo'});
    const body=await tokenRequest({grant_type:'authorization_code',code,redirect_uri:redirectUri()});
    if(!body.refresh_token)throw safeError('O Google não devolveu permissão de acesso contínuo. Remova o acesso do MotoBot na conta Google e conecte de novo.',{code:'sem_acesso_continuo'});
    const email=await accountEmail(body.access_token),previous=connection(entry.workshopId),otherAccount=!!previous&&String(previous.account_email).toLowerCase()!==email.toLowerCase(),stamp=now();
    masterStore.transaction(()=>{
      run('INSERT INTO gcal_connections(workshop_id,account_email,refresh_token_enc,connected_at,connected_by,last_pull_at) VALUES(?,?,?,?,?,?) ON CONFLICT(workshop_id) DO UPDATE SET account_email=excluded.account_email,refresh_token_enc=excluded.refresh_token_enc,connected_at=excluded.connected_at,connected_by=excluded.connected_by,last_error=NULL,last_attempt_at=NULL',entry.workshopId,email,masterStore.encrypt(body.refresh_token),stamp,entry.userId,freshWatermark());
      // Another account means another calendar universe: nothing chosen or linked for the old one is valid anymore.
      if(otherAccount)run("UPDATE gcal_connections SET calendar_id='primary',calendar_name='Agenda principal',last_pull_at=?,last_sync_at=NULL WHERE workshop_id=?",freshWatermark(),entry.workshopId);
    });
    if(otherAccount){getRuntime(entry.workshopId).store.run('DELETE FROM calendar_links');await revoke(previous.refresh_token_enc);}
    tokens.set(entry.workshopId,{token:body.access_token,exp:Date.now()+(Number(body.expires_in)||3600)*1000});
    masterStore.audit(entry.userId,'google_calendar_connected',entry.workshopId);
    return entry.workshopId;
  }

  async function accountEmail(token){
    const response=await fetcher(USERINFO_URL,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(20000)});
    const info=response.ok?await response.json().catch(()=>({})):{},email=typeof info.email==='string'?info.email.trim():'';
    if(!response.ok||!email)throw safeError('Não foi possível identificar a conta Google conectada. Tente conectar novamente.',{code:'conta_nao_identificada'});
    return email;
  }

  // Best effort: the stored token is decrypted and sent inside the try, so a bad key or a Google outage never blocks the caller.
  async function revoke(encrypted){
    try{
      const response=await fetcher(REVOKE_URL,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:masterStore.decrypt(encrypted)}),signal:AbortSignal.timeout(20000)});
      return !!response.ok;
    }catch(e){console.error('[google] não foi possível revogar o acesso:',failureText(e));return false;}
  }

  async function calendars(workshopId){
    const items=[];let pageToken='';
    for(let page=0;page<CALENDAR_LIST_PAGES;page++){
      const data=await call(workshopId,'GET',`${API}/users/me/calendarList?${new URLSearchParams({minAccessRole:'writer',maxResults:'100',...(pageToken?{pageToken}:{})})}`);
      items.push(...(data.items||[]));pageToken=data.nextPageToken||'';
      if(!pageToken)break;
    }
    return items.map(c=>({id:c.id,name:c.summaryOverride||c.summary||c.id,primary:!!c.primary}));
  }

  function configure(workshopId,{calendar_id,calendar_name,direction},userId){
    if(!connection(workshopId))throw Error('Conecte uma conta Google antes de configurar.');
    // A round in flight holds the old calendar and direction: changing them now would make it write to (or read from) the wrong one.
    if(syncing.has(workshopId))throw Error(SYNC_BUSY);
    if(direction!==undefined&&!DIRECTIONS.includes(direction))throw Error('Direção de sincronização inválida.');
    const c=connection(workshopId),changedCalendar=calendar_id!==undefined&&calendar_id!==c.calendar_id,changedDirection=direction!==undefined&&direction!==c.direction;
    // A new calendar or a new direction restarts the pull from now: edits made in Google while the direction excluded them (or in
    // another calendar) must not be applied later, when the old watermark would make them look new.
    run('UPDATE gcal_connections SET calendar_id=?,calendar_name=?,direction=?,last_pull_at=? WHERE workshop_id=?',calendar_id??c.calendar_id,calendar_name??c.calendar_name,direction??c.direction,changedCalendar||changedDirection?freshWatermark():c.last_pull_at,workshopId);
    if(changedCalendar)getRuntime(workshopId).store.run('DELETE FROM calendar_links');
    masterStore.audit(userId,'google_calendar_configured',workshopId);
    return status(workshopId);
  }

  // Disconnecting always succeeds locally; `revoked` tells whether Google confirmed the revocation (if not, the access
  // can still be removed by the owner at myaccount.google.com/permissions).
  async function disconnect(workshopId,userId){
    const c=connection(workshopId);if(!c)return {...status(workshopId),revoked:false};
    if(syncing.has(workshopId))throw Error(SYNC_BUSY);
    // Same lock as a round: none starts while the access is revoked and the connection removed.
    syncing.add(workshopId);
    try{
      const revoked=await revoke(c.refresh_token_enc);
      run('DELETE FROM gcal_connections WHERE workshop_id=?',workshopId);tokens.delete(workshopId);
      getRuntime(workshopId).store.run('DELETE FROM calendar_links');
      masterStore.audit(userId,'google_calendar_disconnected',revoked?workshopId:workshopId+' · revogação não confirmada');
      return {...status(workshopId),revoked};
    }finally{syncing.delete(workshopId);}
  }

  const eventUrl=(c,eventId='')=>`${API}/calendars/${encodeURIComponent(c.calendar_id)}/events${eventId?'/'+eventId:''}`;
  const eventBody=(workshopId,a)=>({summary:`${a.service} · ${a.customer}`,description:[`Moto: ${a.vehicle}${a.plate?' · '+a.plate:''}`,`Situação: ${STATUS_LABEL[a.status]||a.status}`,a.notes?`Observações: ${a.notes}`:'',`Agendamento MotoBot ${a.code}`].filter(Boolean).join('\n'),start:{dateTime:localStamp(a.day,a.start),timeZone:TZ},end:{dateTime:localStamp(a.day,a.end),timeZone:TZ},extendedProperties:{private:{motobotAppointmentId:a.id}},reminders:{useDefault:true}});

  // Applies what changed in Google to MotoBot. Every event is handled on its own: one bad event is counted and reported,
  // and the rest of the page goes on. The watermark only moves when every page was read and every event handled.
  async function pull(workshopId,c,runtime,startedAt,ctx){
    const {store,core,bot}=runtime;let pulled=0,conflicts=0,failed=0,pageToken='',pages=0;const rejected=[],failures=[];
    const base=Date.parse(c.last_pull_at||c.connected_at),floor=Date.now()-PULL_MAX_LOOKBACK_MS,wanted=Number.isFinite(base)?base-PULL_MARGIN_MS:floor,clamped=wanted<floor,since=new Date(Math.max(floor,wanted)).toISOString();
    // A change MotoBot cannot or must not apply: audited with the reason, reported in the result, and the link is marked
    // as diverged so that the next push writes the MotoBot version back to Google.
    const reject=(appointment,event,reason)=>{
      conflicts++;if(rejected.length<20)rejected.push({appointment_id:appointment.id,code:appointment.code,reason});
      store.audit('system','gcal_pull_rejected',`${appointment.code}: ${reason}`.slice(0,300));
      store.run("UPDATE calendar_links SET fingerprint='',remote_updated=?,synced_at=? WHERE event_id=?",event.updated,now(),event.id);
    };
    // from_google never creates events, so it cannot rely on links made by the push: the link is made here, from the private
    // property MotoBot wrote into the events it created before (an event of someone else, or of a demo appointment, never links).
    const adopt=event=>{
      const appointmentId=event.extendedProperties?.private?.motobotAppointmentId;if(typeof appointmentId!=='string'||!appointmentId)return null;
      const appointment=store.one('SELECT * FROM appointments WHERE id=?',appointmentId);
      if(!appointment||appointment.is_demo||store.one('SELECT appointment_id FROM calendar_links WHERE appointment_id=?',appointmentId))return null;
      store.run('INSERT INTO calendar_links(appointment_id,event_id,fingerprint,remote_updated,synced_at) VALUES(?,?,?,?,?)',appointment.id,event.id,fingerprint(appointment),'',now());
      return store.one('SELECT * FROM calendar_links WHERE event_id=?',event.id);
    };
    const handle=event=>{
      let link=store.one('SELECT * FROM calendar_links WHERE event_id=?',event.id);
      if(!link&&c.direction==='from_google')link=adopt(event);
      if(!link||(link.remote_updated&&event.updated<=link.remote_updated))return;
      const appointment=store.one('SELECT * FROM appointments WHERE id=?',link.appointment_id);
      if(!appointment)return;
      // Both sides changed: the MotoBot version wins (the push rewrites the event). from_google has no push, so Google is the source there.
      if(c.direction!=='from_google'&&fingerprint(appointment)!==link.fingerprint){conflicts++;return;}
      let current=appointment;
      if(event.status==='cancelled'){
        if(appointment.status==='confirmed'){
          if(bot.serviceFlow.started(appointment.id))return reject(appointment,event,'O serviço já foi iniciado; o cancelamento feito no Google foi ignorado.');
          store.transaction(()=>{store.run("UPDATE appointments SET status='cancelled' WHERE id=?",appointment.id);bot.serviceFlow.cancelled(appointment.id);store.audit('system','appointment_cancelled_from_google',appointment.id);});
          current=store.one('SELECT * FROM appointments WHERE id=?',appointment.id);pulled++;
        }
      }else if(appointment.status==='confirmed'){
        const moved=fromEvent(event);
        if(!moved)return reject(appointment,event,'O evento ficou sem horário definido (dia inteiro); a alteração foi ignorada.');
        if(moved.day!==appointment.day||moved.start!==appointment.start){
          if(bot.serviceFlow.started(appointment.id))return reject(appointment,event,'O serviço já foi iniciado; a remarcação feita no Google foi ignorada.');
          try{core.book({customer_id:appointment.customer_id,vehicle_id:appointment.vehicle_id,service_id:appointment.service_id,day:moved.day,time:minutesToTime(moved.start),notes:appointment.notes},appointment.id);}
          catch(e){return reject(appointment,event,failureText(e).slice(0,200));}
          current=store.one('SELECT * FROM appointments WHERE id=?',appointment.id);pulled++;
        }
      }
      store.run('UPDATE calendar_links SET fingerprint=?,remote_updated=?,synced_at=? WHERE event_id=?',fingerprint(current),event.updated,now(),event.id);
    };
    do{
      ctx.check();
      const query=new URLSearchParams({updatedMin:since,showDeleted:'true',singleEvents:'true',maxResults:'250',...(pageToken?{pageToken}:{})});
      const data=await call(workshopId,'GET',`${eventUrl(c)}?${query}`);
      for(const event of data.items||[]){
        try{handle(event);}
        catch(e){
          failed++;let code='evento '+String(event.id).slice(0,12);
          try{const appointmentCode=store.one('SELECT a.code FROM calendar_links l JOIN appointments a ON a.id=l.appointment_id WHERE l.event_id=?',event.id)?.code;if(appointmentCode)code=appointmentCode+' · '+code;}catch{}
          if(failures.length<20)failures.push({code,error:failureText(e)});
        }
      }
      pageToken=data.nextPageToken||'';pages++;
    }while(pageToken&&pages<maxPages);
    if(pageToken)throw safeError(`Muitos eventos alterados no Google (mais de ${maxPages} páginas); a leitura continua na próxima rodada.`);
    if(!failed){
      run('UPDATE gcal_connections SET last_pull_at=? WHERE workshop_id=?',startedAt,workshopId);
      // Written once: the watermark moves now, so the next round starts inside the window again.
      if(clamped)store.audit('system','gcal_pull_window_limited','Alterações do Google com mais de 30 dias sem leitura não foram reaplicadas.');
    }
    return {pulled,conflicts,failed,failures,rejected};
  }

  // Creates, updates or removes the event of one appointment and returns what Google answered. An event that cannot be
  // updated because it is gone (404/410) is recreated under a new id (a deleted event keeps its id reserved in Google).
  async function write(workshopId,c,a,link,dead){
    const eventId=link?.event_id||eventIdFor(workshopId,a.id),gone=e=>[404,410].includes(e.status);
    if(dead){await call(workshopId,'DELETE',eventUrl(c,eventId)).catch(e=>{if(!gone(e))throw e;});return {updated:''};}
    const body={...eventBody(workshopId,a),status:'confirmed'};
    const recreate=()=>call(workshopId,'POST',eventUrl(c),{id:eventIdFor(workshopId,a.id)+id().replaceAll('-','').slice(0,6),...body});
    if(!link){
      try{return await call(workshopId,'POST',eventUrl(c),{id:eventId,...body});}catch(e){if(e.status!==409)throw e;}
    }
    try{return await call(workshopId,'PATCH',eventUrl(c,eventId),body);}catch(e){if(!gone(e))throw e;}
    return recreate();
  }

  // One appointment per step: a rejected one is counted and reported and the next goes on; only an error that would hit
  // every appointment (credentials, scope) or Google being down for several in a row stops the round.
  async function push(workshopId,c,runtime,ctx){
    const {store}=runtime;let pushed=0,failed=0,transient=0;const failures=[];
    const since=new Date(Date.now()-7*86400000).toLocaleDateString('en-CA',{timeZone:TZ});
    const rows=store.all('SELECT a.*,c.name customer,v.model vehicle,v.plate,s.name service FROM appointments a JOIN customers c ON c.id=a.customer_id JOIN vehicles v ON v.id=a.vehicle_id JOIN services s ON s.id=a.service_id WHERE a.is_demo=0 AND a.day>=? ORDER BY a.day,a.start',since);
    for(const a of rows){
      ctx.check();
      const link=store.one('SELECT * FROM calendar_links WHERE appointment_id=?',a.id),fp=fingerprint(a),dead=a.status==='cancelled';
      if(link&&link.fingerprint===fp)continue;
      if(!link&&dead)continue;
      try{
        const remote=await write(workshopId,c,a,link,dead);
        store.run('INSERT INTO calendar_links(appointment_id,event_id,fingerprint,remote_updated,synced_at) VALUES(?,?,?,?,?) ON CONFLICT(appointment_id) DO UPDATE SET event_id=excluded.event_id,fingerprint=excluded.fingerprint,remote_updated=excluded.remote_updated,synced_at=excluded.synced_at',a.id,remote.id||link?.event_id||eventIdFor(workshopId,a.id),fp,remote.updated||'',now());
        pushed++;transient=0;
      }catch(e){
        if(globalError(e))throw e;
        failed++;if(failures.length<20)failures.push({appointment_id:a.id,code:a.code,error:failureText(e)});
        transient=transientError(e)?transient+1:0;
        if(transient>=3)throw e;
      }
    }
    return {pushed,failed,failures};
  }

  const syncing=new Set();
  // Pull first (changes made in Google), then push (local changes). When both sides changed the
  // same appointment, the MotoBot version wins. Google events that MotoBot did not create are never imported.
  // last_attempt_at is written on every round (it paces the scheduler); last_sync_at only when the round ended without failures.
  async function sync(workshopId,{force=false,timeoutMs=SYNC_TIMEOUT_MS}={}){
    const c=connection(workshopId);if(!c)return {skipped:true};
    const lastTry=c.last_attempt_at||c.last_sync_at;
    if(!force&&lastTry&&Date.now()-new Date(lastTry).getTime()<MIN_INTERVAL_MS)return {skipped:true};
    if(syncing.has(workshopId))return {skipped:true};
    syncing.add(workshopId);
    const startedAt=now(),deadline=Date.now()+timeoutMs,ctx={check:()=>{if(Date.now()>deadline)throw safeError('Tempo limite da sincronização excedido; ela continua na próxima rodada.');}};
    const result={pulled:0,conflicts:0,pushed:0,failed:0,failures:[],rejected:[]};
    try{
      run('UPDATE gcal_connections SET last_attempt_at=? WHERE workshop_id=?',startedAt,workshopId);
      const runtime=getRuntime(workshopId);
      if(c.direction!=='to_google'){const r=await pull(workshopId,c,runtime,startedAt,ctx);Object.assign(result,{pulled:r.pulled,conflicts:r.conflicts,rejected:r.rejected});result.failed+=r.failed;result.failures.push(...r.failures);}
      if(c.direction!=='from_google'){const r=await push(workshopId,c,runtime,ctx);result.pushed=r.pushed;result.failed+=r.failed;result.failures.push(...r.failures);}
      // Logged once per distinct problem: the same error repeating every round is not written again.
      if(result.failed){const summary=`${result.failed} item(ns) não sincronizado(s): ${result.failures.slice(0,3).map(f=>`${f.code} (${f.error})`).join('; ')}`.slice(0,300);if(summary!==c.last_error)console.error(`[google] empresa ${workshopId}: ${summary}`);run('UPDATE gcal_connections SET last_error=? WHERE workshop_id=?',summary,workshopId);}
      else run('UPDATE gcal_connections SET last_sync_at=?,last_error=NULL WHERE workshop_id=?',now(),workshopId);
      return result;
    }catch(e){
      const text=failureText(e);
      if(text!==c.last_error)console.error(`[google] empresa ${workshopId}: a sincronização falhou: ${text}`);
      run('UPDATE gcal_connections SET last_error=? WHERE workshop_id=?',text,workshopId);
      throw e;
    }finally{syncing.delete(workshopId);}
  }

  const connectedWorkshops=()=>all('SELECT workshop_id FROM gcal_connections').map(r=>r.workshop_id);
  // LGPD erasure of a customer: deletes the Google events linked to the given appointments. An event that is already gone (404/410) counts as removed;
  // anything else is reported as failed so the caller can record it as pending. Not connected: nothing to do (skipped).
  async function removeEvents(workshopId,appointmentIds){
    const c=connection(workshopId);if(!c)return {removed:[],failed:[],skipped:true};
    const {store}=getRuntime(workshopId),removed=[],failed=[];
    for(const appointmentId of appointmentIds){
      const link=store.one('SELECT event_id FROM calendar_links WHERE appointment_id=?',appointmentId);
      if(!link){removed.push(appointmentId);continue;}
      try{await call(workshopId,'DELETE',eventUrl(c,link.event_id));removed.push(appointmentId);}
      catch(e){if([404,410].includes(e.status))removed.push(appointmentId);else failed.push(appointmentId);}
    }
    return {removed,failed};
  }
  return {configured,status,publicStatus,authUrl,handleCallback,calendars,configure,disconnect,sync,connectedWorkshops,removeEvents};
}
