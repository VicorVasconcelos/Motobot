> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Não publicar. Campos `[A DEFINIR]` dependem de decisão do dono/advogado. Os fatos descritos vêm do código do MotoBot (branch `melhorias-lara`, HEAD `2379c69`); a auditoria completa está em `00-auditoria-lgpd.md`.

# Política de Privacidade — MotoBot (KodeX Software House)

**Versão:** `[A DEFINIR — ex.: AAAA-MM-DD]` · **Vigência:** `[A DEFINIR]`

## 1. Quem somos e como falar conosco

- **Controladora** (dados de quem usa o MotoBot e das empresas contratantes): `[A DEFINIR — razão social da KodeX]`, CNPJ `[A DEFINIR]`, endereço `[A DEFINIR]`.
- **Encarregado pelo tratamento de dados (DPO):** `[A DEFINIR — nome ou função]` · **Canal do titular:** `[A DEFINIR — e-mail dedicado]`.
- Contato comercial hoje divulgado nas telas: WhatsApp e Instagram da KodeX (`server/contact.js`), sem e-mail de privacidade.

## 2. A quem esta política se aplica

Esta política trata de **dois papéis diferentes** da KodeX:

1. **Como controladora**: dados das pessoas e empresas que criam conta e usam o painel do MotoBot (donos, gerentes e equipe das oficinas) e dos administradores da KodeX.
2. **Como operadora**: dados dos **clientes finais das oficinas** (nome, telefone, moto, placa, conversas de WhatsApp). Nesse caso, **a oficina é a controladora** e decide o que fazer com esses dados; a KodeX trata **conforme as instruções da oficina**. Se você é cliente de uma oficina, leia o aviso de privacidade **da oficina** e, para exercer seus direitos, fale primeiro com ela. `[A DEFINIR — como a KodeX encaminha pedidos recebidos por engano]`

## 3. Dados que tratamos como controladora

| Dado | De quem | Para quê | Base legal `[A DEFINIR com advogado]` |
|---|---|---|---|
| Nome, e-mail, senha (guardada **somente em forma de hash**) | pessoa que cria a conta ou é cadastrada no painel | criar e proteger o acesso, recuperar senha, enviar e-mail de boas-vindas | execução de contrato / procedimentos preliminares |
| Nome da empresa, endereço de acesso (`/w/<nome>`), telefone e endereço comerciais, plano, valores, datas de adesão e de fim do teste, cobranças e recebimentos | empresa contratante | contratar, liberar o acesso, cobrar | execução de contrato; obrigação legal (fiscal) `[A DEFINIR]` |
| Registro de ações no sistema (quem fez o quê e quando; sem endereço IP hoje) | usuários | segurança, auditoria e suporte | legítimo interesse `[A DEFINIR]` |
| Dados de sessão (cookie de sessão) | usuários | manter você conectado | estritamente necessário |
| Informações de suporte que você nos enviar | contato | atender o pedido | `[A DEFINIR]` |
| Contadores agregados de uso (somente se a integração de licenciamento "Pillar" estiver ativa: vendas, atendimentos e nº de mensagens) | empresa | verificar licença | `[A DEFINIR — confirmar se está em uso]` |

Não usamos analytics, pixels, redes de anúncio, fontes ou vídeos de terceiros nas páginas do MotoBot (ver Política de Cookies).

## 4. Com quem compartilhamos (suboperadores e fornecedores)

Lista **baseada no código** (confirmar o que está efetivamente em produção antes de publicar):

