import {createHash} from 'node:crypto';
import {id,now} from './db.js';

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

export function createMemory(store,privacy){
  const {one,all,run}=store;
  function record(conversation,updates){
    const consent=one('SELECT status,memory_enabled FROM customer_consents WHERE customer_id=?',conversation.customer_id);
    if(!privacy.accepted(conversation.customer_id)||!consent?.memory_enabled||!Array.isArray(updates))return;
    const customer=one('SELECT name FROM customers WHERE id=?',conversation.customer_id);
    for(const update of updates.slice(0,3)){
      const fact=cleanFact(update?.fact);
      if(fact.length<8||!safeFact(fact))continue;
      const key=fingerprint(fact);
      if(update.scope==='customer'){
        const count=one('SELECT COUNT(*) count FROM customer_memories WHERE customer_id=?',conversation.customer_id).count;
        if(count<30)run('INSERT OR IGNORE INTO customer_memories(id,customer_id,fingerprint,fact,created_at,updated_at) VALUES(?,?,?,?,?,?)',id(),conversation.customer_id,key,fact,now(),now());
      }else if(update.scope==='general'&&!/\d/.test(fact)&&(!customer?.name||!fact.toLocaleLowerCase('pt-BR').includes(customer.name.toLocaleLowerCase('pt-BR')))){
        const exists=one('SELECT id FROM workshop_knowledge WHERE fingerprint=?',key);
        const count=one('SELECT COUNT(*) count FROM knowledge_candidates WHERE customer_id=?',conversation.customer_id).count;
        if(!exists&&count<10)run('INSERT OR IGNORE INTO knowledge_candidates(id,customer_id,fingerprint,fact,created_at) VALUES(?,?,?,?,?)',id(),conversation.customer_id,key,fact,now());
      }
    }
  }
  function context(customerId){
    const consent=one('SELECT status,memory_enabled FROM customer_consents WHERE customer_id=?',customerId);
    return {
      customerMemories:consent?.status==='accepted'&&consent.memory_enabled?all('SELECT fact FROM customer_memories WHERE customer_id=? ORDER BY updated_at DESC LIMIT 20',customerId).map(row=>row.fact):[],
      workshopKnowledge:all('SELECT fact FROM workshop_knowledge ORDER BY approved_at DESC LIMIT 20').map(row=>row.fact)
    };
  }
  function customerFacts(customerId){
    if(!privacy.accepted(customerId))return [];
    return all('SELECT id,fact,created_at,updated_at FROM customer_memories WHERE customer_id=? ORDER BY updated_at DESC',customerId);
  }
  function clearCustomer(customerId,actor='customer'){
    store.transaction(()=>{
      run('DELETE FROM customer_memories WHERE customer_id=?',customerId);
      run('DELETE FROM knowledge_candidates WHERE customer_id=?',customerId);
      store.audit(actor,'customer_memory_cleared',customerId);
    });
  }
  function listForStaff(){
    return {
      memories:all(`SELECT m.id,m.customer_id,c.name customer,m.fact,m.updated_at FROM customer_memories m JOIN customers c ON c.id=m.customer_id ORDER BY m.updated_at DESC LIMIT 500`),
      candidates:all('SELECT id,fact,created_at FROM knowledge_candidates ORDER BY created_at DESC LIMIT 200'),
      knowledge:all('SELECT id,fact,approved_at,approved_by FROM workshop_knowledge ORDER BY approved_at DESC LIMIT 200')
    };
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
  return {record,context,customerFacts,clearCustomer,listForStaff,reviewCandidate,deleteKnowledge};
}
