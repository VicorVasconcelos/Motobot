> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Este documento é uma auditoria técnica de apoio, **não é parecer jurídico**. Nada aqui vai para produção nem para telas públicas. Campos `[A DEFINIR]` são decisões do dono do produto (e, quando indicado, do advogado).

# 00 — Auditoria LGPD do MotoBot (KodeX Software House)

- **Repositório analisado:** `motobot-original`, branch `melhorias-lara`, HEAD `2379c69` (somente leitura; nenhum arquivo de `server/`, `src/` ou `tests/` foi alterado).
- **Data da análise:** 12/12/2026. **Atualização de 13/12/2026:** decisões do dono incorporadas (seções 4.2, 5.1, 8.1, 9-A e 9-B); as seções 1 a 8 e 10 continuam descrevendo o repositório no **HEAD `2379c69` de 12/12/2026** (linha de base da auditoria) e **não** foram reescritas.
- **Marcadores:** dados que faltam aparecem como `[EM_MAIÚSCULAS]` (`[RAZAO_SOCIAL]`, `[CNPJ]`, `[CANAL_PRIVACIDADE]`, `[ENCARREGADO]`…) e estão listados em `11-pontos-de-preenchimento.md`; `[A DEFINIR]` continua significando decisão em aberto.
- **Método:** leitura do código (`server/*.js`, `src/*`, `Dockerfile`, `.env.example`, `package.json`), execução somente-leitura de `eslint` em `src/` e de um cálculo de contraste WCAG, e leitura dos dois guias operacionais que ficam fora do repositório, na pasta-mãe `Motobot/` (`Passo-a-passo-atualizar-VPS.txt` e `Comandos-administradores-VPS.txt`). Fatos vindos desses guias estão marcados **[doc externo]**: descrevem a produção, mas não estão no código.
- **Não foi feito:** nenhum acesso à VPS/produção, nenhuma leitura do `.env` real, nenhum teste com dados reais. O que depende de configuração de produção (qual provedor de IA, qual gateway de cobrança, rotação de logs, criptografia de disco, backup automático da VPS) aparece como **não verificado** ou **[A DEFINIR]**.
- **Convenção de evidência:** `arquivo:linha` relativo a `motobot-original/` (os de `server/` e `src/` são do repositório).

---

## 1. Resumo executivo

1. O MotoBot já tem **boas bases técnicas**: isolamento por empresa (um banco SQLite por oficina), senhas com scrypt, sessão em cookie `httpOnly` + `SameSite=strict`, chave de IA criptografada com AES-256-GCM, página de consentimento versionada para o cliente final, comandos de cliente (`VER MEMÓRIA`, `APAGAR MEMÓRIA`, `REVOGAR AUTORIZAÇÃO`), memória individual só depois de aprovação humana e **nenhum** analytics/embed/fonte externa nas telas.
2. O que **falta para vender com segurança jurídica** é principalmente documental e de ciclo de vida do dado: **não existe** política de privacidade publicada da KodeX, termos de uso do SaaS, aceite no `/cadastro`, DPA com a oficina, política de cookies, plano de incidente, nem qualquer rotina de **exclusão, anonimização, exportação do titular ou expurgo por prazo**. Conversas, mídias, clientes e trilha de auditoria ficam **para sempre**.
3. Há **três pontos de alto risco que não são só de papel**: (a) o canal WhatsApp usa `whatsapp-web.js`, um cliente **não oficial** — risco de banimento e de violação dos termos do WhatsApp (e, portanto, risco de continuidade do serviço vendido); (b) o texto de consentimento mostrado ao cliente final **contradiz** o comportamento do código em dois pontos (conhecimento geral é auto-aprovado; "provedor configurado pela oficina" quando é a KodeX quem configura); (c) dados do cliente final seguem para um **provedor de IA externo** (4 possíveis; o padrão do código é NVIDIA, e documentos do projeto indicam Anthropic na produção — **confirmar**) sem contrato/DPA nem registro de transferência internacional.
4. O acesso privilegiado da KodeX é amplo e **pouco rastreável**: o Painel mestre baixa o banco inteiro de qualquer oficina (isso é auditado), mas leituras de conversa/mídia/lista de clientes não são auditadas, a trilha não guarda IP, e os guias externos mostram acesso `root` por SSH e leitura direta do banco via `docker exec` (sem trilha na aplicação).
5. Papéis propostos (**a validar com advogado**): **oficina = controladora** dos dados dos clientes dela; **KodeX = operadora** nesse tratamento e **controladora** dos dados dos usuários/empresas cadastrados no SaaS. Isso exige um **contrato de operador** (modelo em `05-…`), identificação do controlador (o sistema **não tem** campo de CNPJ/razão social em lugar nenhum) e lista de suboperadores.
6. A tabela da seção 5 audita os 10 itens pedidos; a seção 8 lista o que precisa de **mecanismo técnico** (para o próximo agente implementar atrás de flag) e a seção 9 as **perguntas de decisão** com recomendação.

---

## 2. Mapa de dados (C1)

### 2.1 Quem são os titulares e que dados o sistema guarda

| Titular | Dados pessoais | Finalidade (o que o código mostra) | Evidência |
|---|---|---|---|
| **Quem se cadastra pelo `/cadastro` (dono/gerente da oficina)** | nome da pessoa, e-mail, senha (só o hash), nome da empresa (vira também o endereço `/w/<slug>`) | criar conta e oficina isolada com período de teste; e-mail de boas-vindas | `server/signup.js:8-14`, `server/platform.js:178-193`, `server/auth.js:60` |
| **Usuários do painel da oficina** (gerente, atendente, mecânico, estoque) | nome, e-mail, perfil, hash de senha (scrypt), sessões (hash do token, validade 7 dias), pedidos de redefinição (hash, 30 min), `active`, `created_at` | autenticação e controle de acesso; recuperação de senha | `server/db.js:27-29`, `server/auth.js:49,61,70`, `server/app.js:47-48` |
| **Equipe KodeX** (admins do Painel mestre e contas `admin` nas oficinas) | nome, e-mail, hash de senha, sessões do `/master` | operar a plataforma; suporte | `server/platform.js:74-79`, `server/auth.js:5-11` |
| **Empresas/oficinas** (dado de pessoa jurídica; pode identificar pessoa natural em MEI) | nome da empresa, slug, telefone e endereço comerciais, data de adesão, plano, mensalidade, status, fim do teste, cobranças (valor, vencimento, recebimento) | contratar, liberar acesso, cobrar | `server/platform.js:32-33,43,69-71`, `server/db.js:9-13` |
| **Cliente final da oficina** | nome (ou o próprio telefone até o pré-cadastro), **telefone/WhatsApp**, observações livres (`notes`), data de criação | atender, agendar, orçar, acompanhar serviço | `server/db.js:32`, `server/core.js:81,95` |
| **Moto do cliente** (dado pessoal quando ligado à pessoa) | modelo, **placa**, ano, observações | identificar o veículo no atendimento, agenda, orçamento, OS | `server/db.js:33`, `server/registration.js:8-13` |
| **Mensagens de WhatsApp** | texto (até 12.000 caracteres), direção, status, motor (engine), `external_id`, mídia | atendimento; histórico visível na Caixa de entrada | `server/db.js:46-48`, `server/whatsapp.js:66` |
| **Mídia enviada pelo cliente** (foto, vídeo MP4/WebM, PDF, áudio) | arquivo em disco (`DATA_DIR/.../media/`), nome, mime, tamanho, vínculo com cliente/conversa/orçamento | anexar ao pedido de orçamento/atendimento | `server/db.js:47`, `server/whatsapp.js:65`, `server/app.js:126` |
| **Agenda, orçamentos, OS, reservas, pagamentos registrados** | datas, serviço, descrição do problema, valores, forma de pagamento (pix/dinheiro/cartão/outro, só o rótulo), mecânico responsável, trocas de óleo (hodômetro) | operação da oficina | `server/db.js:37,41-43`, `server/growth.js:14` |
| **Consentimento do cliente (WhatsApp)** | status (`pending/accepted/declined/revoked`), `terms_version`, `offered_at`, `accepted_at`, token do link (hash + cifra) | condicionar o atendimento automatizado e a memória | `server/db.js:50`, `server/privacy.js:6-84` |
| **Pré-cadastro pela Lara** | nome, modelo, ano, placa (opcional) após `SIM` e `CONFIRMAR`; status `offered/declined/confirmed` + `confirmed_at` | facilitar agendamento | `server/registration.js:37-52,117-131`, `server/db.js:34` |
| **Memória/aprendizado da Lara** | fatos "estáveis e não sensíveis" do cliente (até 400 caracteres), sugestões gerais, "lições" revisadas, trechos redigidos de falhas | personalizar atendimento futuro **da mesma oficina** | `server/db.js:51-53,56`, `server/memory.js:47-75` |
| **Preferências de contato** | marketing sim/não, lembretes sim/não, `source` (`whatsapp`/`staff:<id>`), `updated_at` | enviar promoções só a quem aceitou | `server/growth.js:15,23-25`, `server/registration.js:88-95` |
| **Campanhas** | texto da campanha, destinatários (cliente, status, data de envio) | marketing por WhatsApp | `server/growth.js:16-17` |
| **Agenda Google (opcional)** | e-mail da conta Google, refresh token (cifrado), calendário; **no evento**: serviço, nome do cliente, moto, placa, status, observações, código | espelhar agenda | `server/gcal.js:56,117,183` |
| **Trilha de auditoria** | `actor` (id de usuário, `customer:<id>`, `system`), `action`, `entity`, data/hora — **sem IP, sem user-agent** | rastrear ações | `server/db.js:55,73` |

> **Dados sensíveis (LGPD art. 5º, II):** o sistema **não coleta** dado sensível de propósito; o `memory.js:5-14` bloqueia fatos com CPF, saúde, religião etc. Mas campos livres (`notes`, descrição do problema, mensagens, fotos/vídeos/áudios) **podem conter** dados sensíveis ou de terceiros por iniciativa do cliente; o bloqueio é por expressão regular e não cobre o histórico bruto.

### 2.2 Onde ficam os dados

