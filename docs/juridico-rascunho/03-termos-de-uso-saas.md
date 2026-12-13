> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Não publicar. Descreve o serviço **como o código se comporta hoje** e as decisões do dono de 13/12/2026; o que ainda depende de decisão está como `[A DEFINIR]`; dados que faltam são marcadores `[EM_MAIÚSCULAS]` (ver `11-pontos-de-preenchimento.md`). Não prometer o que o sistema ainda não faz (marcado como "[HOJE NÃO EXISTE]"). Itens **(em implementação)** estão aprovados e sendo feitos por outro agente.

# Termos de Uso — MotoBot (SaaS)

**Versão:** `[VERSAO]` · **Vigência:** `[DATA_VIGENCIA]`
**Contratada:** `[RAZAO_SOCIAL]` (KodeX Software House), CNPJ `[CNPJ]`, endereço `[ENDERECO_KODEX]`. **Contratante:** a empresa/oficina que cria a conta ("Oficina").

## 1. Objeto

Acesso, por assinatura, ao software **MotoBot**: painel de gestão de oficina (clientes, motos, agenda, orçamentos, ordens de serviço, estoque, campanhas) e assistente virtual de atendimento por WhatsApp ("Lara"), conforme os **módulos do plano** contratado (inbox, agenda, oficina, estoque, manutenção, campanhas, indicadores, IA, WhatsApp, exportação). Os módulos e limites (ex.: número de usuários e de bots) dependem do plano e podem ser alterados pela KodeX no catálogo de planos. `[A DEFINIR — como e com que aviso]`

## 2. Cadastro e conta

2.1. O cadastro aberto (`/cadastro`) cria uma oficina isolada e um usuário **Gerente** com nome, e-mail e senha de pelo menos 12 caracteres. O **aceite destes Termos e da Política de Privacidade no cadastro, com versão, data/hora e cópia do texto exibido, está implementado atrás da flag `LGPD_TOOLS`, hoje desligada** (`server/lgpd-texts.js`, `server/lgpd.js`); com a flag desligada, `[HOJE NÃO EXISTE: aceite destes termos no cadastro — ver auditoria, M1]`. Os textos hoje cadastrados no sistema são marcadores de rascunho, a trocar depois da aprovação do advogado.
2.2. A Oficina garante que quem se cadastra tem poderes para contratar e que os dados informados são verdadeiros. A Oficina informa sua **razão social e CNPJ** no onboarding `[HOJE o sistema não coleta; campo novo recomendado — auditoria, M10 e Q16]`.
2.3. A Oficina responde pelas contas e senhas de seus usuários e pelos acessos feitos com elas. A KodeX pode desativar usuários e redefinir senhas a pedido ou por segurança.
2.4. Perfis: gerente, atendente, mecânico, estoque; o perfil "administrador" é exclusivo da equipe KodeX.

## 3. Período de teste

3.1. Há período de teste gratuito, **sem cartão**. **Regra (decidida pelo dono em 13/12/2026):**
- **Cadastro aberto (self-service, `/cadastro`): 7 dias.** É o padrão do sistema (`SIGNUP_TRIAL_DAYS`, padrão 7 — `server/plans.js:80`; a tela de cadastro mostra a duração configurada — `server/signup.js:53`).
- **2 meses de teste: somente em proposta comercial assistida pela KodeX**, formalizada por escrito para aquela Oficina; **não** é a regra geral. (O catálogo de planos do Painel mestre aceita prazos de teste de até 365 dias — `server/plans.js:31` — e a variável do cadastro aberto, de 1 a 60 — `server/plans.js:80`; o prazo de 2 meses é configurado pela KodeX para cada caso `[confirmar o mecanismo no Painel mestre]`.)
3.2. Módulos incluídos no teste: `[A DEFINIR — o plano de teste criado por padrão não inclui WhatsApp (server/plans.js:82); decisão do dono pendente]`.
3.3. Ao fim do teste, sem plano ativo, **o acesso é bloqueado** e o sistema exibe a mensagem de contratação. Destino dos dados do teste não convertido: **proposta** — mesmo tratamento da saída (cláusula 12: exportação + carência de 30 dias e, depois, expurgo) `[A DEFINIR com advogado — confirmar se a mesma carência vale para o teste]`; HOJE o dado permanece sem prazo, até a rotina de exclusão (atrás da flag `LGPD_TOOLS`, desligada) ser usada.

