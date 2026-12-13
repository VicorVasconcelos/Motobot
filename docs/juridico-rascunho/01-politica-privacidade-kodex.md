> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Não publicar. Campos `[A DEFINIR]` dependem de decisão do dono/advogado; marcadores `[EM_MAIÚSCULAS]` (ex.: `[RAZAO_SOCIAL]`, `[CNPJ]`, `[CANAL_PRIVACIDADE]`) são dados que faltam e estão listados em `11-pontos-de-preenchimento.md`. Os fatos descritos vêm do código do MotoBot (branch `melhorias-lara`) e das decisões do dono de 13/12/2026; a auditoria completa está em `00-auditoria-lgpd.md`. Itens marcados **(em implementação)** são mudanças aprovadas que outro agente está fazendo no código: só valem como fato depois de entregues e testadas; as páginas públicas só serão publicadas depois da revisão do advogado.

# Política de Privacidade — MotoBot (KodeX Software House)

**Versão:** `[VERSAO]` · **Vigência:** `[DATA_VIGENCIA]`

## 1. Quem somos e como falar conosco

- **Controladora** (dados de quem usa o MotoBot e das empresas contratantes): `[RAZAO_SOCIAL]` (KodeX Software House), CNPJ `[CNPJ]`, endereço `[ENDERECO_KODEX]`.
- **Encarregado pelo tratamento de dados (DPO):** `[ENCARREGADO]` — **Victor Vasconcelos (KodeX)**, por decisão do dono em 13/12/2026 (nomeação formal a validar com o advogado). **Canal do titular (dedicado a privacidade):** `[CANAL_PRIVACIDADE]` (e-mail a criar).
- Contato comercial hoje divulgado nas telas: WhatsApp e Instagram da KodeX (`server/contact.js`), sem e-mail de privacidade — o canal acima passa a ser o canal oficial para assuntos de dados pessoais.

## 2. A quem esta política se aplica

Esta política trata de **dois papéis diferentes** da KodeX:

1. **Como controladora**: dados das pessoas e empresas que criam conta e usam o painel do MotoBot (donos, gerentes e equipe das oficinas) e dos administradores da KodeX.
2. **Como operadora**: dados dos **clientes finais das oficinas** (nome, telefone, moto, placa, conversas de WhatsApp). Nesse caso, **a oficina é a controladora** e decide o que fazer com esses dados; a KodeX trata **conforme as instruções da oficina**. Se você é cliente de uma oficina, leia o aviso de privacidade **da oficina** e, para exercer seus direitos, fale primeiro com ela. Pedidos que cheguem por engano a `[CANAL_PRIVACIDADE]` serão encaminhados à oficina responsável `[A DEFINIR — prazo e forma do encaminhamento]`.

## 3. Dados que tratamos como controladora

| Dado | De quem | Para quê | Base legal `[A DEFINIR com advogado]` |
|---|---|---|---|
| Nome, e-mail, senha (guardada **somente em forma de hash**) | pessoa que cria a conta ou é cadastrada no painel | criar e proteger o acesso, recuperar senha, enviar e-mail de boas-vindas | execução de contrato / procedimentos preliminares |
| Nome da empresa, endereço de acesso (`/w/<nome>`), telefone e endereço comerciais, plano, valores, datas de adesão e de fim do teste (**7 dias** no cadastro aberto; **2 meses** só em proposta comercial assistida pela KodeX — ver `03-…` §3), cobranças e recebimentos | empresa contratante | contratar, liberar o acesso, cobrar | execução de contrato; obrigação legal (fiscal) `[A DEFINIR]` |
| Registro de ações no sistema (quem fez o quê e quando; sem endereço IP hoje) | usuários | segurança, auditoria e suporte | legítimo interesse `[A DEFINIR]` |
| Aceite dos Termos de Uso e desta Política no cadastro: versão, data/hora e texto exibido (com identificação mínima do dispositivo, ex.: endereço IP truncado — `server/lgpd.js:23-24`) **(implementado atrás da flag `LGPD_TOOLS`, desligada até o dono mandar ligar; `server/lgpd-schema.js:7`)** | quem cria a conta | comprovar o aceite | execução de contrato / exercício regular de direitos `[A DEFINIR com advogado]` |
| Dados de sessão (cookie de sessão) | usuários | manter você conectado | estritamente necessário |
| Informações de suporte que você nos enviar | contato | atender o pedido | `[A DEFINIR]` |
| Contadores agregados de uso (somente se a integração de licenciamento "Pillar" estiver ativa: vendas, atendimentos e nº de mensagens) | empresa | verificar licença | `[A DEFINIR — confirmar se está em uso]` |

Não usamos analytics, pixels, redes de anúncio, fontes ou vídeos de terceiros nas páginas do MotoBot (ver Política de Cookies).

## 4. Com quem compartilhamos (suboperadores e fornecedores)

