> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Não sou advogado; este documento é plano técnico e levantamento de fontes. **Nada foi implementado** (nenhuma alteração em `server/`, `src/`, `tests/`, `Dockerfile` ou `package.json`). `[A DEFINIR]` = decisão pendente; `não confirmado` = sem fonte oficial atual — o texto diz onde confirmar.

**DATA DA PESQUISA:** 12–13/12/2026 (consultas em 13/12/2026). As páginas da Meta mostram "Updated" entre 16/06/2026 e 11/12/2026; **a Meta pode alterar preços só no 1º dia de cada trimestre** [F1] — reconfirmar na contratação.
**Referências `[F#]`** → seção FONTES (URL). Código: `arquivo:linha` do `motobot-original`.

# Plano de migração para a API oficial do WhatsApp Business (Cloud API / Meta)

## 0. Resumo executivo

- **Hoje:** o canal é `whatsapp-web.js` 1.34.7 (cliente **não oficial**, via Chromium e sessão `LocalAuth` por oficina) — `server/whatsapp.js:28-40`, `Dockerfile:20-24`, `package.json`. Risco de banimento/violação de termos já apontado em `00-auditoria-lgpd.md` §4.1.
- **Destino:** WhatsApp Business Platform **Cloud API** da Meta, com **Embedded Signup** (cada oficina conecta o próprio número), webhook HTTPS público e envio por API.
- **O que muda de verdade para o negócio:** (1) **mensagem passa a ter custo por mensagem entregue**; em 13/12/2026 o Brasil está em **R$ 0,035 por mensagem de serviço/utilidade/autenticação** e **R$ 0,3217 por marketing** [F1][F2]; (2) **fora da janela de 24 h só vale template aprovado** [F1][F3] — afeta lembretes, retornos de óleo, follow-up, campanhas e os avisos proativos da conferência/hold/timeout; (3) **QR code deixa de existir**; a conexão passa por Embedded Signup (login Meta da oficina) [F5]; (4) é preciso um **webhook público com verificação de assinatura** e **credenciais por oficina cifradas**.
- **Permitido ter IA?** Sim para **atendimento da própria oficina**: a Meta descreve mensagens de serviço "powered by a 3rd-party AI solution or people" [F1]; a restrição de 15/01/2026 é para **"AI Providers" de assistentes de IA de propósito geral** [F6]. Resíduo de risco: confirmar por escrito que a KodeX/Lara **não** é classificada como "AI Provider" (seção 3.4).
- **Esforço total:** **G** (grande). A parte de código crítica é a **janela de 24 h + templates** e o **webhook multi-tenant**.

### As 5 conclusões que o dono mais precisa saber
1. **A conversa de atendimento deixa de ser "grátis":** 1.000 conversas com 10 respostas da Lara ≈ **R$ 315–350** só de mensagem (além da IA) — seção 5. As primeiras **1.000 mensagens de serviço por mês por número** são gratuitas [F1].
2. **Quem paga a Meta é a oficina** se a KodeX for **Tech Provider** (sem linha de crédito): a oficina cadastra **cartão** na conta dela; sem meio de pagamento, a Meta **para de entregar** mensagens de serviço [F4][F7]. A KodeX só consegue faturar o consumo da Meta se virar **Solution Partner** (processo "longo" segundo a Meta) ou usar um **BSP** [F4].
3. **Lembretes e campanhas precisam de template aprovado** (aprovação "até 24 h") e de **opt-in** [F3][F8]; a **categoria (utilidade × marketing) é a Meta quem decide** — "retorno de óleo" e "follow-up" podem cair em marketing (R$ 0,3217, ~9× mais caro) `[não confirmado]`.
4. **O número da oficina não pode continuar no app comum:** número já usado no WhatsApp só registra se for **excluído** do app [F9]; a alternativa é a **coexistência** (número do **WhatsApp Business app** convive com a API, 20 msgs/s fixas, sem listas de transmissão etc.) [F10]. Por isso o **piloto deve usar um número novo**.
5. **O identificador do cliente muda:** a Meta passa a enviar **BSUID** (`user_id`) e, se a pessoa adotar *username*, o **telefone pode vir omitido** [F11]. O MotoBot hoje identifica o cliente por telefone (`server/whatsapp.js:44-46`) — precisa de coluna/lógica nova.

---

## 1. Estado atual no código (fatos)

