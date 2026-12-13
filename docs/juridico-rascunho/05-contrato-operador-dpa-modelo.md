> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Modelo de contrato de tratamento de dados entre **Controladora (Oficina)** e **Operadora (KodeX)**. Não é parecer jurídico. Não assinar sem revisão. Itens `[A DEFINIR]` precisam de decisão; marcadores `[EM_MAIÚSCULAS]` são dados que faltam (ver `11-pontos-de-preenchimento.md`). As descrições técnicas vêm do código (branch `melhorias-lara`; conferido em 13/12/2026), do mapa em `00-auditoria-lgpd.md`, do estudo do provedor de IA em `09-provedor-ia-dpa-alternativas.md` e das decisões do dono de 13/12/2026. Itens **(em implementação)** estão aprovados e sendo feitos por outro agente: não afirmar como existentes antes da entrega.

# Contrato de Tratamento de Dados Pessoais (DPA) — modelo

**Controladora:** `{razão social da oficina}`, CNPJ `{CNPJ da oficina}`, endereço `{endereço da oficina}`, representante `[A DEFINIR]`, contato de privacidade `{canal do titular da oficina}`.
**Operadora:** `[RAZAO_SOCIAL]` (KodeX Software House), CNPJ `[CNPJ]`, endereço `[ENDERECO_KODEX]`, encarregado `[ENCARREGADO]` (Victor Vasconcelos), canal de privacidade `[CANAL_PRIVACIDADE]`.
**Contrato principal:** Termos de Uso do MotoBot (`03-…`), versão `[VERSAO]`. Este DPA integra o contrato principal.

## 1. Definições
Termos da Lei nº 13.709/2018 (LGPD): dados pessoais, titular, controlador, operador, suboperador, tratamento, incidente de segurança, ANPD. `[A DEFINIR com advogado]`

## 2. Objeto, natureza e finalidade
2.1. A Operadora fornece o software MotoBot como serviço e, nessa atividade, trata dados pessoais **em nome da Controladora**, **somente** para: (a) hospedar e disponibilizar o painel e os bancos da Oficina; (b) operar o atendimento por WhatsApp e a assistente virtual; (c) agenda, orçamentos, ordens de serviço, estoque e campanhas; (d) suporte, segurança e backup do serviço; (e) exportação e exclusão previstas neste contrato.
2.2. Duração: a do contrato principal, mais o prazo de devolução/exclusão (cláusula 12).

