> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Textos curtos para a Lara informar que é uma assistente virtual com IA e oferecer atendimento humano. Nada aqui foi aplicado no sistema (não houve alteração em `server/`/`src/`). `{campos}` vêm das configurações da oficina; `[A DEFINIR]` depende de decisão.

# Aviso de IA e transparência — textos para a Lara

## 0. Situação hoje (fatos do código)

| Ponto | Hoje | Evidência |
|---|---|---|
| 1ª resposta | "Sou a {Lara}, assistente virtual da equipe." (não diz "IA") | `server/bot.js:31` |
| Convite de consentimento | "atendimento automatizado" (não diz "IA") | `server/whatsapp.js:60` |
| Termo (página) | cita "IA" e provedor | `server/privacy.js:98,108` |
| Atendente humano | `ATENDENTE` / `8` / "quero falar com uma pessoa" | `server/bot.js:235` |
| `/apresentacao` | "com a Lara" | `server/presentation.js:24` |
| Prompt do modelo | "atendente virtual"; **sem** regra de admitir ser IA se perguntarem | `server/assistant.js:7` |

## 1. Primeira mensagem (substitui a saudação)

> Olá{, nome}! Aqui é a **{Lara}, assistente virtual com inteligência artificial** da {oficina}. 🏍️ Eu cuido do atendimento inicial; **uma pessoa da equipe confirma estoque, preços e o início do serviço**. Para falar com uma pessoa a qualquer momento, envie **ATENDENTE**. Como posso ajudar?

## 2. No convite de consentimento (WhatsApp)

> Antes de começar: o atendimento da {oficina} por aqui é feito pela **{Lara}, assistente virtual com IA**. Para responder, trechos da conversa podem ser enviados a um provedor de IA. Escolha:
> 1 - ACEITAR
> 2 - RECUSAR
> Termo completo: {link}. Se preferir falar com uma pessoa: {telefone}.

## 3. Se o cliente perguntar "você é um robô/humano/IA?"

> Sou uma **assistente virtual com inteligência artificial**, não uma pessoa. Posso te ajudar com agendamento, orçamento, peças e status do serviço. Se preferir uma pessoa da equipe, envie **ATENDENTE**.

*(Instrução ao modelo — requisito para o próximo agente:)* "Se o cliente perguntar se está falando com uma pessoa, um robô ou uma IA, responda com verdade que você é uma assistente virtual com inteligência artificial e ofereça ATENDENTE. Nunca afirme ser humana."

## 4. Ao pedir atendimento humano (complementa o texto atual)

> Certo! Vou encaminhar você para a equipe. A assistente virtual fica pausada nesta conversa.{ Fora do expediente, uma pessoa responderá no próximo expediente: {horário}.}

## 5. Quando a IA estiver indisponível

> No momento a assistente virtual está indisponível. Você pode usar o menu (AGENDAR, ORÇAMENTO, PEÇAS, STATUS) ou enviar **ATENDENTE**.

## 6. Ao final de um pedido que depende de conferência humana

> A equipe vai conferir pessoalmente o estoque e a compatibilidade. **Nenhum horário foi reservado** até a confirmação.

*(já existe comportamento equivalente: `server/service-flow.js`, `server/assistant.js:8`)*

## 7. Página `/apresentacao` (linha de apoio)

> Atendimento pelo WhatsApp com a **{Lara}, assistente virtual com IA** — e, quando você quiser, com a nossa equipe.

## 8. Trecho para o termo / política (decisões humanas e revisão)

> A {Lara} é uma assistente virtual com inteligência artificial. Ela **não decide sozinha** serviços que dependem de peças, preço ou início de execução: esses passos são conferidos por uma pessoa da equipe. Você pode pedir atendimento humano a qualquer momento e solicitar a revisão de qualquer orientação recebida da assistente. `[A DEFINIR com advogado — direito de revisão de decisões automatizadas, LGPD art. 20]`

## 9. O que **não** prometer
- Que a IA "nunca erra" ou "não usa seus dados". O provedor de IA recebe trechos da conversa.
- Que o treinamento "do modelo" ocorre ou não ocorre dentro do provedor: o MotoBot **não treina** modelos com o histórico (usa só contexto), mas o que o provedor faz segue os termos dele `[A DEFINIR]`.
- Disponibilidade 24 horas: depende de WhatsApp conectado, resposta automática ligada e alcance configurado.

## 10. Pontos de decisão
1. A palavra "inteligência artificial" na 1ª mensagem (recomendado) ou só "assistente virtual"? `[A DEFINIR]`
2. Nome do provedor de IA no aviso ao cliente final? `[A DEFINIR]`
3. Como a oficina personaliza o nome da assistente (`assistantName`) mantendo o aviso de IA? `[A DEFINIR]`