## 4. Preço, cobrança e pagamento

4.1. Preços, taxa de adesão e vencimentos conforme o plano: mensalidade `[VALOR_MENSALIDADE]`, adesão `[VALOR_ADESAO]`, vencimento `[A DEFINIR]`. A cobrança é lançada pela KodeX no Painel mestre, com confirmação de recebimento manual; link de pagamento por gateway **se configurado** `[A DEFINIR — gateway]`.
4.2. Atraso, multa, juros e correção: `[A DEFINIR]`. Reajuste: `[A DEFINIR]`.
4.3. Impostos e nota fiscal: `[A DEFINIR]`.

## 5. Suspensão e cancelamento

5.1. **Suspensão** (status `suspended`) e **cancelamento** (`canceled`) bloqueiam o acesso à Oficina e **interrompem o WhatsApp** da empresa. Hipóteses de suspensão (inadimplência, uso indevido, risco de segurança): `[A DEFINIR]`.
5.2. Cancelamento pela Oficina: forma, aviso prévio e efeitos sobre a mensalidade do mês: `[A DEFINIR]`.
5.3. Cancelamento pela KodeX: hipóteses e aviso: `[A DEFINIR]`.

## 6. Reembolso

> **PROPOSTA do dono (13/12/2026), a validar pelo advogado.**

6.1. **Reembolso proporcional** ao período não utilizado da mensalidade paga, na forma da cláusula 5.2, **respeitado o prazo de 7 dias do direito de arrependimento** do Código de Defesa do Consumidor (art. 49). `[A DEFINIR com advogado — pontos a validar: (i) o art. 49 do CDC trata da contratação **fora do estabelecimento comercial** (por exemplo, pela internet) e dá 7 dias, a contar da contratação, para desistir com devolução dos valores pagos; (ii) se esse direito se aplica a uma **Oficina contratante que é pessoa jurídica** (depende de ela ser destinatária final ou usar o sistema como insumo da atividade); (iii) a contagem a partir de um teste gratuito; (iv) como tratar a taxa de adesão `[VALOR_ADESAO]`.]`
6.2. Prazo e forma do reembolso: `[A DEFINIR]`. O reembolso não alcança custos de terceiros já incorridos (por exemplo, consumo de provedor de IA ou de mensagens de WhatsApp, se cobrados à parte — ver 7.6 e 8.6) `[A DEFINIR com advogado]`.

## 7. Dados e privacidade

7.1. Em relação aos dados dos **clientes finais** da Oficina, **a Oficina é controladora e a KodeX é operadora**, nos termos do contrato de operador (`05-contrato-operador-dpa-modelo.md`), que integra estes Termos. Em relação aos dados da **conta** (usuários, empresa, cobrança), a KodeX é controladora (`01-politica-privacidade-kodex.md`).
7.2. A Oficina é responsável por: informar seus clientes (aviso de privacidade — modelo em `02-…`), ter base legal para cadastrá-los, usar o consentimento que o sistema colhe via WhatsApp, atender pedidos de titulares e não inserir dados excessivos ou sensíveis.
7.3. A inteligência artificial é **configurada pela KodeX** (provedor, chave, modelo), não pela Oficina. Dados do atendimento são enviados ao provedor de IA indicado no DPA (`05-…` §6): `[Anthropic PBC — confirmar em produção]`, com **DPA incorporado aos Commercial Terms do provedor** e **proibição contratual de treino com o conteúdo enviado por API** (termos públicos consultados em 12–13/12/2026; `09-provedor-ia-dpa-alternativas.md`). A retenção padrão do provedor é de exclusão automática em até 30 dias (há divergência entre páginas do próprio provedor; retenção zero só por contrato) `[A DEFINIR — confirmar por escrito]`. O processamento ocorre nos **Estados Unidos e/ou globalmente**: mecanismo de transferência internacional `[A DEFINIR com advogado — pendência jurídica]`. A KodeX **não treina modelos** com o histórico das conversas (o sistema usa apenas contexto da própria oficina). Níveis gratuitos ou de teste de provedores de IA **não devem** ser usados com dados de clientes finais `[HOJE o código não impede: ver 7.6]`.
7.4. **Memória e aprendizado da Lara (regra decidida em 13/12/2026; código e termo em ajuste — em implementação):** o aprendizado que **afete preço, regra ou fato comercial** só vale depois de **revisão humana obrigatória** por pessoa da equipe da Oficina ou da KodeX; uma **preferência simples do cliente** pode ser aprovada automaticamente. O conhecimento aprendido permanece vinculado à Oficina. Na data desta revisão o código ainda aprovava automaticamente o conhecimento geral (`server/memory.js:60-62`); **não afirmar esta regra a clientes antes da entrega**.
7.5. **Retenção (PROPOSTA a validar pelo advogado):** conversas (mensagens e mídia associada) **12 meses**; registros financeiros **5 anos**; na saída, ver cláusula 12. A Oficina, como controladora, pode pedir prazos diferentes `[A DEFINIR]`. A rotina automática de retenção está implementada atrás da flag `LGPD_TOOLS` (desligada até o dono mandar ligar).
7.6. **Chave de API do provedor de IA e consumo:** `[A DEFINIR — cenário A: a Oficina é titular da conta no provedor e paga diretamente a ele (recomendado, menor risco de violar a proibição de revenda dos Commercial Terms da Anthropic, cláusula D.4); cenário B: a KodeX é titular e repassa o consumo — exige autorização por escrito da Anthropic ou contrato de revenda; ver 09-…, seção 4.3]`. Até a decisão, não cobrar "consumo de IA" como repasse. Para a Oficina com conta própria: não usar chave gratuita ou de teste, e cumprir os termos e a Usage Policy do provedor (inclusive informar ao cliente que ele conversa com uma IA).

