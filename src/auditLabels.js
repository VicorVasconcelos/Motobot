import {labels} from './api.js';

// Plain-language names for the audit trail. The technical code is kept as a detail, never lost.
const LABELS={
  ai_reply_failed:'A assistente não conseguiu responder uma mensagem',
  appointment_saved:'Agendamento salvo',
  appointment_cancelled:'Agendamento cancelado',
  appointment_cancelled_from_google:'Agendamento cancelado pelo Google Calendar',
  gcal_pull_rejected:'Alteração vinda do Google Calendar recusada',
  gcal_pull_window_limited:'Leitura do Google Calendar limitada aos últimos 30 dias',
  appointment_completed:'Agendamento concluído',
  appointment_no_show:'Cliente não compareceu ao agendamento',
  bot_created:'Bot criado',
  bot_updated:'Bot atualizado',
  bot_key_created:'Chave de API de bot gerada',
  bot_key_rotated:'Chave de API de bot rotacionada',
  bot_key_revoked:'Chave de API de bot revogada',
  bot_provider_tested:'Conexão com a IA testada',
  bot_flow_tested:'Fluxo da assistente testado',
  bot_settings_changed_by_master:'Configuração do bot alterada pelo painel mestre',
  bot_resumed:'Atendimento automático retomado',
  human_takeover:'Conversa assumida pela equipe',
  business_export:'Dados da oficina exportados',
  campaign_cancelled:'Campanha cancelada',
  campaign_confirmed:'Campanha confirmada para envio',
  campaign_draft_created:'Rascunho de campanha criado',
  contact_preferences_changed:'Preferências de contato do cliente alteradas',
  customer_memory_approved:'Memória do cliente aprovada',
  customer_memory_rejected:'Memória do cliente recusada',
  customer_memory_cleared:'Memória do cliente apagada',
  learning_lesson_deleted:'Aprendizado da assistente removido',
  workshop_knowledge_deleted:'Conhecimento da oficina removido',
  database_backup:'Cópia de segurança gerada',
  demo_loaded:'Dados de demonstração carregados',
  retail_simulator_ready:'Simulador de pedidos preparado',
  product_saved:'Produto salvo',
  products_imported:'Produtos importados',
  contacts_imported:'Contatos importados',
  retail_status_notice_failed:'Aviso de pedido não enviado',
  retail_workshop_demo_cleanup:'Dados de demonstração removidos da Drogaria',
  retail_settings_saved:'Regras de entrega e retirada salvas',
  retail_order_created:'Pedido da drogaria criado',
  confeitaria_simulator_ready:'Simulador de encomendas preparado',
  simulator_new_conversation:'Nova conversa do simulador iniciada',
  simulator_conversation_deleted:'Conversa do simulador apagada',
  confeitaria_settings_saved:'Catálogo e regras da confeitaria salvos',
  confeitaria_order_created:'Encomenda da confeitaria criada',
  confeitaria_order_updated:'Encomenda da confeitaria atualizada',
  google_calendar_connected:'Google Calendar conectado',
  google_calendar_configured:'Google Calendar configurado',
  google_calendar_disconnected:'Google Calendar desconectado',
  google_sync_failed:'Falha ao sincronizar com o Google Calendar',
  media_receive_failed:'Não foi possível receber um arquivo enviado pelo cliente',
  oil_change_recorded:'Troca de óleo registrada',
  part_saved:'Peça de estoque salva',
  payment_recorded:'Pagamento registrado',
  pillar_report_failed:'Falha ao enviar o relatório para a central',
  plan_created:'Plano criado',
  plan_updated:'Plano atualizado',
  platform_activated:'Painel mestre ativado',
  platform_charge_created:'Cobrança lançada',
  platform_receipt_recorded:'Recebimento registrado',
  platform_billing_link_created:'Link de cobrança gerado',
  privacy_consent_link_sent:'Link de consentimento enviado ao cliente',
  quote_saved:'Orçamento salvo',
  quote_sent:'Orçamento enviado ao cliente',
  registration_extraction_failed:'Não foi possível ler o cadastro enviado pelo cliente',
  reservation_cancelled:'Reserva de peça cancelada',
  resource_saved:'Tipo de agendamento configurado',
  service_saved:'Serviço salvo',
  service_stock_review:'Conferência de estoque registrada pela equipe',
  service_stock_timeout:'Prazo da conferência de estoque vencido',
  service_flow_start:'Serviço iniciado: o cliente chegou à oficina',
  service_flow_occurrence:'Ocorrência registrada no serviço',
  service_flow_resume:'Serviço retomado: a peça chegou',
  service_flow_ready:'Moto pronta para retirada',
  service_flow_deliver:'Retirada da moto registrada',
  service_flow_close:'Atendimento encerrado pela equipe',
  scheduler_failed:'Falha em uma rotina automática',
  workshop_scheduler_failed:'Falha em uma rotina automática da empresa',
  settings_saved:'Configurações salvas',
  support_access_created:'Acesso assistido temporário criado',
  support_access_revoked:'Acesso assistido revogado',
  support_session_started:'Sessão de acesso assistido iniciada',
  setup_completed:'Primeiro acesso concluído (gerente da oficina criado)',
  user_created:'Usuário criado',
  user_access_changed:'Acesso de usuário alterado',
  user_role_changed:'Perfil de usuário alterado',
  user_password_reset:'Senha de usuário redefinida pelo painel',
  learning_review_approved:'Orientação da assistente aprovada',
  learning_review_rejected:'Revisão da assistente descartada',
  workshop_knowledge_approved:'Conhecimento da oficina aprovado',
  workshop_knowledge_rejected:'Sugestão de conhecimento recusada',
  user_created_by_console:'Usuário criado pelo servidor',
  user_deleted_by_console:'Usuário removido pelo painel do servidor',
  user_email_changed_by_console:'E-mail de usuário alterado pelo servidor',
  password_reset:'Senha redefinida',
  whatsapp_start:'WhatsApp: conexão iniciada',
  whatsapp_restart:'WhatsApp: conexão reiniciada',
  whatsapp_disconnect:'WhatsApp desconectado',
  whatsapp_init_failed:'WhatsApp: falha ao preparar a conexão',
  whatsapp_start_failed:'WhatsApp: falha ao conectar',
  whatsapp_seen_flush_failed:'WhatsApp: falha ao gravar mensagens antigas ignoradas',
  whatsapp_restore_failed:'WhatsApp: não foi possível restaurar a sessão salva',
  whatsapp_receive_failed:'WhatsApp: falha ao receber uma mensagem',
  whatsapp_phone_unresolved:'Número de WhatsApp não identificado',
  whatsapp_message_id_unresolved:'WhatsApp: mensagem sem identificador',
  whatsapp_contact_fallback:'WhatsApp: contato identificado por método alternativo',
  whatsapp_sync_replay_dropped:'WhatsApp: mensagens antigas da sincronização ignoradas ao conectar',
  whatsapp_sync_baseline:'WhatsApp: linha de base das conversas gravada ao conectar',
  whatsapp_sync_activated:'WhatsApp: sincronização terminou e o atendimento foi ativado',
  whatsapp_sync_held_existing:'WhatsApp: mensagens de conversas existentes durante a sincronização não respondidas automaticamente',
  whatsapp_sync_snapshot_failed:'WhatsApp: não foi possível ler as conversas existentes ao conectar',
  whatsapp_sync_history_failed:'WhatsApp: não foi possível ler o histórico de uma conversa ao conectar',
  whatsapp_sync_max_reached:'WhatsApp: sincronização atingiu o tempo máximo e o atendimento foi ativado',
  whatsapp_sync_activate_failed:'WhatsApp: falha ao ativar o atendimento após a sincronização',
  whatsapp_circuit_breaker:'WhatsApp: Lara pausada automaticamente por muitas conversas logo após conectar',
  whatsapp_resume:'WhatsApp: atendimento reativado manualmente',
  whatsapp_resumed:'WhatsApp: atendimento reativado após pausa automática',
  whatsapp_activate:'WhatsApp: atendimento ativado manualmente após a sincronização',
  whatsapp_sync_awaiting_activation:'WhatsApp: sincronização estável aguardando ativação manual do atendimento',
  whatsapp_sync_resumed_loading:'WhatsApp: carregamento de conversas antigas retomado antes da ativação',
  whatsapp_sync_tick_failed:'WhatsApp: falha ao conferir a sincronização das conversas',
  whatsapp_sync_long_loading:'WhatsApp: carregamento de conversas antigas demorando mais que o normal, atendimento ainda não ativado',
  whatsapp_activate_forced:'WhatsApp: atendimento ativado manualmente mesmo com o carregamento longo, por decisão de quem conectou',
  whatsapp_paused_overflow:'WhatsApp: mensagens aguardando durante a pausa automática acima do limite',
  workshop_created:'Empresa criada',
  workshop_updated:'Empresa atualizada',
  workshop_activation_viewed:'Código de ativação da empresa consultado',
  workshop_self_signup:'Empresa criada pelo cadastro aberto',
  workshop_self_signup_failed:'Falha no cadastro aberto de uma empresa',
  signup_workshop_canceled:'Cadastro aberto cancelado: a empresa foi desfeita',
  signup_setup_charge_canceled:'Cadastro aberto cancelado: a cobrança de adesão foi cancelada',
  welcome_mail_failed:'Não foi possível enviar o e-mail de boas-vindas',
  password_reset_mail_failed:'Não foi possível enviar o e-mail de redefinição de senha',
  bot_settings_revert_failed:'Não foi possível desfazer a alteração do bot'
};