Lista **baseada no código** (confirmar o que está efetivamente em produção antes de publicar):

| Fornecedor | Finalidade | Observação |
|---|---|---|
| Hospedagem em servidor virtual (VPS) — `[A DEFINIR — confirmar: HostGator]` | hospedar o sistema e os dados | país do datacenter `[A DEFINIR]` |
| Provedor de inteligência artificial — **Anthropic PBC (API Claude)**, conforme informado pelo dono (produção) `[CONFIRMAR no painel mestre antes de publicar]` | gerar as respostas da assistente virtual "Lara" e extrair nome/moto/placa no pré-cadastro | recebe até 16 mensagens recentes, nome do cliente, moto/placa/ano, agenda, orçamentos/ordens, memória aprovada e dados comerciais da oficina; **não recebe o telefone do cliente nem fotos/áudios/PDF**. Contrato: DPA incorporado aos Commercial Terms da Anthropic; **a Anthropic se obriga a não treinar modelos com o conteúdo enviado por API** (termos públicos consultados em 12–13/12/2026 — `09-provedor-ia-dpa-alternativas.md`); retenção padrão com exclusão automática em até 30 dias segundo a Central de Privacidade da Anthropic (há divergência entre páginas da própria Anthropic — **confirmar por escrito**); retenção zero (ZDR) só por contrato `[A DEFINIR]`. Processamento nos **Estados Unidos e/ou global** (sem região Brasil na API direta) — ver item 6 |
| WhatsApp / Meta (via WhatsApp Web) | enviar e receber mensagens | ver aviso sobre o canal no item 5 |
| Google (Agenda Google, opcional, por oficina) | espelhar agendamentos | só se a oficina conectar |
| Provedor de e-mail — `[A DEFINIR — confirmar provedor SMTP/API]` | e-mails de boas-vindas e de redefinição de senha | — |
| Serviço de cobrança — `[A DEFINIR — o código não nomeia gateway]` | link de pagamento | só dados da empresa e do valor |
| Serviço de nomes de domínio — `[A DEFINIR — confirmar DuckDNS]` | resolver o endereço do sistema | não recebe o conteúdo das requisições |

Também podemos compartilhar dados por **obrigação legal** ou ordem de autoridade `[A DEFINIR com advogado]`.

## 5. Sobre o canal WhatsApp

**Decisão do dono (13/12/2026):** o canal WhatsApp segue, no curto prazo, com a integração **não oficial** (`whatsapp-web.js`), e o **risco é declarado** ao contratante e ao cliente final: o serviço pode ser interrompido ou limitado, o número da oficina pode ser bloqueado ou banido pelo WhatsApp/Meta, **não há garantia de disponibilidade do canal**, e as mensagens passam pela infraestrutura da Meta conforme os termos do WhatsApp. A KodeX mantém um **plano de migração para a API oficial** do WhatsApp Business (`10-plano-migracao-whatsapp-oficial.md`, separado; **nada foi implementado**). Cláusulas contratuais correspondentes: `03-termos-de-uso-saas.md` §8 e `05-contrato-operador-dpa-modelo.md` §8. `[A DEFINIR com advogado — texto final de transparência]`

## 6. Transferência internacional

Alguns fornecedores (inteligência artificial, Google, WhatsApp/Meta e, possivelmente, hospedagem) podem tratar dados fora do Brasil. O provedor de IA (Anthropic) processa nos **Estados Unidos e/ou globalmente**; o DPA da Anthropic prevê cláusulas-padrão da União Europeia/Reino Unido/Suíça e o texto lido **não menciona a LGPD nem as cláusulas-padrão da ANPD** (Resolução CD/ANPD nº 19/2024) — **pendência jurídica a validar** pelo advogado: qual mecanismo do art. 33 da LGPD será usado e se a Anthropic o aceita (`09-…`, seção 4.2). `[A DEFINIR com advogado — mecanismo de transferência e cláusulas]`

## 7. Por quanto tempo guardamos

> **PROPOSTA do dono (13/12/2026), a validar pelo advogado** — não é prazo legal confirmado. Hoje o sistema **não apaga automaticamente** dados pessoais (exceto sessões e links temporários); as rotinas de retenção/expurgo e de exclusão **existem no código atrás da flag `LGPD_TOOLS` (desligada até o dono mandar ligar)** — `server/lgpd.js`, `server/lgpd-master.js`; até lá, a exclusão é manual.