| Local | O que tem | Criptografia em repouso | Evidência |
|---|---|---|---|
| **SQLite por oficina** — `DATA_DIR/tenants/<id>/motobot.sqlite` (a oficina "principal/legado" fica na raiz de `DATA_DIR`) | todos os dados da seção 2.1 relativos à oficina | **Não** (arquivo SQLite em claro). Só estes campos são cifrados com AES-256-GCM: chave de API de IA (`settings.aiKey`) e token do link de consentimento (`token_cipher`) | `server/platform.js:61`, `server/db.js:24,68-71`, `server/privacy.js:37` |
| **`master.key` e `setup.key` da oficina** | chave AES de 32 bytes e código de primeiro acesso | texto/bytes em claro, modo `0600`, **na mesma pasta dos dados e dos backups** | `server/db.js:19-23` |
| **Banco do Painel mestre** — `DATA_DIR/platform/motobot.sqlite` | usuários KodeX, empresas (`workshops`), cobranças, planos, bots e hashes de chaves de bot, conexões Google (refresh token **cifrado** com a chave do mestre) | idem: só tokens cifrados | `server/platform.js:31-33`, `server/botkeys.js:30-31`, `server/gcal.js:56,117` |
| **Sessão do WhatsApp** — `…/whatsapp/session-oficina` (perfil do Chromium via `LocalAuth`) | credenciais da conta WhatsApp da oficina (equivalem a acesso à conta) | **Não** | `server/whatsapp.js:29-30`, `server/db.js:18` |
| **Mídia** — `…/media/` | arquivos dos clientes | **Não** (modo `0600`) | `server/whatsapp.js:65` |
| **Backups** | (a) *download* manual do SQLite de uma oficina pelo Painel mestre (pasta temporária removida depois do envio); (b) **[doc externo]** cópia manual `cp -a /opt/motobot/data …-backup-<data>` antes de atualizar a VPS, mantida até alguém apagar | **Não**; a cópia (b) inclui `master.key` e a sessão do WhatsApp | `server/master-admin.js:140-150`; Passo-a-passo-atualizar-VPS.txt:64-69,173-178 [doc externo] |
| **Logs** | `console.error` do processo (Docker): mensagens de erro técnicas; o código evita texto do cliente e registra só ids (`[assistant_internal_error]`) | n/a; **rotação/retenção dos logs do Docker: não verificado** | `server/errors.js:7-16`, `server/platform.js:195` |
| **E-mails** | enviados por SMTP/API (boas-vindas e redefinição de senha); o sistema **não guarda** cópia | n/a | `server/mailer.js:28-55`, `server/platform.js:157-162` |
| **Cache de licença Pillar (opcional)** | token/licença em `pillar-cache-<id>.json`, só se existir `pillar-licenses.json` | n/a | `server/pillar.js:4-9` |
| **Navegador do usuário** | cookie de sessão + `localStorage` (tema, grupos do menu, notificações lidas) | n/a | ver item 3 |

### 2.3 Retenção hoje (existe expurgo?)

Busca feita em `server/` por `DELETE FROM`, `unlink`, `rmSync`, `purge`, `retention`, `expurg`, `anonim`, `/api/privacy`: **não há** nenhuma rotina de retenção para dados pessoais.

| Dado | Prazo hoje | Observação |
|---|---|---|
| Sessões do painel | expiram em 7 dias e são apagadas a cada ciclo | `server/app.js:133`, `server/platform.js:230`, `server/auth.js:61` |
| Pedidos de redefinição de senha | 30 min; apagados no próximo pedido/uso | `server/app.js:47-48` |
| Link de consentimento | 24 h (token); depois só o registro de status | `server/privacy.js:7` |
| Reservas de peça | expiram (status), **a linha não é apagada** | `server/app.js:133` |
| Memória individual | até o cliente pedir `APAGAR MEMÓRIA`/`REVOGAR AUTORIZAÇÃO` ou a equipe rejeitar/apagar | `server/memory.js:80-87`, `server/privacy.js:73-84` |
| **Clientes, motos, conversas, mensagens, mídia, agenda, orçamentos, OS, campanhas, auditoria, pré-cadastro, consentimento** | **indefinido (para sempre)**; **não há rota nem função que apague** cliente, mensagem, mídia ou conversa | grep acima; `server/app.js:95-97` só cria/edita cliente |
| Empresa cancelada/suspensa | acesso bloqueado, **dados permanecem integralmente** | `server/platform.js:54,230` |
| Cadastro aberto abandonado | empresa marcada `canceled` e cobrança aberta apagada; **o diretório do tenant permanece** | `server/platform.js:165-173` |
| Backups manuais da VPS | até alguém apagar manualmente **[doc externo]** | Passo-a-passo-atualizar-VPS.txt:173-178 |

### 2.4 Quem acessa

| Quem | Acessa o quê | Trilha |
|---|---|---|
| Gerente/atendente da oficina | clientes, conversas, mídia, agenda, orçamentos, OS; exporta JSON da empresa (gerente) | `audit` com id do usuário apenas em ações de escrita/exportação; **leitura de conversa/mídia não é auditada** (`server/app.js:120,126`) |
| Mecânico/estoque | subconjunto por perfil | `server/app.js:27` |
| **Equipe KodeX no Painel mestre** | usuários da oficina (criar/desativar/trocar senha), memória e revisões da Lara (inclui trechos redigidos de conversa), configuração, **backup completo do SQLite da oficina**, trilha de auditoria (últimas 100 linhas), bots/chaves de IA, Google, cobranças | gravado nas **duas** trilhas (oficina + mestre) em `record()` — para ações; **leituras** de memória/auditoria **não** são gravadas (`server/master-admin.js:48,130-136,192-195`) |
| **Administradores com acesso à VPS** | tudo (SSH `root`; leitura direta do banco via `docker exec`) | **sem trilha na aplicação** **[doc externo]** (Comandos-administradores-VPS.txt:4,18) |
| Provedor de IA, WhatsApp/Meta, Google, e-mail | ver seção 4 | contratos externos |

Contas `KODEX_ADMIN_EMAILS` na produção são **endereços Gmail** **[doc externo]** (Passo-a-passo-atualizar-VPS.txt:81, não reproduzidos aqui): contas de e-mail pessoais/compartilhadas como identidade de administrador — ver risco R6.

### 2.5 Criptografia e segurança (o que existe)

- **Em trânsito:** HTTPS é exigido em produção pelo servidor (`PUBLIC_URL` precisa ser `https`; sem isso o processo não sobe) — `server/auth.js:14-21`; o HTTPS em si é feito por um contêiner **Caddy** na VPS **[doc externo]** (Passo-a-passo-atualizar-VPS.txt:109); `helmet` aplica HSTS (padrão) e CSP restritiva — `server/security-headers.js:4-21`. Chamadas a provedores usam HTTPS (`server/ai.js:5-10`, `server/gcal.js:5-9`); o Pillar e a cobrança exigem HTTPS (`server/pillar.js:4`, `server/billing.js:21`).
- **Senhas:** scrypt com sal de 16 bytes (`server/auth.js:49-50`); mínimo de 12 caracteres (`server/signup.js:12`).
- **Sessão:** token aleatório de 32 bytes, **guardado só o SHA-256** (`server/auth.js:57,61`); cookie `httpOnly`, `SameSite=strict`, `Secure` quando `PUBLIC_URL` é https (em produção sempre) — `server/auth.js:70`.
- **Chaves e tokens cifrados:** `aiKey`, `token_cipher` (consentimento), refresh token do Google — AES-256-GCM com `master.key` (`server/db.js:68-71`, `server/gcal.js:117`). Chaves de bot guardam só o hash (`server/botkeys.js:31`).
- **Proteções de aplicação:** rate limit em login/cadastro/consentimento/IA, checagem de origem (`Sec-Fetch-Site`/`Origin`), honeypot no cadastro, limites de corpo, CSP (`server/auth.js:33-41`, `server/platform.js:152-154`, `server/app.js:29-34`).
- **Pontos fracos:** banco, mídia e sessão do WhatsApp **em claro**; `master.key` ao lado dos dados e dos backups; o Chromium do WhatsApp roda com `--no-sandbox` (`server/whatsapp.js:30`); logs do Docker sem política conhecida.

### 2.6 Papéis e o que o contrato com a oficina precisa conter

**Papéis propostos (a validar com advogado):**

| Tratamento | Controlador | Operador |
|---|---|---|
| Dados dos clientes finais e das motos, conversas, memória, campanhas, agenda **de cada oficina** | a **oficina** (decide finalidade e quem pode atender) | **KodeX** (hospeda, processa conforme instruções) |
| Dados de usuários e empresas cadastrados no SaaS (conta, cobrança, suporte, segurança da plataforma, telemetria agregada) | **KodeX** | — |
| Treino/aperfeiçoamento da Lara com conhecimento geral desidentificado, dentro da mesma oficina | oficina (a KodeX só provê a ferramenta) — **ponto a esclarecer** se algum dado sai da oficina; pelo código **não sai** (`server/memory.js:68-75`, `server/db.js:53`) | KodeX |

> Atenção: a KodeX **configura o provedor e a chave de IA** de cada oficina (`src/settings.jsx:32`, `src/MasterCompany.jsx:321`) e opera os backups. Se a KodeX escolher meios essenciais do tratamento (qual IA, onde hospedar, quais suboperadores), um advogado deve avaliar se o enquadramento de "operadora pura" se mantém; vale tratar isso expressamente no contrato.

**O que o contrato com a oficina (DPA, modelo em `05-…`) precisa conter:** objeto, duração, natureza e finalidade; categorias de dados e titulares; **instruções documentadas** do controlador (e dever da KodeX de não tratar para fins próprios); confidencialidade da equipe; **medidas de segurança** descritas (usar a seção 2.5, sem prometer o que não existe); **lista de suboperadores** com aviso de mudança e direito de objeção (tabela da seção 4); **transferência internacional** e mecanismo [A DEFINIR com advogado]; **assistência** ao controlador em direitos do titular, RIPD e incidente; **comunicação de incidente** (prazo contratual interno [A DEFINIR]); **auditoria/informações** que a KodeX fornece; **devolução e exclusão** dos dados ao fim (formato, prazo [A DEFINIR], backups); responsabilidades de cada parte (a oficina responde pelo **aviso e pela base legal** perante o cliente final, e por não cadastrar dado excessivo); e o **uso de WhatsApp não oficial** (ver seção 4, S2).

---

## 3. Mapa dos fluxos de dado (resumo)

```
Cliente final ──WhatsApp──▶ Meta/WhatsApp ──(whatsapp-web.js/Chromium na VPS)──▶ MotoBot (SQLite da oficina)
                                                        │
                      ┌─────────────────────────────────┼──────────────────────────────┐
                      ▼                                 ▼                              ▼
          Provedor de IA (HTTPS)             Google Calendar (opcional)      Painel da oficina / Painel mestre KodeX
   (últimas 16 msgs + contexto da oficina)   (serviço, cliente, moto, placa)    (backup/export, aprendizado, usuários)
```

Contexto enviado à IA em cada resposta (`server/ai.js:95-98`, `server/assistant.js:52-64`): até 16 mensagens recentes (cada uma cortada em 2.200 caracteres), nome do cliente, motos (modelo, placa, ano), agendamentos, orçamentos (descrição, valores), OS, reservas, memória individual **aprovada**, conhecimento geral da oficina, nome/endereço/telefone da **oficina**. O **telefone do cliente não** entra no contexto. No pré-cadastro, o texto cru do cliente também vai à IA para extrair nome/moto/placa (`server/ai.js:111-113`). A mensagem de "sugestão de campanha" envia o texto digitado pelo gerente (`server/app.js:85`).

## 4. Suboperadores e terceiros reais (a partir do código e dos guias)

Legenda: **[código]** = comprovado no repositório; **[doc externo]** = guias da pasta-mãe; **não encontrado no código** = busca feita e sem resultado.

