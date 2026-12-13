> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Não publicar. Descreve o serviço **como o código se comporta hoje**; tudo o que depende de decisão está como `[A DEFINIR]`. Não prometer o que o sistema ainda não faz (marcado como "[HOJE NÃO EXISTE]").

# Termos de Uso — MotoBot (SaaS)

**Versão:** `[A DEFINIR]` · **Vigência:** `[A DEFINIR]`
**Contratada:** `[A DEFINIR — razão social da KodeX]`, CNPJ `[A DEFINIR]`. **Contratante:** a empresa/oficina que cria a conta ("Oficina").

## 1. Objeto

Acesso, por assinatura, ao software **MotoBot**: painel de gestão de oficina (clientes, motos, agenda, orçamentos, ordens de serviço, estoque, campanhas) e assistente virtual de atendimento por WhatsApp ("Lara"), conforme os **módulos do plano** contratado (inbox, agenda, oficina, estoque, manutenção, campanhas, indicadores, IA, WhatsApp, exportação). Os módulos e limites (ex.: número de usuários e de bots) dependem do plano e podem ser alterados pela KodeX no catálogo de planos. `[A DEFINIR — como e com que aviso]`

## 2. Cadastro e conta

2.1. O cadastro aberto (`/cadastro`) cria uma oficina isolada e um usuário **Gerente** com nome, e-mail e senha de pelo menos 12 caracteres. `[HOJE NÃO EXISTE: aceite destes termos no cadastro — ver auditoria, M1]`
2.2. A Oficina garante que quem se cadastra tem poderes para contratar e que os dados informados são verdadeiros. `[A DEFINIR — exigir CNPJ/razão social; hoje o sistema não coleta]`
2.3. A Oficina responde pelas contas e senhas de seus usuários e pelos acessos feitos com elas. A KodeX pode desativar usuários e redefinir senhas a pedido ou por segurança.
2.4. Perfis: gerente, atendente, mecânico, estoque; o perfil "administrador" é exclusivo da equipe KodeX.

## 3. Período de teste

3.1. Há período de teste gratuito, **sem cartão**, no plano de cadastro aberto. Duração: `[A DEFINIR — o código usa 7 dias por padrão, configurável até 60 dias por variável de ambiente (server/plans.js); a proposta comercial fala em "2 meses gratuitos"]`.
3.2. Módulos incluídos no teste: `[A DEFINIR — o plano de teste criado por padrão não inclui WhatsApp]`.
3.3. Ao fim do teste, sem plano ativo, **o acesso é bloqueado** e o sistema exibe a mensagem de contratação. Destino dos dados do teste não convertido: `[A DEFINIR — prazo de guarda e exclusão; HOJE o dado permanece sem prazo]`.

## 4. Preço, cobrança e pagamento

4.1. Preços, taxa de adesão e vencimentos conforme o plano `[A DEFINIR]`. A cobrança é lançada pela KodeX no Painel mestre, com confirmação de recebimento manual; link de pagamento por gateway **se configurado** `[A DEFINIR — gateway]`.
4.2. Atraso, multa, juros e correção: `[A DEFINIR]`. Reajuste: `[A DEFINIR]`.
4.3. Impostos e nota fiscal: `[A DEFINIR]`.

## 5. Suspensão e cancelamento

5.1. **Suspensão** (status `suspended`) e **cancelamento** (`canceled`) bloqueiam o acesso à Oficina e **interrompem o WhatsApp** da empresa. Hipóteses de suspensão (inadimplência, uso indevido, risco de segurança): `[A DEFINIR]`.
5.2. Cancelamento pela Oficina: forma, aviso prévio e efeitos sobre a mensalidade do mês: `[A DEFINIR]`.
5.3. Cancelamento pela KodeX: hipóteses e aviso: `[A DEFINIR]`.

## 6. Reembolso

`[A DEFINIR — política de reembolso (após o teste, pro-rata, taxa de adesão). Consultar o advogado sobre direito de arrependimento aplicável ao tipo de contratante.]`

## 7. Dados e privacidade

