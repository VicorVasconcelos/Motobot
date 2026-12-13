> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Apêndice de apoio: lista os **marcadores de preenchimento** usados nos documentos 00 a 10 (dados que o dono/advogado fornecerão depois), onde cada um entra e quem fornece. Nada aqui foi publicado nem aplicado no sistema. Criado em 13/12/2026.

# 11 — Pontos de preenchimento (marcadores)

**Como ler:** um marcador entre colchetes e em maiúsculas (ex.: `[RAZAO_SOCIAL]`) é **dado que falta**, não decisão em aberto. Já `[A DEFINIR]` continua sendo **decisão** (do dono e/ou do advogado) e **não** está nesta lista (as decisões abertas estão em `00-auditoria-lgpd.md`, seção "Perguntas que continuam abertas"). Marcadores `{entre chaves}` são campos que a **oficina** preenche no modelo dela (documento 02) ou que o sistema preenche a partir das configurações da oficina.

## 1. Marcadores da KodeX

| Marcador | O que é | Onde entra (arquivo → seção) | Quem fornece | Situação em 13/12/2026 |
|---|---|---|---|---|
| `[RAZAO_SOCIAL]` | razão social da KodeX (controladora dos dados de conta; operadora dos dados dos clientes finais) | 01 → §1; 02 → §1 e §5 (como operadora); 03 → cabeçalho; 04 → cabeçalho; 05 → cabeçalho (Operadora); 06 → cabeçalho; 07 → cabeçalho; páginas públicas (`/privacidade`, `/termos`, `/cookies`) | dono (Victor Vasconcelos) | **vem depois** (decisão do dono, 13/12/2026) |
| `[CNPJ]` | CNPJ da KodeX | os mesmos pontos de `[RAZAO_SOCIAL]` | dono | **vem depois** |
| `[ENDERECO_KODEX]` | endereço da KodeX | 01 → §1; 03 → cabeçalho; 05 → cabeçalho (Operadora); páginas públicas | dono | **a fornecer** |
| `[ENCARREGADO]` | nome e função do encarregado (DPO) da KodeX | 01 → §1 e §9; 02 → §1; 03 → §15; 04 → §6; 05 → cabeçalho (Operadora); 06 → cabeçalho, §2 (papéis) e §6; 07 → cabeçalho (responsável); páginas públicas | dono | **decidido:** o próprio dono, **Victor Vasconcelos (KodeX)**, por enquanto; nomeação formal e eventual regime simplificado de pequeno porte: advogado confirma |
| `[CANAL_PRIVACIDADE]` | e-mail dedicado de privacidade (canal do titular e do encarregado) | 01 → §1, §2 e §9; 02 → §1 (canal da KodeX, para pedidos que cheguem a ela); 03 → §15; 04 → §6; 05 → cabeçalho (Operadora) e §9; 06 → §6; 07 → cabeçalho; 08 → §8; páginas públicas; termo do WhatsApp | dono (criar a caixa) | **a criar** — nome do e-mail ainda não definido |
| `[VERSAO]` | identificador da versão de cada documento publicado | cabeçalho de 01, 02, 03, 04, 05, 06, 07 | dono + advogado, na aprovação | no código, o texto do aceite carrega versão e hash (`server/lgpd-texts.js`, hoje `rascunho-2026-12-12`) — a versão final é trocada junto com o texto aprovado |
| `[DATA_VIGENCIA]` | data de início da vigência | cabeçalho de 01, 02, 03, 04 | dono + advogado | depois da revisão jurídica |
| `[DATA_ATUALIZACAO]` | data da última atualização do registro | 07 → cabeçalho | dono | a cada revisão |
| `[URL_PUBLICA]` | endereço público onde a versão em vigor fica disponível | 01 → §14; 02 → §5; 04 → §7 | dono | só existe depois de publicar (páginas atrás de flag; publicar só após revisão do advogado) |
| `[FORO]` | foro/lei aplicável | 03 → §15; 05 → §15 | advogado | **a definir com o advogado** |
| `[VALOR_MENSALIDADE]`, `[VALOR_ADESAO]` | preços do plano (mensalidade e taxa de adesão) | 03 → §4 e §6 (reembolso proporcional) | dono | **a fornecer** (o sistema guarda por plano no Painel mestre) |
| `[PRAZO_RESPOSTA_TITULAR]` | prazo de resposta a pedidos de titulares | 01 → §9; 02 → §7; 05 → §9 | advogado + dono | **a definir** (a lei e a regulamentação da ANPD devem ser conferidas pelo advogado) |
| `[PRAZO_INCIDENTE_OFICINA]` | prazo contratual para a KodeX avisar a oficina de um incidente | 05 → §10; 06 → §3 | dono + advogado | **a definir** (o documento 09 sugere 24 h como ponto de partida; é só sugestão) |