## 8. Canal WhatsApp — natureza e risco (cláusula de risco; decisão do dono em 13/12/2026)

8.1. **Natureza.** O sistema se conecta ao WhatsApp por **integração não oficial** (WhatsApp Web automatizado, biblioteca `whatsapp-web.js`) e **não** pela API oficial da Meta (WhatsApp Business Platform). O canal **não** é uma integração oficial, autorizada ou homologada pelo WhatsApp/Meta.
8.2. **Riscos que a Oficina reconhece e aceita:** (a) o WhatsApp pode **bloquear, limitar ou banir** o número usado, a qualquer tempo e sem aviso, e a Oficina pode perder o canal e o histórico mantido na conta de WhatsApp; (b) o canal pode ficar **instável ou indisponível** por mudança do WhatsApp Web ou por decisão da Meta; (c) o uso automatizado e em massa (inclusive **campanhas promocionais**) agrava o risco de bloqueio; (d) a Meta pode alterar seus termos.
8.3. **Sem garantia de disponibilidade.** A KodeX **não garante** continuidade, disponibilidade, tempo de resposta ou entrega das mensagens pelo canal WhatsApp, e o SLA (cláusula 10.1) **não** o inclui. O restante do painel (agenda, ordens, clientes) segue disponível mesmo sem o canal.
8.4. **Responsabilidade.** A KodeX **não responde** por bloqueio, banimento, indisponibilidade ou perda de número/conversas decorrentes de ato do WhatsApp/Meta ou do uso do número em desacordo com os termos do WhatsApp; a Oficina responde pelo conteúdo enviado, pela escolha do número e pelo consentimento para promoções (8.5). `[A DEFINIR com advogado — alcance e limites dessa exclusão de responsabilidade perante o CDC e o Código Civil; teto de indenização]`
8.5. **Uso adequado.** A Oficina deve usar número e conteúdo conforme os termos do WhatsApp e a lei. Promoções só são enviadas a clientes que as aceitaram (opt-in) e podem ser interrompidas por `SAIR`. Recomenda-se não usar, como número do canal, um número do qual a Oficina dependa de forma exclusiva `[A DEFINIR — recomendação ao cliente]`.
8.6. **Plano de migração.** A KodeX mantém, em documento **separado e ainda não implementado**, um plano de migração para a **API oficial** do WhatsApp Business (`10-plano-migracao-whatsapp-oficial.md`). Prazo e gatilho da migração: `[A DEFINIR pelo dono]`. A Oficina **reconhece de antemão** que a migração **pode** (i) exigir **número novo** — um número já usado no aplicativo comum só é registrado na API oficial se for excluído do app — ou a **coexistência** (para número do aplicativo WhatsApp Business, com limitações, segundo a Meta); (ii) passar a ter **custo por mensagem cobrado pela Meta** (em 13/12/2026, no Brasil: R$ 0,035 por mensagem de serviço/utilidade e R$ 0,3217 por mensagem de marketing, segundo o doc. 10; sujeito a mudança trimestral), em geral pago pela Oficina com meio de pagamento próprio; (iii) exigir **templates aprovados** para mensagens fora da janela de 24 h. Quem arca com cada custo e o aviso prévio da migração: `[A DEFINIR com advogado]`.
8.7. **Rescisão por risco.** Se o canal ficar inviável (por exemplo, banimento reiterado), a Oficina poderá cancelar nos termos da cláusula 5 sem multa, com a proporcionalidade da cláusula 6 `[A DEFINIR com advogado]`.

