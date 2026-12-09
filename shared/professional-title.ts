// The title each professional chooses in their Perfil (psychologists.professionalTitle).
// Only text about ONE specific person uses it; group wording ("Psicólogas" menu, selects) stays.
// Mirror in mobile/src/utils/professional-title.ts (the app can't import from this folder).

export const PROFESSIONAL_TITLES = ["psicologa", "psicanalista"] as const;
export type ProfessionalTitle = (typeof PROFESSIONAL_TITLES)[number];

export function isProfessionalTitle(v: unknown): v is ProfessionalTitle {
  return typeof v === "string" && (PROFESSIONAL_TITLES as readonly string[]).includes(v);
}

/** "Psicóloga" or "Psicanalista"; anything unknown or missing reads as Psicóloga. */
export function professionalTitleLabel(t: string | null | undefined): string {
  return t === "psicanalista" ? "Psicanalista" : "Psicóloga";
}

/** Lowercase, for sentences: "sua psicóloga" / "sua psicanalista". */
export function professionalTitleLower(t: string | null | undefined): string {
  return professionalTitleLabel(t).toLowerCase();
}

export const PROFESSIONAL_TITLE_OPTIONS: { value: ProfessionalTitle; label: string }[] = [
  { value: "psicologa", label: "Psicóloga(o)" },
  { value: "psicanalista", label: "Psicanalista" },
];
