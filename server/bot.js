import {id,now} from './db.js';
import {normalize,localClock,timeLabel,money,statusLabels} from './core.js';
import {createAssistant} from './assistant.js';
import {createRegistration} from './registration.js';
import {createServiceFlow} from './service-flow.js';
export function createBot(store,core,ai,growth,hasFeature=()=>true,privacy,memory){
  const {one,all,run}=store;
  const serviceFlow=createServiceFlow(store,core);
  const registration=createRegistration(store,core,ai,growth);
  const assistant=createAssistant(store,core,ai,registration,hasFeature,serviceFlow,memory,privacy);
  const menuBody='1 · Manutenção ou revisão\n2 · Orçamento de serviços\n3 · Informações sobre sua moto\n4 · Agendamento de atendimento\n5 · Lavagem\n6 · Outras dúvidas';
  const command=text=>normalize(String(text).replace(/\p{Cf}/gu,'')).replace(/[!?,.]+/g,' ').replace(/\s+/g,' ').trim();
  const isGreeting=text=>/^(?:(?:oi|ola|bom dia|boa tarde|boa noite|opa|e ai|hello)(?:\s+(?:oi|ola|bom dia|boa tarde|boa noite|opa|e ai))*)(?:\s+lara)?(?:\s+tudo bem(?: com voce)?)?$/.test(command(text));
  const isMenu=text=>/^(menu|menu principal|menu inicial|inicio|reiniciar|voltar|voltar ao menu|voltar ao menu principal|voltar para o menu|voltar para o menu principal|voltar pro menu)$/.test(command(text));
  const washBookingRequest=text=>/\b(?:quero|preciso|gostaria|agendar|marcar)\b.*\b(?:lavar|lavagem)\b/.test(command(text))&&!/\b(?:quanto|tempo|demora|preco|valor|custa|saber|informacao)\b/.test(command(text));
  const mainMenuChoice=text=>/^(1|2|3|4|5|6|manutencao|manutencao ou revisao|revisao|orcamento|orcamento de servicos|informacoes sobre sua moto|agendar|agendamento|agendamento de atendimento|lavagem|outras duvidas)$/.test(command(text));
  const menu=(c,s={})=>{
    const flow=serviceFlow.current(c);
    const pending=flow?.status==='stock_pending'?'Sua solicitação continua pendente de conferência pela equipe. Para desistir, envie CANCELAR.':flow?.status==='stock_unavailable'?'A equipe informou que não temos o produto desejado. Para combinar alternativas, envie ATENDENTE; para encerrar, envie CANCELAR.':s.stage?'Seu atendimento continua pendente. Envie RETOMAR para continuar ou CANCELAR para encerrar.':flow?.status==='awaiting_booking'?'Sua solicitação segue pendente. Para continuar, envie AGENDAR; para desistir, envie CANCELAR.':'';
    return `${menuBody}\n\nDigite o número desejado ou escreva sua dúvida. Para voltar a este menu, envie MENU.${pending?`\n\n${pending}`:''}`;
  };
  function welcome(c){
    const settings=store.settings(),profile=one('SELECT status FROM customer_profiles WHERE customer_id=?',c.customer_id);
    const name=profile?.status==='confirmed'?core.required('customers',c.customer_id).name.split(/\s+/)[0]:'';
    const configured=String(settings.welcome||'').trim().replace(/^ol[aá][!.,]?\s*/i,'').replace(/\bsou (?:o )?(?:motobot|lara)[^.!?\n]*[.!?]?/gi,'').replace(/\bcomo posso ajudar[?!]?/gi,'').trim();
    return `Olá${name?`, ${name}`:''}! Seja bem-vindo(a) à ${settings.name||'nossa oficina'}! 🏍️\nSou a Lara, assistente virtual da equipe. Como posso ajudar? 😊${configured?`\n${configured}`:''}`;
  }
  async function respond(conversationId,text){
    const c=core.required('conversations',conversationId),firstResponse=!one("SELECT id FROM messages WHERE conversation_id=? AND direction='out' AND COALESCE(engine,'')<>'equipe' LIMIT 1",c.id);
    const answer=await handle(conversationId,text);
    if(!answer?.text)return answer;
    let response=answer;
    if(firstResponse){
      const greeting=welcome(c);
      const registrationOffer=answer.engine==='pré-cadastro'&&answer.text.startsWith('Posso fazer um pré-cadastro');
      const body=registrationOffer?answer.text:answer.text.startsWith(menuBody)?answer.text:`${menuBody}\n\nDigite o número desejado ou escreva sua dúvida.\n\n${answer.text}`;
      response={...answer,text:`${greeting}\n\n${body}`};
    }
    if(!/\bmenu\b/i.test(response.text)&&!response.text.includes('atendimento automático está pausado'))response={...response,text:`${response.text}\n\nEnvie MENU para ver as opções principais.`};
    return response;
  }
  function conversation(customerId,channel='demo',externalId){let c=externalId?one('SELECT * FROM conversations WHERE external_id=?',externalId):one('SELECT * FROM conversations WHERE customer_id=? AND channel=?',customerId,channel);if(!c){c={id:id(),customer_id:customerId,channel,external_id:externalId||null,human:0,state_json:'{}',unread:0,updated_at:now()};run('INSERT INTO conversations VALUES(?,?,?,?,?,?,?,?)',...Object.values(c));}return c;}
  function message(conversationId,direction,body,{externalId=null,mediaId=null,engine='fluxo',status=direction==='in'?'received':'sent'}={}){if(externalId&&one('SELECT id FROM messages WHERE external_id=?',externalId))return null;const key=id();run('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',key,conversationId,externalId,direction,body,mediaId,engine,status,now());run('UPDATE conversations SET updated_at=?,unread=unread+? WHERE id=?',now(),direction==='in'?1:0,conversationId);return key;}
  function state(c,value){run('UPDATE conversations SET state_json=?,updated_at=? WHERE id=?',JSON.stringify(value),now(),c.id);}
  function vehiclePrompt(c,s){const vehicles=all('SELECT * FROM vehicles WHERE customer_id=?',c.customer_id);if(!vehicles.length){if(registration.real(c))return registration.start(c,{resumeState:s});state(c,{...s,stage:'newVehicle'});return 'Qual é o modelo da sua moto? Ex.: Honda CG 160, ano 2023.';}state(c,{...s,stage:'vehicle',vehicles:vehicles.map(v=>v.id)});return 'Qual moto deseja atender?\n'+vehicles.map((v,i)=>`${i+1} · ${v.model} ${v.plate?'· '+v.plate:''}`).join('\n')+'\nNOVA · Cadastrar outra moto';}
  function afterVehicle(c,s,vehicleId){if(s.purpose==='quote'){state(c,{stage:'quoteDescription',vehicleId});return 'Descreva o problema e quando começou. Você pode enviar fotos ou vídeos pelo WhatsApp; os arquivos serão anexados ao pedido. O diagnóstico e o valor serão preparados pela equipe.';}const blocked=serviceFlow.gate(c,{serviceId:s.serviceId,vehicleId},s.appointmentId);if(blocked)return blocked.text;state(c,{...s,stage:'day',vehicleId});return 'Para qual data? Digite DD/MM/AAAA ou AMANHÃ. Vou consultar a agenda real da oficina.';}
  function parseDay(text){const n=normalize(text),clock=localClock();if(n==='hoje')return clock.day;if(n==='amanha'){const d=new Date(clock.day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);return d.toISOString().slice(0,10);}const m=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());return m?`${m[3]}-${m[2]}-${m[1]}`:text.trim();}
  function slotPrompt(c,s,day){const slots=core.slots(s.serviceId,day,{excludeId:s.appointmentId||'',demo:!!core.required('customers',c.customer_id).is_demo});if(!slots.length){state(c,{...s,stage:'day'});return 'Não há horários disponíveis para esse serviço nessa data. Informe outra data, por favor.';}state(c,{...s,stage:'time',day});return `Horários disponíveis em ${day.split('-').reverse().join('/')} para ${core.required('services',s.serviceId).name}:\n${slots.map(x=>x.time).join(' · ')}\n\nQual horário prefere? Digite HH:MM.`;}
  function repeatStage(c,s){
    if(['registrationConsent','registrationCollect','registrationConfirm','marketingConsent'].includes(s.stage))return registration.repeat(c,s);
    if(s.stage==='aiConfirm')return assistant.pending(c,'',s);
    if(s.stage==='service'){const services=all('SELECT * FROM services WHERE active=1 ORDER BY name').filter(x=>s.category!=='maintenance'||!['wash','estimate'].includes(x.id));return `Qual serviço deseja agendar?\n${services.map((svc,i)=>`${i+1} · ${svc.name} · ${svc.duration} min · ${money(svc.price)}`).join('\n')}`;}
    if(s.stage==='vehicle')return vehiclePrompt(c,s);
    if(s.stage==='newVehicle')return 'Digite o modelo da sua moto. Ex.: Honda CG 160, ano 2023.';
    if(s.stage==='day')return 'Para qual data? Digite DD/MM/AAAA, HOJE ou AMANHÃ. Vou consultar a agenda real da oficina.';
    if(s.stage==='time')return slotPrompt(c,s,s.day);
    if(s.stage==='confirm'){
      const slot=core.slots(s.serviceId,s.day,{excludeId:s.appointmentId||'',demo:!!core.required('customers',c.customer_id).is_demo}).find(x=>x.time===s.time);
      if(!slot){state(c,{...s,stage:'day'});return 'Esse horário não está mais disponível. Informe outra data para consultar novamente.';}
      return `Confira: ${core.required('services',s.serviceId).name}\nMoto: ${core.required('vehicles',s.vehicleId).model}\nData: ${s.day.split('-').reverse().join('/')} às ${s.time}\nValor cadastrado do serviço: ${money(core.required('services',s.serviceId).price)}\n\nDigite CONFIRMAR para reservar ou CANCELAR para encerrar.`;
    }
    if(s.stage==='quoteDescription')return 'Descreva o problema e quando começou. Você pode enviar fotos ou vídeos; a equipe avaliará e preparará os valores.';
    if(s.stage==='aiQuestion')return 'Qual é a sua dúvida? Vou responder usando somente as informações disponíveis no cadastro e nos dados da oficina.';
    if(s.stage==='partSearch')return 'Qual peça e modelo da moto você procura? Ex.: pastilha XRE 300.';
    return null;
  }
  async function handle(conversationId,text){const c=core.required('conversations',conversationId);const raw=String(text).trim(),n=normalize(raw),cmd=command(raw);let s=JSON.parse(c.state_json);
    if(/^(ver )?(minha )?memoria$/.test(n)){const facts=memory?.customerFacts(c.customer_id)||[];return {text:facts.length?'Estas são as informações guardadas para personalizar seu atendimento:\n'+facts.map(item=>'• '+item.fact).join('\n'):'Não há informações guardadas na sua memória individual.',engine:'privacidade'};}
    if(/^(apagar|limpar) (minha )?memoria$/.test(n)){memory?.clearCustomer(c.customer_id,'customer:'+c.customer_id);return {text:'Apaguei sua memória individual e as sugestões gerais ainda pendentes. A autorização continua ativa, então fatos úteis poderão ser guardados em conversas futuras. O histórico de mensagens e registros de serviço é separado. Para pausar o atendimento automático e retirar sua autorização, envie REVOGAR AUTORIZAÇÃO.',engine:'privacidade'};}
    if(/^(revogar (minha )?autorizacao|retirar (minha )?autorizacao)$/.test(n)){privacy?.revoke(c.customer_id);run("UPDATE conversations SET human=1,state_json='{}' WHERE id=?",c.id);const phone=store.settings().phone;return {text:`Sua autorização foi retirada. A Lara foi pausada e sua memória individual e sugestões pendentes foram removidas.${phone?`\n\nPara falar com a equipe, ligue para ${phone}.`:''}`,engine:'privacidade'};}
    if(c.human)return null;
    if(cmd==='8'||/^(quero )?(falar com )?(um )?(atendente|humano|pessoa)( real)?$/.test(cmd)||/^(quero|preciso) falar com (um )?(atendente|uma pessoa)$/.test(cmd)){run('UPDATE conversations SET human=1,state_json=? WHERE id=?','{}',c.id);return {text:'Vou encaminhar você para a equipe. O atendimento automático está pausado nesta conversa.',engine:'fluxo'};}
    if(isMenu(raw)){
      state(c,{...s,menuOpen:true});
      return {text:menu(c,s),engine:'fluxo'};
    }
    if(isGreeting(raw)){
      if(s.stage?.startsWith('registration')||s.stage==='marketingConsent'){state(c,{...s,menuOpen:true});return {text:menu(c,s),engine:'fluxo'};}
      const onboarding=await registration.handle(c,raw,s);
      if(onboarding)return onboarding;
      state(c,{...s,menuOpen:true});
      return {text:menu(c,s),engine:'fluxo'};
    }
    if(s.menuOpen){
      const flow=serviceFlow.current(c);
      if(mainMenuChoice(raw)&&(s.stage&&s.stage!=='aiQuestion'||!s.stage&&flow&&['stock_pending','awaiting_booking','stock_unavailable'].includes(flow.status)))return {text:'Seu atendimento anterior continua pendente. Envie RETOMAR para continuar ou CANCELAR para encerrar.',engine:'fluxo'};
    }
    if(cmd==='retomar'){
      delete s.menuOpen;
      state(c,s);
      const resumed=repeatStage(c,s);
      if(resumed)return typeof resumed==='string'?{text:resumed,engine:'fluxo'}:resumed;
      const pending=serviceFlow.before(c,'status');
      return pending||{text:menu(c,s),engine:'fluxo'};
    }
    if(s.menuOpen){
      delete s.menuOpen;
      state(c,s);
    }
    if(s.stage==='registrationConsent'||s.stage==='registrationCollect'||s.stage==='registrationConfirm'||s.stage==='marketingConsent'){
      const onboarding=await registration.handle(c,raw,s);
      if(onboarding){
        if(onboarding.vehicleId&&onboarding.resumeState)onboarding.text+='\n\n'+afterVehicle(c,onboarding.resumeState,onboarding.vehicleId);
        else if(onboarding.resume){const next=await handle(c.id,onboarding.resume);if(next)onboarding.text+='\n\n'+next.text;}
        const {resume,resumeState,vehicleId,...response}=onboarding;return response;
      }
    }
    if(cmd==='cancelar'){
      if(s.stage==='aiConfirm')return assistant.pending(c,raw,s);
      const flowResponse=serviceFlow.before(c,raw);
      if(flowResponse){state(c,{});return flowResponse;}
      state(c,{});
      return {text:'Solicitação encerrada. Nenhum novo agendamento foi confirmado.',engine:'fluxo'};
    }
    if(s.stage==='aiQuestion'&&mainMenuChoice(raw)){state(c,{});s={};}
    if(s.stage==='aiConfirm')return assistant.pending(c,raw,s);
    const preference=s.stage==='marketingConsent'?null:growth?.preferenceMessage(c,raw);if(preference)return {text:preference,engine:'preferências'};
    const flowResponse=serviceFlow.before(c,raw);if(flowResponse)return flowResponse;
    if(growth&&hasFeature('maintenance')&&/oleo/.test(n)&&/(proxim|quando|data|vence|prazo)/.test(n))return {text:growth.oilAnswer(c.customer_id),engine:'histórico de manutenção'};
    const stageModule=['service','vehicle','newVehicle','day','time','confirm'].includes(s.stage)?(s.purpose==='quote'?'workshop':'agenda'):s.stage==='quoteDescription'?'workshop':null;
    const requestModule=stageModule||(!s.stage&&/^(1|4|5|agendar|agendamento|agendamento de atendimento|manutencao|manutencao ou revisao|revisao|lavagem|agenda|reagendar|cancelar ag)/.test(cmd)?'agenda':!s.stage&&/^(2|7|orcamento|orcamento de servicos|status|aprovar|recusar)/.test(cmd)?'workshop':!s.stage&&/^(pecas|reservar)/.test(cmd)?'stock':null);
    if(requestModule&&!hasFeature(requestModule))return {text:'Este recurso não está disponível nesta oficina. Envie ATENDENTE para falar com a equipe.',engine:'plano da oficina'};
    const onboarding=await registration.handle(c,raw,s);
    if(onboarding){
      if(onboarding.vehicleId&&onboarding.resumeState)onboarding.text+='\n\n'+afterVehicle(c,onboarding.resumeState,onboarding.vehicleId);
      else if(onboarding.resume){const next=await handle(c.id,onboarding.resume);if(next)onboarding.text+='\n\n'+next.text;}
      const {resume,resumeState,vehicleId,...response}=onboarding;return response;
    }
    s=JSON.parse(core.required('conversations',c.id).state_json);
    if(s.stage==='aiConfirm')return assistant.pending(c,raw,s);
    if(s.stage==='aiQuestion'&&washBookingRequest(raw)){
      const service=one("SELECT id FROM services WHERE id='wash' AND active=1");
      if(!service)return {text:'A lavagem está indisponível. Peça ATENDENTE.',engine:'fluxo'};
      return {text:vehiclePrompt(c,{purpose:'booking',serviceId:service.id}),engine:'fluxo'};
    }
    if(n==='confirmar'&&!s.stage)return {text:'Não há solicitação pendente para confirmar. Descreva o que deseja fazer.',engine:'operação'};
    if(s.stage==='aiQuestion'){
      try{
        const answer=await assistant.respond(c,raw,{readOnly:true});
        if(answer)return answer;
      }catch(e){
        store.audit('system','ai_question_failed',JSON.stringify({conversation:c.id,name:e.name,status:e.status,at:e.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600));
        return {text:'Não consegui consultar os dados agora. Tente novamente ou envie ATENDENTE para falar com a equipe.',engine:'consulta informativa indisponível'};
      }
      return {text:'Não encontrei essa informação nos dados disponíveis. Posso verificar com a equipe; envie ATENDENTE.',engine:'consulta informativa'};
    }
    if(s.stage==='day'&&!/^(hoje|amanha|\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})$/.test(cmd)){
      try{
        const answer=await assistant.respond(c,raw,{readOnly:true});
        if(answer)return {...answer,text:`${answer.text}\n\nPara continuar o agendamento, informe DD/MM/AAAA, HOJE ou AMANHÃ.`};
      }catch(e){
        store.audit('system','ai_question_failed',JSON.stringify({conversation:c.id,name:e.name,status:e.status,at:e.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600));
        return {text:'Não consegui consultar essa dúvida agora. Para continuar o agendamento, informe DD/MM/AAAA, HOJE ou AMANHÃ.' ,engine:'consulta informativa indisponível'};
      }
    }
    if(s.stage==='time'&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)){
      try{
        const answer=await assistant.respond(c,raw,{readOnly:true});
        if(answer)return {...answer,text:`${answer.text}\n\nPara continuar o agendamento, escolha um dos horários listados ou envie MENU.`};
      }catch(e){
        store.audit('system','ai_question_failed',JSON.stringify({conversation:c.id,name:e.name,status:e.status,at:e.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600));
        return {text:'Não consegui consultar essa dúvida agora. Escolha um dos horários listados ou envie MENU.',engine:'consulta informativa indisponível'};
      }
    }
    const exactCommand=/^([1-8]|agendar|agendamento|manutencao|manutencao ou revisao|revisao|orcamento|orcamento de servicos|solicitar orcamento|informacoes sobre sua moto|outras duvidas|agendamento de atendimento|lavagem|pneus|pecas|agenda|consultar agenda|status|acompanhar|acompanhar servico|confirmar)$/.test(cmd)||/^(aprovar|recusar)\s+orc-[a-z0-9]{8}$/i.test(n)||/^(cancelar|reagendar)\s+ag-[a-z0-9]{8}$/i.test(n)||(/^reservar\s+\S+(?:\s+\d+)?$/i.test(n)&&!!one('SELECT id FROM parts WHERE UPPER(sku)=?',raw.split(/\s+/)[1]?.toUpperCase()));
    if(!s.stage&&!exactCommand&&ai.plan){try{const response=await assistant.respond(c,raw);if(response)return response;}catch(e){store.audit('system','ai_plan_failed',JSON.stringify({conversation:c.id,name:e.name,status:e.status,issues:e.issues?.map(x=>({path:x.path,code:x.code})),at:e.stack?.split('\n').find(x=>x.includes('/app/server/'))?.trim()}).slice(0,600));return {text:'Não consegui entender o pedido pela IA neste momento. Nenhuma alteração foi feita. Use o menu: AGENDAR, ORÇAMENTO, PEÇAS, STATUS ou ATENDENTE.',engine:'fluxo · IA indisponível'};}}
    const output=await workflow();return typeof output==='string'?{text:output,engine:'fluxo'}:output;
    async function workflow(){
      const approval=/^(aprovar|recusar)\s+(ORC-[A-Z0-9]{8})$/i.exec(raw);
      if(approval){const q=one('SELECT * FROM quotes WHERE code=? AND customer_id=?',approval[2].toUpperCase(),c.customer_id);if(!q)return 'Não encontrei esse orçamento no seu cadastro.';if(approval[1].toLowerCase()==='aprovar'){const order=core.approveQuote(q.id,c.customer_id,c.channel==='demo'?'demo':'whatsapp');state(c,{});return `Aprovação registrada! Ordem de serviço ${order.code} criada. Total autorizado: ${money(order.total)}. Você pode consultar o andamento enviando STATUS.`;}if(q.status!=='sent')return 'Esse orçamento não está aguardando resposta.';run("UPDATE quotes SET status='rejected' WHERE id=?",q.id);state(c,{});return 'Orçamento recusado. A equipe foi informada e pode conversar sobre outras opções.';}
      if(n.startsWith('cancelar ')||n.startsWith('reagendar ')){const token=raw.split(/\s+/)[1]?.toUpperCase();const a=one("SELECT * FROM appointments WHERE code=? AND customer_id=? AND status='confirmed'",token,c.customer_id);if(!a)return 'Não encontrei esse agendamento no seu cadastro. Envie CANCELAR AG-XXXXXXXX ou REAGENDAR AG-XXXXXXXX.';if(store.one("SELECT id FROM service_flows WHERE appointment_id=? AND status IN ('in_service','waiting_part','ready')",a.id))return 'O serviço já foi iniciado. Fale com a equipe para alterar.';if(n.startsWith('cancelar ')){run("UPDATE appointments SET status='cancelled' WHERE id=?",a.id);serviceFlow.cancelled(a.id);state(c,{});return `Agendamento ${a.code} cancelado. Se desejar, envie AGENDAR para escolher outro horário.`;}state(c,{purpose:'booking',stage:'day',serviceId:a.service_id,vehicleId:a.vehicle_id,appointmentId:a.id});return 'Para qual nova data? O horário anterior só será liberado depois de você confirmar o novo.';}
      if(s.stage==='service'){const services=all('SELECT * FROM services WHERE active=1 ORDER BY name').filter(x=>s.category!=='maintenance'||!['wash','estimate'].includes(x.id));const svc=services[Number(n)-1]||services.find(x=>normalize(x.name)===n);if(!svc)return 'Escolha o número de um serviço da lista ou envie MENU.';return vehiclePrompt(c,{purpose:'booking',serviceId:svc.id});}
      if(s.stage==='vehicle'){if(n==='nova'){if(registration.real(c))return registration.start(c,{resumeState:s});state(c,{...s,stage:'newVehicle'});return 'Digite o modelo e ano da moto.';}const v=s.vehicles[Number(n)-1];if(!v)return 'Escolha o número da moto ou digite NOVA.';return afterVehicle(c,s,v);}
      if(s.stage==='newVehicle'){if(registration.real(c))return registration.start(c,{resumeState:s});if(raw.length<3||raw.length>200)return 'Informe o modelo da moto, por favor.';const vehicle=core.createVehicle({customer_id:c.customer_id,model:raw});return afterVehicle(c,s,vehicle.id);}
      if(s.stage==='day'){try{return slotPrompt(c,s,parseDay(raw));}catch{return 'Não consegui identificar a data. Use DD/MM/AAAA, HOJE ou AMANHÃ.';}}
      if(s.stage==='time'){const slot=core.slots(s.serviceId,s.day,{excludeId:s.appointmentId||'',demo:!!core.required('customers',c.customer_id).is_demo}).find(x=>x.time===raw);if(!slot)return 'Esse horário não está disponível. Digite outro HH:MM ou MENU.';state(c,{...s,stage:'confirm',time:raw});return `Confira: ${core.required('services',s.serviceId).name}\nMoto: ${core.required('vehicles',s.vehicleId).model}\nData: ${s.day.split('-').reverse().join('/')} às ${raw}\nValor cadastrado do serviço: ${money(core.required('services',s.serviceId).price)}\n\nDigite CONFIRMAR para reservar ou CANCELAR para encerrar. Peças/serviços adicionais dependem de orçamento aprovado.`;}
      if(s.stage==='confirm'){if(n!=='confirmar')return 'Digite CONFIRMAR para reservar ou CANCELAR para encerrar.';try{const blocked=serviceFlow.gate(c,{serviceId:s.serviceId,vehicleId:s.vehicleId,day:s.day,time:s.time},s.appointmentId);if(blocked)return blocked.text;const a=core.book({customer_id:c.customer_id,vehicle_id:s.vehicleId,service_id:s.serviceId,day:s.day,time:s.time},s.appointmentId);serviceFlow.booked(c,a);state(c,{});return `Agendamento ${a.code} confirmado!\n${a.day.split('-').reverse().join('/')} às ${timeLabel(a.start)}\nPara cancelar: CANCELAR ${a.code}. Para alterar: REAGENDAR ${a.code}.`;}catch(e){state(c,{...s,stage:'day'});return `${e.message} Informe a data novamente.`;}}
      if(s.stage==='quoteDescription'){if(raw.length<8)return 'Descreva o problema com um pouco mais de detalhe.';const q=core.saveQuote({customer_id:c.customer_id,vehicle_id:s.vehicleId,description:raw,lines:[]});run('UPDATE media SET quote_id=? WHERE conversation_id=? AND quote_id IS NULL',q.id,c.id);state(c,{});return `Solicitação ${q.code} registrada e enviada à equipe. Você pode mandar fotos ou vídeos nesta conversa para complementar. Um mecânico vai avaliar e preparar os valores. A execução só começa após sua aprovação.`;}
      const reservation=/^reservar\s+(\S+)(?:\s+(\d+))?$/i.exec(raw);if(reservation){const part=one('SELECT id FROM parts WHERE UPPER(sku)=?',reservation[1].toUpperCase());if(!part)return 'Não encontrei essa referência. Use RESERVAR seguido do código da peça mostrado na consulta.';const r=core.reserve(part.id,c.customer_id,Number(reservation[2]||1));return `Reserva ${r.code} confirmada por 24 horas. Peça: ${core.required('parts',part.id).name}. Quantidade: ${r.quantity}. Validade: ${new Date(r.expires_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})}.`;} 
      if(/^(7|status|acompanhar|acompanhar servico)$/.test(n)||/como (esta|ta).*moto/.test(n)){const orders=all('SELECT * FROM orders WHERE customer_id=? ORDER BY created_at DESC LIMIT 4',c.customer_id);if(!orders.length)return 'Não há ordem de serviço no seu cadastro. Se sua moto já está na oficina, peça ATENDENTE para verificarmos.';return orders.map(o=>`${o.code}: ${statusLabels[o.status]} · ${money(o.total)}${o.paid?' · pagamento registrado':''}`).join('\n');}
      if(/^(agenda|consultar agenda)$/.test(n)){const rows=all("SELECT a.*,s.name service FROM appointments a JOIN services s ON s.id=a.service_id WHERE a.customer_id=? AND a.status='confirmed' AND a.day>=? ORDER BY a.day,a.start",c.customer_id,localClock().day);return rows.length?rows.map(a=>`${a.code} · ${a.service}\n${a.day.split('-').reverse().join('/')} às ${timeLabel(a.start)}\nAlterar: REAGENDAR ${a.code}\nCancelar: CANCELAR ${a.code}`).join('\n\n'):'Você não tem agendamento confirmado. Envie AGENDAR para escolher um horário.';}
      if(/^(1|manutencao|manutencao ou revisao|revisao)$/.test(cmd)){const services=all('SELECT * FROM services WHERE active=1 ORDER BY name').filter(x=>!['wash','estimate'].includes(x.id));state(c,{stage:'service',category:'maintenance'});return 'Qual manutenção ou revisão deseja?\n'+services.map((svc,i)=>`${i+1} · ${svc.name} · ${svc.duration} min · ${money(svc.price)}`).join('\n');}
      if(/^(4|agendar|agendamento|agendamento de atendimento)$/.test(cmd)||/agendar|trocar.*oleo|fazer.*revisao/.test(n)){state(c,{stage:'service'});return 'Qual serviço deseja agendar?\n'+all('SELECT * FROM services WHERE active=1 ORDER BY name').map((svc,i)=>`${i+1} · ${svc.name} · ${svc.duration} min · ${money(svc.price)}`).join('\n');}
      if(/^(2|orcamento|orcamento de servicos|solicitar orcamento)$/.test(cmd)||/quanto (custa|fica)|barulho|falhando|problema/.test(n))return vehiclePrompt(c,{purpose:'quote'});
      if(/^(3|6|informacoes sobre sua moto|outras duvidas)$/.test(cmd)){state(c,{stage:'aiQuestion'});return 'Qual é a sua dúvida? Vou responder usando somente as informações disponíveis no cadastro e nos dados da oficina.';}
      if(/^(5|lavagem)$/.test(cmd)){const svc=one("SELECT id FROM services WHERE id='wash' AND active=1");return svc?vehiclePrompt(c,{purpose:'booking',serviceId:svc.id}):'A lavagem está indisponível. Peça ATENDENTE.';}
      if(n==='pneus')return vehiclePrompt(c,{purpose:'booking',serviceId:'tires'});
      if(/peca|pastilha|pneu|oleo|relacao|estoque/.test(n)||s.stage==='partSearch'){if(n==='pecas'){state(c,{stage:'partSearch'});return 'Qual peça e modelo da moto você procura? Ex.: pastilha XRE 300.';}state(c,{});const words=n.split(/\s+/).filter(w=>w.length>2&&!['tem','para','voces','uma','minha','peca','estoque'].includes(w));const parts=all('SELECT * FROM parts WHERE is_demo=0 OR ?=1',Number(core.required('customers',c.customer_id).is_demo)).map(p=>({...p,score:words.filter(w=>normalize(p.name+' '+p.compatibility+' '+p.sku).includes(w)).length})).filter(p=>p.score>0).sort((a,b)=>b.score-a.score).slice(0,5);if(!parts.length)return 'Não encontrei essa peça no estoque cadastrado. A equipe pode consultar o fornecedor; envie ATENDENTE.';return parts.map(p=>`${p.name}\nCódigo: ${p.sku} · ${core.availableStock(p.id,!!core.required('customers',c.customer_id).is_demo)} disponíveis · ${money(p.price)}\nPara reservar: RESERVAR ${p.sku} 1`).join('\n\n');}
      try{const response=await ai.reply(c,raw,core);if(response)return response;}catch(e){store.audit('system','ai_reply_failed',c.id);return {text:'A consulta à IA não está disponível neste momento. Posso ajudar pelo menu: AGENDAR, ORÇAMENTO, PEÇAS, STATUS ou ATENDENTE.',engine:'fluxo · IA indisponível'};}
      return menu();
    }
  }
  return {conversation,message,respond,menu,serviceFlow,memory,privacy,preference:(c,text)=>growth?.preferenceMessage(c,text)};
}