| # | Fornecedor | Para quê | Dado que recebe | Evidência | País / transferência internacional |
|---|---|---|---|---|---|
| S1 | **Provedor de IA** — o código aceita 4: **NVIDIA** (padrão), **Anthropic**, **Google Gemini**, **OpenAI** | gerar a resposta da Lara; extrair nome/moto/placa no pré-cadastro; sugerir texto de campanha; testes do painel mestre (dados sintéticos) | contexto da seção 3 (mensagens recentes, nome, moto/placa, agenda, orçamentos, memória aprovada, dados comerciais da oficina) | **[código]** `server/ai.js:5-11,43,95-98,111-113`; `server/botkeys.js:7`; `server/db.js:11` (`aiProvider:'nvidia'`). **Qual está em uso na produção: não verificável pelo código** — o prompt de correção do projeto (`prompt-correcao-claude-sonnet-5.5-v2-…md:20`) descreve a produção em 09/12/2026 com "provedor Anthropic"; **[A CONFIRMAR]** | O código só mostra o endpoint (`api.anthropic.com`, `integrate.api.nvidia.com`, `generativelanguage.googleapis.com`, `api.openai.com`). **Local de processamento/retenção: não consta no código** — tratar como **provável transferência internacional**; verificar contrato/termos do provedor escolhido (retenção, uso para treino, opt-out) **[A DEFINIR]** |
| S2 | **WhatsApp / Meta**, via **`whatsapp-web.js` 1.34.7 (cliente NÃO oficial)** + Chromium na VPS | receber e enviar todas as mensagens, mídia, QR code, sessão da conta | telefone, nome de exibição, texto, mídia, metadados | **[código]** `package.json` (dependência), `server/whatsapp.js:29-30,36`, `Dockerfile:20-24` | Meta/WhatsApp; transferência inerente ao serviço do WhatsApp. **Risco contratual/banimento: ver 4.1** |
| S3 | **Google (Calendar + OAuth)** — opcional, por oficina | espelhar agenda no Google Calendar da oficina | e-mail da conta; por evento: serviço, **nome do cliente**, moto, **placa**, status, observações, código | **[código]** `server/gcal.js:5-10,117,183`; escopos `calendar.events`, `calendar.calendarlist.readonly` | Google LLC; transferência internacional provável **[confirmar]**; a conta Google é da oficina — definir no DPA quem contrata o quê |
| S4 | **HostGator** (VPS) | hospedar aplicação, bancos, mídia, sessão do WhatsApp, backups | **todos** os dados | **[doc externo]** Passo-a-passo-atualizar-VPS.txt:29 (painel da HostGator), :9 (VPS). **Não consta no código/`Dockerfile`** | **Local do datacenter: [A CONFIRMAR]** (não consta nos guias) |
| S5 | **DuckDNS** | nome DNS `kodex-motobot.duckdns.org` (domínio da produção) | consultas DNS/IP do servidor; **o conteúdo das requisições não passa pelo DuckDNS** (só resolve o nome) | **[doc externo]** Passo-a-passo-atualizar-VPS.txt:8,79 | **[A CONFIRMAR]**; serviço gratuito sem contrato — ponto de dependência/marca (ver pergunta Q13) |
| S6 | **Caddy** (contêiner `motobot-https`) | termina HTTPS na VPS | tráfego (em claro dentro da VPS) | **[doc externo]** Passo-a-passo-atualizar-VPS.txt:109. Autoridade certificadora e logs do Caddy: **não verificado** | — |
| S7 | **E-mail (SMTP)** — provedor definido por variável de ambiente | e-mail de boas-vindas e redefinição de senha | e-mail e nome do destinatário, link de redefinição | **[código]** `server/mailer.js:28-55`, `.env.example:35-43`. **Qual provedor: não está no código.** **[doc externo]** Passo-a-passo-atualizar-VPS.txt:90 mostra `smtp.gmail.com` (Gmail da KodeX com senha de app) | Google; **[confirmar]**. Remetente é uma conta Gmail comum, não um serviço transacional |
| S8 | **Gateway de cobrança** | gerar link de cobrança das mensalidades | nome da empresa, descrição, valor, vencimento (sem dados de cliente final) | **[código]** `server/billing.js:1-4,14-16,22`: provedor **por variável de ambiente**, padrão `manual`; **nenhum gateway nomeado no código**. Se há um configurado na produção: **[A DEFINIR]** | **não encontrado no código** |
| S9 | **Pillar (central de licenças)** — opcional | validar licença e receber contadores agregados | token da unidade, vendas, atendimentos e nº de mensagens (agregados); "nenhuma mensagem ou contato é transferido" | **[código]** `server/pillar.js:1-2,8`, `server/platform.js:230`. Só ativa se existir `pillar-licenses.json`; **não aparece nos guias da produção** | **[A CONFIRMAR]** se está em uso |
| S10 | Analytics, pixels, CDN, fontes, iframes, chat, mapas, vídeos | — | — | **não encontrado no código**: `index.html`, `src/`, `signup.js`, `presentation.js`, `privacy.js` não carregam recurso de terceiros; fontes são **autohospedadas** (`@fontsource-variable`, arquivos `woff2` em `dist/assets`); CSP `default-src 'self'`/`'none'` (`server/security-headers.js:4-14`, `server/signup.js:36`) | — |
| — | Links de saída (não são embeds) | `wa.me` (botão "Chamar no WhatsApp") e Instagram da KodeX | só ao clicar | `server/presentation.js:24`, `server/contact.js:9-10`, `server/signup.js:61` | Meta |
| — | GitHub (repositório) | código-fonte | **não** deve conter dados pessoais | **[doc externo]** Passo-a-passo-atualizar-VPS.txt:7; `.gitignore:3-5,20-26` exclui `.env`, `*.sqlite`, `data/`, `data-local/` | — |

### 4.1 WhatsApp via `whatsapp-web.js` — risco contratual e de banimento

- **Fato (código):** o canal é feito por `whatsapp-web.js`, que automatiza o **WhatsApp Web** num Chromium na VPS (`server/whatsapp.js:29-37`). **Não** usa a **WhatsApp Business Platform / Cloud API** oficial da Meta. Em `Dockerfile:20` o canal vem ligado por padrão (`ENABLE_WHATSAPP=true`).
- **Fato (documentação da própria biblioteca, `node_modules/whatsapp-web.js/README.md:126`):** o projeto "não é afiliado nem autorizado pelo WhatsApp", "não há garantia de que você não será bloqueado" e "o WhatsApp **não permite bots ou clientes não oficiais** na plataforma".
- **Riscos para o negócio e para o contrato:**
  1. **Banimento/bloqueio do número da oficina** — o cliente perde o canal principal de atendimento; sem aviso e sem recurso.
  2. **Violação dos termos de serviço do WhatsApp/Meta** (uso automatizado e em massa por cliente não oficial; campanhas promocionais pelo mesmo canal agravam). O advogado deve avaliar o texto vigente dos termos e a **exposição contratual da KodeX** frente à oficina (promessa de serviço vs. canal sujeito a bloqueio).
  3. **Dependência de engenharia reversa**: qualquer mudança do WhatsApp Web pode derrubar o serviço.
  4. **Privacidade:** a sessão do WhatsApp (credenciais da conta) fica em disco, em claro, na VPS (`…/whatsapp/session-oficina`).
- **Implicação para os documentos:** o contrato/termos **não podem** prometer disponibilidade/continuidade do canal WhatsApp nem descrevê-lo como "integração oficial"; precisam de cláusula expressa de risco, aviso ao cliente e plano B (migração para API oficial) **[A DEFINIR]**.
- **Decisão do dono (13/12/2026):** o canal **segue no curto prazo** com `whatsapp-web.js`, com o **risco explícito no contrato** (cláusula nova em `03-termos-de-uso-saas.md` §8 e `05-contrato-operador-dpa-modelo.md` §8: banimento/instabilidade, sem garantia de disponibilidade, responsabilidade, plano de migração). O plano de migração para a API oficial está em `10-plano-migracao-whatsapp-oficial.md` (separado; **nada implementado**). **Alerta de coexistência/número (doc. 10, seções 0 e 8):** um número já usado no WhatsApp comum só é registrado na API oficial se for **excluído** do app; a "coexistência" vale para número do **WhatsApp Business app**, com limitações (20 msgs/s, sem listas de transmissão etc.); o piloto deve usar **número novo**; o procedimento de voltar ao app depois de registrar o número **não foi confirmado** — a migração de cada oficina precisa de plano de retorno validado.

### 4.2 Atualização de 13/12/2026 — provedor de IA (S1)

- **Decisão do dono:** manter o provedor atual — o dono informa **Anthropic/Claude** na produção (**não verificável pelo código**; confirmar no Painel mestre). Documentar DPA, retenção e proibição de treino (`09-provedor-ia-dpa-alternativas.md`): DPA incorporado aos Commercial Terms; sem treino com dados da API; retenção padrão com exclusão automática (30 dias segundo uma página da Anthropic; outra diverge — **confirmar por escrito**); retenção zero (ZDR) só por contrato e por organização. Se o provedor atual não oferecer, o dono quer alternativas **com custo antes de trocar** (o `09-…` já traz o comparativo; pela regra do dono, **não há motivo para trocar**).
- **ALERTA 1 — padrão do código:** o provedor padrão para empresas novas é **NVIDIA** (`aiProvider:'nvidia'`, `server/db.js:13` — a auditoria citou `:11`, o `09-…` `:12`; a linha mudou entre versões — e `server/botkeys.js:41` também cai em `'nvidia'`), e a chave é **por oficina**: nada impede uma chave **gratuita do Gemini** (o nível gratuito usa o conteúdo para melhorar produtos, com revisão humana possível) ou o **API Trial da NVIDIA** (prototipação; termos não lidos) de receber nomes, placas, conversas de clientes. Isso contradiria a cláusula de "sem treino". **Pergunta ao dono (aberta, N1):** trocar o padrão do código e restringir os provedores permitidos (backlog do `09-…`, 4.4)?
- **ALERTA 2 — revenda:** os Commercial Terms da Anthropic proíbem "revender os Services" sem aprovação (cl. D.4). O modelo "chave por oficina + KodeX repassa/cobra o consumo" é seguro se a **oficina for titular da conta e pagar a Anthropic diretamente** (cenário A); se a **KodeX** for titular e repassar (cenário B), pode haver revenda. **Recomendação:** cenário A, ou **autorização por escrito** da Anthropic. Decisão do dono: aberta (N2).
- **Transferência internacional (pendência jurídica a validar):** a Anthropic processa nos EUA e/ou globalmente (sem região Brasil na API direta); o DPA tem cláusulas-padrão da UE/UK/Suíça e o texto lido **não cita LGPD nem as cláusulas-padrão da ANPD** (Res. CD/ANPD nº 19/2024). O advogado define o mecanismo do art. 33 da LGPD.

---

## 5. Tabela item a item (C2) — os 10 itens