| Tema | Hoje | Evidência |
|---|---|---|
| Biblioteca/sessão | `whatsapp-web.js` + `LocalAuth` em `data/whatsapp/session-oficina`; Chromium headless com `--no-sandbox`; limpeza de locks de perfil | `server/whatsapp.js:29-30`; `server/profile-lock.js` |
| QR / estados | `qr`→`authenticating`→`ready`; QR em data-URL (lib `qrcode`) exposto no status ao front | `server/whatsapp.js:31-35`; `server/app.js:70,91-94` (`qr` é removido do snapshot geral e só vai em `/api/whatsapp`) |
| Recebimento | evento `message`; descarta grupos/broadcast/mensagens antigas (>10 s antes do start); **dedupe 10 min** por id; **fila por conversa** (`queue` Map); consentimento antes de responder | `server/whatsapp.js:19-22,36,42-70` |
| Identificação do cliente | telefone normalizado (resolve `@lid`); cliente = `customers.phone` | `server/whatsapp.js:12,44-46` |
| Mídia | baixa via `downloadMedia`, grava em `data/media` (0600), tipos jpeg/png/webp/mp4/webm/pdf/ogg/mp3, ≤ 12 MB | `server/whatsapp.js:65` |
| Envio | `client.sendMessage(chat, texto)`; texto livre ≤ 10.000 caracteres; grava `messages.status` ('sent'/'submitted') — **sem status de entrega/leitura** | `server/whatsapp.js:41` |
| Consentimento LGPD no chat | convite com "1 - ACEITAR / 2 - RECUSAR" + link; 1 convite/60 s/cliente | `server/whatsapp.js:57-63`; `server/privacy.js`; `tests/whatsapp-consent.test.js` |
| Mensagens **proativas** (iniciadas pelo sistema) | **tick**: lembrete de retorno de óleo, lembrete de agendamento (`reminderHours`), follow-up pós-serviço (`followupDays`), fila `jobs` (10 por vez); **campanhas** (8h–18h, não domingo, ≤100 destinatários/dia, 1 a cada 30 s); **avisos da conferência de estoque/hold/timeout** (`flow_notifications`) | `server/app.js:134-141`; `server/growth.js:38-39`; `server/service-flow.js` (tabelas `flow_notifications`, `timed_out_at`, `timeout_informed_at`) |
| Multi-tenant | cada oficina tem **instância própria** (`store`, `core`, `bot`, `wa`) em `instances` (Map); rota `/w/:slug`; `wa.stop()` ao bloquear acesso/cancelar | `server/platform.js:55,65,214,239`; `server/lgpd-master.js:134` |
| Tela e perfis | QR e (re)conexão na tela WhatsApp; **atendente, gerente e KodeX** leem o QR (`whatsappConnect = FRONT_DESK`); só **KodeX** desvincula (`whatsappUnlink`) | `src/settings.jsx:9-31`; `src/permissions.js:24,26`; `src/Notifications.jsx:16`; `server/app.js:91-94` |
| Imagem Docker | instala **Chromium** (+ variáveis Puppeteer) | `Dockerfile:4,20-24` |
| Cache de sessão (LGPD) | o perfil do WhatsApp Web "pode conservar histórico em cache" | `server/lgpd.js:237` |
| Testes | `tests/whatsapp-consent.test.js` injeta `clientFactory` (cliente falso); outros testes cobrem bot/consentimento/papéis | `tests/whatsapp-consent.test.js:27-150`; `tests/permissions-parity.test.js`; `tests/roles.test.js` |

---

## 2. Modelo de preços vigente (Meta) — 13/12/2026

**Regime:** cobrança **por mensagem** (desde 01/07/2025), **por categoria × mercado (país do número do cliente)**, **somente de empresa → usuário** e **somente se a mensagem foi entregue**; mensagens do usuário para a empresa **não são cobradas** [F1].

| Categoria | Como se envia | Quando | Brasil (BRL, tabela vigente desde 01/10/2026) |
|---|---|---|---|
| **Marketing** | template | a qualquer hora | **R$ 0,3217** |
| **Utilidade** | template | a qualquer hora | **R$ 0,035** |
| **Autenticação** | template | a qualquer hora | **R$ 0,035** |
| **Serviço** | **mensagem sem template** (texto, imagem etc.) — inclusive as geradas por IA de terceiros ou por pessoas | **só dentro da janela de atendimento de 24 h** (abre e **reinicia a cada mensagem do cliente**) | **R$ 0,035** |
| Meta Business Agent (IA da Meta) | sem template | só na janela | US$ 2,00 por milhão de tokens; ~20–25 mil tokens/mensagem ≈ US$ 0,04–0,05 [F1] — **não é a Lara; não recomendado** |

Fatos que mudam o cálculo [F1][F2][F12]:
- **Desde 01/10/2026**: **mensagens de serviço voltaram a ser cobradas** (não eram cobradas desde 01/11/2024) e **mensagens de utilidade enviadas dentro da janela** também (não eram cobradas desde 01/07/2025) [F12]. Quem **não tinha meio de pagamento** no Messaging account até 30/09/2026 **deixou de ter mensagens de serviço entregues** [F12].
- **Franquia:** as **primeiras 1.000 mensagens de serviço por mês, por número de telefone comercial**, são gratuitas (não acumulam) [F1].
- **Janela de ponto de entrada gratuito (anúncio Click-to-WhatsApp):** respondendo dentro da janela, a mensagem não é cobrada e abre até **7 dias** sem cobrança de marketing/utilidade/autenticação/serviço [F1].
- **Moeda BRL** disponível desde 01/07/2026; **a moeda é escolhida na criação do Messaging account e não muda** (há API de migração) [F1].
- **Descontos por volume** só para utilidade/autenticação; no Brasil o 1º nível vai até 250 mil (utilidade) e 500 mil (autenticação) mensagens/mês a **preço de lista** [F2] — irrelevante para o volume de oficinas.
- **Calendário:** a Meta só muda preço em **1º/jan, 1º/abr, 1º/jul, 1º/out**; aviso mínimo de 1 mês (tabela), 3 (add-on) e 6 meses (mudança de modelo) [F1]. **Tabela de 01/01/2027:** para o Brasil, os valores em BRL **permanecem iguais** (R$ 0,3217 / 0,035 / 0,035 / 0,035) [F2].
- A Meta publica a taxa implícita: "0,68 ¢ por mensagem" = R$ 0,035 → **≈ R$ 5,15/US$** (só ilustrativa) [F1].

