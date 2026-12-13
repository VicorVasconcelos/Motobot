> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Modelo de contrato de tratamento de dados entre **Controladora (Oficina)** e **Operadora (KodeX)**. Não é parecer jurídico. Não assinar sem revisão. Itens `[A DEFINIR]` precisam de decisão; as descrições técnicas vêm do código (branch `melhorias-lara`, HEAD `2379c69`) e do mapa em `00-auditoria-lgpd.md`.

# Contrato de Tratamento de Dados Pessoais (DPA) — modelo

**Controladora:** `[A DEFINIR — razão social da Oficina]`, CNPJ `[A DEFINIR]`, endereço `[A DEFINIR]`, representante `[A DEFINIR]`, contato de privacidade `[A DEFINIR]`.
**Operadora:** `[A DEFINIR — razão social da KodeX]`, CNPJ `[A DEFINIR]`, endereço `[A DEFINIR]`, encarregado/contato `[A DEFINIR]`.
**Contrato principal:** Termos de Uso do MotoBot (`03-…`), versão `[A DEFINIR]`. Este DPA integra o contrato principal.

## 1. Definições
Termos da Lei nº 13.709/2018 (LGPD): dados pessoais, titular, controlador, operador, suboperador, tratamento, incidente de segurança, ANPD. `[A DEFINIR com advogado]`

## 2. Objeto, natureza e finalidade
2.1. A Operadora fornece o software MotoBot como serviço e, nessa atividade, trata dados pessoais **em nome da Controladora**, **somente** para: (a) hospedar e disponibilizar o painel e os bancos da Oficina; (b) operar o atendimento por WhatsApp e a assistente virtual; (c) agenda, orçamentos, ordens de serviço, estoque e campanhas; (d) suporte, segurança e backup do serviço; (e) exportação e exclusão previstas neste contrato.
2.2. Duração: a do contrato principal, mais o prazo de devolução/exclusão (cláusula 12).