Legenda — **Status:** existe / falta / parcial. **Risco:** alto/médio/baixo. **Esforço:** P (pequeno) · M (médio) · G (grande).

| # | Item | Status | Evidência principal | Risco | Esforço | Recomendação |
|---|---|---|---|---|---|---|
| 1 | Política de privacidade (KodeX + modelo para a oficina) e termo de consentimento do WhatsApp | **Parcial** | Só o termo do WhatsApp existe (`server/privacy.js:6,95-112`); sem política da KodeX; sem modelo para a oficina; sem encarregado/canal; texto com divergências (ver 6.1) | **Alto** | M | Publicar política da KodeX (`01-…`) e entregar modelo à oficina (`02-…`); corrigir divergências do termo; incluir controlador, base legal, retenção, direitos, transferência |
| 2 | Termos de uso do SaaS | **Falta** | `/cadastro` não tem termos nem checkbox (`server/signup.js:54-60`); teste padrão de 7 dias (`server/plans.js:80`) vs. "2 meses" da proposta; cobrança manual (`server/billing.js:14`) | **Alto** | M (texto) + P (aceite) | Redigir termos (`03-…`) cobrindo teste, cobrança, cancelamento, reembolso, suspensão, saída; registrar aceite versionado |
| 3 | Política e aviso de cookies | **Parcial** (técnica enxuta; **sem** política/aviso) | cookie de sessão `httpOnly`/`SameSite=strict`/`Secure` em prod. (`server/auth.js:70`); `localStorage` (`src/theme.js:2`, `src/AppShell.jsx:15`, `src/Notifications.jsx:20`); sem `sessionStorage`; sem terceiros | **Baixo** | P | Publicar política (`04-…`); aviso/banner provavelmente dispensável só com armazenamento estritamente necessário/preferência — **advogado confirma** |
| 4 | Consentimento nos formulários | **Parcial** | `/cadastro` sem aceite; consentimento do WhatsApp guarda versão+data mas **não** o texto, canal ou IP (`server/db.js:50`); pré-cadastro e marketing sem versão/texto (`server/registration.js:125`, `server/growth.js:15`); cadastro manual no painel sem registro (`server/app.js:95-96`); cliente criado **antes** do aceite (`server/whatsapp.js:46`) | **Alto** | M | Registro de consentimento versionado e imutável (texto/hash, versão, canal, data/hora); aceite no `/cadastro`; não criar cliente antes do aceite |
| 5 | Direitos do titular (exportar/excluir cliente final e empresa, com trilha) | **Parcial → quase ausente** | Existe: `VER/APAGAR MEMÓRIA`, `REVOGAR AUTORIZAÇÃO` (`server/bot.js:225-227`), exportação JSON da empresa (`server/app.js:127`), backup SQLite pelo mestre (`server/master-admin.js:140-150`). **Falta:** exportar dados de **um** titular; excluir/anonimizar cliente, mensagens, mídia; excluir/exportar tenant; registro de solicitações; rota `/api/privacy` **não existe** | **Alto** | G | Implementar o conjunto M3–M6 da seção 8 |
| 6 | Transparência da IA | **Parcial (razoável)** | "Sou a Lara, assistente virtual da equipe" (`server/bot.js:31`); "atendimento automatizado" (`server/whatsapp.js:60`); "IA" só na página do termo (`server/privacy.js:98,108`); humano por `ATENDENTE`/`8` (`server/bot.js:235`); `/apresentacao` diz "com a Lara" sem dizer que é IA (`server/presentation.js:24`); nada instrui o modelo a se declarar IA se perguntado (`assistant.js`: sem ocorrência) | **Médio** | P | Texto `08-…` na primeira mensagem, no termo e na apresentação; instrução ao modelo |
| 7 | Retenção e backup | **Falta** (retenção) / **Parcial** (backup) | Sem expurgo (seção 2.3); backup do tenant só pelo mestre e manual (`server/master-admin.js:140-150`); cópias manuais da VPS sem prazo [doc externo]; trilha sem IP e sem leitura; **sem plano de incidente** | **Alto** | M–G | Rotina de retenção configurável; política de backup (prazo, criptografia, acesso); trilha de acesso; plano `06-…` |
| 8 | Página `/apresentacao` | **Existe; parcial** | Gerada só de dados da oficina e serviços (`server/presentation.js:1-29`); **sem** depoimentos/avaliações; **sem** CNPJ/razão social (não existem no sistema); logo só da KodeX; sem imagem gerada por IA no código; sem link de privacidade; promete "lembrete" que depende de `automations` (padrão `false`) (`server/db.js:13`) | **Baixo–médio** | P | Ver 6.8: identificar controlador, link da política, ajustar promessas, `noindex` opcional |
| 9 | Acessibilidade | **Parcial** | `eslint-plugin-jsx-a11y` rebaixado a **aviso** (`eslint.config.js:7-18`); 38 avisos a11y hoje; sem teste automatizado de acessibilidade; contraste de texto OK nas telas públicas; bordas de campo abaixo de 3:1 em `/cadastro` | **Médio** | M | Ver 6.9 (lista); transformar regras críticas em erro; adicionar teste |
| 10 | Analytics e embeds de terceiros | **Não encontrado (bom)** | Nenhum script/fonte/iframe externo (seção 4, S10); CSP bloqueia externos | **Baixo** | P | Declarar na política de cookies/privacidade; manter CSP |

### 5.1 Status atual dos 10 itens (atualização de 13/12/2026)

A tabela acima registra a **linha de base de 12/12/2026**. Estado em 13/12/2026, segundo o dono e o código (flag `LGPD_TOOLS` **desligada** até o dono mandar ligar — `server/lgpd.js:54`, `.env.example`):

| # | Item | Status atual | Observação |
|---|---|---|---|
| 1 | Política de privacidade e termo do WhatsApp | **Rascunhos 01 e 02 revisados** (marcadores `[RAZAO_SOCIAL]`, `[CNPJ]`, `[CANAL_PRIVACIDADE]`, `[ENCARREGADO]`); páginas públicas de privacidade/termos/cookies **aprovadas, em implementação, atrás de flag, só publicadas após o advogado** (M10); termo do cliente final alinhado ao código — **aprovado, em implementação** (M11) | divergência de memória ainda existe no código até a entrega (`server/memory.js:60-62`) |
| 2 | Termos de uso do SaaS | **Rascunho 03 revisado** (teste 7 dias × 2 meses decidido; reembolso proporcional com 7 dias do CDC a validar; carência de 30 dias; cláusula de risco do WhatsApp) | aceite no `/cadastro` (M1) **implementado atrás da flag, desligada** |
| 3 | Cookies | **Rascunho 04 revisado**; página pública em implementação (atrás de flag) | sem banner (recomendação adotada, Q12) |
| 4 | Consentimento | registro de consentimento versionado e imutável (M2) **implementado atrás da flag** (`server/lgpd-schema.js:7`); "não gravar cliente antes do aceite" (M8) **aprovado, em implementação** | hoje `server/whatsapp.js:46` ainda cria o cliente antes do aceite |
| 5 | Direitos do titular | exportação/exclusão por titular, exportação/exclusão de empresa e solicitações (M3–M5) **implementados atrás da flag** (`server/lgpd.js:494-506`, `server/lgpd-master.js:204-256`) | desligada: continua manual |
| 6 | Transparência da IA | aviso de IA no texto da Lara (M9) **aprovado, em implementação**; textos em `08-…` | |
| 7 | Retenção e backup | retenção (M6) e trilha de acesso (M7) **implementadas atrás da flag**; backup cifrado e chave mestre fora do volume (M12) **aprovados, em implementação**; plano de incidente `06-…` revisado | prazos são **proposta** (12 meses / 5 anos / 30 dias de carência) |
| 8 | `/apresentacao` | identificação do controlador e links (M10) **aprovados, em implementação**; razão social/CNPJ virão depois (`11-…`) | |
| 9 | Acessibilidade | acessibilidade crítica (M13) **aprovada, em implementação** | |
| 10 | Analytics e embeds | sem mudança — continua sem terceiros | |

---

## 6. Detalhe dos itens

### 6.1 Política de privacidade e termo do WhatsApp (item 1)

**O que existe (fatos):**
- Fluxo: cliente escreve → a Lara envia convite com `1 - ACEITAR / 2 - RECUSAR` + link do termo completo (`server/whatsapp.js:57-62`); respostas `1`/`2` registram o aceite/recusa **sem abrir o link** (`server/whatsapp.js:49-56`).
- Página resumo (`/consent/<token>`) e termo completo (`/consent/<token>/terms`), versão `2026-12-01` (`server/privacy.js:6,95-112`), token de uso único com validade de 24 h (`server/privacy.js:7,23-44`), aceite só por `POST` (`server/app.js:41-42`).
- A mudança de `TERMS_VERSION` **invalida** aceites antigos e força novo aceite (`server/privacy.js:19-22`) — bom mecanismo.
- A página pública `/apresentacao`, `/cadastro` e a tela de login **não** têm link para política de privacidade (`server/presentation.js`, `server/signup.js:38-62`, `src/Auth.jsx`).
- `server/contact.js:4-12` só traz telefone/WhatsApp/Instagram da KodeX — **não há e-mail de privacidade, nome de encarregado nem canal do titular**.

**Divergências entre o texto e o comportamento (devem ser resolvidas antes de produção):**
1. **Conhecimento geral.** O termo diz que a sugestão geral "fica pendente e só será usada após revisão e aprovação da equipe" (`server/privacy.js:107`). O código **aprova automaticamente** (`approved_by='auto'`) quando o fato não tem dígitos nem partes do nome do cliente (`server/memory.js:60-62`, `anonymous()` em `:26-30`); o teste e o painel dizem o mesmo ("aprendido automaticamente": `tests/privacy.test.js:87`, `src/MasterCompany.jsx:349`) e o *prompt* também (`server/assistant.js:17`). A checagem de anonimato é **fraca** (um texto livre pode identificar sem conter número ou nome).
2. **Provedor "configurado pela oficina".** O termo diz isso (`server/privacy.js:98,108`), mas a IA é configurada **pela KodeX** (`src/settings.jsx:32`).
3. **Quem é o responsável.** O termo cita só o nome fantasia da oficina; não identifica razão social/CNPJ nem a KodeX como operadora.
4. **O próprio termo mostra ao cliente final** "deve ser revisado pela oficina com orientação jurídica" (`server/privacy.js:111`) — remover em produção.
5. **Aceite único agrupado:** o mesmo "aceitar" cobre atendimento automatizado + memória + envio a provedor de IA (`server/privacy.js:98`). Se o advogado entender que atendimento não depende de consentimento (execução de contrato/procedimentos preliminares), separar o consentimento da **memória** (opcional) do atendimento.
6. **Sem informações exigidas:** base legal por finalidade, prazo de retenção, lista de direitos do art. 18, canal do titular, transferência internacional, identificação do encarregado.

### 6.2 Termos de uso do SaaS (item 2)