## 2. Marcadores da oficina (cada contratante)

| Marcador | O que é | Onde entra | Quem fornece | Situação |
|---|---|---|---|---|
| `{razão social da oficina}` / `{CNPJ da oficina}` / `{endereço}` | identificação da controladora | 02 → §1; 05 → cabeçalho (Controladora); termo do WhatsApp ao cliente final | a oficina, no cadastro/onboarding | o sistema **ainda não tem** campo para isso (auditoria, M10); a identificação do controlador não consta como implementada em `server/` na data desta revisão |
| `{nome/função do responsável}` / `{canal do titular}` | encarregado ou responsável da **oficina** e canal dela | 02 → §1 e §7; 05 → cabeçalho (Controladora) | a oficina | a oficina indica o seu |
| `{telefone}`, `{Lara}`, `{oficina}`, `{URL}` | dados vindos das configurações da oficina | 02, 08 | sistema/oficina | — |
| `{prazo}` (retenção da oficina) | prazos da oficina para o cliente final | 02 → §6 | oficina, com o advogado | **proposta** da KodeX no 02 §6 (conversas 12 meses; financeiros 5 anos) |

## 3. Variáveis de ambiente correspondentes (somente referência)

> Os nomes abaixo foram indicados pelo dono em 13/12/2026 para o agente que implementa as páginas públicas. **Nenhum deles aparece em `server/` nem em `.env.example` até esta data** (busca feita em 13/12/2026) — conferir o nome final no código/`.env.example` quando a implementação terminar. Este documento **não** cria nem altera variáveis.

| Variável | Corresponde a | Marcador |
|---|---|---|
| `LEGAL_COMPANY_NAME` | razão social da KodeX | `[RAZAO_SOCIAL]` |
| `LEGAL_CNPJ` | CNPJ da KodeX | `[CNPJ]` |
| `LEGAL_DPO_NAME` | nome do encarregado | `[ENCARREGADO]` |
| `PRIVACY_CONTACT_EMAIL` | canal de privacidade | `[CANAL_PRIVACIDADE]` |
| `LEGAL_PAGES_DIR` | pasta de onde as páginas públicas de privacidade/termos/cookies são lidas (atrás de flag; só publicar após revisão do advogado) | `[URL_PUBLICA]` (resultado) |

Já existentes e relacionadas (conferidas em `.env.example` e `server/lgpd.js`): `LGPD_TOOLS` (flag das ferramentas de exportação, exclusão e retenção — **desligada até o dono mandar ligar**), `LGPD_ERASE_GRACE_DAYS` (carência da exclusão de empresa; padrão 30, mínimo 7 — `server/lgpd.js:20-22,57-60`) e `SIGNUP_TRIAL_DAYS` (teste do cadastro aberto; padrão 7 — `server/plans.js:80`).

## 4. Roteiro de preenchimento (ordem sugerida)

1. Dono fornece `[RAZAO_SOCIAL]`, `[CNPJ]`, `[ENDERECO_KODEX]` e cria a caixa `[CANAL_PRIVACIDADE]`.
2. Dono confirma `[ENCARREGADO]` (Victor Vasconcelos) e o advogado valida a nomeação.
3. Advogado revisa 01–08 e define `[FORO]`, `[PRAZO_RESPOSTA_TITULAR]`, `[PRAZO_INCIDENTE_OFICINA]`, `[VERSAO]` e `[DATA_VIGENCIA]`.
4. Dono informa `[VALOR_MENSALIDADE]` e `[VALOR_ADESAO]`.
5. Só então as variáveis da seção 3 são preenchidas e as páginas públicas publicadas, **depois** da aprovação do advogado.
