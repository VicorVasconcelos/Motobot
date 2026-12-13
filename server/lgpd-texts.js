// Texts shown or recorded by the LGPD tools. They are PLACEHOLDERS: the legal text belongs to the owner and the lawyer and is NOT published here.
// The constants are read only when the LGPD_TOOLS flag is on (server/lgpd.js never touches them otherwise).
// When the final texts are approved, change `version` together with the texts: every acceptance records the version and the SHA-256 of the exact text.
export const LGPD_DRAFT_NOTICE='RASCUNHO — aguardando aprovação do dono/advogado';

export const SIGNUP_TERMS={
  status:LGPD_DRAFT_NOTICE,
  version:'rascunho-2026-12-12',
  checkboxLabel:`Li e aceito os Termos de Uso e a Política de Privacidade (${LGPD_DRAFT_NOTICE}).`,
  texts:{
    termos_saas:`${LGPD_DRAFT_NOTICE}. [Marcador: o texto dos Termos de Uso do MotoBot será inserido aqui depois da aprovação.]`,
    privacidade:`${LGPD_DRAFT_NOTICE}. [Marcador: o texto da Política de Privacidade da KodeX será inserido aqui depois da aprovação.]`
  }
};