- Não há texto nem aceite: `/cadastro` coleta empresa, nome, e-mail e senha e cria a conta direto (`server/signup.js:8-14,54-60`; `server/platform.js:178-193`).
- **Teste:** o plano "Teste gratuito" nasce com `SIGNUP_TRIAL_DAYS` ou **7 dias**, limitado a 1–60 (`server/plans.js:80`); a proposta comercial do projeto fala em **"2 meses gratuitos"** (`Prompt — Correções do MotoBot (oficina-first).md:11`). O plano de teste **criado por padrão** não inclui o módulo WhatsApp (`server/plans.js:81`; a produção pode ter editado o plano no Painel mestre — **não verificado**). Tela de cadastro afirma "N dias de teste gratuito, sem cartão" (`server/signup.js:53`).
- **Cobrança:** gateway não nomeado; padrão `manual` (`server/billing.js:14`); cobrança é lançada no mestre e "recebida" por confirmação manual (`server/platform.js:71,140`).
- **Cancelamento/suspensão:** `canceled`/`suspended` apenas bloqueiam o acesso e param o WhatsApp (`server/platform.js:54,70,230`); **nada** exporta ou apaga dados na saída; vencido o teste, o acesso é bloqueado e os dados ficam.
- **Reembolso:** sem regra no código ou nos guias.
- **Lacunas contratuais a decidir:** prazos, política de reembolso, destino dos dados na saída (exportação e exclusão), responsabilidade pelo canal WhatsApp não oficial, SLA, limites de uso da IA.

### 6.3 Cookies e armazenamento (item 3)

| Armazenamento | Onde | Para quê | Duração | Categoria provável |
|---|---|---|---|---|
| Cookie `motobot_session` (oficina principal) / `motobot_<idsemhífens>` (demais) | painel da oficina; criado também no fim do `/cadastro` | sessão autenticada | 7 dias (`maxAge`), `httpOnly`, `SameSite=strict`, `Secure` se `PUBLIC_URL` é https, `path` `/` ou `/w/<slug>` | estritamente necessário |
| Cookie `motobot_master` | Painel mestre | sessão da equipe KodeX | idem; `path=/master` | estritamente necessário |
| `localStorage` `motobot-theme` | painel, `/cadastro` | tema claro/escuro | persistente até limpar | preferência |
| `localStorage` `motobot:nav-groups` | painel | menu aberto/fechado | persistente | preferência |
| `localStorage` `motobot:notifications-read:<idUsuário>` | painel | notificações lidas (até 300 ids) | persistente | preferência |

Evidência: `server/auth.js:70`, `server/platform.js:62,74,190`, `src/theme.js:2,6,25`, `public/theme-init.js`, `server/signup.js:33`, `src/AppShell.jsx:15-16,31`, `src/Notifications.jsx:20-26`. **Sem** `sessionStorage`, `document.cookie`, `indexedDB`, cookies de terceiros ou analytics. As páginas de consentimento e `/apresentacao` **não** definem cookie nem usam armazenamento. `Secure` depende de `PUBLIC_URL` ser https, mas em produção o servidor **exige** https (`server/auth.js:19`), então na prática vale. Falta apenas política pública e (se o advogado exigir) aviso.

### 6.4 Consentimento nos formulários (item 4)

| Formulário/fluxo | O que registra | O que falta |
|---|---|---|
| `/cadastro` | nada de aceite; dados mínimos (empresa, nome, e-mail, senha) | aceite de termos e política, com versão/data; coleta já é mínima |
| Convite de consentimento WhatsApp | `customer_consents`: `terms_version`, `offered_at`, `accepted_at`, status; auditoria `privacy_consent_accepted` com a versão (`server/privacy.js:45-53`) | texto/hash do que foi exibido; **canal** (link × resposta "1" no WhatsApp); id da mensagem; IP/UA do aceite pelo link; histórico (a linha é **sobrescrita** a cada novo convite — `server/privacy.js:33-37` — só a auditoria guarda o passado) |
| Pré-cadastro pela Lara (`SIM` + `CONFIRMAR`) | `customer_profiles.status` e `confirmed_at`; auditoria `registration_confirmed` | texto e versão do que foi aceito; **coleta é mínima** (nome, modelo, ano, placa opcional: `server/registration.js:8-13,47-51`) — bom |
| Promoções (opt-in) | `contact_preferences`: `marketing`, `source`, `updated_at`; opt-out `SAIR` (`server/growth.js:15,25`, `server/registration.js:88-95`) | texto/versão do opt-in; histórico de mudanças |
| Cadastro de cliente/moto pelo painel (`POST /api/customers`, `/api/vehicles`) | só os campos do cliente (`server/core.js:81-82,95`) | **base legal/consentimento não registrados**; a oficina cadastra por conta própria (responsabilidade da controladora, mas o sistema não ajuda a documentar) |
| Qualquer mensagem recebida no WhatsApp | **cria `customers` com o telefone antes do aceite**, mesmo quando a resposta automática está desligada ou fora do escopo (`server/whatsapp.js:46-48`) | minimização: não persistir quem não aceitou/ não está no escopo |

### 6.5 Direitos do titular (item 5)

| Direito (LGPD art. 18) | Cliente final | Empresa (tenant) / usuário |
|---|---|---|
| Confirmação e acesso | só a memória (`VER MEMÓRIA`, `server/bot.js:225`). **Falta**: exportar todo o conjunto de dados de um cliente | exportação JSON do gerente: clientes, motos, serviços, agenda, peças, orçamentos, OS, reservas (`server/app.js:127`) — **não inclui** mensagens, mídia, consentimentos, memórias, preferências, trocas de óleo, fluxos de serviço, usuários, auditoria. Backup SQLite completo só pelo mestre |
| Correção | equipe edita nome/observações (`server/app.js:97`) | a oficina edita seus dados |
| Eliminação | só memória/sugestões pendentes (`server/memory.js:80-87`, `server/privacy.js:73-84`); mensagens, cliente, moto, mídia, OS **permanecem**; o termo avisa (`server/privacy.js:109`) | **não existe** exclusão de tenant nem de usuário no sistema (só desativar; o apagar de usuário é por comando na VPS [doc externo]) |
| Anonimização/bloqueio | **inexistente** | inexistente |
| Portabilidade | inexistente por titular | parcial (JSON acima) |
| Revogação do consentimento | existe (`REVOGAR AUTORIZAÇÃO`) — pausa a Lara, apaga memória; **não** apaga o histórico | — |
| Informação sobre compartilhamento | só no termo, de forma genérica | — |
| Registro/prazo de atendimento da solicitação | **inexistente** (sem tabela de solicitações, protocolo, responsável, prazo) | inexistente |
| Trilha | auditoria registra revogação/limpeza de memória | exportação de negócio e backup são auditados (`server/app.js:127`, `server/master-admin.js:146`) |

Há ainda um complicador técnico: as tabelas de cliente têm chaves estrangeiras (`PRAGMA foreign_keys=ON`, `server/db.js:25`), então excluir/anonimizar exige tratar `vehicles`, `conversations`, `messages`, `media`, `appointments`, `quotes`, `orders`, `reservations`, `customer_*`, `jobs`, `oil_changes`, `service_flows`, `contact_preferences`, `campaign_recipients`, além de **apagar arquivos** de `media/`. E há dados que a oficina pode precisar **reter por obrigação legal/garantia** (orçamento/OS/pagamento) — prazo e escopo a definir com advogado.

### 6.6 Transparência da IA (item 6) — textos reais

| Onde | Texto real | Evidência |
|---|---|---|
| Primeira resposta | "Olá, {nome}! Seja bem-vindo(a) à {oficina}! 🏍️ Sou a **{Lara}, assistente virtual da equipe**. Como posso ajudar? 😊" | `server/bot.js:31` (nome configurável: `server/segments.js:35,49`) |
| Convite de consentimento | "Antes de iniciar o **atendimento automatizado** da {oficina}, leia as informações e escolha: 1 - ACEITAR 2 - RECUSAR … Sem o aceite, a Lara não iniciará o atendimento. Se preferir atendimento humano, ligue para {tel}." | `server/whatsapp.js:60` |
| Página do termo | "Quando a **IA** estiver ativada, mensagens e dados relevantes poderão ser enviados ao provedor de IA configurado…" | `server/privacy.js:98,108` |
| Pedir humano | `ATENDENTE`, `8`, "quero falar com um atendente/humano/pessoa" → "Vou encaminhar você para a equipe. O atendimento automático está pausado nesta conversa." | `server/bot.js:235` |
| `/apresentacao` | "Agende seu serviço pelo WhatsApp, a qualquer hora, **com a Lara**." | `server/presentation.js:24` |
| *Prompt* do modelo | "Você é a Lara, **atendente virtual** do MotoBot…" (sem regra "se perguntarem, admita ser IA") | `server/assistant.js:7` |

Lacunas: a palavra **"IA/inteligência artificial"** não aparece nas mensagens ao cliente final no WhatsApp; a apresentação pública não diz que é assistente virtual; não há informação sobre o direito de **revisão** de decisões tomadas por tratamento automatizado (LGPD art. 20 — a Lara não fecha serviço sozinha: há conferência humana de estoque e confirmação do cliente, `server/assistant.js:8`, o que reduz o risco, mas convém descrever); o termo não informa a oficina como alcançar o humano **fora do expediente** além do telefone.

### 6.7 Retenção e backup (item 7)

- **Retenção:** seção 2.3 — nenhuma rotina para dados pessoais; trilha `audit` cresce sem limite e sem IP/UA; o Painel mestre mostra só as últimas 100 linhas (`server/master-admin.js:194`).
- **Backup do tenant só no mestre:** o gerente da oficina **não** consegue baixar o banco; somente a KodeX, e isso é limitado a 5 por 10 min por usuário (`server/master-admin.js:44`). A oficina tem a exportação JSON parcial.
- **Backup manual da VPS [doc externo]:** `docker stop` + `cp -a` do diretório inteiro antes de cada atualização, mantido até exclusão manual, **sem criptografia** e incluindo `master.key` e a sessão do WhatsApp (Passo-a-passo-atualizar-VPS.txt:60-69,166-178). **Backup automático/off-site da VPS: não consta** nos guias.
- **Registro de acesso:** auditoria sem IP/UA; leituras (conversas, mídia, lista de clientes, memória pelo mestre) não registradas; acesso `root`/`docker exec` à base sem trilha. O Marco Civil da Internet traz obrigação de guarda de registros de acesso para provedores de aplicação — **perguntar ao advogado** se a KodeX/oficina se enquadra e como cumprir (hoje o app **não** guarda IP).
- **Plano de resposta a incidente:** não existe no repositório nem nos guias (rascunho em `06-…`). Há dois sinais de monitoramento: auditoria de falhas internas (`assistant_internal_error`, `whatsapp_receive_failed`) e logs do Docker.

### 6.8 `/apresentacao` (item 8)

