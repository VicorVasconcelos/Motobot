import React from 'react';
import {CalendarCheck,CalendarX} from 'lucide-react';
import {stamp} from './api';

const DIRECTION={both:'nos dois sentidos',to_google:'do MotoBot para o Google',from_google:'do Google para o MotoBot'};

// Real status of the Google Calendar integration; it never pretends a connection exists.
export default function GoogleStatus({google}){
  if(!google?.connected)return <p className="integration-status off" role="status"><CalendarX size={16}/> <b>Google Calendar não conectado.</b> A conexão é feita pela equipe KodeX.</p>;
  return <p className="integration-status on" role="status"><CalendarCheck size={16}/> <b>Google Calendar conectado</b> · conta {google.account} · calendário {google.calendar} · {DIRECTION[google.direction]||'sincronização ativa'} · {google.last_sync_at?'última sincronização '+stamp(google.last_sync_at):'ainda não sincronizado'}{google.last_error?' · falha na última sincronização':''}</p>;
}
