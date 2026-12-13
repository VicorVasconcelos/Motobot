// Transparency about the assistant being an AI (M9) and the words that ask for a person.
// Text source: docs/juridico-rascunho/08-aviso-ia-transparencia.md (short texts, sections 1-3).
import {resolveProfile} from './segments.js';

// The short wording used by the consent invitation, the first answer, the standard answer and the model instructions.
export const AI_NOTICE_SHORT='assistente virtual com inteligência artificial';

const fold=value=>String(value??'').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu,' ').replace(/\p{Cf}/gu,'').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/[!?,.;:()"'`´]+/g,' ').replace(/\s+/g,' ').trim();

// The same words the bot already treats as "I want a person" (menu 8, ATENDENTE, HUMANO, PESSOA...).
export function wantsHuman(text){
  const cmd=fold(text);
  return cmd==='8'||/^(quero )?(falar com )?(um )?(atendente|humano|pessoa)( real)?$/.test(cmd)||/^(quero|preciso) falar com (um )?(atendente|uma pessoa)$/.test(cmd);
}

// ---- "are you a human / a robot / an AI?" (answered by rule, never by the model) ----
const KIND='(?:robo|robozinho|bot|chatbot|ia|i a|inteligencia artificial|maquina|programa|automatic[oa]|automatizado|humano|humana|ser humano|pessoa|pessoa real|pessoa de verdade|gente|gente de verdade|alguem de verdade|atendente humano|atendente humana|atendente real|atendente de verdade)';
const TAIL='(?: de verdade| mesmo| real| de fato| ai| ae)?';
const KINDS=`(?:um |uma |o |a )?${KIND}${TAIL}(?: ou (?:um |uma |o |a )?${KIND}${TAIL})?`;
const LEAD='(?:(?:oi|ola|ei|opa|ue|hm|hmm|entao|mas|me diz|me fala|diz|fala|so pra saber|so curiosidade) )*';
const IDENTITY=[
  `^${LEAD}(?:voce|vc|tu|ce|a lara|lara) (?:e|eh|so|esta|ta|sao) ${KINDS}$`,
  `^${LEAD}(?:eu )?(?:estou|to|tou|esto|ta|estamos|tamo) falando com ${KINDS}$`,
  `^${LEAD}(?:isso|isto|esse atendimento|essa conversa|esse chat|esse numero|esse whatsapp|esse papo|o atendimento|aqui) (?:e|eh|ta|esta|sao) ${KINDS}$`,
  `^${LEAD}(?:e|eh) ${KINDS}$`,
  `^${LEAD}(?:tem|ha) (?:alguem|gente|uma pessoa|pessoa|um humano|humano|uma pessoa real) (?:de verdade|real|de carne e osso)(?: ai| ae)?$`
].map(source=>new RegExp(source));
export function isIdentityQuestion(text){
  if(typeof text!=='string'||text.length>160)return false;
  const cmd=fold(text);
  return cmd.length>0&&IDENTITY.some(pattern=>pattern.test(cmd));
}

// An answer of the model that says it is a person (or denies being an AI). Negations ("não sou uma pessoa") are the truth and pass.
const CLAIMS=[
  /(?<!\bnao )(?<!\bnunca )(?<!\bnem )\b(?:eu )?sou (?:uma |um )?(?:pessoa|humano|humana|ser humano|atendente humano|atendente humana|pessoa real|pessoa de verdade|atendente de verdade|atendente real|gente de verdade)\b/,
  /\bnao sou (?:um |uma )?(?:robo|bot|chatbot|ia|i a|inteligencia artificial|maquina|programa|assistente virtual|automatic[oa])\b/,
  /\b(?:aqui|ai|isso) (?:e|eh) (?:uma |um )?(?:pessoa|humano|humana|gente) (?:de verdade|real|falando)\b/,
  /\bcarne e osso\b/
];
export function claimsHuman(text){
  if(typeof text!=='string')return false;
  const cmd=fold(text);
  return CLAIMS.some(pattern=>pattern.test(cmd));
}

// The standard answer: persona and workshop name come from the settings, the way to a person is ATENDENTE.
export function identityReply(settings={}){
  const assistant=resolveProfile(settings.business).assistantName,workshop=settings.name||'nossa oficina';
  return `Sou a ${assistant}, ${AI_NOTICE_SHORT} da ${workshop}, não uma pessoa. 😊 Posso te ajudar com agendamento, orçamento, peças e status do serviço. Se preferir falar com uma pessoa da equipe, envie ATENDENTE.`;
}
// The model answer after the check: what it said, unless it claims to be a person.
export const guardIdentity=(reply,settings)=>claimsHuman(reply)?identityReply(settings):reply;