- **Conteúdo gerado** (`server/presentation.js:11-29`): nome da oficina, serviços ativos com duração e preço, "como funciona", endereço (se cadastrado), botão `wa.me` (o **telefone da oficina** fica visível no link), rodapé "Atendimento com tecnologia KodeX Software House". A página é pública, sem login; nas oficinas fica em `/w/<slug>/apresentacao`; limitada a 20 acessos/15 min por IP (`server/app.js:31,37`).
- **Depoimentos/avaliações/estrelas/"clientes atendidos":** **não existem** (buscas por `depoiment|avaliaç|rating|estrelas` em `server/` e `src/` sem ocorrência no gerador da página). Nenhum conteúdo falso encontrado.
- **CNPJ/razão social:** **o sistema não tem campo** para isso (busca por `cnpj` sem ocorrência) → a página não identifica a pessoa jurídica responsável (relevante para a identificação do controlador no aviso de privacidade e para publicidade).
- **Imagens/direito de imagem:** só o logo da KodeX (`/logo-kodex.png`, `alt=""`); **não há** upload de logo/foto da oficina nem geração de imagens por IA no código; se a oficina passar a subir fotos de equipe/clientes, será preciso autorização de uso de imagem [A DEFINIR].
- **Promessas verificáveis:** "a qualquer hora" e "recebe o lembrete do agendamento" dependem de WhatsApp conectado, resposta automática ligada e `automations` (padrão `false`, `server/db.js:13`) — sob o CDC, evitar afirmar o que a configuração padrão não entrega.
- **Faltam:** link para política de privacidade, identificação do controlador, aviso "assistente virtual com IA", e (opcional) `noindex`.
- **Alcance:** nada no painel (`src/`) aponta para essa página; só funciona por link direto.

### 6.9 Acessibilidade (item 9)

**Telas públicas** (HTML renderizado no servidor):
- `lang="pt-BR"`, `viewport`, uma `<h1>`, `<main>`, rótulos `<label for>` e `role="alert"` no erro (`server/signup.js:40-60`, `server/privacy.js:11-15`).
- **Contraste calculado (WCAG 2.x):** texto secundário `#9BA3AE` sobre `#1E2226` = **6,28:1** e sobre `#262B30` = **5,61:1**; botão `#121518` sobre `#76D600` = **9,94:1**; `/cadastro` claro: `#47525D` sobre `#FFFFFF` = **7,98:1**; consentimento: texto `#45534B` sobre `#FFF` = **8,10:1**, auxiliar `#68756E` sobre `#FFF` = **4,82:1**, botão branco sobre `#176B45` = **6,51:1** — **todos ≥ 4,5:1 (AA para texto)**.
- **Falha provável (WCAG 1.4.11, contraste de componente não textual):** borda dos campos de `/cadastro` `#383E45` sobre `#1B1F23` = **1,53:1** (escuro) e `#C4CCD5` sobre `#FFFFFF` = **1,62:1** (claro); exige 3:1 quando a borda é o único indicador do campo.
- Sem *skip link* (páginas curtas; risco baixo); foco visível definido em `/cadastro` (`outline`), mas **não** em `/apresentacao` nem nas páginas de consentimento (usam o padrão do navegador — aceitável).
- `/apresentacao`: tema só escuro, botão de ação como `<a>` com texto claro; imagem decorativa com `alt=""` (correto).

**Painel (`src/`)**: `eslint-plugin-jsx-a11y` está ligado, mas todas as regras foram rebaixadas a **aviso** (`eslint.config.js:7-18`). Execução somente-leitura (`npx eslint src`) → **46 avisos, 38 de acessibilidade**:

| Regra | Qtde | Onde (arquivo:linha) |
|---|---|---|
| `control-has-associated-label` (botão/controle sem nome acessível) | 34 | `BusinessHours.jsx:33,38,62,63`; `Company.jsx:27-29`; `Growth.jsx:22-24`; `MasterForms.jsx:32,126-128,136,137,139-141,147,149,178`; `Overview.jsx:11`; `components.jsx:61`; `main.jsx:75,96,100` |
| `label-has-associated-control` (rótulo sem ligação ao campo) | 2 | `MasterForms.jsx:137,178` |
| `click-events-have-key-events` + `no-noninteractive-element-interactions` | 2 | `components.jsx:56` (clique no fundo do `<dialog>` para fechar, sem equivalente de teclado — o `Esc` nativo cobre) |

Pontos positivos: `<dialog>` nativo com `aria-labelledby` e controle de foco, `aria-label` (69 usos), `role="alert"/"status"`, `prefers-reduced-motion`, `:focus-visible` (5), `sr-only` (8), `aria-current`/`aria-expanded`. **Faltam:** teste automatizado de acessibilidade (a pasta `tests/` não tem nenhum), verificação de contraste do painel (não medida aqui), teste com leitor de tela e navegação só por teclado nas telas complexas (tabelas, agenda).

### 6.10 Analytics e embeds (item 10)

Nenhum analytics, pixel, tag manager, chat, mapa, vídeo, fonte ou CDN de terceiros (busca em `src/`, `index.html`, `public/`, `server/*.js`, `dist/`). Fontes Manrope/Space Grotesk são servidas do próprio domínio. A CSP (`server/security-headers.js:4-14`) bloqueia origens externas, inclusive para `connect-src`. **Não declarado hoje** porque não existe política. Declarar em `04-…` e `01-…`, e manter a regra de que qualquer terceiro novo exige revisão.

---

## 7. Riscos priorizados (top 10)

| # | Risco | Severidade | Evidência | Para onde vai |
|---|---|---|---|---|
| R1 | **Sem exclusão/anonimização/expurgo**: dados de clientes, conversas e mídia retidos indefinidamente; sem atender solicitações do titular | Alto | seção 2.3, 6.5 | M3–M6 |
| R2 | **WhatsApp não oficial**: banimento do número do cliente, violação de termos, dependência de engenharia reversa; contrato não pode prometer o que o canal não garante | Alto | seção 4.1 | decisão de negócio + contrato (05/03) |
| R3 | **Sem termos de uso, política de privacidade, DPA e aceite no `/cadastro`** — não há base contratual para vender | Alto | itens 1–2 | 01, 02, 03, 05 + M1 |
| R4 | **Termo de consentimento contradiz o comportamento** (aprovação automática do conhecimento geral; "provedor configurado pela oficina") e o aceite por "1" é registrado sem texto/canal | Alto | seção 6.1, 6.4 | M2, M11 |
| R5 | **Provedor de IA e transferência internacional não documentados**; provedor real não identificável pelo código; sem DPA com ele | Alto | seção 4 (S1) | decisão Q3 + 05 |
| R6 | **Acesso privilegiado pouco rastreável** (leituras sem trilha, sem IP, `root` e `docker exec` direto, administradores com Gmail) | Alto/Médio | seção 2.4 | M7 + processo |
| R7 | **Dados em repouso sem criptografia** (SQLite, mídia, sessão do WhatsApp) e `master.key` junto dos dados/backups; backups manuais sem expurgo | Médio/Alto | seção 2.2, 6.7 | M12 + infra |
| R8 | **Identificação do controlador ausente** (sem CNPJ/razão social; sem encarregado nem canal do titular) | Alto (contratual) | seção 6.1, 6.8 | M10, Q4 |
| R9 | **Telefone gravado antes de qualquer aceite** e para qualquer remetente | Médio | `server/whatsapp.js:46-48` | M8 |
| R10 | **Sem plano de incidente nem ROPA/RIPD**; marketing sem prova de opt-in versionada | Médio | itens 4 e 7 | 06, 07 + M2 |

Outros (menores): teste de 7 dias no código × "2 meses" na proposta; `Secure` do cookie dependente de variável (mitigado em produção); Chromium com `--no-sandbox`; sem rotação de logs conhecida; a11y em modo aviso; `noindex` ausente na apresentação.

---

## 8. O que PRECISA de mecanismo técnico (lista priorizada para o próximo agente — implementar **atrás de flag**, ex.: `LGPD_TOOLS=true`, desligada por padrão)

> Esta lista é de requisitos, não de implementação. Nenhum código foi alterado nesta etapa. Cada item deve vir com testes e trilha de auditoria.

| Pri. | Mecanismo | Requisitos mínimos |
|---|---|---|
| **P0** | **M1 — Aceite de termos no `/cadastro` com versão** | checkbox obrigatório (termos + política) e links; tabela no banco mestre `account_acceptances` (empresa, usuário, `terms_version`, `privacy_version`, `accepted_at`, canal; IP/UA só se o advogado confirmar necessidade e base legal); versões servidas por rotas públicas (`/termos`, `/privacidade`) a partir de arquivos versionados; aceite de nova versão no próximo login |
| **P0** | **M2 — Registro de consentimento com versão/data/texto** | tabela **append-only** `consent_events` (cliente, finalidade: atendimento/memória/IA/pré-cadastro/marketing; status; `terms_version`; **hash e cópia do texto** exibido; canal: link/WhatsApp-"1"/painel; `external_id` da mensagem; `created_at`; ator); a linha atual de `customer_consents` vira projeção; cobrir pré-cadastro e marketing; consentimento granular (memória separada do atendimento) conforme Q6 |
| **P0** | **M3 — Exportação dos dados de um titular** | por `customer_id` (gerente): cliente, motos, conversas+mensagens, mídia (metadados e arquivos), agenda, orçamentos, OS, reservas, consentimentos, memórias, preferências, trocas de óleo, fluxos; JSON/CSV; **registro de solicitação** (protocolo, data, executor, prazo); auditoria `dsr_export` |
| **P0** | **M4 — Exclusão/anonimização do titular** | modo `anonymize` e modo `delete` respeitando FKs e retenção legal configurável (Q1/Q2); apagar arquivos de `media/`; substituir texto de mensagens; manter só o mínimo de prova (consentimento/aceite anonimizado); tabela `dsr_requests`; confirmação em duas etapas; auditoria; também acessível pelo comando do titular no WhatsApp (ex.: `APAGAR MEUS DADOS`) **gerando solicitação para a oficina**, não exclusão automática irreversível |
| **P0** | **M5 — Exportação e exclusão de tenant com trilha** | exportação completa (SQLite + JSON + mídia, opcionalmente cifrada com senha) disponível ao gerente na saída; exclusão pelo mestre **após prazo de carência** (Q7), com frase de confirmação, revogação do token Google (`gcal.disconnect` já existe), remoção do diretório do tenant (incl. `whatsapp/`), tratamento de `workshops`/`bots`/`bot_keys`/cobranças (manter o que a lei fiscal exigir) e **registro imutável** no mestre (empresa, quem, quando, categorias apagadas, hash da lista de arquivos) |
| **P1** | **M6 — Rotina de retenção/expurgo configurável** | job no `tick` com configuração por oficina/plataforma: mensagens, mídia, conversas inativas, clientes sem atividade, auditoria, tenants de teste vencidos, backups; **modo simulação** que só relata; limites mínimos de segurança; auditoria de cada execução; **valores padrão = [A DEFINIR]** (Q1/Q2) |
| **P1** | **M7 — Trilha de acesso ampliada** | gravar leitura de conversa, mídia, exportação, memória (mestre), backup; incluir IP e user-agent (ou hash) do ator; retenção da própria trilha configurável; relatório "quem acessou os dados do cliente X" |
| **P1** | **M8 — Minimização no WhatsApp** | não persistir `customers` antes do aceite nem fora do escopo de resposta (guardar apenas um *hash* do telefone com TTL para o convite); expirar convites pendentes |
| **P1** | **M9 — Transparência da IA** | usar `08-…` na primeira mensagem, no convite, no termo e em `/apresentacao`; instrução ao modelo para confirmar que é IA e oferecer humano quando perguntado; texto de revisão humana |
| **P1** | **M10 — Páginas públicas e identificação do controlador** | campos no cadastro da empresa: razão social, CNPJ, e-mail de privacidade, nome do encarregado/canal; rotas públicas `/privacidade`, `/termos`, `/cookies`; links em `/cadastro`, `/apresentacao`, consentimento e login; o termo do cliente final deve usar esses campos |
| **P1** | **M11 — Coerência termo × comportamento** | decisão Q8: **ou** exigir aprovação humana do conhecimento geral no código, **ou** reescrever o termo; reforçar `anonymous()`; atualizar `TERMS_VERSION` |
| **P2** | **M12 — Criptografia e backup** | backup cifrado (senha/KMS), `master.key` fora do volume de dados/backups, política de retenção de backup, backup automático com teste de restauração; criptografia de disco na VPS (infra) |
| **P2** | **M13 — Acessibilidade e cookies** | regras `jsx-a11y` críticas como **erro**; corrigir os 38 avisos; teste automatizado (axe/pa11y) para `/cadastro`, `/apresentacao`, `/consent`, login; borda de campos ≥ 3:1; banner de cookies apenas se o advogado exigir |

