import { useEffect } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { accessState, endingLabel, formatDay } from "@/lib/company-access";
import { SUBSCRIPTION_HREF } from "@/lib/plan";

/**
 * Once per browser session, tells the clinic's admins that its access ends within a week, or —
 * self-service clinics — that the monthly charge is late and the access will be blocked.
 */
export function ExpiryReminder() {
  const { user } = useAuth();
  const { toast } = useToast();
  const company = user?.activeCompany;
  // Self-service clinics renew by themselves once paid: only the free trial ending is worth a notice
  const selfService = company?.billingProvider === "asaas";
  const trialing = company?.billingStatus === "trialing";
  // Free trial of an own clinic created on the first access: no plan chosen yet
  const trialNoPlan = trialing && !selfService;
  const ending = !!company && user?.role === "admin" && accessState(company) === "ending" && (!selfService || trialing);

  const pending = !!company && user?.role === "admin" && selfService && !!company.paymentPending;

  useEffect(() => {
    if (!pending || !company?.accessValidUntil) return;
    const key = `payment-reminder:${company.id}:${company.accessValidUntil}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {
      // storage blocked: remind anyway
    }
    toast({
      title: "Mensalidade em aberto",
      description: `A mensalidade de ${company.name} venceu em ${formatDay(company.accessValidUntil)}. Pague em poucos dias para o acesso não ser bloqueado.`,
      duration: 15000,
      action: (
        <ToastAction altText="Pagar a mensalidade" onClick={() => (window.location.href = SUBSCRIPTION_HREF)}>
          Pagar
        </ToastAction>
      ),
    });
  }, [pending, company?.id, company?.accessValidUntil]);

  useEffect(() => {
    if (!ending || !company?.accessValidUntil) return;
    const key = `expiry-reminder:${company.id}:${company.accessValidUntil}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch {
      // storage blocked: remind anyway
    }
    toast(
      trialNoPlan
        ? {
            title: `Teste grátis: ${endingLabel(company.accessValidUntil).toLowerCase()}`,
            description: `O teste de ${company.name} vai até ${formatDay(company.accessValidUntil)}. Escolha seu plano para continuar sem interrupção.`,
            duration: 15000,
            action: (
              <ToastAction altText="Escolher meu plano" onClick={() => (window.location.href = SUBSCRIPTION_HREF)}>
                Escolher plano
              </ToastAction>
            ),
          }
        : trialing
        ? {
            title: `Teste grátis: ${endingLabel(company.accessValidUntil).toLowerCase()}`,
            description: `O teste de ${company.name} vai até ${formatDay(company.accessValidUntil)}, quando vence a primeira mensalidade. O link de pagamento (Pix, boleto ou cartão) chega por e-mail.`,
          }
        : {
            title: `${endingLabel(company.accessValidUntil)} o acesso da clínica`,
            description: `O acesso de ${company.name} vai até ${formatDay(company.accessValidUntil)}. Fale com o suporte para renovar.`,
          },
    );
  }, [ending, trialing, trialNoPlan, company?.id, company?.accessValidUntil]);

  return null;
}
