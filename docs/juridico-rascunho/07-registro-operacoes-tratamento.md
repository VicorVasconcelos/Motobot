> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Registro das Operações de Tratamento (ROPA, LGPD art. 37) enxuto. A KodeX mantém **dois** registros: como **controladora** (Parte A) e como **operadora** em nome das oficinas (Parte B). Bases legais são **sugestões para o advogado confirmar**. Prazos de retenção: o que existe **hoje** no código está descrito; o prazo pretendido é `[A DEFINIR]`.

**Versão:** `[A DEFINIR]` · **Atualizado em:** `[A DEFINIR]` · **Responsável:** `[A DEFINIR — DPO]`

## Parte A — KodeX como controladora

| ID | Atividade | Titulares | Dados | Finalidade | Base legal (sugestão) | Origem | Armazenamento / acesso | Compartilhamento | Transf. internacional | Retenção hoje → pretendida | Segurança (existente) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| A1 | Cadastro e autenticação de usuários do SaaS | donos/gerentes/equipe das oficinas | nome, e-mail, hash de senha, perfil, sessões | acesso ao painel | execução de contrato | titular (`/cadastro` ou criação pelo mestre) | SQLite da oficina (`users`, `sessions`); acesso: usuário, equipe KodeX | VPS; e-mail `[A DEFINIR]` | `[A DEFINIR]` | enquanto a conta existe; sem expurgo → `[A DEFINIR]` | scrypt, sessão por hash, cookie httpOnly/Strict |
| A2 | Gestão de empresas, planos e cobrança | empresas (e MEIs) | nome, slug, telefone/endereço, plano, valores, datas, cobranças | contratar, cobrar | execução de contrato; obrigação legal `[A DEFINIR]` | empresa/KodeX | SQLite do mestre (`workshops`, `platform_charges`, `plans`); equipe KodeX | gateway `[A DEFINIR]` | `[A DEFINIR]` | sem expurgo → `[A DEFINIR]` | acesso só pelo Painel mestre |
| A3 | Comunicação transacional | usuários | e-mail, nome, link de redefinição | boas-vindas e recuperação de senha | execução de contrato | sistema | não armazenado; enviado por SMTP/API | provedor de e-mail `[A DEFINIR]` | `[A DEFINIR]` | não se aplica | link com hash, 30 min |
| A4 | Trilha de auditoria e segurança | usuários e equipe | id do ator, ação, entidade, data/hora (sem IP) | segurança, prestação de contas | legítimo interesse | sistema | tabela `audit` (oficina e mestre) | — | — | sem expurgo → `[A DEFINIR]` | acesso por perfil |
| A5 | Integração Google Agenda (conexão) | contas Google das oficinas | e-mail da conta, refresh token cifrado | espelhar agenda | execução de contrato/consentimento da oficina | oficina | mestre (`gcal_connections`) | Google | provável | até desconectar | AES-256-GCM |
| A6 | Licenciamento "Pillar" (opcional) | empresas | token, contadores agregados | verificar licença | `[A DEFINIR]` | sistema | cache `pillar-cache-<id>.json` | central Pillar | `[A DEFINIR]` | `[A DEFINIR]` | HTTPS |
| A7 | Suporte e contato comercial | contatos | nome, telefone, mensagem | atender | legítimo interesse/contrato | titular | WhatsApp/Instagram da KodeX `[A DEFINIR]` | Meta | sim | `[A DEFINIR]` | — |

## Parte B — KodeX como operadora (por conta de cada oficina)

> A controladora é a oficina; este registro é da KodeX e deve ser **espelhado** no ROPA da oficina `[A DEFINIR — modelo para a oficina]`.