### 8.1 Status dos mecanismos (atualização de 13/12/2026)

| Mecanismo | Status em 13/12/2026 |
|---|---|
| M1 — aceite no `/cadastro` | **implementado atrás da flag `LGPD_TOOLS` (desligada)**; textos do aceite ainda são marcadores de rascunho (`server/lgpd-texts.js`) |
| M2 — registro de consentimento | **implementado atrás da flag** (`consents`, `server/lgpd-schema.js:7`: escopos atendimento, memória, pré-cadastro, marketing, termos, privacidade; hash e cópia do texto; IPv4 truncado a /24 e IPv6 a /48; sem user-agent — `server/lgpd.js:23-24`) |
| M3 — exportação por titular | **implementado atrás da flag** (`GET /api/lgpd/customers/:id/export`, `server/lgpd.js:501`) |
| M4 — exclusão/anonimização por titular | **implementado atrás da flag** (`POST /api/lgpd/customers/:id/erase`, `server/lgpd.js:506`; solicitações em `lgpd_requests`) |
| M5 — exportação e exclusão de empresa | **implementado atrás da flag**, com carência (padrão 30 dias, mínimo 7 — `server/lgpd.js:20-22`) e registro imutável (`server/lgpd-master.js:204-256`, `server/lgpd-schema.js:20-22`) |
| M6 — retenção/expurgo | **implementado atrás da flag** (mensagens, mídia, clientes inativos, auditoria técnica; mínimo 30 dias, máximo 3.650 — `server/lgpd.js:25-26`); **valores padrão são a proposta do dono, não são aplicados automaticamente** |
| M7 — trilha de acesso ampliada | **implementado atrás da flag** (conforme o dono) |
| M8 — não gravar cliente antes do aceite | **aprovado, em implementação** |
| M9 — aviso de IA no texto da Lara | **aprovado, em implementação** |
| M10 — páginas públicas e identificação do controlador | **aprovado, em implementação** (páginas atrás de flag; só publicar após revisão do advogado; variáveis em `11-…`) |
| M11 — coerência termo × comportamento (memória, provedor configurado pela KodeX, sem treino conforme contrato) | **aprovado, em implementação** |
| M12 — backup cifrado e chave mestre fora do volume | **aprovado, em implementação** |
| M13 — acessibilidade crítica | **aprovado, em implementação** |
| Flag `LGPD_TOOLS` (exportação, exclusão, retenção) | **desligada até o dono mandar ligar** |

---

## 9. Perguntas de decisão do dono (com recomendação)

> Recomendações são **propostas de trabalho, sujeitas a advogado**. **As respostas de 13/12/2026 estão na seção 9-A e o que segue aberto, na 9-B.** Onde pede prazo, **não** sugiro número: ele deve sair de política do negócio + obrigações legais da oficina (garantia/CDC, fiscal, prescrição), que o advogado precisa confirmar.

| # | Pergunta | Opções | Recomendação |
|---|---|---|---|
| Q1 | **Prazo de retenção** de clientes, motos, OS/orçamentos/pagamentos | por finalidade; fixo; configurável por oficina | Configurável por oficina, com um **piso** para registros que a oficina precisa guardar (garantia/fiscal) e **prazo menor** para dados de contato de quem não tem serviço ativo. Prazos exatos: **[A DEFINIR com advogado]** |
| Q2 | **Retenção de conversas e mídia** | guardar tudo; guardar por prazo curto e depois só o resumo/OS; não guardar mídia | Começar pelo **menor prazo defensável**, configurável, com expurgo de mídia antes do texto; exportar na saída. **[A DEFINIR]** |
| Q3 | **Provedor de IA**: qual, com que contrato, onde processa, retém/treina? | manter 1 provedor homologado; permitir os 4 | **Homologar um provedor** com DPA/termos que proíbam treino com os dados, listar no DPA e exibir no termo; desabilitar os demais na tela do mestre **[A DEFINIR]** |
| Q4 | **Encarregado (DPO) e canal do titular** | pessoa física da KodeX; terceirizado; só e-mail dedicado | Indicar um responsável e um **e-mail dedicado** (ex.: `privacidade@…` **[A DEFINIR]**); a oficina também indica o seu. Avaliar com advogado o regime simplificado para agentes de pequeno porte |
| Q5 | **Base legal por finalidade** (decidir com advogado) | execução de contrato/procedimentos preliminares; legítimo interesse; consentimento | Proposta inicial: **atendimento/agenda/OS** → execução de contrato ou procedimentos preliminares (oficina); **memória individual da Lara** e **envio de promoções** → **consentimento**; **segurança/auditoria/antifraude** → legítimo interesse; **cobrança e dados da conta SaaS** → execução de contrato; **guarda por obrigação legal** → obrigação legal. Ver tabela 07 |
| Q6 | **Texto de consentimento** | um aceite agrupado; aceites separados | **Separar**: (1) ciência do atendimento automatizado, (2) memória individual (opcional), (3) promoções (opcional, já separado). Texto único versionado, igual em link e em WhatsApp |
| Q7 | **Prazo de exclusão na saída** e formato de exportação | imediato; carência; sob pedido | Carência para a oficina baixar a exportação completa, depois exclusão com **certificado**; backups expiram em ciclo definido. Prazos: **[A DEFINIR]** |
| Q8 | **Conhecimento geral da Lara**: auto-aprovar ou exigir revisão humana? | manter automático e corrigir o termo; mudar para revisão | Se a política é "sem identificação", o **caminho mais seguro** é revisão humana **ou** manter automático com checagem de anonimato mais forte e termo fiel. **[A DEFINIR]** |
| Q9 | **Reembolso, cancelamento e suspensão** | sem reembolso após teste; pro-rata; reembolso integral em N dias | Regra **simples e explícita** nos termos; consultar o advogado sobre direito de arrependimento aplicável ao seu tipo de contratante. **[A DEFINIR]** |
| Q10 | **Teste gratuito**: 7 dias (código) ou "2 meses" (proposta)? o plano de teste inclui WhatsApp? | 7 d; 60 d (máx. permitido por `SIGNUP_TRIAL_DAYS`); misto | Alinhar **proposta, tela de cadastro e termos**; lembrar que o limite do código é 60 dias (`server/plans.js:80`) e o teste **padrão não liga WhatsApp** |
| Q11 | **Logs** (aplicação, Docker, Caddy, auditoria) | só erros; incluir IP; retenção por prazo | Registrar IP/UA do ator **apenas onde necessário** (login, exportação, backup, acesso a conversa), prazo de log **[A DEFINIR com advogado]** (Marco Civil), rotação do Docker configurada |
| Q12 | **Aviso de cookies** | banner; só página de política | Só armazenamento estritamente necessário/preferência → política pública; banner **somente se o advogado exigir** |
| Q13 | **Domínio e infraestrutura**: manter DuckDNS e Gmail como remetente? onde fica o datacenter? | domínio próprio da KodeX; e-mail transacional | Domínio próprio e e-mail transacional com DPA antes de vender; confirmar país do datacenter **[A CONFIRMAR]** |
| Q14 | **WhatsApp**: seguir com `whatsapp-web.js` ou migrar para API oficial? | manter com aviso contratual; migrar | Decisão estratégica: **no mínimo** cláusula de risco e comunicação transparente; **ideal** plano de migração para a API oficial **[A DEFINIR]** |
| Q15 | **Papéis** (oficina controladora × KodeX operadora) e regime de pequeno porte | confirmar ou ajustar | Validar com advogado, sobretudo pelo fato de a KodeX escolher IA e hospedagem |
| Q16 | **Identificação da KodeX e das oficinas** | razão social, CNPJ, endereço, e-mail | Coletar CNPJ/razão social das oficinas no onboarding (campo novo) e preencher os dados da KodeX nos rascunhos **[A DEFINIR]** |
| Q17 | **Dados de menores e de terceiros em mídia** | proibir nos termos; orientar | Cláusula nos termos/aviso: não enviar dados sensíveis/de terceiros sem necessidade |

---

## 9-A. Respostas às 17 perguntas da auditoria (13/12/2026)

> A tabela da seção 9 fica como foi feita (pergunta + recomendação). Abaixo, a resposta de cada uma. "**Decidido pelo dono em 13/12/2026**" = decisão do dono; "**recomendação da auditoria adotada**" = o dono não decidiu diferente, então vale a recomendação da seção 9 (sempre sujeita ao advogado). **Prazos e enquadramentos jurídicos abaixo são PROPOSTA a validar pelo advogado.** Respostas parciais indicam o que resta em aberto (ver 9-B).