## 3. Dados e titulares
| Categoria de titulares | Dados | Observação |
|---|---|---|
| Clientes finais da Oficina | nome (ou telefone), telefone/WhatsApp, modelo/ano/**placa** da moto, observações, mensagens de WhatsApp, fotos/vídeos/PDF/áudios enviados, agendamentos, orçamentos, ordens, reservas, forma de pagamento, aceites e preferências, memória individual (com consentimento; ver 4.2) | pode haver dado sensível ou de terceiros por iniciativa do titular em campos livres e mídia |
| Usuários da Oficina | nome, e-mail, perfil, hash de senha, sessões, ações auditadas | a KodeX é controladora independente dos dados de **conta/segurança** (ver Política de Privacidade da KodeX) |
`[A DEFINIR — confirmar categorias com a Oficina]`

## 4. Obrigações da Operadora
4.1. Tratar os dados apenas conforme **instruções documentadas** da Controladora (este contrato, o uso do painel e instruções escritas), e informar se uma instrução violar a LGPD.
4.2. **Não** tratar os dados para finalidade própria, **nem para treinar, ajustar ou melhorar modelos de IA** (da Operadora, do provedor ou de terceiros). O conhecimento geral aprendido pela assistente permanece **dentro da Oficina** e não é compartilhado com outras oficinas `[A DEFINIR com advogado — confirmar enquadramento]`. **Memória e aprendizado (regra decidida em 13/12/2026; código e termo em ajuste — em implementação):** o aprendizado que **afete preço, regra ou fato comercial** só passa a valer após **revisão humana obrigatória** (pessoa da equipe da Controladora ou da Operadora); uma **preferência simples do cliente** (ex.: forma de tratamento) pode ser aprovada automaticamente. Na data desta revisão, o código ainda aprovava automaticamente o conhecimento geral (`server/memory.js:60-62`).
4.3. Garantir confidencialidade das pessoas autorizadas.
4.4. Manter isolamento lógico: **um banco de dados por Oficina**; acesso do Painel mestre restrito à equipe KodeX.
4.5. Registrar as ações administrativas (trilha de auditoria). `[HOJE a trilha não registra IP nem leituras — ver 00-auditoria §2.4 e M7]`
4.6. Manter registro das operações de tratamento (`07-…`).

## 5. Medidas de segurança (somente o que existe — revisar antes de assinar)
Em produção: HTTPS obrigatório; senhas com *hash* scrypt e sal; sessões por token aleatório guardado só como *hash*, cookie `httpOnly`/`SameSite=Strict`/`Secure`; chaves de IA, tokens de consentimento e tokens do Google **cifrados** (AES-256-GCM); bancos separados por Oficina; limite de tentativas e verificação de origem; cabeçalhos de segurança e CSP; perfis de acesso por função; auditoria de ações administrativas.
**Aprovado e em implementação (só afirmar depois da entrega):** backup **cifrado** e **chave mestre guardada fora do volume dos dados e dos backups**; aceite do cliente final **somente antes de gravar dados** (o cliente deixa de ser gravado antes do aceite); aviso de IA no texto da assistente; melhorias de acessibilidade.
**Não prometer (hoje não existe):** criptografia do banco/mídia/sessão do WhatsApp em repouso; backup automático e restauração testados; registro de acesso com IP; política de retenção automática ligada (existe atrás da flag `LGPD_TOOLS`, desligada). `[A DEFINIR — plano e prazos para implementar, ou ajustar a redação]`

## 6. Suboperadores
6.1. A Controladora **autoriza** os suboperadores abaixo `[A DEFINIR — confirmar cada um; só preencher o que estiver em uso]`:

| Suboperador | Finalidade | Dados | País/transferência |
|---|---|---|---|
| `[A DEFINIR — hospedagem VPS; indício: HostGator]` | hospedagem | todos | `[A DEFINIR]` |
| **Anthropic PBC** (API Claude) `[confirmar razão social, endereço e CNPJ/ID fiscal no contrato vigente e confirmar que é o provedor em produção — informação do dono, não verificável pelo código]` — acesso por chave de API `[da oficina ou da KodeX — A DEFINIR, ver 6.5]`; DPA e Commercial Terms da Anthropic | gerar as respostas da assistente virtual; extrair nome/moto/placa no pré-cadastro; sugerir texto de campanha | até 16 mensagens recentes do atendimento, nome do cliente, moto/placa/ano, agenda, orçamentos/ordens de serviço, memória aprovada e dados comerciais da oficina (**sem telefone do cliente, sem mídia**); **sem uso para treino**; retenção `[A DEFINIR — até 30 dias / ZDR]` | **Estados Unidos e/ou processamento global** (a Anthropic não oferece região Brasil na API direta); mecanismo de transferência: `[A DEFINIR — cláusulas-padrão ANPD/SCC, a confirmar com a Anthropic]` — **pendência jurídica** (ver cláusula 7) |
| WhatsApp/Meta (via WhatsApp Web, integração **não oficial**) | canal de mensagens | telefone, nome de exibição, mensagens e mídia | Meta; `[A DEFINIR]` |
| Google (Agenda, **opcional**) | espelhar agenda | nome do cliente, moto/placa, serviço, observações | `[A DEFINIR]` |
| `[A DEFINIR — provedor de e-mail]` | e-mails de conta | e-mail e nome do usuário | `[A DEFINIR]` |
| `[A DEFINIR — gateway de cobrança, se houver]` | cobrança da mensalidade | dados da empresa e valor | `[A DEFINIR]` |
| `[A DEFINIR — DNS/domínio; indício: DuckDNS]` | resolução de nome | — | `[A DEFINIR]` |

> **Alternativa (só se o dono mudar de provedor):** Google Cloud (Vertex AI / modelos Claude gerenciados pelo Google), Google Cloud DPA, região `southamerica-east1` `[confirmar em qual local ocorre o processamento do modelo]` — `09-…`, seção 5.2.

6.2. Aviso de troca/inclusão de suboperador: `[A DEFINIR — ex.: 30 dias]`; direito de objeção fundamentada e, persistindo o impasse, rescisão sem multa `[A DEFINIR]`. (Referência: o DPA da Anthropic dá 15 dias de objeção a novos suboperadores — `09-…`.)
6.3. A Operadora impõe aos suboperadores obrigações equivalentes `[A DEFINIR — verificar contratos reais]`. Quanto ao provedor de IA, a Operadora responde perante a Controladora pelos atos do suboperador, na forma da lei `[A DEFINIR com advogado]`.
6.4. **Cláusulas do provedor de IA (texto-base do `09-…`, seção 5.1, para o advogado adaptar):**
 (a) **Finalidade e instruções** — o provedor trata os dados só para processar a solicitação e devolver a resposta; é vedado uso para outras finalidades do provedor ou da Operadora.
 (b) **Proibição de treinamento** — dados pessoais e conteúdo das conversas **não podem** ser usados para treinar, ajustar ou melhorar modelos do provedor, da Operadora ou de terceiros. A Operadora usa apenas serviços/chaves em que o provedor se obriga contratualmente a não treinar com o conteúdo enviado por API e **não usa níveis gratuitos ou de teste** que permitam uso do conteúdo para treino ou revisão humana `[A DEFINIR: verificação técnica periódica]`. **Alerta:** hoje o código não impede isso — o padrão de empresas novas é NVIDIA (`server/db.js:13`; `server/botkeys.js:41`) e a chave é por oficina (pode ser Gemini gratuito); lista permitida de provedores é backlog (`09-…`, 4.4), **não implementada**.
 (c) **Retenção** — o provedor exclui entradas e saídas em até `[A DEFINIR — hoje: 30 dias segundo a Central de Privacidade da Anthropic; há divergência com a documentação da plataforma; ZDR sob contrato]`, ressalvadas hipóteses legais e de prevenção a abusos (a Anthropic informa retenção maior para conteúdo sinalizado como violação). Retenção zero (ZDR), se a Controladora exigir: `[A DEFINIR: prazo, custo e responsável pelo pedido; o ZDR é habilitado por organização]`.
 (d) **Minimização e transparência** — a Operadora envia só o necessário; a Controladora informa o cliente final que o atendimento é feito por **assistente virtual com IA** e oferece atendimento humano (`08-…`).
 (e) **Incidente** — ver cláusula 10 (o provedor se obriga a notificar a Operadora em até 48 h, segundo o DPA da Anthropic).
 (f) **Eliminação** — no término, a Operadora solicita a exclusão no provedor e elimina as chaves de API da oficina em `[A DEFINIR]`; o provedor exclui em até 30 dias após o término do contrato dele.
6.5. **Chave de API e custos** `[A DEFINIR — cenário A: a Oficina é titular da conta no provedor, aceita os termos dele e paga diretamente (recomendado); cenário B: a KodeX é titular e repassa o consumo]`. **Alerta contratual:** os Commercial Terms da Anthropic proíbem "revender os Services" sem aprovação expressa (cl. D.4). No cenário B, a KodeX **só** deve cobrar consumo de IA depois de **autorização por escrito da Anthropic** ou contrato de revenda; no cenário A, cobrar apenas serviço de gestão. A Operadora e a Controladora devem cumprir a Usage Policy do provedor (inclusive informar que o usuário conversa com IA). Se a KodeX escolhe o provedor e os meios essenciais, o enquadramento de "operadora pura" deve ser revisto pelo advogado (`00-…`, 2.6).

## 7. Transferência internacional
Algumas operações ocorrem **fora do Brasil**: o provedor de IA (Estados Unidos e/ou global), Google e Meta e, possivelmente, a hospedagem. **Pendência jurídica a validar pelo advogado:** o DPA da Anthropic traz cláusulas-padrão da União Europeia/Reino Unido/Suíça e o texto lido **não menciona a LGPD nem as cláusulas-padrão da ANPD** (Resolução CD/ANPD nº 19/2024, que fixou prazo de 12 meses para adequar contratos, segundo o `09-…`); é preciso definir o mecanismo do art. 33 da LGPD, confirmar se a Anthropic o aceita e informar a Controladora, mediante solicitação, o necessário à avaliação do risco. Mecanismo e cláusulas: `[A DEFINIR com advogado]`.

## 8. Canal WhatsApp não oficial (cláusula de risco; decisão do dono em 13/12/2026)
8.1. A Controladora declara ciência de que o canal usa integração **não oficial** (WhatsApp Web automatizado, `whatsapp-web.js`), **não** autorizada pela Meta, sujeita a **bloqueio, banimento, limitação ou instabilidade** a qualquer tempo, inclusive por mudança do WhatsApp Web.
8.2. A Operadora **não garante** a disponibilidade nem a continuidade do canal, e **não responde** por bloqueio, banimento ou perda de número/conversas decorrentes de ato do WhatsApp/Meta ou do uso do número em desacordo com os termos do WhatsApp `[A DEFINIR com advogado — limites e teto de responsabilidade]`. A Controladora responde pelo conteúdo enviado, pela escolha do número e pelo consentimento dos clientes para promoções.
8.3. **Plano de migração:** a Operadora mantém plano de migração para a API oficial do WhatsApp Business, em documento separado e **ainda não implementado** (`10-plano-migracao-whatsapp-oficial.md`); a migração pode exigir número novo ou coexistência (conforme o aplicativo em uso), templates aprovados para mensagens fora da janela de 24 h e custo por mensagem cobrado pela Meta, em geral à Controladora. Prazo, gatilho, aviso prévio e divisão de custos: `[A DEFINIR com advogado e pelo dono]`.
8.4. **Efeito sobre dados pessoais:** a sessão do WhatsApp (credenciais da conta) fica em disco na VPS; um incidente com ela é tratado conforme a cláusula 10 e o `06-…`; na migração para a API oficial, a Meta passa a ser suboperadora pela API (atualizar a tabela 6.1).

## 9. Direitos dos titulares
9.1. A Controladora é responsável por responder aos titulares. A Operadora a **assiste** com meios técnicos disponíveis, no prazo `[PRAZO_RESPOSTA_TITULAR]` (a Operadora, a pedido da Controladora; canal: `[CANAL_PRIVACIDADE]`).
9.2. Hoje o sistema oferece: consulta/apagamento da memória individual e revogação do aceite pelo próprio titular no WhatsApp; exportação JSON de dados de negócio; edição de nome/observações. **Implementados atrás da flag `LGPD_TOOLS` (desligada até o dono mandar ligar):** registro de consentimento com versão, hash e cópia do texto (`server/lgpd-schema.js:7`), exportação e exclusão/anonimização **por titular** (`/api/lgpd/customers/:id/export` e `/erase` — `server/lgpd.js:501-506`), registro de solicitações (`lgpd_requests`) e retenção configurável. **Com a flag desligada, não há** exportação por titular nem exclusão de cliente, mensagens e mídia no uso normal. `[A DEFINIR — até o dono ligar a flag, procedimento manual da KodeX, prazo e custo]`
9.3. Pedidos recebidos diretamente pela Operadora serão repassados à Controladora em `[A DEFINIR]`.

## 10. Incidentes de segurança
10.1. A Operadora comunicará a Controladora **sem demora injustificada** e em até `[PRAZO_INCIDENTE_OFICINA]` após tomar ciência de incidente que afete dados da Controladora, com as informações disponíveis (natureza, dados e titulares afetados, medidas adotadas, contato), inclusive os incidentes notificados pelo provedor de IA (que se obriga a notificar a Operadora em até 48 h, segundo o DPA da Anthropic).
10.2. A Controladora decide e conduz a comunicação à ANPD e aos titulares, nos termos e prazos da regulamentação vigente `[A DEFINIR com advogado]` (o `09-…` registra que a ANPD indica hoje **3 dias úteis** para o controlador comunicar — Res. CD/ANPD nº 15/2024; **o advogado confirma o prazo atual**); a Operadora coopera.
10.3. Procedimento interno da Operadora: `06-plano-resposta-incidente.md`.

## 11. Auditoria e informações
A Operadora fornece informações necessárias para demonstrar conformidade e permite auditorias razoáveis `[A DEFINIR — frequência, custos, confidencialidade]`.

## 12. Término: devolução, carência e exclusão
> **PROPOSTA do dono (13/12/2026), a validar pelo advogado.**

12.1. No término ou a pedido, a Operadora **devolve** os dados em formato `[A DEFINIR — JSON/CSV/SQLite + mídia]` (**exportação completa**) e concede **carência de 30 dias** para a Controladora baixá-la. **Depois da carência, elimina** os dados, incluindo a sessão do WhatsApp e a conexão Google (revogação do token), **salvo guarda exigida por lei** (por exemplo, registros financeiros — proposta de **5 anos**, a validar). O padrão técnico da carência é de 30 dias, nunca inferior a 7 (`server/lgpd.js:20-22`).
12.2. **Retenção durante o contrato (proposta):** conversas (mensagens e mídia associada) **12 meses**; registros financeiros **5 anos**; a Controladora pode instruir prazos diferentes `[A DEFINIR]`. A rotina automática existe atrás da flag `LGPD_TOOLS` (desligada).
12.3. Backups: eliminados no ciclo de `[A DEFINIR]`; backups passam a ser **cifrados** (**em implementação**). Restaurar um backup antigo pode **reintroduzir dados já apagados**; o procedimento de reaplicação das exclusões após restauração é `[A DEFINIR pelo dono]` (`server/lgpd.js:15-18`).
12.4. Certificado de exclusão: `[A DEFINIR]` (o sistema, com a flag ligada, grava registro imutável da exclusão da empresa — `lgpd_tenant_erasures`, `server/lgpd-schema.js:22`).
12.5. `[HOJE NÃO EXISTE no uso normal mecanismo de exportação completa nem de exclusão de empresa — existem atrás da flag LGPD_TOOLS, desligada; até ligá-la, a Operadora executa manualmente (00-auditoria, M5)]`

## 13. Obrigações da Controladora
Informar os titulares; ter base legal; usar o consentimento colhido pelo sistema; não inserir dados excessivos; manter usuários e senhas seguros; comunicar a Operadora de instruções e de pedidos de titulares; não usar o sistema para finalidade ilícita; **revisar, quando solicitada, as propostas de aprendizado da assistente que afetem preço, regra ou fato comercial** (4.2); usar número e conteúdo de WhatsApp conforme a cláusula 8; não usar chaves de IA gratuitas ou de teste.

## 14. Responsabilidade e indenização
`[A DEFINIR com advogado]`

## 15. Lei aplicável e foro
`[FORO]` `[A DEFINIR com advogado]`

**Assinaturas:** `[A DEFINIR]` · Local e data: `[A DEFINIR]`