| ID | Atividade | Titulares | Dados | Finalidade (instrução da oficina) | Base legal (da oficina, sugestão) | Origem | Armazenamento / acesso | Suboperadores | Transf. internacional | Retenção hoje → pretendida | Segurança (existente) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| B1 | Cadastro de cliente e moto | clientes finais | nome/telefone, modelo, ano, placa, observações | atendimento, agenda, histórico | execução de contrato/procedimentos preliminares | titular, WhatsApp, atendente | SQLite da oficina (`customers`, `vehicles`); acesso: equipe da oficina e KodeX (mestre/backup) | VPS | `[A DEFINIR]` | **indefinido** (não há exclusão) → `[A DEFINIR]` | banco por oficina; perfis; HTTPS |
| B2 | Atendimento por WhatsApp | clientes finais | telefone, nome, mensagens (≤12.000 car.), mídia (imagem, vídeo, PDF, áudio) | atender e anexar a pedidos | execução de contrato; `[A DEFINIR]` | titular | `messages`, `conversations`, `media` + arquivos em `media/`; sessão do WhatsApp em disco | WhatsApp/Meta (não oficial), VPS | sim (Meta) | **indefinido** → `[A DEFINIR]` | sem cifra em repouso; acesso por perfil |
| B3 | Resposta por IA | clientes finais | últimas 16 mensagens, nome, moto/placa, agenda, orçamentos, OS, reservas, memória aprovada, conhecimento geral | responder e agendar | execução de contrato / legítimo interesse `[A DEFINIR]` | sistema | enviado ao provedor; não guardado pelo MotoBot além das mensagens | **provedor de IA `[A DEFINIR]`** | provável | pelo provedor `[A DEFINIR]` | HTTPS; chave cifrada |
| B4 | Consentimento do atendimento automatizado | clientes finais | status, versão do termo, datas | comprovar ciência/aceite | consentimento / cumprimento de dever de transparência `[A DEFINIR]` | titular (link ou resposta "1") | `customer_consents`; auditoria | VPS | — | indefinido → `[A DEFINIR]` | token de uso único cifrado; 24 h |
| B5 | Pré-cadastro pela Lara | clientes finais | nome, modelo, ano, placa opcional; status `offered/declined/confirmed` | agilizar agendamento | consentimento (SIM/CONFIRMAR) | titular | `customer_profiles`, `customers`, `vehicles` | provedor de IA (extração) | provável | indefinido | confirmação explícita |
| B6 | Memória e aprendizado da Lara | clientes finais | fatos não sensíveis (≤400 car.), sugestões, lições redigidas | personalizar atendimento | **consentimento** | titular/IA | `customer_memories`, `knowledge_candidates`, `workshop_knowledge`, `learning_reviews`; revisão humana (individuais) | provedor de IA (contexto) | provável | até apagar/revogar → `[A DEFINIR]` | filtros de dado sensível; aprovação humana |
| B7 | Agenda, orçamentos, OS, estoque, pagamentos registrados | clientes finais | datas, serviços, descrição, valores, forma de pagamento | executar e comprovar o serviço | execução de contrato; obrigação legal/exercício de direitos `[A DEFINIR]` | oficina/titular | tabelas `appointments`, `quotes`, `orders`, `reservations`, `oil_changes`, `service_flows` | Google Agenda (se ligado) | provável | indefinido → `[A DEFINIR]` | perfis |
| B8 | Promoções por WhatsApp | clientes finais | opt-in (`marketing`, `source`, data), campanhas e destinatários | divulgar ofertas | **consentimento** | titular | `contact_preferences`, `campaigns`, `campaign_recipients` | WhatsApp/Meta | sim | indefinido | só envia a quem aceitou; `SAIR` |
| B9 | Exportação e backup a pedido | clientes finais e usuários | dados da oficina (JSON; SQLite completo no mestre) | portabilidade, continuidade | instrução da oficina / contrato | sistema | arquivo baixado (temporário no servidor; cópia fica com quem baixou) | — | — | arquivo local fora do controle do sistema | auditoria `business_export`/`database_backup` |
| B10 | Suporte técnico e administração | clientes finais e usuários | acesso eventual a dados via Painel mestre e VPS | suporte, segurança | execução de contrato | — | Painel mestre; VPS (SSH) | VPS | `[A DEFINIR]` | — | trilha parcial (ver 00-auditoria §2.4) |

## Pendências para completar este registro
1. Confirmar provedores reais (IA, e-mail, cobrança, hospedagem, DNS).
2. Definir prazos de retenção por categoria (perguntas Q1/Q2 da auditoria).
3. Definir base legal final por finalidade com o advogado.
4. Avaliar necessidade de RIPD (IA e dados de conversa) com o advogado.
5. Atualizar a cada novo fornecedor, módulo ou finalidade.
