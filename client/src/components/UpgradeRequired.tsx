import { Link } from "wouter";
import { Lock } from "lucide-react";
import Sidebar from "@/components/sidebar";
import MobileNav from "@/components/mobile-nav";
import { cpButton } from "@/components/cp/PageHeader";
import { useAuth } from "@/hooks/use-auth";
import { SUBSCRIPTION_HREF, usePlan } from "@/lib/plan";
import { PLANS, cheapestPlanWith, type FeatureKey } from "@shared/plans";

/** Page shown instead of a feature the clinic's plan doesn't include. */
export function UpgradeRequired({ feature }: { feature: FeatureKey }) {
  const { user } = useAuth();
  const { plan, upgradeText } = usePlan();
  const target = cheapestPlanWith(feature);
  const isAdmin = user?.role === "admin";
  return (
    <div className="flex h-screen bg-cp-bg">
      <Sidebar />
      <div className="ml-0 flex-1 overflow-x-hidden pt-16 md:ml-64 md:pt-0">
        <MobileNav />
        <main className="flex min-h-[70vh] items-center justify-center p-4 sm:p-7">
          <div className="max-w-md rounded-2xl border border-cp-divider bg-white p-8 text-center shadow-[0_10px_40px_-20px_rgba(36,54,71,0.18)]">
            <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-cp-action-soft">
              <Lock className="h-6 w-6 text-cp-action" />
            </span>
            <h1 className="text-[20px] font-semibold text-cp-ink">{upgradeText(feature)}</h1>
            <p className="mt-2 text-sm text-cp-muted">
              {plan ? `Sua clínica está no plano ${plan.name}. ` : ""}
              O plano {target.name} custa R$ {PLANS[target.key].price}/mês e inclui {target.highlights.slice(0, 3).join(", ").toLowerCase()}.
            </p>
            {isAdmin ? (
              <Link href={SUBSCRIPTION_HREF} className={`${cpButton.primary} mt-6 inline-flex`}>
                Ver planos e mudar
              </Link>
            ) : (
              <p className="mt-6 text-sm text-cp-muted">Peça ao administrador da clínica para mudar o plano.</p>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