## 9. Uso aceitável

Proibido: usar o sistema para spam, golpes ou conteúdo ilícito; tentar acessar dados de outra oficina; burlar limites do plano ou rate limits; engenharia reversa; enviar dados sensíveis sem necessidade. A KodeX pode suspender o uso que viole estes Termos. `[A DEFINIR]`

## 10. Disponibilidade, suporte e backup

10.1. Disponibilidade/SLA, janelas de manutenção e canal de suporte: `[A DEFINIR]`.
10.2. **Backup:** `[HOJE: não há backup automático documentado; a KodeX pode baixar o banco de uma oficina pelo Painel mestre e faz cópias manuais antes de atualizações]`. **Aprovado e em implementação:** backup **cifrado** e **chave mestre guardada fora do volume dos dados e dos backups** (só afirmar à Oficina depois da entrega). `[A DEFINIR — periodicidade, retenção e restauração prometidas]`. Não prometer o que não está implementado.
10.3. A IA pode errar; respostas são conferidas por humanos nos fluxos sensíveis (estoque, preço, início de serviço), e a Oficina é responsável por revisar o que a equipe confirma ao cliente.

## 11. Propriedade intelectual

O software e a marca pertencem à KodeX. Os dados e conteúdos inseridos pela Oficina permanecem dela. Licença de uso: `[A DEFINIR]`. Conhecimento geral da Lara aprendido **dentro da oficina** permanece vinculado àquela oficina e não é compartilhado com outras.

## 12. Saída: exportação e exclusão dos dados

> **PROPOSTA do dono (13/12/2026), a validar pelo advogado.**

12.1. **Na saída** (cancelamento, encerramento ou fim de teste sem contratação), a Oficina tem direito a uma **exportação completa** dos seus dados e a uma **carência de 30 dias** para baixá-la; **depois da carência, os dados são expurgados** (exceto o que a lei obrigar a guardar, por exemplo registros financeiros, pelo prazo da cláusula 7.5). O padrão técnico da carência é de 30 dias e nunca inferior a 7 (`LGPD_ERASE_GRACE_DAYS` — `server/lgpd.js:20-22`).
12.2. **Situação técnica:** a exportação da empresa, a exclusão da empresa com carência e registro imutável, e a exportação/exclusão por titular estão **implementadas atrás da flag `LGPD_TOOLS`, desligada até o dono mandar ligar** (`server/lgpd.js`, `server/lgpd-master.js`). Com a flag desligada, vale o que existe hoje: a Oficina (perfil gerente) baixa uma **exportação em JSON** com clientes, motos, serviços, agendamentos, peças, orçamentos, ordens e reservas, que **não inclui** conversas, mídia, consentimentos e memórias; a exclusão e a exportação completa são feitas **manualmente** pela KodeX `[HOJE NÃO EXISTE no uso normal: exportação completa, exclusão da empresa e certificado de exclusão]`.
12.3. Backups: eliminados no ciclo de `[A DEFINIR]`. Dados que a lei obriga a guardar e prazos: `[A DEFINIR com advogado]`. Certificado de exclusão: `[A DEFINIR]`.

## 13. Responsabilidade

Limitação de responsabilidade, exclusões, caso fortuito e responsabilidade por conteúdos de terceiros: `[A DEFINIR com advogado]`.

## 14. Alterações destes Termos

Aviso e aceite de nova versão: `[A DEFINIR — o sistema deve pedir novo aceite quando a versão mudar]`.

## 15. Lei aplicável e foro

Foro: `[FORO]` `[A DEFINIR com advogado]`. Contato para assuntos de privacidade: `[CANAL_PRIVACIDADE]` (encarregado: `[ENCARREGADO]`).
