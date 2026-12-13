import {createHash} from 'node:crypto';
import {id,now} from './db.js';
import {classifyLearning} from './learning-class.js';

const factSchema=/[^\s]/;
const sensitivePatterns=[
  /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/i,
  /\b(?:https?:\/\/|www\.)\S+/i,
  /\b[A-Z]{3}-?\d[A-Z\d]\d{2}\b/i,
  /(?:\+?\d[\s().-]*){10,}/,
  /\b(?:cpf|rg|senha|salario|renda|religiao|politica|saude|doenca|diagnostico|medicamento|remedio|tratamento|sexual|biometria|cartao)\b/i
];
const cleanFact=value=>typeof value==='string'?value.replace(/[\r\n\t]+/g,' ').replace(/\s+/g,' ').trim().slice(0,400):'';
const fingerprint=value=>createHash('sha256').update(value.normalize('NFKC').toLocaleLowerCase('pt-BR')).digest('hex');
const safeFact=value=>factSchema.test(value)&&!sensitivePatterns.some(pattern=>pattern.test(value.normalize('NFD').replace(/[\u0300-\u036f]/g,'')));
const redact=value=>cleanFact(value)
  .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,'[removido]')
  .replace(/\b(?:https?:\/\/|www\.)\S+/gi,'[removido]')
  .replace(/\b[A-Z]{3}-?\d[A-Z\d]\d{2}\b/gi,'[removido]')
  .replace(/(?:\+?\d[\s().-]*){8,}/g,'[removido]')
  .slice(0,240);
const MAX_SHARED_KNOWLEDGE=200,MAX_PENDING_REVIEWS=200,MAX_PENDING_CANDIDATES=200;
export const reviewKinds=['ai_failure','unmatched','negative_feedback','lesson_suggestion'];

