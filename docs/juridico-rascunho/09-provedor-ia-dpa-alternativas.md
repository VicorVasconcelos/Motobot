> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Não sou advogado; este documento é análise técnico-documental. Nada aqui foi aplicado no sistema (nenhuma alteração em `server/`, `src/` ou `tests/`). `[A DEFINIR]` = depende de decisão; `não confirmado` = não achei fonte oficial atual — o texto diz onde confirmar.

**DATA DA PESQUISA:** 12–13/12/2026 (consultas feitas em 13/12/2026). Preços e termos mudam; reconfirmar na data da contratação.
**Referências `[F#]`** apontam para a seção FONTES no fim, com a URL. Referências de código usam `arquivo:linha` do repositório `motobot-original`.

# Provedor de IA — DPA, retenção, proibição de treino e alternativas com custo

## 0. Decisão do dono e resumo

**Decisão do dono (registrada):** manter o provedor atual (Anthropic/Claude, uma chave de API por oficina, consumo cobrado do cliente) por enquanto; documentar DPA, retenção e proibição de treino; **só trocar** se o provedor atual não oferecer isso — e, nesse caso, com custo apresentado antes.

**Resultado em 6 linhas:**
1. **A Anthropic oferece, nos termos públicos, os três itens pedidos:** DPA formal incorporado aos Commercial Terms [F1][F5]; **proibição contratual de treinar modelos com o conteúdo da API** [F1][F2]; retenção padrão com exclusão automática (a Central de Privacidade diz 30 dias [F4]; ZDR — retenção zero — só por contrato com a Anthropic [F3]). Logo, **pela regra do dono, não há motivo para trocar**.
2. **Lacunas reais (não impedem manter, mas precisam de ação):** (a) **não há região Brasil** no API direto — o processamento é "global" ou "só EUA" (+10%) [F6]; (b) o DPA traz **SCCs da UE/Reino Unido/Suíça**, e o texto lido **não menciona LGPD nem as cláusulas-padrão da ANPD** (0 ocorrências) [F5][F26]; (c) **ZDR é por organização** e pedido ao comercial [F3] — com uma chave/organização por oficina, escala mal; (d) retenção padrão: **duas páginas da própria Anthropic divergem** (30 dias [F4] × "conteúdo não é retido por padrão" [F3]) — pedir confirmação por escrito.
3. **Ponto de contrato que o dono precisa checar já:** os Commercial Terms proíbem "revender os Services" sem aprovação (D.4(a)) [F1]. O modelo "chave por oficina + cobrar o consumo" é seguro se **a oficina é a titular da conta/chave e paga a Anthropic direto**; se a KodeX paga e repassa, **pode ser revenda** — perguntar à Anthropic/advogado (seção 4.3).
4. **Alternativas com custo (premissas na seção 3):** para ~1.000 conversas (10.000 respostas; 20 M tokens de entrada + 3 M de saída) o custo de IA vai de **≈ US$ 3,50 (Claude Haiku 5.5 / GPT-6 Luna)** a **≈ US$ 70 (Claude Sonnet 5.5 / GPT-6.2 Sol)** a **≈ US$ 140 (Claude Opus 5.5)**. Região Brasil com garantia **provável** só aparece em **Google Vertex AI (São Paulo, endpoint regional, +10%)** [F15][F9] — **a confirmar por modelo** [F16]; Claude no Bedrock em São Paulo existe, mas a tabela lista só endpoint **Global** para `sa-east-1` [F10].
5. **Gemini gratuito e NVIDIA (padrão do código, `server/db.js:12`) não servem para dados de clientes finais** sem contrato pago/licença: o nível gratuito do Gemini usa o conteúdo para melhorar produtos, com revisão humana [F23]; a API hospedada da NVIDIA é "para prototipação" e produção exige licença NVIDIA AI Enterprise (US$ 4.500/GPU/ano) [F25]; os Termos do API Trial da NVIDIA **não consegui ler** (PDF) — `não confirmado`.
6. **Recomendação:** manter Anthropic; fechar as 6 pendências da seção 4.2; ter **Vertex AI São Paulo** como plano B se alguma oficina exigir residência no Brasil; incluir as cláusulas da seção 5 no contrato e o texto da linha de suboperador (seção 5.2).

---

## 1. Que dados o MotoBot envia ao provedor (fatos do código)

Chamada principal: `ai.plan()` em `server/ai.js:95-108`; contexto montado por `customerContext()` em `server/assistant.js:52-64`; endpoint `https://api.anthropic.com/v1` (`server/ai.js:7`); `max_tokens:1400` (`server/ai.js:75`); a chave é **por oficina**, guardada cifrada (AES-256-GCM, `server/db.js:71-75`; `botkeys.js:80`).

