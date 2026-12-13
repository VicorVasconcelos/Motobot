> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Modelo para a **oficina** (controladora) apresentar ao **cliente final**. A oficina é quem decide e responde pelo aviso; a KodeX fornece o sistema. Substituir cada `[A DEFINIR]`, `{campo}` e marcador `[EM_MAIÚSCULAS]` (ver `11-pontos-de-preenchimento.md`) antes de qualquer uso. Não aplicar sem revisão jurídica. Itens **(em implementação)** são mudanças aprovadas em andamento no código; só afirmar ao cliente final depois de entregues.

# Aviso de Privacidade — {Nome da oficina}

**Versão:** `[VERSAO]` · **Data:** `[DATA_VIGENCIA]`

## 1. Quem é o responsável pelos seus dados

**{Razão social da oficina}**, CNPJ `{CNPJ da oficina}`, endereço `{endereço}`, telefone `{telefone}`. Fale sobre seus dados com `{nome/função do responsável}` pelo `{e-mail ou telefone do canal do titular}`.

A oficina usa o sistema **MotoBot**, da **`[RAZAO_SOCIAL]`** (KodeX Software House), CNPJ `[CNPJ]`, que guarda e processa os dados **em nome da oficina**, seguindo as instruções dela (a KodeX é a "operadora"). Se o seu pedido chegar à KodeX, o canal de privacidade dela é `[CANAL_PRIVACIDADE]` (encarregado: `[ENCARREGADO]`); ela o encaminhará à oficina.

## 2. Quais dados coletamos

O sistema registra, conforme você usa o atendimento:

- **Contato:** seu número de WhatsApp e o nome que você informar.
- **Moto:** modelo, ano e placa (a placa é opcional no pré-cadastro).
- **Atendimento:** mensagens trocadas com a oficina pelo WhatsApp, fotos/vídeos/PDF/áudios que você enviar, agendamentos, orçamentos, ordens de serviço, reservas de peças e a forma de pagamento registrada.
- **Aceites e preferências:** se você aceitou o atendimento automatizado, a memória da assistente e o recebimento de promoções (com data).
- **Memória (somente se você aceitar):** informações úteis e não sensíveis que você mesmo informar, para personalizar os próximos atendimentos. **Regra (decidida em 13/12/2026; código e termo em ajuste — em implementação):** o que a assistente aprender e que **afete preço, regra ou fato comercial** da oficina só passa a valer depois de **revisão humana obrigatória** da equipe; uma **preferência simples sua** (por exemplo, como prefere ser chamado) pode ser aprovada automaticamente. A memória não é compartilhada com outras oficinas.

Pedimos **o mínimo necessário**. Evite enviar dados sensíveis (saúde, religião, biometria, etc.) ou de terceiros sem necessidade.

## 3. Para que usamos e em que base legal

`[A DEFINIR com advogado — confirmar cada base]`

| Finalidade | Base legal sugerida |
|---|---|
| Atender seu pedido, agendar, orçar, executar e acompanhar o serviço | execução de contrato ou de procedimentos preliminares |
| Guardar histórico do serviço, garantia e cobrança | execução de contrato; obrigação legal/exercício regular de direitos `[A DEFINIR]` |
| Lembretes de serviço (ex.: troca de óleo) `[A DEFINIR se aplicável]` | legítimo interesse / execução de contrato `[A DEFINIR]` |
| Memória individual da assistente | **consentimento** |
| Promoções pelo WhatsApp | **consentimento** (separado; você pode sair a qualquer momento enviando **SAIR**) |
| Segurança, prevenção a fraudes, registro de ações no sistema | legítimo interesse |

## 4. Atendimento por assistente virtual (IA)

Parte do atendimento é feita pela **{Lara}, assistente virtual com inteligência artificial** (o aviso de IA na mensagem da própria Lara está **em implementação** — `08-…`). Você pode pedir uma pessoa a qualquer momento enviando **ATENDENTE** (ou ligando para `{telefone}`). Para gerar respostas, trechos recentes da conversa e dados do atendimento (como nome, moto e agenda) são enviados a um **provedor de inteligência artificial**, **configurado pela KodeX** (não pela oficina): `[Anthropic PBC — confirmar em produção]`, com processamento nos **Estados Unidos e/ou globalmente** `[A DEFINIR — mecanismo de transferência; pendência jurídica]`. Pelo contrato de API do provedor, o conteúdo enviado **não é usado para treinar os modelos** do provedor (termos públicos consultados em 12–13/12/2026; **confirmar por escrito**), e o provedor exclui as entradas e saídas automaticamente em até 30 dias, salvo hipóteses legais e de prevenção a abusos `[A DEFINIR — confirmar retenção]`. O número do seu telefone e as fotos/vídeos/áudios que você enviar **não** são incluídos nesses dados, mas **tudo o que você escrever na conversa** pode ser enviado ao provedor. Serviços que dependem de peças só são confirmados depois da **conferência de uma pessoa da equipe**.

## 5. Com quem os dados são compartilhados