| # | Pergunta (seção 9) | Decisão / resposta | Origem |
|---|---|---|---|
| Q1 | Prazo de retenção de clientes, motos, OS/orçamentos/pagamentos | **Registros financeiros (cobranças, orçamentos/OS/pagamentos): 5 anos**; configurável por oficina. Fundamento (garantia/fiscal/prescrição): advogado confirma. **Resta:** prazo para clientes/motos sem atividade (9-B) | **Decidido pelo dono em 13/12/2026** (proposta); parcial |
| Q2 | Retenção de conversas e mídia | **Conversas: 12 meses** (mensagens e mídia associada; o código tem prazos separados para mensagens e mídia, `retentionMessagesDays`/`retentionMediaDays` — `server/lgpd.js:27` — a mídia acompanha as conversas, **confirmar**); exportar na saída | **Decidido pelo dono em 13/12/2026** (proposta) |
| Q3 | Provedor de IA: qual, contrato, onde processa, retém/treina | **Manter o atual (Anthropic/Claude em produção, segundo o dono)**; documentar DPA, retenção e **proibição de treino** na lista de suboperadores (`05-…` §6, `09-…`). Se o provedor não oferecer, alternativas com custo **antes** de trocar (já no `09-…`; pela regra do dono não há motivo para trocar). Alerta do padrão NVIDIA e da revenda: seção 4.2 | **Decidido pelo dono em 13/12/2026** |
| Q4 | Encarregado (DPO) e canal do titular | **O próprio dono, Victor Vasconcelos (KodeX), por enquanto**, com **canal de privacidade dedicado** (`[CANAL_PRIVACIDADE]`, e-mail a criar); a oficina indica o seu. Regime simplificado de pequeno porte: advogado | **Decidido pelo dono em 13/12/2026** |
| Q5 | Base legal por finalidade | atendimento/agenda/OS → execução de contrato ou procedimentos preliminares; memória individual e promoções → consentimento; segurança/auditoria → legítimo interesse; conta SaaS/cobrança → execução de contrato; guarda → obrigação legal (ver `07-…`) | **recomendação da auditoria adotada** (advogado confirma) |
| Q6 | Texto de consentimento | **Separar**: (1) ciência do atendimento automatizado, (2) memória individual (opcional), (3) promoções (opcional); texto único versionado, igual em link e WhatsApp. O alinhamento do consentimento ao código (memória, provedor configurado pela KodeX, sem treino conforme contrato) está **aprovado e em implementação** | **recomendação da auditoria adotada**; alinhamento aprovado pelo dono em 13/12/2026 |
| Q7 | Prazo de exclusão na saída e formato de exportação | **Exportação completa + carência de 30 dias e depois expurgo** (padrão do código `LGPD_ERASE_GRACE_DAYS`, mínimo 7 — `server/lgpd.js:20-22`), com registro/certificado de exclusão; formato: exportação completa (SQLite + JSON + mídia), como em M5. **Resta:** ciclo de expiração dos backups (9-B) | **Decidido pelo dono em 13/12/2026** (30 dias); formato: **recomendação da auditoria adotada**; parcial |
| Q8 | Conhecimento geral da Lara: auto-aprovar ou revisão humana | **Revisão humana obrigatória para aprendizado que afete preço, regra ou fato comercial**; **preferência inocente do cliente pode ser aprovada automaticamente**. Código e termo **em ajuste** por outro agente (hoje ainda auto-aprova: `server/memory.js:60-62`); descrito em `01`, `02`, `03`, `05`, `07`, `08` | **Decidido pelo dono em 13/12/2026** |
| Q9 | Reembolso, cancelamento e suspensão | **Reembolso proporcional, respeitados os 7 dias do direito de arrependimento do CDC (art. 49)** — ponto **a validar pelo advogado** (o art. 49 trata de contratação fora do estabelecimento comercial; aplicabilidade a contratante pessoa jurídica e contagem a partir do teste: advogado). **Resta:** hipóteses de suspensão/cancelamento, aviso prévio, multa e juros (9-B) | **Decidido pelo dono em 13/12/2026** (proposta); parcial |
| Q10 | Teste gratuito: 7 dias ou 2 meses? o teste inclui WhatsApp? | **7 dias no cadastro aberto (self-service)**; **2 meses somente na proposta comercial assistida pela KodeX** — alinhado em `03-…` §3 e `01-…`; "2 meses" deixa de ser regra geral. **Resta:** se o teste inclui WhatsApp (9-B) | **Decidido pelo dono em 13/12/2026**; parcial |
| Q11 | Logs (aplicação, Docker, Caddy, auditoria) | sem resposta do dono — ver 9-B | — |
| Q12 | Aviso de cookies | **Só política pública; banner somente se o advogado exigir** (`04-…`) | **recomendação da auditoria adotada** |
| Q13 | Domínio e infraestrutura (DuckDNS, Gmail como remetente, datacenter) | sem resposta do dono — ver 9-B | — |
| Q14 | WhatsApp: manter `whatsapp-web.js` ou migrar para API oficial | **Segue no curto prazo, com o risco explícito no contrato** (cláusula nova em `03-…` §8 e `05-…` §8: banimento/instabilidade, sem garantia de disponibilidade, responsabilidade, plano de migração); plano de migração separado em `10-…` (sem implementar). **Resta:** quando migrar (9-B) | **Decidido pelo dono em 13/12/2026**; parcial |
| Q15 | Papéis (oficina controladora × KodeX operadora) e regime de pequeno porte | sem resposta definitiva: os rascunhos **adotam a proposta** (oficina controladora; KodeX operadora e controladora da conta), mas a confirmação é do advogado — ver 9-B | — |
| Q16 | Identificação da KodeX e das oficinas | **Razão social e CNPJ da KodeX virão depois: marcadores `[RAZAO_SOCIAL]` e `[CNPJ]`** em todos os pontos (lista em `11-…`); **oficinas:** coletar razão social/CNPJ no onboarding (campo novo) | **Decidido pelo dono em 13/12/2026** (marcadores); oficinas: **recomendação da auditoria adotada** |
| Q17 | Dados de menores e de terceiros em mídia | **Cláusula nos termos/aviso: não enviar dado sensível/de terceiros sem necessidade** (`03-…` §9; `02-…` §2); menores: `01-…` §12 segue `[A DEFINIR com advogado]` | **recomendação da auditoria adotada** |

## 9-B. Perguntas que continuam abertas

> Somente o que segue **sem resposta** do dono (ou depende do advogado). Cada item traz a recomendação.

**Da auditoria (seção 9):**

| # | O que falta decidir | Recomendação |
|---|---|---|
| Q1 (resto) | Prazo para **clientes e motos sem atividade** (sem serviço ativo) | Prazo **menor** que o dos registros financeiros, configurável por oficina e com modo simulação antes de ligar (o código já tem `retentionInactiveCustomersDays`, mínimo 30 dias — `server/lgpd.js:26-27,41`); número a validar com o advogado |
| Q7 (resto) | **Ciclo de expiração dos backups** (ex.: backups manuais da VPS e backups cifrados) | Ciclo fixo e informado no DPA, de modo que dado expurgado saia dos backups em prazo conhecido; backups cifrados e com validade finita; definir o número junto com a política de backup e o advogado; documentar o procedimento de reaplicar exclusões após restaurar (`server/lgpd.js:15-18`) |
| Q9 (resto) | **Hipóteses de suspensão e cancelamento, aviso prévio, multa/juros/reajuste** (`03-…` §4–5) | Regras simples e explícitas; suspensão por inadimplência e por risco de segurança com aviso; sem multa de rescisão no teste; advogado redige |
| Q10 (resto) | O **teste inclui o módulo WhatsApp?** (o plano de teste padrão não inclui — `server/plans.js:82`) | Teste de 7 dias **sem** WhatsApp (como no código); WhatsApp só na proposta assistida de 2 meses, **com a cláusula de risco já aceita** (`03-…` §8) e orientação sobre o número a usar |
| Q11 | **Logs**: IP/user-agent, retenção de logs e rotação do Docker; Marco Civil | Registrar IP/UA do ator **só onde necessário** (login, exportação, backup, acesso a conversa); prazo de log **a definir com o advogado** (Marco Civil); configurar rotação do Docker |
| Q13 | **Domínio e infraestrutura**: manter DuckDNS e Gmail como remetente? onde fica o datacenter? | Domínio próprio da KodeX e e-mail transacional com DPA **antes de vender**; confirmar o país do datacenter da HostGator (`[A CONFIRMAR]`); o doc. 10 também precisa de domínio HTTPS definitivo para o webhook da API oficial |
| Q14 (resto) | **Quando migrar** para a API oficial (gatilho e prazo) e as 12 perguntas do `10-…` §11 (tipo de parceiro, quem paga a Meta, número/coexistência, mensagens proativas essenciais…) | Executar a **Fase 0** do `10-…` (respostas do dono + confirmação escrita sobre "AI Provider"); migrar oficina a oficina, com **piloto de número novo**; o gatilho sugerido é o primeiro banimento reiterado **ou** a primeira oficina que exigir canal oficial |
| Q15 | **Papéis** (oficina controladora × KodeX operadora) e regime de pequeno porte | Manter a proposta nos rascunhos e **validar com o advogado**, sobretudo porque a KodeX escolhe e configura a IA e a hospedagem (isso pode afastar o enquadramento de "operadora pura") |

**Novas (surgidas depois da auditoria, ainda sem resposta):**

| # | Pergunta | Recomendação |
|---|---|---|
| N1 | **Trocar o padrão do código** de NVIDIA para o provedor homologado e restringir a lista de provedores/chaves permitidos? (alerta 1, seção 4.2) | **Sim**: trocar o padrão e bloquear Gemini gratuito e NVIDIA Trial para dados de clientes (backlog do `09-…`, 4.4); até lá, conferir no Painel mestre o provedor de **cada** oficina |
| N2 | **Titularidade da conta Anthropic**: oficina como titular e pagadora direta (cenário A) ou KodeX repassando (cenário B)? (alerta 2) | **Cenário A**, ou **autorização escrita** da Anthropic (cl. D.4 dos Commercial Terms); cobrar da oficina serviço de gestão, não o consumo |
| N3 | **Pendências com a Anthropic** (6 perguntas do `09-…` 4.2): retenção por escrito, ZDR, cláusulas-padrão da ANPD, suboperadores, aviso de incidente | Enviar as 6 perguntas ao comercial/privacidade da Anthropic e arquivar as respostas; o advogado decide o mecanismo de transferência |
| N4 | **Número e coexistência do WhatsApp**: os números das oficinas estão no WhatsApp comum ou no WhatsApp Business app? (`10-…` §11, pergunta 4) | Levantar por oficina; no piloto da API oficial, usar **número novo**; comunicar a perda de recursos da coexistência (listas de transmissão etc.) |

---

## 10. Fora do escopo desta auditoria

- Qualquer ação em produção/VPS; leitura do `.env` real, do banco real ou de logs reais.
- Conferência do que está **de fato** configurado na produção (provedor de IA, SMTP, gateway de cobrança, Pillar, rotação de logs, firewall, criptografia de disco, backup da VPS).
- Parecer jurídico: base legal definitiva, enquadramento operador/controlador, transferência internacional (mecanismo e cláusulas), regimes especiais, prazos de guarda, termos do WhatsApp/Meta e do provedor de IA, direito de arrependimento, Marco Civil, comunicação de incidente.
- Revisão de segurança completa (pentest, dependências, `npm audit`), RIPD formal e treinamento da equipe.
- Implementação de qualquer mecanismo (reservado ao próximo agente).
- Medição de contraste e leitor de tela no painel autenticado (só foram medidas as telas públicas e rodado o lint estático).
- Teste de usabilidade da Lara em linguagem natural e conteúdo comercial/marketing fora das telas analisadas.