### 2.1 Custo "por 1.000 conversas" — ver seção 5.

---

## 3. Regras, verificação e políticas

### 3.1 Tipos de parceiro e quem paga a Meta [F4]
| Papel | Linha de crédito/faturamento | Observação |
|---|---|---|
| **Solution Partner** | **tem** linha de crédito; pode fatear clientes | "processo longo" (Meta) |
| **Tech Provider** (caminho recomendado p/ KodeX) | **não tem**; **o cliente (oficina) cadastra o próprio meio de pagamento**; a Meta cobra a oficina pelo uso da API e a KodeX cobra "outros serviços" | exige **verificação de empresa** + **App Review** |
| **Tech Partner** | Tech Provider elegível a Meta Business Partner | |
| **BSP/parceiro** | o BSP intermedia e cobra mensalidade/margem | ver 3.2 |

### 3.2 Custos de BSP/intermediários no Brasil
| Opção | Custo | Fonte |
|---|---|---|
| **KodeX como Tech Provider (sem BSP)** | Taxa de plataforma da Meta para Tech Provider: **não encontrei** (`não confirmado`); a oficina paga só a Meta (por mensagem). Custo da KodeX = desenvolvimento/operação. | [F4][F5] |
| **360dialog** (BSP) | **€ 49 / € 99 / € 500 por número por mês** (Regular / Premium / Scale) **+ tarifas da Meta**; Premium cita "business verification a partir de 48 h" (afirmação **do fornecedor**) | [F13] |
| **Blip** (plataforma brasileira) | planos orientados a atendimento humano (até 30/50 atendentes; conversas únicas 2 mil/5 mil por mês; **R$ 1,40 / R$ 1,25 por conversa adicional**, R$ 150 / R$ 100 por atendente adicional); **mensalidade não extraída** da página (`não confirmado`) | [F14] |
| Twilio, Zenvia, Gupshup, Infobip e outros | páginas dinâmicas; **`não confirmado`** — pedir proposta | — |

**Custos por oficina × KodeX:** (a) **por oficina**: tarifa Meta por mensagem (cartão da oficina) + eventual mensalidade de BSP por número; (b) **KodeX**: verificação, app/Embedded Signup, hospedagem do webhook, suporte, templates. Se a KodeX quiser **repassar o consumo da Meta com margem**, precisa de **Solution Partner/BSP** — como Tech Provider, a Meta cobra a oficina diretamente [F4].

### 3.3 Pré-requisitos Meta e prazos citados em fonte
| Etapa | Regra | Prazo citado | Fonte |
|---|---|---|---|
| Verificação da **KodeX** (para virar Tech Provider) | nome, endereço, telefone, e-mail, site; documentos se a empresa não for localizada | **não confirmado** (nenhuma página oficial lida dá prazo); 360dialog (BSP) diz "a partir de 48 h" | [F15][F13] |
| **App Review** (permissões `whatsapp_business_messaging` e `whatsapp_business_management`, acesso avançado) | vídeos de envio e criação de template; política de privacidade no app | **~24 h de média** (Meta) | [F15][F16] |
| **Embedded Signup** v4 | v2/v3 **descontinuados em 15/10/2026**; padrão: até **10 contas novas/7 dias**; com Business Verification + App Review + Access Verification: **200/7 dias** | — | [F5] |
| **Template** (cada oficina) | aprovação ("In-Review") | **até 24 h**; criação até **100 templates/hora** por Messaging account | [F3] |
| **Nome de exibição** | verificado automaticamente ao atingir limite de mensagens maior; alterar: **10 vezes/30 dias**; após aprovar, **re-registrar o número em até 14 dias** | 14 dias (re-registro) | [F17] |
| **Limite de mensagens** | portfólio novo **250** destinatários únicos/24 h (apenas **fora da janela**); sobe para **2.000** com verificação da empresa **ou** 2.000 mensagens entregues em 30 dias com templates de qualidade alta; depois automático (10 mil → 100 mil → ilimitado) | aumento "em até 6 horas" após critérios | [F18] |
| Verificação da **oficina** (Meta Business) | recomendada para subir o limite de 250 → 2.000 | **não confirmado** | [F18] |