| Dado | Prazo proposto | Observação |
|---|---|---|
| Conta de usuário | enquanto a conta existir; depois, na exclusão da empresa (ver última linha) | |
| Conversas (mensagens e mídia associada) dos clientes finais das oficinas | **12 meses** | prazo configurável por oficina (`retentionMessagesDays`/`retentionMediaDays`, mínimo técnico de 30 dias — `server/lgpd.js:25-27`); a oficina é a controladora desses dados |
| **Registros financeiros** (cobranças da mensalidade, recebimentos; e, na oficina, orçamentos/OS/pagamentos) | **5 anos** | fundamento legal do prazo a confirmar pelo advogado (fiscal/garantia/prescrição) |
| Registro de ações (auditoria) | `[A DEFINIR com advogado]` | a rotina de expurgo só remove eventos técnicos de falha, nunca pagamento/consentimento/exclusão (`server/lgpd.js:33-39`) |
| Backups | `[A DEFINIR — ciclo de expiração]`; backups passam a ser **cifrados** **(em implementação)** | |
| Após a saída da empresa (cancelamento/encerramento) | **exportação completa + carência de 30 dias** e, depois, **expurgo** (exceto o que a lei obrigar a guardar, ex.: registros financeiros) | carência de 30 dias é o padrão do código (`LGPD_ERASE_GRACE_DAYS`, mínimo 7 — `server/lgpd.js:20-22`) |

## 8. Segurança

Medidas que existem hoje, descritas sem exagero: conexão HTTPS em produção; senhas protegidas por algoritmo de *hash* com sal (scrypt); sessões por cookie `httpOnly`; chaves de API e tokens guardados cifrados; bancos de dados separados por oficina; limites de tentativas de login; registro das ações administrativas. **Aprovadas e em implementação (não afirmar como existentes até a entrega):** backup **cifrado** e **chave mestre guardada fora do volume dos dados e dos backups**; melhorias de acessibilidade das telas. `[A DEFINIR — acrescentar apenas medidas que a KodeX confirmar: criptografia de disco, controle de acesso à VPS]`

## 9. Seus direitos (LGPD, art. 18)

Você pode pedir: confirmação do tratamento, acesso, correção, anonimização/bloqueio/eliminação de dados desnecessários ou tratados em desconformidade, portabilidade, informação sobre compartilhamento, informação sobre a possibilidade de não consentir e revogação de consentimento, quando aplicável. Como pedir: escreva para `[CANAL_PRIVACIDADE]` (encarregado: `[ENCARREGADO]`); prazo de resposta: `[PRAZO_RESPOSTA_TITULAR]`. Se você é cliente final de uma oficina, dirija o pedido à oficina (controladora). Os recursos técnicos de exportação e exclusão por titular existem atrás da flag `LGPD_TOOLS` (desligada); enquanto estiver desligada, o atendimento é manual.

## 10. Decisões automatizadas e IA

A assistente virtual "Lara" usa inteligência artificial para conversar. **O aviso de que se trata de IA no texto da própria Lara (primeira mensagem, convite e página do termo) está aprovado e em implementação** (`08-aviso-ia-transparencia.md`). Serviços com conferência de estoque passam por **confirmação humana**; você pode pedir atendimento humano a qualquer momento.

**Memória e aprendizado da Lara (regra decidida em 13/12/2026; código e termo em ajuste — em implementação):** o que a Lara aprende e que **afete preço, regra ou fato comercial** da oficina **só passa a valer depois de revisão humana obrigatória** (uma pessoa da equipe aprova ou rejeita); uma **preferência simples do cliente** (por exemplo, forma de tratamento ou horário preferido) pode ser aprovada automaticamente. Nada disso é compartilhado entre oficinas. O cliente pode ver e apagar a memória pelo WhatsApp (`VER MEMÓRIA`, `APAGAR MEMÓRIA`, `REVOGAR AUTORIZAÇÃO`).

**Treino:** a KodeX não treina modelos com as conversas; o provedor de IA contratado se obriga, nos termos do contrato de API, a não treinar com o conteúdo enviado (`09-…`) — `[A DEFINIR com advogado — confirmar por escrito com o provedor; direito de revisão, art. 20]`. A KodeX pretende **não usar níveis gratuitos ou de teste** de provedores de IA para dados de clientes; **hoje o código não impede isso** (o padrão para empresas novas é NVIDIA e a chave é por oficina — `server/db.js:13`; lista de provedores permitidos é backlog, ainda não implementado — `09-…`, seção 4.4). `[A DEFINIR — decisão do dono sobre trocar o padrão]`

## 11. Cookies e armazenamento local

Ver `04-politica-cookies.md`.

## 12. Crianças e adolescentes

O MotoBot é destinado a empresas e seus clientes adultos. `[A DEFINIR com advogado]`

## 13. Incidentes

Em caso de incidente de segurança que possa acarretar risco ou dano relevante, comunicaremos a ANPD e os titulares afetados nos termos e prazos da regulamentação vigente `[A DEFINIR com advogado]`. Plano interno: `06-plano-resposta-incidente.md`.

## 14. Alterações

Mudanças relevantes serão informadas com antecedência `[A DEFINIR]` e a versão em vigor ficará disponível em `[URL_PUBLICA]` (páginas públicas aprovadas, atrás de flag; **só publicadas depois da revisão do advogado**).