| # | O que vai | Onde no código | Observação |
|---|---|---|---|
| 1 | **Até 16 mensagens recentes** da conversa (cliente e Lara), cada uma cortada em 2.200 caracteres; mais a mensagem atual | `server/ai.js:96-97` | texto livre: o cliente pode digitar qualquer dado pessoal (CPF, endereço, saúde, foto não — mídia não é enviada) |
| 2 | Instruções da Lara + "preferência de tom" da oficina | `server/ai.js:98` | dado da oficina |
| 3 | **Nome do cliente** e situação do cadastro | `assistant.js:55` | o **telefone do cliente NÃO** entra no contexto (confirmado também em `00-auditoria-lgpd.md` §3) |
| 4 | **Motos**: modelo, **placa**, ano, id | `assistant.js:55` | placa = dado que identifica o veículo/pessoa |
| 5 | **Agenda**: agendamentos (código, dia, hora, status, serviço), até 12 | `assistant.js:58` | |
| 6 | **Orçamentos** (descrição até 600 caracteres, valores, itens) e **ordens de serviço** (código, total, status, pago) | `assistant.js:59-60` | dado financeiro |
| 7 | Reservas de peças, histórico de **trocas de óleo** (data/próxima) | `assistant.js:54,61` | |
| 8 | **Memória aprovada** do cliente, conhecimento geral da oficina, "lições" | `assistant.js:62` (`memory.context`) | só existe com consentimento (`privacy.js`) |
| 9 | Fluxos em andamento (conferência, ETA, pendências de agendamento) | `assistant.js:63-72` | |
| 10 | Nome, endereço e telefone **da oficina**, horários, serviços e peças (com preço/estoque) | `assistant.js:54,56,57` | dado comercial |
| 11 | Em **retentativa** de JSON inválido: a resposta anterior da própria IA (até 1.500 caracteres) | `server/ai.js:105` | |
| 12 | **Pré-cadastro**: o texto cru do cliente (até 2.500 caracteres) para extrair nome/moto/placa | `server/ai.js:111-113` | |
| 13 | Sugestão de texto de campanha: o texto digitado pelo gerente | `server/app.js:85` | |
| 14 | Testes do painel mestre: **dados sintéticos** | `server/ai.js:109-110` | sem dado real |

**O que NÃO vai:** telefone do cliente, mídia (fotos/PDF/áudio), senhas. `[A CONFIRMAR]`: se alguma oficina digitar dado sensível na instrução de tom/conhecimento.

**Observação de risco do padrão do código:** `aiProvider:'nvidia'` é o padrão para oficinas novas (`server/db.js:12`) e o código aceita qualquer chave de Gemini (inclusive de camada gratuita) escolhida pela oficina (`server/ai.js:5-11`). Como a chave é da oficina, **nada impede hoje uma chave gratuita do Gemini ou do NVIDIA Trial** receber nomes/placas de clientes. Recomendação de backlog (não implementada): restringir provedores/chaves permitidos em produção ao(s) provedor(es) com DPA e sem treino.

---

## 2. Anthropic (API/Claude) — termos atuais