### 3.4 Políticas de uso e IA
- **Opt-in:** só contatar quem forneceu o número **e** deu **opt-in** para receber mensagens; respeitar pedidos de bloqueio/descadastro [F8]. → alinhar com o consentimento atual do `privacy.js` e com a preferência `service_reminders` (`server/app.js:138`).
- **Automação permitida na janela, desde que haja caminho de escalonamento claro** (transferência para atendente, telefone, e-mail, site, loja) [F8] → a Lara já oferece "ATENDENTE" e telefone da oficina (`server/whatsapp.js:55,59`).
- **Primeiro contato só com template aprovado**; fora da janela só template [F8][F3].
- **Dados:** a Meta proíbe usar dados obtidos sobre a pessoa, "além do conteúdo das conversas", para outro fim que não o necessário à mensageria [F8] → revisar a **memória da Lara** e qualquer uso do nome de perfil/telefone fora do atendimento.
- **Política de "AI Providers":** os Termos atualizados em **15/01/2026** permitem a "AI Providers" oferecer **assistentes de IA de propósito geral** na plataforma **apenas onde a Meta é legalmente obrigada** a permitir; o **Brasil consta na lista** (cobrança de mensagens de serviço desses provedores desde 11/03/2026) [F6]. **Conclusão provisória:** um bot **limitado ao atendimento de uma oficina de moto** é **atendimento ao cliente de uma empresa** (a própria Meta prevê serviço "powered by a 3rd-party AI solution" [F1]) e **não** um assistente de propósito geral. **Cautelas:** (i) o texto integral dos Termos (https://www.whatsapp.com/legal/business-solution-terms) **não carregou** nesta pesquisa — **não confirmado**; (ii) obter confirmação **por escrito** (Meta/BSP) de que a KodeX, ao operar a Lara para várias oficinas, **não é "AI Provider"**; (iii) manter as instruções da Lara restritas ao escopo da oficina.

---

## 4. Webhook, mídia, status e limites técnicos

| Tema | Regra | Fonte |
|---|---|---|
| **Webhook** | endpoint HTTPS público; payload até **3 MB**; resposta ≠ 200 → Meta **re-tenta por até 7 dias** com backoff (**pode duplicar**); eventos **atrasam/chegam fora de ordem** (usar `timestamp`); status avança `sent→delivered→read` (não retroceder; `failed` não é substituído) | [F11] |
| **Assinatura** | cabeçalho `X-Hub-Signature-256: sha256=…` = HMAC-SHA256 do corpo com o **App Secret**; "não é obrigatório validar, mas deve" | [F19] |
| **mTLS / IPs** | mTLS suportado; IPs da Meta mudam (preferir mTLS) | [F11] |
| **Capacidade do servidor** | suportar 3× o tráfego de saída (status) + 1× entrada; mediana < 250 ms | [F20] |
| **Vazão** | padrão **80 msgs/s** por número (até 1.000 automático); número em **coexistência: 20 msgs/s fixas** | [F20][F10] |
| **Mídia (entrada)** | webhook traz *media id* (válido **7 dias**); a URL do arquivo **expira em 5 min** e exige token no download; mídia enviada por upload persiste **30 dias** | [F21] |
| **Tipos/limites** | imagem jpeg/png/webp **5 MB**; áudio **16 MB** (OGG só **Opus mono**); documento (PDF etc.) **100 MB**; vídeo: tabela não extraída (`conferir na página`) | [F21] |
| **Limite de templates/qualidade** | templates com baixa qualidade podem ser **pausados**; **arquivamento** após 12 meses sem uso; **limite por usuário de templates de marketing** | [F3] |
| **Identificador** | `user_id` (**BSUID**) + `wa_id`; **se o usuário adotou *username*, `wa_id`/`from` pode vir omitido → usar BSUID** | [F11] |

---

## 5. Custo estimado por 1.000 conversas de atendimento

**Premissas (declaradas):** cliente **inicia** a conversa (abre a janela de 24 h); **10 respostas da Lara por conversa**, todas **dentro da janela** (mensagens de **serviço**); IA = premissas do `09-…` (20 M tokens de entrada + 3 M de saída por 1.000 conversas); tarifas **BRL vigentes** [F2]; **R$ 5,15/US$** só para somar (taxa implícita da Meta, **não é cotação**); sem BSP; sem cache de prompt; sem anúncio Click-to-WhatsApp.

| Item | Conta | **R$ / 1.000 conversas** |
|---|---|---|
| **Hoje (whatsapp-web.js)** — mensagem | sem tarifa de mensagem | **R$ 0** (mas risco de banimento) |
| API oficial — respostas dentro da janela (serviço) | 10.000 × R$ 0,035 | **R$ 350,00** |
| …com a franquia de 1.000 msgs/mês no mesmo número (todas as 1.000 conversas no mesmo mês) | (10.000 − 1.000) × R$ 0,035 | **R$ 315,00** |
| Exemplo de **uma** oficina: 300 conversas/mês | (3.000 − 1.000) × R$ 0,035 | **R$ 70,00 por mês** |
| **Fora da janela — template de utilidade** (lembrete de agendamento, aviso de pedido pronto) | por mensagem R$ 0,035 | **R$ 35,00 por 1.000 templates** |
| **Fora da janela — template de marketing** (campanha; possivelmente retorno de óleo/follow-up) | por mensagem R$ 0,3217 | **R$ 321,70 por 1.000 templates** |
| **IA (Claude Haiku 5.5)** [F22] | US$ 3,50 × 5,15 | ≈ R$ 18 |
| **IA (Claude Sonnet 5.5)** [F22] | US$ 70 × 5,15 | ≈ R$ 360 |
| **Total conversa (Sonnet 5.5) + API oficial** | 360 + (315 a 350) | **≈ R$ 675 a R$ 710** |
| **Total conversa (Haiku 5.5) + API oficial** | 18 + (315 a 350) | **≈ R$ 333 a R$ 368** |
| BSP (se usado) | ex.: 360dialog € 49–99 por número/mês [F13] | custo fixo mensal, não por conversa |

**Diferença dentro da janela × template:** dentro da janela o custo é o de **serviço** (R$ 0,035); fora dela **só template** (R$ 0,035 se utilidade; **R$ 0,3217 se marketing**). Se o cliente responde a um template, **abre nova janela de 24 h** e a Lara volta a usar mensagens de serviço [F1][F3]. Para comparação, a Meta calcula 10 mil mensagens de IA de terceiros em ~US$ 968 vs ~US$ 400–500 com o Meta Business Agent (estimativa dela, com IA de custo ~9 ¢/mensagem) [F1].

---

## 6. Impacto no código (o que muda — **não implementado**)

| Área | Mudança necessária | Esforço | Pontos do código |
|---|---|---|---|
| **Driver de canal** | extrair interface (start/stop/status/send/receive) de `createWhatsApp`; novo driver `cloud-api` com a **mesma assinatura** para `core/bot/privacy` não mudarem | M | `server/whatsapp.js:13-73`; `server/app.js:18,27,91-94` |
| **Webhook público** | rota **única** (ex.: `/webhooks/whatsapp`) com **GET de verificação**, **POST** com validação **HMAC `X-Hub-Signature-256`** sobre o **corpo bruto**, resposta 200 rápida e processamento assíncrono; **idempotência** pelo `wamid` (já existe `messageKey`/dedupe de 10 min e `messages.external_id`) — estender para **7 dias** de retry; roteamento por **`phone_number_id`/`waba_id` → oficina** (tabela no master) | G | novo; `server/whatsapp.js:11,19-22,42`; `server/platform.js:55,214` (hoje só há `/w/:slug`) |
| **Multi-tenant / isolamento** | um **App Meta da KodeX** recebe webhooks de todas as oficinas; **nunca** processar na instância errada (teste de isolamento); `app secret` global; **token da oficina** (business token) por tenant | G | `server/platform.js:55-65`; `tests/separation.test.js` |
| **Credenciais por oficina cifradas** | guardar `waba_id`, `phone_number_id`, token, PIN de 2 passos no `settings` do tenant usando `store.encrypt/decrypt` (AES-256-GCM, mesmo padrão do `aiKey`); **validade/renovação do token**: `não confirmado` (ver doc de acesso) | M | `server/db.js:71-75`; `server/botkeys.js:80` |
| **Envio via API + templates** | `send()` precisa saber se a **janela de 24 h está aberta** (guardar `last_inbound_at` por conversa) e escolher **texto livre** (dentro) ou **template** (fora); **catálogo de templates** por oficina (nome, idioma, parâmetros, categoria, estado de aprovação); tratar erro de "fora da janela" | G | `server/whatsapp.js:41`; novo catálogo |
| **Lembretes/tick** | lembretes de óleo/agendamento/follow-up viram **templates**; se não houver template aprovado ou opt-in, **não enviar** (hoje enviam texto livre); manter `jobs`/dedupe | G | `server/app.js:134-141` |
| **Campanhas** | só **templates de marketing aprovados**; respeitar **opt-in**; considerar **limites por usuário de marketing** e **limite de mensagens 250** do portfólio novo; hoje: 8h–18h, ≤100/dia, 1/30 s | G | `server/growth.js:38-39` |
| **Avisos proativos de conferência/hold/timeout** | `flow_notifications` precisam de **template de utilidade** quando o cliente **não escreveu nas últimas 24 h**; hoje o envio é texto livre; incluir **fallback** (tentar texto livre se a janela estiver aberta) | G | `server/service-flow.js` (`flow_notifications`, `timed_out_at`) |
| **Consentimento no chat** | "1 - ACEITAR / 2 - RECUSAR" funciona **na janela** (resposta ao cliente); se o sistema iniciar o convite fora da janela → **template**; avaliar **botões de resposta** | M | `server/whatsapp.js:49-62`; `tests/whatsapp-consent.test.js` |
| **Mídia** | o webhook traz *media id*; fazer **download autenticado em até 7 dias** (URL expira em 5 min), validar tipo/tamanho (hoje ≤ 12 MB, `ogg`, `mp3`, `webm`: conferir lista da Meta — OGG só Opus), manter gravação 0600 | M | `server/whatsapp.js:65` |
| **Status de entrega/leitura** | consumir webhooks `sent/delivered/read/failed` e atualizar `messages.status` (hoje só 'sent'/'submitted'); respeitar ordem de status | M | `server/whatsapp.js:41`; `bot.message` |
| **Cliente por BSUID** | adicionar `wa_user_id` em `customers`; localizar por `wa_id` **ou** BSUID; tratar cliente **sem telefone**; revisar `customers.phone` como chave e as rotinas de LGPD (exportação/exclusão) | G | `server/whatsapp.js:12,44-46`; `server/lgpd.js` |
| **Fila, retentativa, rate limit** | fila de saída por número com **backoff**, respeito a **80 msgs/s** (20 em coexistência), limite de mensagens por tier, tratamento de `429`/erros de qualidade; hoje há fila por conversa e 10 jobs/tick | M | `server/whatsapp.js:16,36`; `server/app.js:140` |
| **Remover Chromium/Puppeteer** | tirar `apt-get install chromium`, `PUPPETEER_*`, `clearStaleBrowserLocks`, `whatsapp-web.js` e `qrcode` (verificar usos) → **imagem menor** e menos superfície | P | `Dockerfile:4,20-24`; `package.json`; `server/profile-lock.js` |
| **QR → Embedded Signup** | a tela "Conectar WhatsApp" deixa de mostrar QR; passa a ter botão **"Conectar com Meta"** (JS SDK + Facebook Login for Business) que devolve `code`, `waba_id`, `phone_number_id`; backend troca o código por token, **registra o número** (PIN de 6 dígitos), **assina o webhook** | G | `src/settings.jsx:9-31`; `server/app.js:91-94` |
| **Perfis atendente/gerente/KodeX** | quem conecta precisa de **login Meta com poder de administrador** da empresa e **aceita os termos** → tipicamente **gerente/dono**, **não atendente**; revisar `whatsappConnect` (hoje `FRONT_DESK`), manter `whatsappUnlink` só KodeX; atendente passa a **ver apenas status**; avisos "WhatsApp desconectado" (`Notifications.jsx:16`) mudam para "token expirado/pagamento pendente/qualidade baixa" | M | `src/permissions.js:24-26`; `tests/permissions-parity.test.js`; `tests/roles.test.js` |
| **Estados novos na UI/Inbox** | `payment_missing`, `limit_reached`, `template_pending`, `number_unregistered`, `quality_low`, "janela fechada — responder só com template" no campo de resposta do atendente | M | `src/Inbox.jsx:22`; `app.js:123` (envio manual: se fora da janela, **bloquear texto livre** e oferecer template) |
| **LGPD/documentos** | trocar "WhatsApp Web (integração não oficial)" por **Meta (API oficial)** na tabela de suboperadores (`05-… §6.1`), atualizar `00-…` §4.1, `07-…`; remover o item de cache de perfil (`lgpd.js:237`) | P | `docs/juridico-rascunho/05,07`; `server/lgpd.js:237` |
| **Testes** | (i) assinatura HMAC válida/inválida; (ii) **webhook duplicado** (mesmo `wamid`); (iii) **janela 24 h** (texto livre × template × bloqueio); (iv) **isolamento** (evento de `phone_number_id` A nunca grava em B); (v) cifra de credenciais; (vi) BSUID sem telefone; (vii) mídia expirada; (viii) status fora de ordem; (ix) lembrete/campanha sem template aprovado → **não envia**; (x) permissões do novo fluxo; manter os testes do **driver web** enquanto houver coexistência de drivers | G | `tests/*`; criar `tests/whatsapp-cloud.test.js` (nome sugerido) |

---

## 7. Fases sugeridas (esforço P/M/G; **sem estimativa de dias minha** — só prazos citados em fonte)

| Fase | Entrega | Esforço | Prazos citados em fonte / dependência |
|---|---|---|---|
| **0 — Decisão e confirmações** | respostas do dono (seção 11); escolher **Tech Provider direto × BSP**; pedir confirmação escrita à Meta/BSP sobre IA (3.4) | P | — |
| **1 — Conta Meta da KodeX** | verificação da empresa; app Meta com caso de uso WhatsApp; **App Review** (vídeos); Embedded Signup **v4** configurado; número/oficina **de teste** (sandbox válido 90 dias) | M | App Review **~24 h** [F16]; verificação: **não confirmado**; sandbox **90 dias** [F5] |
| **2 — Camada de canal + webhook** | interface de driver, driver `cloud-api` (envio texto, status, mídia), webhook assinado, roteamento por `phone_number_id`, credenciais cifradas, fila/retentativa | **G** | webhook: retry da Meta por **7 dias** [F11] |
| **3 — Janela de 24 h e templates** | `last_inbound_at`, catálogo de templates, conversão do tick/campanhas/avisos de fluxo, regras "sem template = não envia" | **G** | aprovação de template **até 24 h** [F3] |
| **4 — Onboarding por Embedded Signup** | telas, perfis, estados novos, desconexão/reconexão, pagamento pendente | M | limite **10 contas/7 dias** até BV+App Review+Access Verification (200) [F5] |
| **5 — Identidade e LGPD** | BSUID, ajustes de exportação/exclusão, documentos jurídicos | M | — |
| **6 — Testes e piloto** | suíte nova; piloto com **número novo** numa oficina interna; medir custos reais | M | limite inicial **250** (2.000 após verificação/uso) [F18] |
| **7 — Migração por oficina + descomissionar Chromium** | oficina a oficina; remover Chromium/`whatsapp-web.js` ao final | P–M | — |

---

## 8. Coexistência de canais (manter `whatsapp-web.js` enquanto valida a API oficial)

1. **Chave por oficina** `whatsapp_driver ∈ {web, cloud, off}` (hoje só existe o equivalente a `web`; `ENABLE_WHATSAPP` é global em `server/whatsapp.js:28`). **Só um driver ativo por oficina**; os demais ficam parados.
2. **Não dá para ter o mesmo número ativo nos dois:** registrar o número na Cloud API **o tira do WhatsApp** comum ("Registered numbers can still be used for calls and text, but cannot be used with WhatsApp"; número em uso no WhatsApp só registra se for **excluído**) [F9]. **Exceção:** número do **WhatsApp Business app** pode usar a **coexistência** (Business app ≥ 2.24.17; histórico dos **últimos 6 meses** sincronizável; **sem** grupos, listas de transmissão, mensagens temporárias, ligações etc.; **20 msgs/s**) [F10].
3. **Piloto com número novo** (chip/número da KodeX ou número de teste da Meta) numa oficina interna, **sem tocar** na produção.
4. **Rollback:** voltar ao driver `web` exige **o número estar no app de novo** — o procedimento de "desregistrar" um número da Cloud API e reutilizá-lo no app **não foi confirmado** nesta pesquisa → tratar a migração de cada oficina como **ida com plano de retorno validado antes** (`não confirmado`).
5. **Comunicar às oficinas:** janela de migração fora do horário de pico; cliente em conversa aberta perde a continuidade da sessão QR (sem impacto no histórico do MotoBot, que está no SQLite).
6. **Desligar o driver `web` por oficina** só depois de: mensagens de serviço, templates de lembrete e status de entrega validados em produção por um ciclo completo.

---

## 9. Riscos

| Risco | Impacto | Mitigação |
|---|---|---|
| **Custo por mensagem** surpreende a oficina | margem/churn | mostrar custo estimado; alerta de franquia (1.000 msgs/mês) e de saldo; BSP/cartão |
| **Falta de meio de pagamento** → Meta **para de entregar** serviço [F12] | Lara "muda" | estado `payment_missing` visível e notificação ao gerente |
| **Categorização de template** vira marketing | custo ~9× | redigir templates de utilidade objetivos (agendamento, pedido pronto); testar; revisar categoria |
| **Janela de 24 h fechada** → lembrete/aviso não sai | operação (conferência, hold, timeout) | catálogo de templates + regra "sem template = fila/aviso ao atendente" |
| **BSUID/sem telefone** | duplicidade/cliente perdido | coluna `wa_user_id`, testes |
| **Vazamento entre tenants** (webhook único) | LGPD/segurança | roteamento estrito, testes de isolamento, assinatura obrigatória |
| **Token/credenciais** | comprometimento de conta da oficina | cifra AES-GCM, rotação, nunca em log (`errors.js`) |
| **Qualidade/limite 250** | campanhas travadas | verificação da empresa da oficina; templates de qualidade alta |
| **Classificação como "AI Provider"** | bloqueio/cobrança extra | confirmação escrita Meta/BSP; escopo restrito da Lara |
| **Dependência da Meta** (preço trimestral, v. da API, Embedded Signup v4→v5) | manutenção contínua | acompanhar changelog; abstrair no driver |
| **Dados na Meta** (conteúdo trafega/armazena na Meta; mídia 30 dias) | LGPD | atualizar suboperadores/RIPD; `não confirmado` retenção de mensagens na Cloud API — ver https://developers.facebook.com/documentation/business-messaging/whatsapp/data-privacy-and-security |

---

## 10. Checklist

**Meta/negócio:** ☐ decidir Tech Provider × BSP × Solution Partner ☐ verificar empresa KodeX ☐ app Meta + App Review ☐ Embedded Signup v4 ☐ políticas lidas (Business Messaging Policy atualizada em 23/09/2026 [F8]) ☐ confirmação escrita sobre "AI Provider" ☐ modelo de cobrança da oficina (cartão Meta próprio) ☐ política de templates (nomes, idiomas, categorias).
**Por oficina:** ☐ login Meta de um administrador ☐ portfólio/ WhatsApp Account ☐ número **dedicado** (fora do app comum, ou Business app para coexistência) ☐ nome de exibição conforme diretrizes ☐ **cartão de pagamento** no Messaging account ☐ opt-in dos clientes (consentimento do `privacy.js`) ☐ templates aprovados (lembrete, pedido pronto, conferência, follow-up) ☐ verificação da empresa da oficina (limite 2.000).
**Código/infra:** ☐ domínio HTTPS público para webhook (hoje DuckDNS + Caddy em `Passo-a-passo-atualizar-VPS.txt`) ☐ segredo do app em variável de ambiente ☐ driver, webhook, janela/templates, BSUID, status, fila ☐ UI (Embedded Signup, estados) ☐ testes ☐ remover Chromium ☐ atualizar docs jurídicos (`00,05,07,08`).

---

## 11. Perguntas ao dono

1. A KodeX quer **ser Tech Provider** (oficina paga a Meta, KodeX só cobra o software) ou **faturar a Meta** (Solution Partner/BSP)?
2. Quantas oficinas ativas e **volume médio de conversas/mês** por oficina (para calcular o custo e a franquia de 1.000 msgs)?
3. Quem **paga o WhatsApp** hoje no preço do plano? Haverá **repasse** ou plano maior?
4. Os números das oficinas hoje estão no **WhatsApp comum** ou no **WhatsApp Business app**? Aceitam **número novo** ou **coexistência**?
5. O app **Business** nas oficinas é usado por pessoas no dia a dia (listas de transmissão, status, catálogo)? Isso é perdido/limitado em coexistência.
6. Quais mensagens **proativas** são essenciais (lembrete de agendamento, retorno de óleo, follow-up, avisos de conferência/hold/timeout, campanhas)? Quais podem ser **descontinuadas**?
7. As oficinas têm **CNPJ, site e política de privacidade** para a verificação/nome de exibição?
8. Quem na oficina será o **administrador Meta** que conecta o número (dono/gerente)? O atendente pode ficar sem acesso à conexão?
9. Aceita um **piloto com número novo** numa oficina interna antes de migrar clientes reais?
10. Qual o **domínio** definitivo para o webhook (o `duckdns` serve para produção)?
11. Posso pedir à Meta/BSP a **confirmação escrita** sobre a Lara não ser "AI Provider"?
12. Quando migrar a IA para outro provedor (`09-…`), a mudança de canal e de IA devem ser **separadas**?

---

## 12. O que NÃO foi possível confirmar (e onde confirmar)

| Item | Onde confirmar |
|---|---|
| **Prazo de verificação da empresa (Meta Business Verification)** | WhatsApp Manager / Central de Ajuda da Meta (páginas dinâmicas não carregaram); BSP |
| **Texto integral dos Termos do WhatsApp Business ("AI Providers")** | https://www.whatsapp.com/legal/business-solution-terms (não carregou) |
| **Categoria final** de cada template (utilidade × marketing) | guia de categorização de templates da Meta; submissão de teste |
| **Taxa de plataforma da Meta para Tech Provider** | Meta Partner Support |
| **Preços/mensalidades de Twilio, Zenvia, Gupshup, Infobip e Blip** | propostas comerciais |
| **Validade/renovação do token da oficina (business token)** | página de access tokens da Meta |
| **Retenção do conteúdo das mensagens na Cloud API** | https://developers.facebook.com/documentation/business-messaging/whatsapp/data-privacy-and-security |
| **Procedimento de rollback** (número sair da Cloud API e voltar ao app) | Meta/BSP |
| **Limites de vídeo** por tipo (tabela de mídia) | https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media |
| Se utilidade **dentro da janela** tem desconto/gratuidade para casos específicos além dos 2 casos listados | página de preços da Meta [F1] |

---

## FONTES (consultadas em 12–13/12/2026)

- **[F1]** Meta — Pricing on the WhatsApp Business Platform (atualizada 11/12/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
- **[F2]** Meta — Tabelas BRL (lista de preços e *volume tiers*; vigentes 01/10/2026; futuras 01/01/2027), links na seção "Rate cards" de [F1] e interativo em https://business.whatsapp.com/products/platform-pricing#rates
- **[F3]** Meta — Template fundamentals (atualizada 11/12/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview
- **[F4]** Meta — Solution Partners / Tech Providers (visão geral): https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/overview
- **[F5]** Meta — Embedded Signup (atualizada 11/12/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview
- **[F6]** Meta — Pricing policy for AI Providers (atualizada 15/10/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers
- **[F7]** Meta — Onboarding como Tech Provider (atualizada 05/08/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider
- **[F8]** WhatsApp Business Messaging Policy (atualizada 23/09/2026): https://business.whatsapp.com/policy
- **[F9]** Meta — Business phone numbers (atualizada 11/12/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers
- **[F10]** Meta — Onboard WhatsApp Business app users / coexistência (atualizada 07/12/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users
- **[F11]** Meta — Webhooks overview: https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview
- **[F12]** Meta — Upcoming pricing updates (serviço/utilidade cobrados desde 01/10/2026; pagamento; atualizada 28/09/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/non-template-messages
- **[F13]** 360dialog — preços: https://360dialog.com/pricing
- **[F14]** Blip — planos: https://www.blip.ai/precos/
- **[F15]** Meta — Become a Tech Provider (atualizada 20/08/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers
- **[F16]** Meta — App Review (≈ 24 h): https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review
- **[F17]** Meta — Display names (atualizada 16/06/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/display-names
- **[F18]** Meta — Messaging limits (atualizada 21/05/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits
- **[F19]** Meta — Graph API Webhooks (validação `X-Hub-Signature-256`): https://developers.facebook.com/docs/graph-api/webhooks/getting-started
- **[F20]** Meta — Throughput (atualizada 17/06/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput
- **[F21]** Meta — Media (atualizada 30/10/2026): https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media
- **[F22]** Anthropic — preços por MTok (versão .md): https://platform.claude.com/docs/en/about-claude/pricing
- Meta — Business Verification (geral, 2023): https://developers.facebook.com/docs/development/release/business-verification
- Código: `server/whatsapp.js`, `server/app.js`, `server/growth.js`, `server/service-flow.js`, `server/platform.js`, `server/db.js`, `server/botkeys.js`, `server/privacy.js`, `server/lgpd.js`, `src/settings.jsx`, `src/permissions.js`, `src/Notifications.jsx`, `Dockerfile`, `package.json`, `tests/whatsapp-consent.test.js`; docs `00-auditoria-lgpd.md`, `05-contrato-operador-dpa-modelo.md`, `09-provedor-ia-dpa-alternativas.md`.