## 3. Dados e titulares
| Categoria de titulares | Dados | Observação |
|---|---|---|
| Clientes finais da Oficina | nome (ou telefone), telefone/WhatsApp, modelo/ano/**placa** da moto, observações, mensagens de WhatsApp, fotos/vídeos/PDF/áudios enviados, agendamentos, orçamentos, ordens, reservas, forma de pagamento, aceites e preferências, memória individual (com consentimento) | pode haver dado sensível ou de terceiros por iniciativa do titular em campos livres e mídia |
| Usuários da Oficina | nome, e-mail, perfil, hash de senha, sessões, ações auditadas | a KodeX é controladora independente dos dados de **conta/segurança** (ver Política de Privacidade da KodeX) |
`[A DEFINIR — confirmar categorias com a Oficina]`

## 4. Obrigações da Operadora
4.1. Tratar os dados apenas conforme **instruções documentadas** da Controladora (este contrato, o uso do painel e instruções escritas), e informar se uma instrução violar a LGPD.
4.2. **Não** tratar os dados para finalidade própria. O conhecimento geral aprendido pela assistente permanece **dentro da Oficina** e não é compartilhado com outras oficinas `[A DEFINIR com advogado — confirmar enquadramento]`.
4.3. Garantir confidencialidade das pessoas autorizadas.
4.4. Manter isolamento lógico: **um banco de dados por Oficina**; acesso do Painel mestre restrito à equipe KodeX.
4.5. Registrar as ações administrativas (trilha de auditoria). `[HOJE a trilha não registra IP nem leituras — ver 00-auditoria §2.4 e M7]`
4.6. Manter registro das operações de tratamento (`07-…`).

## 5. Medidas de segurança (somente o que existe — revisar antes de assinar)
Em produção: HTTPS obrigatório; senhas com *hash* scrypt e sal; sessões por token aleatório guardado só como *hash*, cookie `httpOnly`/`SameSite=Strict`/`Secure`; chaves de IA, tokens de consentimento e tokens do Google **cifrados** (AES-256-GCM); bancos separados por Oficina; limite de tentativas e verificação de origem; cabeçalhos de segurança e CSP; perfis de acesso por função; auditoria de ações administrativas.
**Não prometer (hoje não existe):** criptografia do banco/mídia/sessão do WhatsApp em repouso; backup automático e restauração testados; criptografia de backups; registro de acesso com IP; política de retenção automática. `[A DEFINIR — plano e prazos para implementar, ou ajustar a redação]`

## 6. Suboperadores
6.1. A Controladora **autoriza** os suboperadores abaixo `[A DEFINIR — confirmar cada um; só preencher o que estiver em uso]`:

| Suboperador | Finalidade | Dados | País/transferência |
|---|---|---|---|
| `[A DEFINIR — hospedagem VPS; indício: HostGator]` | hospedagem | todos | `[A DEFINIR]` |
| `[A DEFINIR — provedor de IA: NVIDIA, Anthropic, Google Gemini ou OpenAI]` | respostas da assistente; extração de nome/moto/placa | mensagens recentes e contexto do atendimento (nome, moto/placa, agenda, orçamentos, memória aprovada) | `[A DEFINIR]` |
| WhatsApp/Meta (via WhatsApp Web, integração **não oficial**) | canal de mensagens | telefone, nome de exibição, mensagens e mídia | Meta; `[A DEFINIR]` |
| Google (Agenda, **opcional**) | espelhar agenda | nome do cliente, moto/placa, serviço, observações | `[A DEFINIR]` |
| `[A DEFINIR — provedor de e-mail]` | e-mails de conta | e-mail e nome do usuário | `[A DEFINIR]` |
| `[A DEFINIR — gateway de cobrança, se houver]` | cobrança da mensalidade | dados da empresa e valor | `[A DEFINIR]` |
| `[A DEFINIR — DNS/domínio; indício: DuckDNS]` | resolução de nome | — | `[A DEFINIR]` |

6.2. Aviso de troca/inclusão de suboperador: `[A DEFINIR — antecedência]`; direito de objeção e efeitos: `[A DEFINIR]`.
6.3. A Operadora impõe aos suboperadores obrigações equivalentes `[A DEFINIR — verificar contratos reais]`.

## 7. Transferência internacional
Algumas operações podem ocorrer fora do Brasil (IA, Google, Meta; possivelmente hospedagem). Mecanismo e cláusulas: `[A DEFINIR com advogado]`.

## 8. Canal WhatsApp não oficial
A Controladora declara ciência de que o canal usa integração **não oficial**, sujeita a bloqueio/limitação pelo WhatsApp, e que a Operadora **não garante** continuidade do canal. Responsabilidades e plano de contingência: `[A DEFINIR com advogado]`.

## 9. Direitos dos titulares
9.1. A Controladora é responsável por responder aos titulares. A Operadora a **assiste** com meios técnicos disponíveis, no prazo `[A DEFINIR]`.
9.2. Hoje o sistema oferece: consulta/apagamento da memória individual e revogação do aceite pelo próprio titular no WhatsApp; exportação JSON de dados de negócio; edição de nome/observações. **Não oferece ainda:** exportação por titular, exclusão/anonimização de cliente, mensagens e mídia. `[A DEFINIR — até lá, procedimento manual da KodeX, prazo e custo]`
9.3. Pedidos recebidos diretamente pela Operadora serão repassados à Controladora em `[A DEFINIR]`.

## 10. Incidentes de segurança
10.1. A Operadora comunicará a Controladora **sem demora injustificada** e em até `[A DEFINIR]` após tomar ciência de incidente que afete dados da Controladora, com as informações disponíveis (natureza, dados e titulares afetados, medidas adotadas, contato).
10.2. A Controladora decide e conduz a comunicação à ANPD e aos titulares, nos termos e prazos da regulamentação vigente `[A DEFINIR com advogado]`; a Operadora coopera.
10.3. Procedimento interno da Operadora: `06-plano-resposta-incidente.md`.

## 11. Auditoria e informações
A Operadora fornece informações necessárias para demonstrar conformidade e permite auditorias razoáveis `[A DEFINIR — frequência, custos, confidencialidade]`.

## 12. Término: devolução e exclusão
12.1. No término ou a pedido, a Operadora **devolve** os dados em formato `[A DEFINIR — JSON/CSV/SQLite + mídia]` e **elimina** os dados em até `[A DEFINIR]` dias, incluindo a sessão do WhatsApp e a conexão Google (revogação do token), salvo guarda exigida por lei.
12.2. Backups: eliminados no ciclo de `[A DEFINIR]`.
12.3. Certificado de exclusão: `[A DEFINIR]`.
12.4. `[HOJE NÃO EXISTE mecanismo de exportação completa nem de exclusão de empresa — a Operadora executará manualmente até a implementação (00-auditoria, M5)]`

## 13. Obrigações da Controladora
Informar os titulares; ter base legal; usar o consentimento colhido pelo sistema; não inserir dados excessivos; manter usuários e senhas seguros; comunicar a Operadora de instruções e de pedidos de titulares; não usar o sistema para finalidade ilícita.

## 14. Responsabilidade e indenização
`[A DEFINIR com advogado]`

## 15. Lei aplicável e foro
`[A DEFINIR]`

**Assinaturas:** `[A DEFINIR]` · Local e data: `[A DEFINIR]`
