> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Não publicar. Descreve o que o código faz (branch `melhorias-lara`; conferido em 13/12/2026). `[A DEFINIR]` = decisão do dono/advogado; marcadores `[EM_MAIÚSCULAS]` = dados que faltam (ver `11-pontos-de-preenchimento.md`). A página pública de cookies está **aprovada e em implementação**, atrás de flag; só será publicada depois da revisão do advogado.

# Política de Cookies e Armazenamento Local — MotoBot

**Versão:** `[VERSAO]` · **Vigência:** `[DATA_VIGENCIA]` · **Responsável:** `[RAZAO_SOCIAL]` (KodeX Software House), CNPJ `[CNPJ]`

## 1. Resumo

O MotoBot usa **apenas** cookie de sessão e itens de armazenamento local do navegador que servem para o sistema funcionar ou lembrar suas preferências de tela. **Não usamos** cookies de publicidade, de análise de audiência (analytics), pixels, mapas, vídeos, fontes ou outros recursos de terceiros nas páginas do sistema. Nenhum cookie é definido nas páginas de consentimento do cliente final nem na página pública de apresentação da oficina.

## 2. O que usamos

| Nome | Onde | Para quê | Duração | Tipo |
|---|---|---|---|---|
| `motobot_session` (oficina principal) ou `motobot_<identificador da oficina>` | painel da oficina; também criado ao concluir o `/cadastro` | manter você autenticado | até 7 dias; `httpOnly`; `SameSite=Strict`; `Secure` em produção (https) | estritamente necessário |
| `motobot_master` | Painel mestre da KodeX (somente equipe) | sessão da equipe | até 7 dias; `httpOnly`; `SameSite=Strict`; caminho `/master` | estritamente necessário |
| `motobot-theme` (armazenamento local) | painel e `/cadastro` | lembrar tema claro/escuro | até você limpar os dados do navegador | preferência de interface |
| `motobot:nav-groups` (armazenamento local) | painel | lembrar quais grupos do menu estão abertos | idem | preferência de interface |
| `motobot:notifications-read:<usuário>` (armazenamento local) | painel | lembrar notificações já lidas (até 300) | idem | preferência de interface |

Não usamos `sessionStorage` nem `indexedDB`.

## 3. Cookies de terceiros e conteúdo externo

Nenhum. As fontes (Manrope e Space Grotesk) são entregues pelo nosso próprio domínio. As páginas têm links que, **se você clicar**, levam a serviços externos (WhatsApp/`wa.me` e Instagram da KodeX), que têm suas próprias políticas.

## 4. Como controlar

Você pode apagar cookies e dados do site nas configurações do navegador; ao apagar o cookie de sessão você será desconectado, e ao apagar o armazenamento local o tema e o menu voltam ao padrão.

## 5. Base legal e consentimento `[A DEFINIR com advogado]`

Por serem estritamente necessários ou de preferência solicitada por você, **não exibimos banner de consentimento hoje**. `[A DEFINIR — confirmar com advogado se o armazenamento de preferências exige aviso/consentimento; consultar o guia orientativo de cookies da ANPD.]` Se algum cookie de análise ou publicidade for adotado no futuro, esta política será atualizada **antes** e o consentimento será solicitado.

## 6. Contato

Dúvidas sobre cookies e dados pessoais: `[CANAL_PRIVACIDADE]` (encarregado: `[ENCARREGADO]` — Victor Vasconcelos, KodeX). Política de privacidade completa: `01-politica-privacidade-kodex.md`.

## 7. Alterações

Mudanças serão informadas em `[URL_PUBLICA]` `[A DEFINIR — antecedência]`.
