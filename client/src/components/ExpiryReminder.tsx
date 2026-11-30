import { useEffect } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { accessState, endingLabel, formatDay } from "@/lib/company-access";

/** Once per browser session, tells the clinic's admins that its access ends within a week. */
export function ExpiryReminder() {
  const { user } = useAuth();
  const { toast } = useToast();
  const company = user?.activeCompany;
  // Self-service clinics renew by themselves once paid: only the free trial ending is worth a notice
  const selfService = company?.billingProvider === "asaas";
  const trialing = selfService && company?.billingStatus === "trialing";
  const ending = !!company && user?.role === "admin" && accessState(company) === "ending" && (!selfService || trialing);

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
      trialing
        ? {
            title: `Teste grátis: ${endingLabel(company.accessValidUntil).toLowerCase()}`,
            description: `O teste de ${company.name} vai até ${formatDay(company.accessValidUntil)}, quando vence a primeira mensalidade. O link de pagamento (Pix, boleto ou cartão) chega por e-mail.`,
          }
        : {
            title: `${endingLabel(company.accessValidUntil)} o acesso da clínica`,
            description: `O acesso de ${company.name} vai até ${formatDay(company.accessValidUntil)}. Fale com o suporte para renovar.`,
          },
    );
  }, [ending, trialing, company?.id, company?.accessValidUntil]);

  return null;
}