export function createMemory(store,privacy){
  const {one,all,run}=store;
  const namesCustomer=(fact,customer)=>{
    const text=fact.toLocaleLowerCase('pt-BR');
    return String(customer?.name||'').toLocaleLowerCase('pt-BR').split(/\s+/).some(part=>part.length>=4&&text.includes(part));
  };
  const anonymous=(fact,customer)=>!/\d/.test(fact)&&!namesCustomer(fact,customer);
  function addReview({kind,customerId=null,trigger='',reply='',detail='',suggested=''}){
    const trig=redact(trigger),answer=redact(reply),info=cleanFact(detail).slice(0,300),lesson=cleanFact(suggested);
    const key=fingerprint([kind,trig.toLocaleLowerCase('pt-BR'),info,lesson].join('|'));
    if(one("SELECT id FROM learning_reviews WHERE status='pending' AND fingerprint=?",key))return null;
    if(one("SELECT COUNT(*) count FROM learning_reviews WHERE status='pending'").count>=MAX_PENDING_REVIEWS)return null;
    const reviewId=id();
    run('INSERT INTO learning_reviews(id,kind,status,customer_id,fingerprint,trigger_text,reply_text,detail,suggested_lesson,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',reviewId,kind,'pending',customerId,key,trig,answer,info,lesson,now());
    return reviewId;
  }
  // Failures become review items; customer text is kept only for consenting customers, redacted.
  function reportIssue(conversation,{kind,detail='',text='',reply=''}={}){
    if(!reviewKinds.includes(kind))return null;
    const consent=one('SELECT memory_enabled FROM customer_consents WHERE customer_id=?',conversation.customer_id);
    const share=!!(privacy?.accepted(conversation.customer_id)&&consent?.memory_enabled);
    return addReview({kind,customerId:share?conversation.customer_id:null,trigger:share?text:'',reply:share?reply:'',detail});
  }
  function record(conversation,updates){
    const consent=one('SELECT status,memory_enabled FROM customer_consents WHERE customer_id=?',conversation.customer_id);
    if(!privacy.accepted(conversation.customer_id)||!consent?.memory_enabled||!Array.isArray(updates))return;
    const customer=one('SELECT name FROM customers WHERE id=?',conversation.customer_id);
    for(const update of updates.slice(0,3)){
      const fact=cleanFact(update?.fact);
      if(fact.length<8||!safeFact(fact))continue;
      const key=fingerprint(fact);
      if(update.scope==='customer'){
        // Individual memories wait for a person before they can influence the assistant.
        const total=one('SELECT COUNT(*) count FROM customer_memories WHERE customer_id=?',conversation.customer_id).count;
        const pending=one("SELECT COUNT(*) count FROM customer_memories WHERE customer_id=? AND status='pending'",conversation.customer_id).count;
        if(total<30&&pending<10)run("INSERT OR IGNORE INTO customer_memories(id,customer_id,fingerprint,fact,status,created_at,updated_at) VALUES(?,?,?,?,'pending',?,?)",id(),conversation.customer_id,key,fact,now(),now());
      }else if(update.scope==='general'&&!namesCustomer(fact,customer)){
        // M11 (owner decision): what affects a PRICE, a RULE or a COMMERCIAL FACT never learns by itself. Only a simple preference (form of address, contact
        // time, style, favourite motorcycle), without digits or names, is approved automatically; everything else, and any doubt, waits for a person in the
        // "Aprendizado da Lara" screen (knowledge_candidates) and stays out of the assistant's context until a person approves it.
        if(classifyLearning(fact)==='preference'&&anonymous(fact,customer)){
          if(one('SELECT COUNT(*) count FROM workshop_knowledge').count<MAX_SHARED_KNOWLEDGE)run('INSERT OR IGNORE INTO workshop_knowledge(id,fingerprint,fact,approved_at,approved_by) VALUES(?,?,?,?,?)',id(),key,fact,now(),'auto');
        }else if(!one('SELECT id FROM workshop_knowledge WHERE fingerprint=?',key)&&one('SELECT COUNT(*) count FROM knowledge_candidates').count<MAX_PENDING_CANDIDATES){
          run('INSERT OR IGNORE INTO knowledge_candidates(id,customer_id,fingerprint,fact,created_at) VALUES(?,?,?,?,?)',id(),conversation.customer_id,key,fact,now());
        }
      }else if(update.scope==='review'&&anonymous(fact,customer)){
        addReview({kind:'lesson_suggestion',customerId:conversation.customer_id,suggested:fact});
      }
    }
  }
  function context(customerId){
    const consent=one('SELECT status,memory_enabled FROM customer_consents WHERE customer_id=?',customerId);
    return {
      customerMemories:consent?.status==='accepted'&&consent.memory_enabled?all("SELECT fact FROM customer_memories WHERE customer_id=? AND status='approved' ORDER BY updated_at DESC LIMIT 20",customerId).map(row=>row.fact):[],
      workshopKnowledge:all('SELECT fact FROM workshop_knowledge ORDER BY approved_at DESC LIMIT 20').map(row=>row.fact),
      lessons:all("SELECT lesson FROM learning_reviews WHERE status='approved' AND lesson<>'' ORDER BY reviewed_at DESC LIMIT 20").map(row=>row.lesson)
    };
  }
  function customerFacts(customerId){
    if(!privacy.accepted(customerId))return [];
    return all('SELECT id,fact,status,created_at,updated_at FROM customer_memories WHERE customer_id=? ORDER BY updated_at DESC',customerId);
  }
  function clearCustomer(customerId,actor='customer'){
    store.transaction(()=>{
      run('DELETE FROM customer_memories WHERE customer_id=?',customerId);
      run('DELETE FROM knowledge_candidates WHERE customer_id=?',customerId);
      run("DELETE FROM learning_reviews WHERE customer_id=? AND status='pending'",customerId);
      store.audit(actor,'customer_memory_cleared',customerId);
    });
  }
  function listForStaff(){
    return {
      memories:all(`SELECT m.id,m.customer_id,c.name customer,m.fact,m.status,m.updated_at FROM customer_memories m JOIN customers c ON c.id=m.customer_id ORDER BY m.status='pending' DESC,m.updated_at DESC LIMIT 500`),
      reviews:all("SELECT r.id,r.kind,r.trigger_text,r.reply_text,r.detail,r.suggested_lesson,r.created_at,c.name customer FROM learning_reviews r LEFT JOIN customers c ON c.id=r.customer_id WHERE r.status='pending' ORDER BY r.created_at DESC LIMIT 200"),
      lessons:all("SELECT id,lesson,reviewed_at,reviewed_by FROM learning_reviews WHERE status='approved' ORDER BY reviewed_at DESC LIMIT 200"),
      candidates:all('SELECT id,fact,created_at FROM knowledge_candidates ORDER BY created_at DESC LIMIT 200'),
      knowledge:all('SELECT id,fact,approved_at,approved_by FROM workshop_knowledge ORDER BY approved_at DESC LIMIT 200')
    };
  }
  function reviewMemory(memoryId,decision,actor){
    if(!['approved','rejected'].includes(decision))throw Error('Decisão de revisão inválida.');
    return store.transaction(()=>{
      const memory=one('SELECT * FROM customer_memories WHERE id=?',memoryId);
      if(!memory)throw Error('Memória individual não encontrada.');
      if(decision==='approved'){
        if(!safeFact(memory.fact))throw Error('Essa memória contém dados que não podem ser guardados.');
        run("UPDATE customer_memories SET status='approved',approved_by=?,approved_at=?,updated_at=? WHERE id=?",actor,now(),now(),memoryId);
      }else run('DELETE FROM customer_memories WHERE id=?',memoryId);
      store.audit(actor,decision==='approved'?'customer_memory_approved':'customer_memory_rejected',memoryId);
      return {ok:true};
    });
  }
  function reviewIssue(reviewId,decision,lesson,actor){
    if(!['approved','rejected'].includes(decision))throw Error('Decisão de revisão inválida.');
    return store.transaction(()=>{
      const review=one("SELECT * FROM learning_reviews WHERE id=? AND status='pending'",reviewId);
      if(!review)throw Error('Revisão não encontrada ou já concluída.');
      if(decision==='approved'){
        const text=cleanFact(lesson||review.suggested_lesson);
        if(text.length<10||!safeFact(text))throw Error('Escreva uma orientação de 10 a 400 caracteres, sem dados pessoais.');
        // Approved lessons are anonymous: the customer link and message excerpts are discarded.
        run("UPDATE learning_reviews SET status='approved',lesson=?,customer_id=NULL,trigger_text='',reply_text='',reviewed_at=?,reviewed_by=? WHERE id=?",text,now(),actor,reviewId);
      }else run('DELETE FROM learning_reviews WHERE id=?',reviewId);
      store.audit(actor,decision==='approved'?'learning_review_approved':'learning_review_rejected',reviewId);
      return {ok:true};
    });
  }
  function deleteLesson(lessonId,actor){
    const result=run("DELETE FROM learning_reviews WHERE id=? AND status='approved'",lessonId);
    if(!result.changes)throw Error('Orientação aprovada não encontrada.');
    store.audit(actor,'learning_lesson_deleted',lessonId);
  }
  function reviewCandidate(candidateId,decision,actor){
    if(!['approved','rejected'].includes(decision))throw Error('Decisão de revisão inválida.');
    return store.transaction(()=>{
      const candidate=one('SELECT * FROM knowledge_candidates WHERE id=?',candidateId);
      if(!candidate)throw Error('Sugestão de conhecimento não encontrada.');
      if(decision==='approved'&&safeFact(candidate.fact)){
        run('INSERT OR IGNORE INTO workshop_knowledge(id,fingerprint,fact,approved_at,approved_by) VALUES(?,?,?,?,?)',id(),candidate.fingerprint,candidate.fact,now(),actor);
      }
      run('DELETE FROM knowledge_candidates WHERE id=?',candidateId);
      store.audit(actor,decision==='approved'?'workshop_knowledge_approved':'workshop_knowledge_rejected',candidateId);
      return {ok:true};
    });
  }
  function deleteKnowledge(knowledgeId,actor){
    const result=run('DELETE FROM workshop_knowledge WHERE id=?',knowledgeId);
    if(!result.changes)throw Error('Conhecimento aprovado não encontrado.');
    store.audit(actor,'workshop_knowledge_deleted',knowledgeId);
  }
  return {record,reportIssue,context,customerFacts,clearCustomer,listForStaff,reviewMemory,reviewIssue,deleteLesson,reviewCandidate,deleteKnowledge};
}