| Tema | O que as fontes dizem | Fonte |
|---|---|---|
| **Treino com dados da API** | "Anthropic may not train models on Customer Content from Services." Cliente mantém direitos sobre Inputs e é dono dos Outputs. A Central de Privacidade: **não** usa inputs/outputs de produtos comerciais (incl. API) para treino, salvo feedback explícito ou opt-in. A documentação: dados retidos "nunca são usados para treino sem sua permissão expressa". | [F1] §B; [F2]; [F3] |
| **DPA** | "Data submitted through the Services will be processed in accordance with the Anthropic Data Processing Addendum, which is **incorporated into these Terms by reference**." Commercial Terms com vigência **17/06/2025**; DPA com vigência **24/02/2025**. | [F1] §C; [F5] |
| **Papel (operador)** | DPA B.1: "Customer is the controller and Anthropic is Customer's processor"; Anthropic só trata para as finalidades do contrato e não combina dados com outros (B.3). | [F5] §B |
| **Retenção padrão** | Central de Privacidade: para usuários da API, **entradas e saídas são excluídas automaticamente do backend em até 30 dias**, exceto: recursos de retenção longa sob seu controle (ex.: Files API), acordo diferente (ex.: ZDR), necessidade de aplicar a Usage Policy, obrigação legal. Conteúdo sinalizado como violação: até **2 anos** (entradas/saídas) e **7 anos** (pontuações de classificação). Feedback: 5 anos. | [F4] |
| **Divergência a esclarecer** | A documentação da plataforma diz que o **conteúdo de conversa "não é retido por padrão"**, com exceção dos "Covered Models" (Claude Fable/Mythos 5.x), que exigem **30 dias** de retenção. As duas páginas são da Anthropic e **não coincidem** → **pedir confirmação por escrito** do que vale para o modelo usado pela MotoBot. Sonnet/Haiku/Opus não são "Covered Models" na lista atual. | [F3] ("Model-specific data retention requirements"); [F4] |
| **ZDR (retenção zero)** | "Legacy ZDR": a Anthropic não armazena prompts/respostas após devolver a resposta. **Como obter: pedir ao time comercial** (https://claude.com/contact-sales). **É habilitado por organização**; cada nova organização precisa ser habilitada separadamente pela conta. Recursos que armazenam (ex.: execução de código) ficam fora. Critérios de elegibilidade/valor mínimo: `não confirmado` → perguntar ao comercial. Há também "Enterprise Frontier Safeguards (EFS) ZDR", em **beta**. | [F3] |
| **Transferência internacional / SCCs** | DPA cláusula I incorpora **SCCs Módulos 2 e 3** (UE), com adendos **UK e Suíça**; Anthropic fornece informações para avaliação de impacto de transferência. **O texto do DPA não cita LGPD nem cláusulas-padrão da ANPD** (busca por "Brazil/LGPD/13.709": 0 resultados); "Applicable Data Protection Laws" é definição genérica ("todas as leis aplicáveis de privacidade"). Para o Brasil, a ANPD regulamentou a transferência internacional na **Resolução CD/ANPD nº 19/2024**, com **cláusulas-padrão contratuais** (Anexo II) e prazo de 12 meses para adequar contratos. → `não confirmado` se a Anthropic aceita as cláusulas-padrão da ANPD: **perguntar**. | [F5] §I; [F26] |
| **Local de processamento / regiões** | Padrão **"global"** (inferência em qualquer geografia). Opção **`inference_geo:"us"`** (somente EUA) nos modelos Claude 4.6+, com **preço 1,1×** em todas as categorias de token. **"Workspace geo"** (onde ficam dados em repouso): hoje **só "us"**. **Não há região Brasil nem UE** no API direto segundo a página lida. O código atual **não envia** `inference_geo` (`server/ai.js:73-79`). | [F6]; [F9] |
| **Suboperadores** | Autorização geral para os listados na Schedule 4 (lista pública em https://www.anthropic.com/subprocessors — **página dinâmica, não consegui ler a lista**: `não confirmado`, abrir no navegador); aviso prévio de novos; **15 dias** para objetar; contratos "substancialmente tão protetores"; Anthropic responde por eles. | [F5] §C |
| **Incidente** | Notifica o cliente por escrito "sem demora indevida e **em até 48 horas**" após tomar ciência. | [F5] §G.1 |
| **Exclusão ao fim do contrato** | Em até **30 dias** devolve cópia (se pedida) e **exclui** os dados (inclusive em suboperadores), salvo obrigação legal/litígio. | [F5] §H.1 |
| **Certificações** | **ISO 27001:2022, ISO/IEC 42001:2023, SOC 2 Tipo I e II**, configuração HIPAA-ready (BAA). Relatórios no Trust Portal (https://trust.anthropic.com — dinâmico). | [F7] |
| **Usage Policy (vigência 08/12/2026)** | Chatbots voltados ao consumidor **devem informar que o usuário fala com IA** no início de cada sessão ou na interface. Liga-se ao `08-aviso-ia-transparencia.md` (hoje a 1ª resposta diz "assistente virtual" sem dizer "IA": `server/bot.js:31` segundo aquele doc). | [F8] |
| **Revenda** | Commercial Terms D.4: o cliente não pode "**resell the Services** except as expressly approved by Anthropic". | [F1] §D.4 |
| **Brasil atendido** | Brasil consta na lista de países suportados. | [F28] |

**Veredito Anthropic (quatro critérios pedidos):** DPA formal **sim**; sem treino com dados da API **sim**; retenção configurável/zero **parcial** (30 dias padrão; ZDR por contrato, por organização); região/transferência **parcial** (sem região BR; SCCs de UE/UK/CH; ANPD `não confirmado`).

---

## 3. Comparativo de alternativas (com custo)

### 3.1 Premissas do custo (declaradas)

- **Por resposta:** ~**2.000 tokens de entrada** e ~**300 de saída**; **10 respostas por conversa** → por **1.000 conversas**: **20 M tokens de entrada + 3 M de saída**.
- Preço de **lista padrão** (sem cache, sem lote, sem desconto de volume). Cache de prompt e Batch podem reduzir (a própria Anthropic indica cache 0,1× na leitura [F9]; Gemini Batch −50% [F24]).
- Os tokens não são idênticos entre provedores (a Anthropic informa que os modelos 4.7+ geram **~30% mais tokens** para o mesmo texto [F9]); mantive 2.000/300 para todos por simplicidade. **No Gemini, "thinking" conta como saída** [F24] — pode elevar a saída.
- "Classe equivalente" é aproximação **por faixa de preço**, não garantia de qualidade; **qualquer troca exige rodar a suíte de testes e o `flowTest`/`operationalTest` do painel** (`server/ai.js:109-110`) — a Lara depende de JSON estrito e de seguir regras anti-alucinação.
- Câmbio: valores em **US$**; a conversão para R$ (taxa ilustrativa) e a soma com o custo da mensagem WhatsApp estão na seção 5 do `10-plano-migracao-whatsapp-oficial.md`.

### 3.2 Tabela comparativa

Legenda: ✅ sim · ⚠️ parcial/condicional · ❌ não · ❓ não confirmado.

| Provedor / modelo (classe) | US$ /M tokens entrada · saída | **US$ / 1.000 conversas** | DPA formal | Sem treino (API paga) | Retenção configurável / zero | Região / transferência | Fonte |
|---|---|---|---|---|---|---|---|
| **Anthropic direto** — Haiku 5.5 (econômico) | 0,10 · 0,50 | **3,50** | ✅ (incorporado) | ✅ | ⚠️ 30 d padrão; ZDR por contrato/organização | ⚠️ global ou só-EUA (+10%); sem BR; SCC UE | [F1][F3][F5][F6][F9] |
| Anthropic direto — **Sonnet 5.5** (intermediário) | 2 · 10 | **70** (77 se só-EUA) | idem | idem | idem | idem | idem |
| Anthropic direto — Opus 5.5 (topo) | 4 · 20 | **140** | idem | idem | idem | idem | idem |
| Anthropic — Haiku 4.5 / Sonnet 4.6 (gerações anteriores) | 1 · 5 / 3 · 15 | 35 / 105 | idem | idem | idem | idem | [F9] |
| **Claude no AWS Bedrock** | preço **não confirmado** na página AWS (tabela dinâmica); a Anthropic diz que Bedrock tem preço próprio e **endpoint regional = +10% sobre o global** | **não confirmado** (se igual à lista Anthropic: 3,50 / 70 / 140; **conferir**) | ⚠️ DPA é da **AWS** (não lido: `não confirmado`) | ✅ AWS: conteúdo "não é usado para melhorar os modelos base e não é compartilhado com provedores de modelo" | ⚠️ AWS rege a retenção; páginas lidas não detalham (`não confirmado`) | **`sa-east-1` (São Paulo) lista só endpoint "Global"** (sem "In-region only") → **sem garantia de processamento no Brasil** | [F10][F11][F12][F13] |
| **Claude no Google Vertex AI** (gerenciado pelo Google) | preço **não confirmado** (página Google sem a tabela legível); regional/multirregional **+10%** | **não confirmado** (se igual à lista: 3,50 / 70) | ✅ Google Cloud DPA (CDPA) | ✅ "Training restriction" | ✅ Sonnet/Haiku/Opus (sem CVP): **sem log de abuso de 30 dias e sem inscrição em ZDR** | ✅ **São Paulo (`southamerica-east1`) lista Claude Haiku 5.5 e Sonnet 5.5** em endpoint regional; **confirmar na tabela por modelo onde ocorre o "ML processing"** | [F14][F15][F16][F9] |
| **OpenAI API** — GPT-6 Luna (econômico) | 0,10 · 0,50 | **3,50** | ✅ (formulário DPA) | ✅ (desde 01/03/2023, salvo opt-in) | ⚠️ logs de abuso até 30 d; ZDR / "Modified Abuse Monitoring" por aprovação | ⚠️ residência: US, UE, AU, CA, JP, IN, SG, KR, UK, AE — **sem Brasil**; +10% | [F17][F18][F19][F20] |
| OpenAI — **GPT-6.2 Sol** (intermediário) / GPT-6.1 Terra | 2 · 10 / 1 · 5 | **70** / 35 | idem | idem | idem | idem | [F20] |
| **Azure OpenAI** (Foundry) | preço **não confirmado** (página Azure não lida) | **não confirmado** | ✅ (termos Microsoft) | ✅ "não usados para treinar" | ⚠️ monitoramento de abuso com armazenamento por geografia; modificável por aprovação | ⚠️ implantações Global/DataZone/Standard; **Brazil South existe como região Foundry** (tabela de treino); **disponibilidade dos modelos de chat no Brasil: `não confirmado`** | [F21][F22] |
| **Gemini API — nível GRATUITO** | 0 (modelos Flash/Lite) | 0 | ❌ | ❌ **conteúdo usado para melhorar produtos; revisores humanos podem ler**; "não envie dado pessoal" | ❌ | ❌ | [F23][F24] |
| **Gemini API — PAGO** — 3.5 Flash-Lite | 0,30 · 2,50 | **13,50** | ✅ (termos de operador do Google) | ✅ | ⚠️ Google registra prompts por tempo limitado (abuso); ZDR: contato comercial | ⚠️ pode armazenar/cachear **transitoriamente em qualquer país**; EEE/CH/UK exigem pago | [F23][F24] |
| Gemini API pago — 3.8 Flash | 0,75 · 3,75 (até 31/12/2026) → **1,50 · 7,50 (desde 01/01/2027)** | **26,25 → 52,50** | idem | idem | idem | idem | [F24] |
| Gemini API pago — 4 Hydrogen / 4 Neon | 1,50 · 7,50 / 3 · 15 | **52,50** / **105** | idem | idem | idem | idem | [F24] |
| **Gemini via Vertex AI** | preço de lista é do Vertex (`não confirmado`; Gemini API é referência) | ≈ mesma ordem | ✅ CDPA | ✅ | ✅ ZDR com ações específicas (sem log em BigQuery, sem grounding etc.) | ✅ endpoint regional **São Paulo** com modelos Gemini 4; **endpoint global não garante residência** | [F14][F15][F16] |
| **NVIDIA** (padrão no código) — API hospedada (build.nvidia.com) | **créditos de teste** para prototipar; sem preço por token publicado nas páginas lidas | n/a | ❓ | ❓ Termos do API Trial: **PDF não lido** | ❓ | ❓ | [F25] |
| NVIDIA — auto-hospedado (NIM, produção) | licença **US$ 4.500 por GPU/ano** ou **US$ 1 por GPU/hora** (nuvem), + infraestrutura de GPU | depende de volume | ⚠️ contrato NVIDIA AI Enterprise (`não confirmado`) | ⚠️ dados ficam na infraestrutura própria | ✅ controle total | ✅ se hospedado no Brasil | [F25] |

### 3.3 Leitura rápida

- **Custo de IA por conversa é baixo** nas faixas econômicas (US$ 0,0035/conversa com Haiku 5.5) e **moderado** na faixa intermediária (US$ 0,07/conversa com Sonnet 5.5). O custo relevante para a oficina será **o da mensagem WhatsApp oficial** (ver `10-…`, seção 5).
- **Conformidade "no papel" (DPA + sem treino + ZDR possível)** já existe na Anthropic direta, no Vertex (Claude/Gemini), na OpenAI e no Gemini pago. **Residência Brasil com garantia**: só Vertex São Paulo (a confirmar por modelo). Bedrock-SP: sem garantia (só "Global").
- **Trocar de provedor custa re-validação da Lara**, não só preço. Se o contrato exigir BR, o caminho de menor atrito para manter **Claude** é **Vertex AI São Paulo (Google gerenciado)** — mesma família de modelos, +10% de endpoint regional, mudança de autenticação/endpoint em `server/ai.js` (backlog; **não implementado**).

---

## 4. O que fazer agora (mantendo Anthropic)

### 4.1 Contratual/documental (sem código)
1. Registrar, para **cada oficina**, quem é o titular da conta Anthropic e que ela aceitou **Commercial Terms + DPA** (o DPA é incorporado por referência [F1]); guardar versão/data aceita.
2. Anexar ao contrato da oficina as **cláusulas da seção 5** e atualizar a tabela de suboperadores do `05-contrato-operador-dpa-modelo.md` §6.1.
3. Atualizar `01-politica-privacidade-kodex.md` §4 e `07-registro-operacoes-tratamento.md` trocando "um entre NVIDIA, Anthropic, Google Gemini, OpenAI" por **Anthropic** (se confirmado em produção) e marcando **transferência internacional** (EUA/global).

### 4.2 Perguntas à Anthropic (comercial/suporte) — 6 pendências
1. Confirmar **por escrito** a retenção padrão aplicável ao **modelo em uso** (divergência 30 dias × "não retido" [F3][F4]).
2. **ZDR**: elegibilidade, valor mínimo, prazo e se pode cobrir **várias organizações** (uma por oficina) ou se convém **uma organização da KodeX com workspaces por oficina** (decisão de arquitetura/negócio do dono).
3. A Anthropic aceita as **cláusulas-padrão contratuais da ANPD** (Res. CD/ANPD 19/2024) ou outro mecanismo do art. 33 da LGPD? [F26]
4. Lista atual de **suboperadores** e países (https://www.anthropic.com/subprocessors) e se há **região fora dos EUA** no roteiro.
5. Modelo "chave por oficina": é **permitido** a KodeX **configurar a chave** e **cobrar o consumo** (D.4 revenda)? [F1]
6. Prazo e canal de **aviso de incidente** (DPA: 48 h [F5]) e contato de segurança.

### 4.3 Modelo comercial "chave por oficina": dois cenários (a validar com advogado)
- **A — a oficina é titular da conta Anthropic** (cria a conta, aceita os termos, paga a Anthropic): a Anthropic é **operadora da oficina**; a KodeX configura a chave como operadora/sub-contratada da oficina. O dono "cobra o consumo" só se **não** houver repasse de revenda — ex.: cobrar **serviço de gestão** e não o token. Menor risco de D.4.
- **B — a KodeX é titular e repassa o custo à oficina**: a Anthropic é **suboperadora da KodeX**; há risco de **D.4 (revenda)** e a KodeX responde perante a oficina. Exige aprovação expressa da Anthropic ou contrato de revenda.
- Em ambos, `00-auditoria-lgpd.md` §3 já alerta que, se a KodeX **escolhe o provedor e os meios essenciais**, o enquadramento como "operadora pura" deve ser revisto.

### 4.4 Backlog técnico sugerido (NÃO feito)
- Lista permitida de provedores/chaves por oficina (bloquear NVIDIA Trial e Gemini gratuito para dados de clientes).
- Parametrizar `inference_geo` (opção "us") e endpoint regional (Vertex/Bedrock) em `server/ai.js`.
- Política de **minimização**: reduzir 16 mensagens/2.200 caracteres quando possível; avaliar mascarar placa/nome antes do envio (a Lara precisa do nome para saudar; avaliar impacto).
- Registrar no `audit` o provedor/modelo efetivamente usado por resposta (já há `engine` na mensagem).

---

## 5. Cláusulas para o contrato com as oficinas (rascunho)

> Texto-base em português para o advogado adaptar. `[A DEFINIR]` = decisão pendente.

### 5.1 Cláusulas

**Cláusula — Suboperador de inteligência artificial.** A Operadora (KodeX) poderá utilizar como suboperador, para a finalidade exclusiva de gerar as respostas da assistente virtual e extrair dados do pré-cadastro, o provedor de IA indicado no Anexo `[A DEFINIR — Anthropic PBC ou o provedor vigente]`, mediante contrato escrito que imponha obrigações de proteção de dados ao menos equivalentes às deste contrato, incluindo acordo de tratamento de dados (DPA). A Operadora responde perante a Controladora pelos atos do suboperador, na forma da lei `[A DEFINIR com advogado]`.

**Cláusula — Finalidade e instruções.** O provedor de IA tratará os dados exclusivamente para processar a solicitação e devolver a resposta, conforme instruções documentadas da Controladora. É vedada a utilização desses dados para outras finalidades do provedor ou da Operadora.

**Cláusula — Proibição de treinamento.** Os dados pessoais e o conteúdo das conversas **não poderão ser utilizados para treinar, ajustar ou melhorar modelos de IA** do provedor, da Operadora ou de terceiros. A Operadora utilizará apenas serviços/chaves em que o provedor se obriga contratualmente a não treinar com o conteúdo enviado por API, e **não utilizará níveis gratuitos ou de teste** que permitam uso do conteúdo para treino ou revisão humana `[A DEFINIR: verificação técnica periódica]`.

**Cláusula — Retenção.** O provedor deverá excluir as entradas e saídas em até `[A DEFINIR — hoje: 30 dias segundo a Central de Privacidade da Anthropic; ZDR sob contrato]`, ressalvadas as hipóteses legais e de prevenção a abusos. Se a Controladora exigir **retenção zero (ZDR)**, será `[A DEFINIR: prazo, custo e responsável pelo pedido]`. A Operadora não guarda cópia do conteúdo no provedor além do histórico do atendimento mantido no sistema, regido pela política de retenção do contrato.

**Cláusula — Transferência internacional.** O tratamento pelo provedor poderá ocorrer **fora do Brasil** (ex.: Estados Unidos ou processamento global). A Operadora adotará mecanismo previsto no art. 33 da LGPD e no Regulamento de Transferência Internacional da ANPD (Resolução CD/ANPD nº 19/2024), como **cláusulas-padrão contratuais** `[A DEFINIR — confirmar com o provedor]`, e informará a Controladora, mediante solicitação, as informações necessárias à avaliação do risco da transferência.

**Cláusula — Minimização e transparência.** A Operadora enviará ao provedor apenas os dados necessários ao atendimento (mensagens recentes, nome, moto/placa, agenda, orçamentos, memória aprovada). A Controladora é responsável por informar o cliente final que o atendimento é feito por **assistente virtual com IA** e por oferecer atendimento humano (ver `08-aviso-ia-transparencia.md`).

**Cláusula — Incidente.** A Operadora comunicará à Controladora, **em até `[A DEFINIR — sugestão: 24 horas]`** após tomar ciência, qualquer incidente de segurança que afete os dados, inclusive os notificados pelo provedor (cuja obrigação contratual com a Operadora é de notificar **em até 48 horas**), fornecendo as informações disponíveis para que a Controladora cumpra o art. 48 da LGPD — hoje, **3 dias úteis** para o controlador comunicar ANPD e titulares (Resolução CD/ANPD nº 15/2024) [F27]. Ver `06-plano-resposta-incidente.md`.

**Cláusula — Troca de suboperador.** Troca ou inclusão de provedor de IA: aviso prévio de `[A DEFINIR — ex.: 30 dias]`, com direito de objeção fundamentada e, persistindo o impasse, rescisão sem multa `[A DEFINIR]`. (Referência: o DPA da Anthropic dá 15 dias de objeção a novos suboperadores [F5].)

**Cláusula — Eliminação.** Ao término do contrato, a Operadora solicitará a exclusão dos dados no provedor e eliminará as chaves de API da oficina no prazo de `[A DEFINIR]`; o provedor exclui em até 30 dias após o término do contrato dele [F5].

**Cláusula — Chave de API e custos.** `[A DEFINIR conforme cenário A ou B da seção 4.3]`: titularidade da conta no provedor, responsabilidade pelo consumo e pela observância dos termos do provedor (inclusive a Usage Policy e a obrigação de informar que o usuário conversa com IA [F8]).

### 5.2 Linha para a tabela de suboperadores (`05-contrato-operador-dpa-modelo.md` §6.1)

Substituir a linha "`[A DEFINIR — provedor de IA: NVIDIA, Anthropic, Google Gemini ou OpenAI]`" por:

| Suboperador | Finalidade | Dados | País/transferência |
|---|---|---|---|
| **Anthropic PBC** (API Claude) `[confirmar razão social, endereço e CNPJ/ID fiscal no contrato vigente]` — acesso por chave de API `[da oficina | da KodeX — A DEFINIR]`; DPA e Commercial Terms da Anthropic | gerar as respostas da assistente virtual; extrair nome/moto/placa no pré-cadastro; sugerir texto de campanha | até 16 mensagens recentes do atendimento, nome do cliente, moto/placa/ano, agenda, orçamentos/ordens de serviço, memória aprovada e dados comerciais da oficina (**sem telefone do cliente, sem mídia**); **sem uso para treino**; retenção `[A DEFINIR — até 30 dias / ZDR]` | **Estados Unidos e/ou processamento global** (a Anthropic não oferece região Brasil na API direta); mecanismo de transferência: `[A DEFINIR — cláusulas-padrão ANPD/SCC, a confirmar com a Anthropic]` |

Se o dono optar por **Vertex AI São Paulo**: **Google Cloud** (Vertex AI/modelos Claude gerenciados pelo Google), Google Cloud DPA (CDPA), região `southamerica-east1` `[confirmar em qual local ocorre o processamento do modelo]`.

---

## 6. O que NÃO foi possível confirmar (e onde confirmar)

| Item | Onde confirmar |
|---|---|
| Lista atual de suboperadores da Anthropic | https://www.anthropic.com/subprocessors e https://trust.anthropic.com (páginas dinâmicas) |
| Retenção padrão efetiva da API (30 dias × "não retida") | Anthropic (suporte/comercial), por escrito; [F3] × [F4] |
| Elegibilidade/valor mínimo de ZDR; ZDR multi-organização | https://claude.com/contact-sales |
| Aceite de cláusulas-padrão da ANPD pela Anthropic | Anthropic (privacy@anthropic.com, citado na política de privacidade) |
| Preço de Claude no **Bedrock** e no **Vertex** (tabelas dinâmicas); preço Azure OpenAI | https://aws.amazon.com/bedrock/pricing/ · https://cloud.google.com/vertex-ai/generative-ai/pricing · página de preços do Azure OpenAI |
| DPA da AWS e retenção exata no Bedrock | termos de serviço da AWS / página "Data protection in Amazon Bedrock" (conteúdo dinâmico) |
| Local real do "ML processing" por modelo em São Paulo (Vertex) | https://cloud.google.com/vertex-ai/generative-ai/docs/learn/data-residency (tabela por modelo) |
| Disponibilidade de modelos de chat da OpenAI no Azure Brazil South | tabela de disponibilidade de modelos do Azure |
| Termos do **NVIDIA API Trial** (dados, logs, uso comercial) | PDF "NVIDIA API Trial Terms of Service" no catálogo de API da NVIDIA (não consegui ler o PDF) |
| Qual provedor/modelo a produção usa de fato (o repositório só mostra o padrão `nvidia`) | painel mestre / configuração por oficina (`00-auditoria-lgpd.md` §4, S1) |

---

## FONTES (consultadas em 12–13/12/2026)

- **[F1]** Anthropic — Commercial Terms of Service (vigência 17/06/2025): https://www.anthropic.com/legal/commercial-terms
- **[F2]** Anthropic Privacy Center — "Is my data used for model training?": https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training
- **[F3]** Claude Platform Docs — API and data retention (ZDR, Covered Models): https://platform.claude.com/docs/en/manage-claude/api-and-data-retention (versão .md: mesma URL + `.md`)
- **[F4]** Anthropic Privacy Center — "How long do you store my organization's data?": https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data
- **[F5]** Anthropic — Data Processing Addendum (vigência 24/02/2025): https://www.anthropic.com/legal/data-processing-addendum
- **[F6]** Claude Platform Docs — Data residency (`inference_geo`, workspace geo, preço 1,1×): https://platform.claude.com/docs/en/manage-claude/data-residency
- **[F7]** Anthropic Privacy Center — certificações (ISO 27001, ISO 42001, SOC 2): https://privacy.claude.com/en/articles/10015870-what-certifications-has-anthropic-obtained
- **[F8]** Anthropic — Usage Policy (vigência 08/12/2026): https://www.anthropic.com/legal/aup
- **[F9]** Claude Platform Docs — Pricing (versão .md; preços por MTok; tokenizer; endpoints regionais +10%): https://platform.claude.com/docs/en/about-claude/pricing
- **[F10]** Claude Platform Docs — Claude in Amazon Bedrock (regiões e tipos de endpoint): https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock
- **[F11]** AWS — Amazon Bedrock FAQs: https://aws.amazon.com/bedrock/faqs/
- **[F12]** AWS — Data protection in Amazon Bedrock: https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html
- **[F13]** AWS — Amazon Bedrock pricing: https://aws.amazon.com/bedrock/pricing/
- **[F14]** Google Cloud — Gemini platform e ZDR (data governance): https://cloud.google.com/vertex-ai/generative-ai/docs/data-governance
- **[F15]** Google Cloud — Locais/endpoints (São Paulo): https://cloud.google.com/vertex-ai/generative-ai/docs/learn/locations
- **[F16]** Google Cloud — Data residency (ML processing): https://cloud.google.com/vertex-ai/generative-ai/docs/learn/data-residency
- **[F17]** OpenAI — Enterprise privacy (DPA, não treina por padrão): https://openai.com/enterprise-privacy/
- **[F18]** OpenAI — Data controls (retenção de 30 dias para abuso, ZDR): https://developers.openai.com/api/docs/guides/your-data
- **[F19]** OpenAI — Data residency (regiões, +10%): https://developers.openai.com/api/docs/guides/data-residency
- **[F20]** OpenAI — Pricing (versão .md): https://developers.openai.com/api/docs/pricing
- **[F21]** Microsoft — Data, privacy and security (Azure OpenAI): https://learn.microsoft.com/en-us/legal/cognitive-services/openai/data-privacy
- **[F22]** Microsoft — Models sold directly by Azure (regiões): https://learn.microsoft.com/en-us/azure/ai-foundry/foundry-models/concepts/models-sold-directly-by-azure
- **[F23]** Google — Gemini API Additional Terms (gratuito × pago): https://ai.google.dev/gemini-api/terms
- **[F24]** Google — Gemini API pricing (versão `.md.txt`): https://ai.google.dev/gemini-api/docs/pricing
- **[F25]** NVIDIA — NIM FAQ (API Catalog para protótipo; licença AI Enterprise): https://docs.api.nvidia.com/nim/docs/faq
- **[F26]** ANPD — Transferência internacional de dados (Res. CD/ANPD nº 19/2024): https://www.gov.br/anpd/pt-br/assuntos/assuntos-internacionais/transferencia-internacional-de-dados
- **[F27]** ANPD — Comunicação de incidente de segurança (3 dias úteis, Res. CD/ANPD nº 15/2024): https://www.gov.br/anpd/pt-br/assuntos/incidente-de-seguranca
- **[F28]** Anthropic — Países suportados: https://www.anthropic.com/supported-countries
- Código/documentos internos: `server/ai.js`, `server/assistant.js`, `server/db.js`, `server/botkeys.js`, `docs/juridico-rascunho/00-auditoria-lgpd.md`, `05-contrato-operador-dpa-modelo.md`, `08-aviso-ia-transparencia.md`.
