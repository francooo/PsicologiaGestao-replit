import { useAuth } from "@/hooks/use-auth";
import { FEATURES, PLANS, cheapestPlanWith, isPlanKey, type FeatureKey } from "@shared/plans";

/** The active clinic's plan: what it can use and what to say when something is outside it. */
export function usePlan() {
  const { user } = useAuth();
  const company = user?.activeCompany ?? null;
  const features = company?.features ?? Object.keys(FEATURES);
  const plan = company && isPlanKey(company.plan) ? PLANS[company.plan] : null;
  return {
    plan,
    can: (feature: FeatureKey) => features.includes(feature),
    maxProfessionals: company?.maxProfessionals ?? null,
    /** "Salas e reservas está disponível a partir do plano Intermediário." */
    upgradeText: (feature: FeatureKey) => `${FEATURES[feature]} está disponível a partir do plano ${cheapestPlanWith(feature).name}.`,
  };
}

/** Where the clinic's admin manages the subscription. */
export const SUBSCRIPTION_HREF = "/profile#assinatura";