- **`[RAZAO_SOCIAL]`** (KodeX Software House, CNPJ `[CNPJ]` — operadora do sistema).
- Fornecedores contratados pela KodeX para o funcionamento (hospedagem, provedor de IA, WhatsApp/Meta e, se a oficina ativar, Agenda Google): lista atualizada em `[URL_PUBLICA]` (política da KodeX, a publicar após revisão do advogado).
- Autoridades, quando a lei exigir.
- **Não vendemos seus dados.** `[A DEFINIR com advogado]`

Alguns desses fornecedores podem tratar dados **fora do Brasil** (o provedor de IA, nos Estados Unidos e/ou globalmente; a Meta/WhatsApp). `[A DEFINIR com advogado — mecanismo de transferência internacional]`

**Sobre o canal WhatsApp:** o atendimento usa uma integração **não oficial** com o WhatsApp Web. O número da oficina pode ser bloqueado ou o canal pode ficar indisponível por decisão do WhatsApp/Meta, sem garantia de funcionamento contínuo; nesses casos, use o telefone `{telefone}`. `[A DEFINIR com advogado — redação ao cliente final]`

## 6. Quanto tempo guardamos

> **PROPOSTA da KodeX (13/12/2026) para a oficina validar com o advogado** — a oficina, como controladora, decide e responde pelos prazos dela.

- **Conversas** (mensagens e mídia associada): **12 meses**.
- **Registros financeiros** (orçamentos, ordens de serviço, pagamentos registrados): **5 anos** `[A DEFINIR com advogado — fundamento: garantia, fiscal, prescrição]`.
- **Memória individual:** até você apagar ou retirar a autorização.
- Se a oficina encerrar o contrato com a KodeX: exportação dos dados + **30 dias** de carência e, depois, expurgo, exceto o que a lei obrigar a guardar.
- Depois dos prazos, apagamos ou anonimizamos. `{prazo}` próprios da oficina, se diferentes: `[A DEFINIR pela oficina com advogado]`.
- Os recursos técnicos de retenção automática, exportação e exclusão estão **implementados atrás de uma chave (flag) desligada** até o dono da KodeX mandar ligar; até lá, o procedimento é manual.

## 7. Seus direitos e como exercê-los

No WhatsApp, a qualquer momento:

- **VER MEMÓRIA** — mostra o que a assistente guardou sobre você;
- **APAGAR MEMÓRIA** — apaga a memória individual e sugestões pendentes;
- **REVOGAR AUTORIZAÇÃO** — retira seu aceite, pausa a assistente e apaga a memória;
- **SAIR** — deixa de receber promoções.

Para os demais direitos da LGPD (confirmar o tratamento, acessar uma cópia, corrigir, eliminar, anonimizar/bloquear, portabilidade, saber com quem compartilhamos, não consentir e revogar), fale com `{canal do titular}`. Prazo de resposta: `[PRAZO_RESPOSTA_TITULAR]`.

> **Importante (transparência):** hoje (com a chave das ferramentas LGPD desligada) o sistema não apaga automaticamente o histórico de mensagens e registros de serviço quando você apaga a memória ou revoga a autorização; esses registros podem ser mantidos para atender obrigações e a garantia do serviço, pelos prazos do item 6. Com a chave ligada, a oficina poderá exportar e excluir/anonimizar os dados de um cliente. `[A DEFINIR — ajustar quando o dono ligar a chave]`

## 8. Segurança

A oficina e a KodeX adotam medidas técnicas e administrativas razoáveis (acesso por login individual, conexão segura, bancos separados por oficina). Estão aprovados e **em implementação**: backup cifrado e chave mestre guardada fora do volume dos dados. `[A DEFINIR — só afirmar o que for confirmado]`

## 9. Reclamações

Você pode reclamar à oficina e, se não for atendido, à **Autoridade Nacional de Proteção de Dados (ANPD)**.

## 10. Alterações

Avisaremos mudanças relevantes pelo WhatsApp ou pelo site `{URL}`.

---

### Notas para a oficina (remover antes de entregar ao cliente)

1. Este texto **não substitui** o termo de consentimento do WhatsApp (`/consent/...`); os dois devem dizer **a mesma coisa**. O alinhamento do termo com o comportamento do código (memória com revisão humana para preço/regra/fato comercial; provedor de IA configurado pela KodeX; sem treino conforme contrato) está **em implementação** por outro agente; **conferir o texto final do termo antes de usar** (ver `00-auditoria-lgpd.md`, seção 6.1). Na data desta revisão o código ainda aprovava automaticamente o conhecimento geral (`server/memory.js:60-62`).
2. O sistema **ainda não tem** campo para razão social/CNPJ da oficina; preencher manualmente até existir.
3. Se a oficina cadastrar clientes manualmente no painel, **ela** precisa de uma base legal e de informar o titular; o sistema ainda não registra isso.
4. O canal WhatsApp usa integração não oficial: **o risco será declarado no contrato** (`03-…` §8 e `05-…` §8). A redação ao cliente final continua **a decidir com advogado**.
5. O **provedor de IA** é escolhido e configurado pela KodeX. Se a oficina for titular da conta no provedor (cenário recomendado no `09-…`, seção 4.3), ela também aceita os termos dele; a oficina **não** deve usar chaves gratuitas ou de teste.
6. Os prazos do item 6 são **proposta** (conversas 12 meses; registros financeiros 5 anos): a oficina deve validar com o advogado e pode adotar prazos diferentes.