| Fornecedor | Finalidade | Observação |
|---|---|---|
| Hospedagem em servidor virtual (VPS) — `[A DEFINIR — confirmar: HostGator]` | hospedar o sistema e os dados | país do datacenter `[A DEFINIR]` |
| Provedor de inteligência artificial — `[A DEFINIR — um entre NVIDIA, Anthropic, Google Gemini, OpenAI]` | gerar as respostas da assistente virtual "Lara" | recebe trechos de conversa e dados do atendimento; processamento possivelmente no exterior `[A DEFINIR]` |
| WhatsApp / Meta (via WhatsApp Web) | enviar e receber mensagens | ver aviso sobre o canal no item 5 |
| Google (Agenda Google, opcional, por oficina) | espelhar agendamentos | só se a oficina conectar |
| Provedor de e-mail — `[A DEFINIR — confirmar provedor SMTP/API]` | e-mails de boas-vindas e de redefinição de senha | — |
| Serviço de cobrança — `[A DEFINIR — o código não nomeia gateway]` | link de pagamento | só dados da empresa e do valor |
| Serviço de nomes de domínio — `[A DEFINIR — confirmar DuckDNS]` | resolver o endereço do sistema | não recebe o conteúdo das requisições |

Também podemos compartilhar dados por **obrigação legal** ou ordem de autoridade `[A DEFINIR com advogado]`.

## 5. Sobre o canal WhatsApp

`[A DEFINIR com advogado — texto de transparência]` O atendimento por WhatsApp usa uma integração **não oficial** com o WhatsApp Web. Isso significa que o serviço pode ser interrompido ou o número da oficina pode ser bloqueado pelo WhatsApp, e que mensagens passam pela infraestrutura da Meta conforme os termos do WhatsApp.

## 6. Transferência internacional

Alguns fornecedores (inteligência artificial, Google, WhatsApp/Meta e, possivelmente, hospedagem) podem tratar dados fora do Brasil. `[A DEFINIR com advogado — mecanismo de transferência e cláusulas]`

## 7. Por quanto tempo guardamos

Hoje o sistema **não apaga automaticamente** dados pessoais (exceto sessões e links temporários). Prazos de retenção a adotar:

| Dado | Prazo | |
|---|---|---|
| Conta de usuário | enquanto a conta existir e `[A DEFINIR]` depois | |
| Dados da empresa e cobranças | `[A DEFINIR — obrigações fiscais/contábeis]` | |
| Registro de ações (auditoria) | `[A DEFINIR]` | |
| Backups | `[A DEFINIR]` | |
| Após o cancelamento do contrato | exportação e exclusão em `[A DEFINIR]` dias | |

## 8. Segurança

Medidas que existem hoje, descritas sem exagero: conexão HTTPS em produção; senhas protegidas por algoritmo de *hash* com sal (scrypt); sessões por cookie `httpOnly`; chaves de API e tokens guardados cifrados; bancos de dados separados por oficina; limites de tentativas de login; registro das ações administrativas. `[A DEFINIR — acrescentar apenas medidas que a KodeX confirmar: criptografia de disco, backup cifrado, controle de acesso à VPS]`

## 9. Seus direitos (LGPD, art. 18)

Você pode pedir: confirmação do tratamento, acesso, correção, anonimização/bloqueio/eliminação de dados desnecessários ou tratados em desconformidade, portabilidade, informação sobre compartilhamento, informação sobre a possibilidade de não consentir e revogação de consentimento, quando aplicável. Como pedir: `[A DEFINIR — canal e prazo de resposta]`. Se você é cliente final de uma oficina, dirija o pedido à oficina (controladora).

## 10. Decisões automatizadas e IA

A assistente virtual "Lara" usa inteligência artificial para conversar. Serviços com conferência de estoque passam por **confirmação humana**; você pode pedir atendimento humano a qualquer momento. Detalhes: `08-aviso-ia-transparencia.md`. `[A DEFINIR com advogado — direito de revisão, art. 20]`

## 11. Cookies e armazenamento local

Ver `04-politica-cookies.md`.

## 12. Crianças e adolescentes

O MotoBot é destinado a empresas e seus clientes adultos. `[A DEFINIR com advogado]`

## 13. Incidentes

Em caso de incidente de segurança que possa acarretar risco ou dano relevante, comunicaremos a ANPD e os titulares afetados nos termos e prazos da regulamentação vigente `[A DEFINIR com advogado]`. Plano interno: `06-plano-resposta-incidente.md`.

## 14. Alterações

Mudanças relevantes serão informadas com antecedência `[A DEFINIR]` e a versão em vigor ficará disponível em `[A DEFINIR — URL pública]`.