// The part of an event that the label does not say. For settings the server writes the readable change in `entity`
// ("Horário de funcionamento: Seg a sex, 08:00–18:00", "Datas fechadas: 25/12 (Natal)"); the master panel writes the list
// of the fields it changed. Anything else stays out: an entity is often an internal identifier, which means nothing to the reader.
const SETTING_FIELDS={name:'Nome da empresa',phone:'Telefone',address:'Endereço',opening:'Horário de funcionamento',closing:'Horário de funcionamento',lunchStart:'Horário de funcionamento',lunchEnd:'Horário de funcionamento',workingDays:'Horário de funcionamento',businessHours:'Horário de funcionamento',closedDates:'Datas fechadas',welcome:'Mensagem de boas-vindas',reminderHours:'Aviso antes do agendamento',followupDays:'Acompanhamento depois da entrega',automations:'Avisos automáticos',stockCheckTimeoutMinutes:'Prazo da conferência de estoque',stockHoldMinutes:'Prazo de reserva do horário',business:'Segmento e assistente',brand:'Marca da empresa',retail:'Regras da drogaria'};
export function auditDetail(action,entity){
  if(action!=='settings_saved'||typeof entity!=='string'||!entity.trim())return '';
  const text=entity.trim();
  if(/^(Horário de funcionamento|Datas fechadas): /.test(text))return text.replace(/\s+/g,' ');
  if(!/^[A-Za-z]+(,[A-Za-z]+)*$/.test(text))return '';
  const names=[...new Set(text.split(',').map(key=>SETTING_FIELDS[key]).filter(Boolean))];
  return names.length?'Campos alterados: '+names.join(', '):'';
}