7.1. Em relação aos dados dos **clientes finais** da Oficina, **a Oficina é controladora e a KodeX é operadora**, nos termos do contrato de operador (`05-contrato-operador-dpa-modelo.md`), que integra estes Termos. Em relação aos dados da **conta** (usuários, empresa, cobrança), a KodeX é controladora (`01-politica-privacidade-kodex.md`).
7.2. A Oficina é responsável por: informar seus clientes (aviso de privacidade — modelo em `02-…`), ter base legal para cadastrá-los, usar o consentimento que o sistema colhe via WhatsApp, atender pedidos de titulares e não inserir dados excessivos ou sensíveis.
7.3. A inteligência artificial é configurada pela KodeX (provedor, chave, modelo). Dados do atendimento podem ser enviados ao provedor de IA indicado no DPA. A KodeX **não treina modelos** com o histórico das conversas (o sistema usa apenas contexto da própria oficina); o provedor segue seus próprios termos. `[A DEFINIR — validar contrato do provedor]`

## 8. Canal WhatsApp — natureza e risco

8.1. O sistema se conecta ao WhatsApp por **integração não oficial** (WhatsApp Web automatizado) e não pela API oficial da Meta. **A Oficina reconhece que** o WhatsApp pode bloquear ou limitar o número usado, interromper o serviço ou alterar seus termos, **sem responsabilidade da KodeX por esses atos de terceiro** `[A DEFINIR com advogado — limites de responsabilidade e de SLA]`.
8.2. A Oficina deve usar número e conteúdo conforme os termos do WhatsApp e a lei (inclusive consentimento para promoções). Promoções só são enviadas a clientes que as aceitaram.
8.3. Plano de contingência/migração para a API oficial: `[A DEFINIR]`.

## 9. Uso aceitável

Proibido: usar o sistema para spam, golpes ou conteúdo ilícito; tentar acessar dados de outra oficina; burlar limites do plano ou rate limits; engenharia reversa; enviar dados sensíveis sem necessidade. A KodeX pode suspender o uso que viole estes Termos. `[A DEFINIR]`

## 10. Disponibilidade, suporte e backup

10.1. Disponibilidade/SLA, janelas de manutenção e canal de suporte: `[A DEFINIR]`.
10.2. **Backup:** `[HOJE: não há backup automático documentado; a KodeX pode baixar o banco de uma oficina pelo Painel mestre e faz cópias manuais antes de atualizações]` `[A DEFINIR — periodicidade, retenção e restauração prometidas]`. Não prometer o que não está implementado.
10.3. A IA pode errar; respostas são conferidas por humanos nos fluxos sensíveis (estoque, preço, início de serviço), e a Oficina é responsável por revisar o que a equipe confirma ao cliente.

## 11. Propriedade intelectual

O software e a marca pertencem à KodeX. Os dados e conteúdos inseridos pela Oficina permanecem dela. Licença de uso: `[A DEFINIR]`. Conhecimento geral da Lara aprendido **dentro da oficina** permanece vinculado àquela oficina e não é compartilhado com outras.

## 12. Saída: exportação e exclusão dos dados

12.1. Hoje a Oficina (perfil gerente) pode baixar uma **exportação em JSON** com clientes, motos, serviços, agendamentos, peças, orçamentos, ordens e reservas. A exportação **não inclui** conversas, mídia, consentimentos e memórias. `[HOJE NÃO EXISTE: exportação completa, exclusão da empresa e certificado de exclusão]`
12.2. Prazo para solicitar a exportação completa: `[A DEFINIR]`. Prazo de exclusão após a saída: `[A DEFINIR]`; backups: `[A DEFINIR]`. Dados que a lei obriga a guardar: `[A DEFINIR]`.

## 13. Responsabilidade

Limitação de responsabilidade, exclusões, caso fortuito e responsabilidade por conteúdos de terceiros: `[A DEFINIR com advogado]`.

## 14. Alterações destes Termos

Aviso e aceite de nova versão: `[A DEFINIR — o sistema deve pedir novo aceite quando a versão mudar]`.

## 15. Lei aplicável e foro

`[A DEFINIR]`
