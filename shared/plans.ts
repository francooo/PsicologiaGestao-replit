// What each subscription plan includes. Single source for the server (route guards, seat limit),
// the web and mobile apps (padlocks, upgrade prompts), the owner panel and the signup page.
// A clinic without a plan (`plan = null`: the clinics from before self-service) has everything.

export const PLAN_KEYS = ["solo", "intermediario", "expert"] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

export const FEATURES = {
  rooms: "Salas e reservas",
  team: "Recepção e equipe com papéis",
  booking_link: "Link de agendamento para o paciente",
  cash_flow_export: "Exportação do fluxo de caixa",
  invoices: "Notas fiscais e gestão de notas",
  commissions: "Repasses e comissões",
  ai: "Inteligência artificial",
} as const;
export type FeatureKey = keyof typeof FEATURES;

export type PlanInfo = {
  key: PlanKey;
  name: string;
  price: number;
  /** Psychologist profiles allowed in the clinic; null = unlimited */
  maxProfessionals: number | null;
  features: readonly FeatureKey[];
  /** What the sales page lists for the plan (cumulative with the plans below it) */
  highlights: readonly string[];
};

const TEAM_FEATURES: FeatureKey[] = ["rooms", "team", "booking_link", "cash_flow_export", "invoices", "commissions"];

export const PLANS: Record<PlanKey, PlanInfo> = {
  solo: {
    key: "solo",
    name: "Solo",
    price: 39,
    maxProfessionals: 1,
    features: [],
    highlights: [
      "Agenda presencial e online",
      "Pacientes e prontuário completo",
      "Lembretes pelo WhatsApp",
      "Google Agenda e Google Meet",
      "Formulários de acompanhamento",
      "Financeiro: receitas e despesas",
    ],
  },
  intermediario: {
    key: "intermediario",
    name: "Intermediário",
    price: 99,
    maxProfessionals: 5,
    features: TEAM_FEATURES,
    highlights: [
      "Recepção e equipe com papéis",
      "Salas e reservas sem conflito de horário",
      "Link de agendamento para o paciente",
      "Fluxo de caixa com exportação",
      "Notas fiscais e gestão de notas",
      "Repasses e comissões",
    ],
  },
  expert: {
    key: "expert",
    name: "Expert",
    price: 149,
    maxProfessionals: null,
    features: [...TEAM_FEATURES, "ai"],
    highlights: [
      "Transcrição e resumo das sessões online, com consentimento do paciente",
      "Rascunho da evolução por IA a partir das suas anotações",
      "Acompanhamento do paciente entre as sessões",
      "Assistente de IA por texto e voz",
      "Resumo de documentos com IA",
      "Leitura de notas fiscais com IA",
      "Suporte prioritário",
    ],
  },
};

export const isPlanKey = (v: unknown): v is PlanKey => typeof v === "string" && (PLAN_KEYS as readonly string[]).includes(v);

/** The clinic's plan includes the feature (no plan = legacy clinic = everything). */
export function hasFeature(plan: string | null | undefined, feature: FeatureKey) {
  if (!plan || !isPlanKey(plan)) return true;
  return PLANS[plan].features.includes(feature);
}

/** Psychologist profiles allowed; null = unlimited (also for clinics without a plan). */
export function maxProfessionals(plan: string | null | undefined) {
  if (!plan || !isPlanKey(plan)) return null;
  return PLANS[plan].maxProfessionals;
}

/** The cheapest plan that includes the feature, for "Disponível no plano X". */
export function cheapestPlanWith(feature: FeatureKey): PlanInfo {
  return PLAN_KEYS.map((k) => PLANS[k]).find((p) => p.features.includes(feature)) ?? PLANS.expert;
}

/** The cheapest plan that fits `count` professionals. */
export function cheapestPlanFor(count: number): PlanInfo {
  return PLAN_KEYS.map((k) => PLANS[k]).find((p) => p.maxProfessionals === null || p.maxProfessionals >= count) ?? PLANS.expert;
}

/**
 * The plan whose limits apply. Only self-service clinics (billed by Asaas) are restricted: for the
 * clinics recorded by hand in the owner panel the plan is informative and they keep everything.
 * During the free trial every clinic has everything; the chosen plan limits from the first payment.
 */
export const enforcedPlan = (
  plan: string | null | undefined,
  billingProvider: string | null | undefined,
  billingStatus?: string | null,
) => (billingProvider === "asaas" && billingStatus !== "trialing" ? plan ?? null : null);

/** Features the clinic can use, sent to the apps with the active company. */
export function planFeatures(plan: string | null | undefined): FeatureKey[] {
  return (Object.keys(FEATURES) as FeatureKey[]).filter((f) => hasFeature(plan, f));
}
