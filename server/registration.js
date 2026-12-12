import {z} from 'zod';
import {normalize,normalizePlate,parseTime,parseVehicleText,MAX_VEHICLES_PER_CUSTOMER} from './core.js';
import {isUserFacing} from './errors.js';
import {now} from './db.js';

// Contact rows associate the WhatsApp conversation with its phone. A confirmed
// profile and motorcycle are separate: neither is inferred from WhatsApp names.
export const registrationFields=z.object({
  name:z.string().trim().min(2).max(120).optional(),
  model:z.string().trim().min(3).max(200).optional(),
  year:z.string().regex(/^\d{4}$|^$/).optional(),
  plate:z.string().trim().regex(/^[A-Za-z]{3}[0-9][A-Za-z0-9][0-9]{2}$|^$/).optional()
});
const command=text=>normalize(text).replace(/[!?,.]+/g,' ').replace(/\s+/g,' ').trim();
const greeting=text=>/^(?:(?:oi|ola|bom dia|boa tarde|boa noite|opa|e ai|hello)(?:\s+(?:oi|ola|bom dia|boa tarde|boa noite|opa|e ai))*)(?:\s+lara)?(?:\s+tudo bem(?: com voce)?)?$/.test(command(text));
const declined=text=>/^(nao\b|cancelar\b|sem cadastro\b|depois\b|agora nao\b)/.test(normalize(text));
const accepted=text=>/^(sim\b|aceito\b|claro\b|ok\b|pode(?: sim| cadastrar| fazer (?:o |um )?(?:pre[ -]?)?cadastro)?[.!\s]*$|quero(?: sim| me cadastrar| (?:o |um )?(?:pre[ -]?)?cadastro)?[.!\s]*$|vamos[.!\s]*$)/.test(normalize(text));
const skip=text=>/^(pular|nao sei|nao lembro|nao informar|sem placa|nao tenho|nao|prefiro nao informar)[.!\s]*$/.test(normalize(text));
const resumeIntent=text=>text&&!greeting(text)&&!/[a-z]*cadastr/.test(normalize(text))&&!/^[1-8]$/.test(normalize(text))?text:'';
const marketingYes=text=>/^(sim|aceito|quero|quero receber|pode enviar|autorizo|claro)$/.test(command(text));
const marketingNo=text=>/^(nao|prefiro nao|nao quero|nao quero receber|sair|cancelar)$/.test(command(text));
const knownBrands=/\b(?:honda|yamaha|suzuki|kawasaki|bmw|ducati|triumph|harley(?:[ -]davidson)?|royal enfield|shineray|dafra|haojue|kasinski|avelloz|mottu|vespa|piaggio|ktm|benelli|mvk|bajaj|zontes|voltz|sundown|traxx)\b/gi;
// A brand plus engine size ("Yamaha 150 CC") does not identify a model.
const incompleteModel=model=>model.replace(knownBrands,' ').replace(/\b\d{2,4}\s*(?:cc|c\.c\.?|cilindradas?)?(?=\s|$)/gi,' ').replace(/\b(?:cc|c\.c\.?|cilindradas?|moto|motocicleta|ano|da|de|do)\b/gi,' ').replace(/[^\p{L}\p{N}]+/gu,' ').trim().length<2;

