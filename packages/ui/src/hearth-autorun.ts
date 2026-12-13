/**
 * Whether a Hearth template card may autorun: only for the plain profile,
 * never for Preact+htm cards and never without a verified template.
 * Regression guard for the December 13 takeover fix where
 * `profileOverride: "plain"` made `!profile` false for every starter card.
 */
export function hearthTemplateMayAutorun(
  profile: string | undefined,
  templateTrusted: boolean,
  allowTemplateAutorun: boolean,
): boolean {
  return profile !== "preact-htm" && templateTrusted && allowTemplateAutorun;
}
