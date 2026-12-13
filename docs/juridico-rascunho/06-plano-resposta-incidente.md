> **RASCUNHO — revisar com advogado antes de qualquer uso.**
> Plano interno de resposta a incidente de segurança com dados pessoais. **Todos os prazos são `[A DEFINIR]`.** A comunicação à ANPD e aos titulares deve seguir, em "prazo razoável", a **regulamentação vigente da ANPD** (LGPD, art. 48) — o advogado deve confirmar o prazo e o formulário atuais antes de este plano ser adotado; este rascunho não afirma número de horas/dias.

# Plano de Resposta a Incidente — MotoBot

**Versão:** `[A DEFINIR]` · **Dono do plano:** `[A DEFINIR — responsável KodeX]` · **Revisão:** `[A DEFINIR — periodicidade]`

## 1. O que é um incidente (exemplos do MotoBot)

- Acesso não autorizado ao painel de uma oficina ou ao Painel mestre (`/master`) — conta comprometida, senha vazada, sessão roubada.
- Vazamento ou perda de arquivo de **backup** (banco SQLite baixado pelo Painel mestre; cópia `data-backup-…` da VPS), da pasta de dados, de `master.key`/`setup.key`, ou de **chave de API de IA**.
- Comprometimento da **sessão do WhatsApp** de uma oficina (pasta `whatsapp/`), do número ou da VPS (acesso `root`/SSH).
- Envio de mensagem a destinatário errado, ou campanha enviada a quem não aceitou promoções.
- Acesso de uma oficina a dados de outra (falha de isolamento).
- Exposição de dados pelo provedor de IA, Google, e-mail, hospedagem ou por e-mail de redefinição interceptado.
- Banimento do número de WhatsApp **não é** incidente de dados por si só, mas deve ser registrado (continuidade do serviço).

## 2. Papéis

| Papel | Quem | Responsabilidade |
|---|---|---|
| Coordenador do incidente | `[A DEFINIR]` | decide a classificação, conduz o plano |
| Responsável técnico | `[A DEFINIR]` | conter, preservar evidências, corrigir |
| Encarregado/DPO | `[A DEFINIR]` | avalia risco ao titular, apoia comunicação |
| Jurídico/advogado | `[A DEFINIR]` | orienta comunicação à ANPD/titulares e contratos |
| Comunicação com clientes (oficinas) | `[A DEFINIR]` | envia os avisos |
| Contato da oficina (controladora) | `[A DEFINIR — por oficina]` | decide e conduz comunicação aos titulares dela |

## 3. Quem avisa quem e em quanto tempo

> A KodeX é **operadora** dos dados dos clientes finais e **controladora** dos dados de conta/cobrança. Isso muda quem comunica a ANPD e os titulares (a validar com o advogado).

| De | Para | Quando | Prazo |
|---|---|---|---|
| Quem detectou (qualquer pessoa da equipe) | Coordenador do incidente | imediatamente após a detecção | `[A DEFINIR]` |
| Coordenador | Responsável técnico, DPO e advogado | após triagem inicial | `[A DEFINIR]` |
| KodeX (operadora) | **Oficina afetada** (controladora) | ao confirmar que dados dela podem ter sido afetados | `[A DEFINIR — prazo contratual no DPA]` |
| Oficina (controladora) | **ANPD** | se o incidente puder acarretar risco ou dano relevante aos titulares | "prazo razoável" conforme regulamentação vigente — `[A DEFINIR com advogado: prazo e formulário atuais]` |
| Oficina (controladora) | **Titulares afetados** | idem | idem |
| KodeX (controladora, dados de conta) | **ANPD e titulares** (usuários/empresas) | idem | idem |
| KodeX | Suboperador afetado (ou que originou o incidente) | conforme o caso | `[A DEFINIR]` |
| KodeX | Seguradora/outros `[A DEFINIR se houver]` | `[A DEFINIR]` | `[A DEFINIR]` |

## 4. Fases

### 4.1 Detecção e triagem
Fontes: avisos de usuários, auditoria da oficina/mestre (`password_reset`, `user_created`, `database_backup`, `whatsapp_receive_failed`, `assistant_internal_error`, `scheduler_failed`), logs do Docker, alerta do provedor. `[A DEFINIR — monitoramento e quem olha; hoje não há alerta automático no repositório]`
Registrar: data/hora, quem detectou, sistema/oficina, descrição, categoria de dados.

### 4.2 Contenção (exemplos operacionais)
- Desativar usuário e encerrar sessões (Painel mestre → Usuários: desativar encerra sessões e links de redefinição); trocar senhas (Painel mestre → nova senha).
- Revogar chaves de bot e **rotacionar a chave de API do provedor de IA**; revogar o acesso do Google (desconectar); regenerar `setup.key`/`master.key` com cuidado (a troca de `master.key` torna ilegíveis campos cifrados — planejar). `[A DEFINIR — procedimento de rotação]`
- Suspender a oficina afetada ou desligar o WhatsApp dela; desligar `ENABLE_WHATSAPP` se a sessão estiver exposta; invalidar a sessão do WhatsApp (desconectar) e reconectar por QR.
- Isolar a VPS/rede, trocar credenciais SSH/`root` `[A DEFINIR]`.

### 4.3 Preservação de evidências
Copiar logs do Docker e as tabelas `audit` (oficina e mestre) antes de qualquer limpeza; **não** executar `rm -rf` em backups sem registrar. `[A DEFINIR — local seguro das evidências]`

### 4.4 Avaliação de risco aos titulares
Quais dados (telefone, nome, placa, conversas, mídia, hash de senha, chaves), quantos titulares, quais oficinas, probabilidade de dano, medidas que reduzem o risco (ex.: dado cifrado e chave não exposta). Documentar a decisão **mesmo quando não houver comunicação**. `[A DEFINIR — modelo de avaliação]`

### 4.5 Comunicação
- À oficina: o que ocorreu, dados e titulares afetados, medidas adotadas, contato `[A DEFINIR — modelo de mensagem]`.
- À ANPD e aos titulares: conteúdo mínimo conforme a regulamentação vigente; redigido com o advogado `[A DEFINIR]`.
- Não afirmar causas ou números não confirmados.

### 4.6 Erradicação e recuperação
Corrigir a causa, restaurar de backup íntegro, validar o isolamento entre oficinas, testar login/WhatsApp/IA, monitorar. `[A DEFINIR — restauração testada: hoje não documentada]`

### 4.7 Pós-incidente
Relatório (linha do tempo, causa raiz, impacto, ações), lições aprendidas, atualização do ROPA (`07-…`), do DPA e deste plano; treinamento. Guardar o registro do incidente por `[A DEFINIR]`.

## 5. Registro de incidentes (modelo)

| ID | Data/hora detecção | Detectado por | Oficina(s) | Dados afetados | Titulares (nº aprox.) | Classificação | Contenção | Comunicações (quem/quando) | Encerramento |
|---|---|---|---|---|---|---|---|---|---|
| `[A DEFINIR]` | | | | | | | | | |

## 6. Contatos de emergência
`[A DEFINIR — telefones/e-mails internos, advogado, provedor de hospedagem, ANPD]`