export function createRegistration(store,core,ai,growth){
  const save=(c,s)=>store.run('UPDATE conversations SET state_json=?,updated_at=? WHERE id=?',JSON.stringify(s),now(),c.id);
  const profile=c=>store.one('SELECT * FROM customer_profiles WHERE customer_id=?',c.customer_id);
  const mark=(c,status)=>store.run('INSERT INTO customer_profiles(customer_id,status) VALUES(?,?) ON CONFLICT(customer_id) DO UPDATE SET status=CASE WHEN customer_profiles.status=\'confirmed\' THEN \'confirmed\' ELSE excluded.status END',c.customer_id,status);
  const real=c=>c.channel==='whatsapp'&&!core.required('customers',c.customer_id).is_demo;
  function start(c,{intent='',resumeState=null,draft={}}={}){
    const confirmed=profile(c)?.status==='confirmed',customer=core.required('customers',c.customer_id);
    if(store.one('SELECT COUNT(*) AS n FROM vehicles WHERE customer_id=?',c.customer_id).n>=MAX_VEHICLES_PER_CUSTOMER){
      save(c,{});
      return {text:`Você já tem ${MAX_VEHICLES_PER_CUSTOMER} motos cadastradas, que é o limite por cliente. Para trocar uma delas, envie ATENDENTE e a equipe ajuda.`,engine:'pré-cadastro'};
    }
    const s={stage:'registrationConsent',draft:registrationFields.parse(draft),intent:resumeIntent(intent),resumeState,existingCustomer:confirmed,expiresAt:Date.now()+30*60000};
    if(confirmed)s.draft.name=customer.name;
    save(c,s);mark(c,'offered');
    const prompt=confirmed
      ?'Como seu cadastro já está confirmado, posso registrar uma moto adicional vinculada a ele? Vou pedir os dados e mostrar um resumo antes de salvar. A placa é opcional.'
      :'Posso fazer um pré-cadastro com seu nome e sua moto para facilitar este atendimento? Vou perguntar os dados e mostrar um resumo antes de salvar. A placa é opcional.';
    return {text:`${prompt}\n\nResponda SIM para autorizar ou NÃO para continuar sem cadastro.`,engine:'pré-cadastro'};
  }
  function prompt(c,s){
    const d=s.draft;let text;
    if(!d.name){s.field='name';text='Como você gostaria de ser chamado? Informe seu nome, por favor.';}
    else if(!d.model){s.field='model';text=`Obrigado, ${d.name.split(' ')[0]}! Qual é a marca e o modelo da sua moto? Ex.: Honda Biz 125. Se quiser, já informe o ano também.`;}
    else if(d.year===undefined){s.field='year';text='Qual é o ano da moto? Se não souber, envie PULAR.';}
    else if(d.plate===undefined){s.field='plate';text='Qual é a placa? É opcional: envie PULAR se preferir não informar.';}
    else{s.stage='registrationConfirm';delete s.field;text=`Confira seu pré-cadastro:\nNome: ${d.name}\nMoto: ${d.model}\nAno: ${d.year||'Não informado'}\nPlaca: ${d.plate?.toUpperCase()||'Não informada'}\n\nDigite CONFIRMAR para salvar, CORRIGIR para rever os dados ou CANCELAR para descartar. Isso não agenda nem autoriza um serviço.`;}
    save(c,s);return {text,engine:'pré-cadastro'};
  }
  async function collect(c,s,text){
    let extracted={};
    if(ai.extractRegistration&&!/^(sim|ok|claro|pode|quero|vamos)[.!\s]*$/.test(normalize(text))){try{extracted=registrationFields.parse(await ai.extractRegistration(text,s.field));}catch{store.audit('system','registration_extraction_failed',c.id);}}
    // Small answers keep working even if the provider is unavailable. Never
    // interpret refusals, commands or an entire paragraph as a motorcycle.
    const raw=text.trim(),year=/\b(19\d{2}|20\d{2})\b/.exec(raw)?.[1];
    if(year&&!extracted.year)extracted.year=year;
    const question=/^(quanto|qual|como|por que|tem |quero |pode |o que)/.test(normalize(raw));
    if(s.field==='name'&&!extracted.name&&/^[\p{L}][\p{L} .'-]{1,119}$/u.test(raw)&&!accepted(raw)&&!skip(raw)&&!question)extracted.name=raw.replace(/^(me chamo|meu nome [ée]|sou o|sou a|sou)\s+/i,'');
    if(s.field==='model'&&!extracted.model&&raw.length>=3&&raw.length<=100&&/[\p{L}]/u.test(raw)&&!/[?!]/.test(raw)&&!accepted(raw)&&!skip(raw)&&!question&&!/^\d+$/.test(raw))extracted.model=parseVehicleText(raw)?.model||raw.replace(/\s*[,·-]?\s*(?:ano\s*)?(19\d{2}|20\d{2})\s*$/i,'').trim();
    if(s.field==='year'&&skip(raw))extracted.year='';
    if(s.field==='plate'){const plate=raw.replace(/[-\s]/g,'').toUpperCase();if(/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate))extracted.plate=plate;else if(skip(raw))extracted.plate='';}
    // Only the pending field and later motorcycle fields can be collected;
    // providers cannot change an already accepted name while collecting a plate.
    const order=['name','model','year','plate'],from=s.field?order.indexOf(s.field):0;
    if(s.field==='model'&&s.pendingModel&&skip(raw)){extracted.model=s.pendingModel;s.modelUnconfirmed=true;}
    for(const field of order.slice(from)){if(extracted[field]!==undefined)s.draft[field]=extracted[field];}
    if(s.draft.year&&(+s.draft.year<1950||+s.draft.year>new Date().getFullYear()+1)){delete s.draft.year;}
    if(s.draft.model&&incompleteModel(s.draft.model)){
      if(!s.modelAsked){
        const given=s.draft.model;
        s.modelAsked=true;s.pendingModel=given;delete s.draft.model;s.field='model';s.stage='registrationCollect';save(c,s);
        return {text:`Só com a marca e a cilindrada (${given}) não consigo identificar a moto. Qual é o modelo? Ex.: Yamaha Factor 150 ou Honda CG 160. Se não souber, envie PULAR e a equipe confirma depois.`,engine:'pré-cadastro'};
      }
      s.modelUnconfirmed=true;
    }
    s.stage='registrationCollect';const heardModel=s.field==='model'&&!!extracted.model,next=prompt(c,s);
    // What was understood is echoed back, so the customer sees it instead of a bare repeat of the question.
    return heardModel&&s.stage!=='registrationConfirm'?{...next,text:`Entendi: ${s.draft.model}${s.draft.year?', '+s.draft.year:''}. ${next.text}`}:next;
  }
  async function handle(c,text,s){
    if(!real(c))return null;
    const n=command(text),active=s.stage?.startsWith('registration')||s.stage==='marketingConsent';
    if(active&&Date.now()>s.expiresAt){save(c,{});if(s.stage==='marketingConsent')return null;return {text:'O rascunho do pré-cadastro expirou. Nenhum dado foi confirmado. Envie CADASTRO para recomeçar.',engine:'pré-cadastro'};}
    if(s.stage==='marketingConsent'){
      const yes=marketingYes(text),no=marketingNo(text);
      // The promotions question is optional: anything else simply continues the conversation.
      if(!yes&&!no){save(c,{});return null;}
      growth?.preference(c.customer_id,{marketing:yes},'whatsapp');
      save(c,{});
      return {text:yes?'Obrigado! Você autorizou receber promoções. Para sair da lista a qualquer momento, envie SAIR.':'Tudo bem, você não receberá promoções. Seu atendimento continua disponível.',engine:'preferências'};
    }
    if(active){
      if((s.field!=='plate'&&s.field!=='year'&&declined(text))||n==='cancelar'||(s.stage==='registrationConsent'&&declined(text))){save(c,{});mark(c,'declined');return {text:'Rascunho descartado. Podemos continuar sem pré-cadastro. O que sua moto precisa?',engine:'pré-cadastro',resume:s.stage==='registrationConsent'?s.intent:''};}
      if(s.stage==='registrationConsent'){
        if(!accepted(text)){
          // A time sent while the offer is pending is kept for the booking that resumes after the registration.
          const picked=s.resumeState?.day&&s.resumeState.serviceId?parseTime(text):null;
          if(picked){
            const free=(()=>{try{return core.slots(s.resumeState.serviceId,s.resumeState.day,{demo:false}).some(x=>x.time===picked);}catch{return false;}})();
            if(free){s.resumeState={...s.resumeState,time:picked};save(c,s);return {text:`Anotei ${picked} para o agendamento, mas ainda preciso do seu pré-cadastro para reservar. Responda SIM para autorizar ou NÃO para continuar sem cadastro.`,engine:'pré-cadastro'};}
            return {text:`Às ${picked} não há vaga nessa data. Primeiro responda SIM para autorizar o pré-cadastro ou NÃO para continuar sem cadastro; depois escolho outro horário com você.`,engine:'pré-cadastro'};
          }
          return {text:'Responda SIM para autorizar o pré-cadastro ou NÃO para continuar sem cadastro.',engine:'pré-cadastro'};
        }
        s.stage='registrationCollect';
        // The first request may already contain the name/model, but extraction
        // and persistence only proceed after the customer's consent.
        return collect(c,s,[s.intent,text].filter(Boolean).join('\n'));
      }
      if(s.stage==='registrationCollect')return collect(c,s,text);
      if(n==='corrigir'){s.draft={};s.stage='registrationCollect';return prompt(c,s);}
      if(n!=='confirmar')return {text:'Digite CONFIRMAR para salvar, CORRIGIR para rever os dados ou CANCELAR para descartar.',engine:'pré-cadastro'};
      try{return store.transaction(()=>{
        const current=JSON.parse(core.required('conversations',c.id).state_json);
        if(current.stage!=='registrationConfirm')return {text:'Não há pré-cadastro pendente.',engine:'pré-cadastro'};
        const d=registrationFields.required().parse(current.draft);
        store.run('UPDATE customers SET name=? WHERE id=?',d.name,c.customer_id);
        // The plate identifies a motorcycle; without one, the same model and year are treated as the same bike.
        const existing=store.all('SELECT * FROM vehicles WHERE customer_id=?',c.customer_id).find(v=>d.plate?normalizePlate(v.plate)===normalizePlate(d.plate):!v.plate&&normalize(v.model)===normalize(d.model)&&v.year===d.year);
        const vehicle=existing||core.createVehicle({customer_id:c.customer_id,model:d.model,year:d.year,plate:d.plate,notes:current.modelUnconfirmed?'Modelo informado de forma incompleta; confirmar com o cliente.':''});
        store.run("INSERT INTO customer_profiles VALUES(?,?,?) ON CONFLICT(customer_id) DO UPDATE SET status='confirmed',confirmed_at=excluded.confirmed_at",c.customer_id,'confirmed',now());
        store.audit('customer:'+c.customer_id,'registration_confirmed',c.id);
        const savedText=current.existingCustomer
          ?`Moto adicional registrada para ${d.name.split(' ')[0]}: ${vehicle.model}${vehicle.year?' · '+vehicle.year:''}.`
          :`Pré-cadastro de ${d.name.split(' ')[0]} salvo! Moto: ${vehicle.model}${vehicle.year?' · '+vehicle.year:''}.`;
        save(c,{});
        return {text:savedText,engine:'pré-cadastro confirmado',vehicleId:vehicle.id,resumeState:current.resumeState,resume:current.intent};
      });}catch(e){
        // Limits and duplicate plates are explained and the plate can be corrected.
        if(!isUserFacing(e)){save(c,{});throw e;}
        const latest=JSON.parse(core.required('conversations',c.id).state_json);
        if(/placa/i.test(e.message)){delete latest.draft.plate;latest.stage='registrationCollect';save(c,latest);return {text:`${e.message}\n\n${prompt(c,latest).text}`,engine:'pré-cadastro'};}
        save(c,{});
        return {text:`${e.message} Nenhum dado foi salvo. Envie ATENDENTE se precisar de ajuda.`,engine:'pré-cadastro'};
      }
    }
    if(/^(cadastro|pre[ -]?cadastro|(?:quero )?(?:cadastrar|adicionar|incluir) (?:(?:minha|outra|mais uma|uma) )?moto|nova moto|quero (?:me cadastrar|fazer (?:um )?cadastro))$/.test(n))return start(c);
    if(!s.stage&&!profile(c)&&!store.one('SELECT id FROM vehicles WHERE customer_id=?',c.customer_id)&&(greeting(text)||/^(quero|preciso|gostaria).*(revisao|agendar|orcamento|manutencao|lavagem)/.test(n)))return start(c,{intent:text});
    return null;
  }
  function repeat(c,s){
    if(s.stage==='registrationConsent')return {text:'Responda SIM para autorizar o pré-cadastro ou NÃO para continuar sem cadastro.',engine:'pré-cadastro'};
    if(s.stage==='registrationCollect'||s.stage==='registrationConfirm')return prompt(c,s);
    if(s.stage==='marketingConsent')return {text:'Você gostaria de receber promoções da oficina pelo WhatsApp? Responda SIM ou NÃO.',engine:'preferências'};
    return null;
  }
  // Asked once, after the first confirmed booking, so it never interrupts a request.
  function marketingPrompt(c){
    if(!real(c)||!growth||growth.preferences(c.customer_id).source!=='default')return '';
    const key='marketing_asked:'+c.customer_id;
    if(store.one('SELECT value FROM settings WHERE key=?',key))return '';
    store.run('INSERT INTO settings(key,value) VALUES(?,?)',key,now());
    save(c,{stage:'marketingConsent',expiresAt:Date.now()+30*60000});
    return 'Você gostaria de receber promoções da oficina pelo WhatsApp? Responda SIM ou NÃO.';
  }
  const marketingAnswer=text=>marketingYes(text)?'yes':marketingNo(text)?'no':null;
  return {handle,start,real,repeat,marketingPrompt,marketingAnswer};
}