// The provisional hold of a time (service_hold_*): the server writes these codes through one object, so a single prefix rule covers them all.
const HOLD_LABELS={
  created:'Horário reservado provisoriamente',
  expired:'Reserva do horário vencida',
  confirmed:'Lara confirmou o agendamento após a conferência',
  released:'Reserva liberada',
  slot_lost:'Horário não estava mais disponível na liberação'
};

export function auditLabel(action){
  if(LABELS[action])return LABELS[action];
  if(action?.startsWith('order_'))return 'Ordem de serviço: '+(labels[action.slice(6)]||action.slice(6));
  if(action?.startsWith('retail_order_'))return 'Pedido da drogaria: '+({received:'recebido',separating:'em separação',out_for_delivery:'saiu para entrega',ready_for_pickup:'pronto para retirada',delivered:'entregue',cancelled:'cancelado'}[action.slice(13)]||action.slice(13));
  if(action?.startsWith('assistant_'))return 'A assistente executou uma ação para o cliente';
  if(action?.startsWith('service_flow_'))return 'Etapa do serviço registrada pela equipe';
  if(action?.startsWith('service_hold_'))return HOLD_LABELS[action.slice(13)]||'Reserva provisória do horário atualizada';
  return 'Evento do sistema';
}

// `name` is the actor_name the master panel's audit route sends: the person's name, or the raw id when the
// server could not resolve it (then it is not shown, an id means nothing to the reader).
export function auditActor(actor,users=[],name=''){
  if(!actor)return 'Sistema';
  if(actor==='system')return 'Sistema';
  if(actor==='setup')return 'Instalação';
  if(actor.startsWith('customer:'))return 'Cliente';
  const known=users.find(u=>u.id===actor)?.name;
  if(known)return known;
  return name&&name!==actor?name:'Usuário removido';
}

// Consecutive identical events by the same actor collapse into one row with a counter.
export function groupAudit(rows){
  const groups=[];
  for(const row of rows){
    const last=groups[groups.length-1];
    if(last&&last.action===row.action&&last.actor===row.actor&&auditDetail(last.action,last.entity)===auditDetail(row.action,row.entity))last.count+=1,last.since=row.created_at;
    else groups.push({...row,count:1,since:row.created_at});
  }
  return groups;
}
