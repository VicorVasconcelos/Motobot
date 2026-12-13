// Deterministic classifier of what the assistant wants to learn (M11). No model involved: words and numbers only.
//   'commercial'  price, discount, promotion, term, warranty, hours, availability, service offered, policy, payment method, rule of the workshop, or any
//                 factual claim about the workshop -> ALWAYS waits for a person and never reaches the assistant before the approval.
//   'preference'  a simple preference of attendance (form of address/nickname, preferred contact time or channel, style of communication, favourite
//                 motorcycle) -> may be approved automatically.
//   'doubt'       anything else -> waits for a person (conservative: when unsure it is NOT a preference).
// The strongest label wins: a preference that mentions money or the workshop is commercial.

const MAX_LENGTH=600;
const fold=value=>String(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\s+/g,' ').trim();

// Money, percentages and the words of a commercial condition.
const STRONG=[
  /\br\$|\d\s*(?:reais|real|conto|contos|pila|pilas|%)|\b(?:reais|real|conto|contos|pila|pilas|por cento)\b|\d+\s?[.,]\d{2}\b/,
  /\b(?:preco|precos|valor|valores|custa|custam|custo|custos|cobr\w*|desconto\w*|promo\w*|gratis|gratuit\w*|brinde\w*|cortesia|taxa|taxas|tarifa\w*|mensalidade|parcel\w*|juros|sinal|entrada|pix|cartao|cartoes|boleto|dinheiro|pagamento\w*|pagar|pago|prazo\w*|garantia\w*|politica\w*|regra\w*|norma\w*|obrigatori\w*|proibid\w*|exige\w*|exigimos|estoque|disponivel|disponiveis|disponibilidade|vaga|vagas|orcamento\w*|aceit\w*|dias uteis)\b/
];
// Statements about the workshop itself (what it does, offers, opens, closes, accepts).
const WORKSHOP=/\b(?:oficina|loja|empresa|equipe|mecanic\w*|abre|abrem|abrimos|aberto|fecha|fecham|fechamos|funcion\w*|atende|atendem|atendemos|atendimento aos|trabalha|trabalham|trabalhamos|fazemos|fazem|oferece|oferecem|oferecemos|servico\w*|revisao|revisoes|peca|pecas|nossa|nosso|nossos|nossas|sabado\w*|domingo\w*|feriado\w*)\b/;

const WITH=String.raw`(?:prefere|prefiro|preferem|preferir|gosta|gostam|gosto|pede|pedem|quer|querem)\b[^.]{0,80}`;
const PREFERENCE=[
  // form of address, nickname
  new RegExp(`${WITH}\\b(?:ser chamad[oa]|chamad[oa] (?:de|pelo|pela)|chamar (?:de|pelo|pela)|tratad[oa]|tratamento|apelido|pelo primeiro nome|pelo nome)\\b`),
  // preferred time of contact
  new RegExp(`${WITH}\\b(?:contato|mensagens?|ligac(?:ao|oes)|ligar|falar|conversar|retorno|avisos?|lembretes?)\\b[^.]{0,80}\\b(?:manha|tarde|noite|periodo|horario|apos|depois d\\w+|antes d\\w+|\\d{1,2} ?h|horas)\\b`),
  // preferred channel
  new RegExp(`${WITH}\\b(?:contato|mensagens?|conversar|falar|atendimento)\\b[^.]{0,80}\\b(?:whatsapp|ligacao|telefone|audio|texto)\\b`),
  // style of communication
  new RegExp(`${WITH}\\b(?:respostas? (?:curtas?|objetivas?|diretas?|detalhadas?|simples)|mensagens? curtas?|linguagem (?:simples|informal|formal)|tom (?:informal|formal|descontraido)|explicacoes (?:curtas|detalhadas)|emojis?|sem emojis?|objetiv[oa]|direto)\\b`),
  // favourite motorcycle that the customer mentioned
  /\bmoto favorita\b|\bfavorit[ao]\b[^.]{0,40}\bmoto\b|\bmoto\b[^.]{0,40}\bfavorit[ao]\b/
];

export function classifyLearning(fact){
  if(typeof fact!=='string'||!fact.trim()||fact.length>MAX_LENGTH)return 'doubt';
  const text=fold(fact);
  if(STRONG.some(pattern=>pattern.test(text))||WORKSHOP.test(text))return 'commercial';
  return PREFERENCE.some(pattern=>pattern.test(text))?'preference':'doubt';
}