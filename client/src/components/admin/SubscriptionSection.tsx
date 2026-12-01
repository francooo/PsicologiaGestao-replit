import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, CreditCard, ExternalLink, Loader2, Mail } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cpButton } from "@/components/cp/PageHeader";
import { InfoBanner } from "@/components/cp/fields";
import { StatusBadge } from "@/components/cp/StatusBadge";
import type { Tone } from "@/components/cp/status";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { SUPPORT_EMAIL, formatDay } from "@/lib/company-access";
import { cn } from "@/lib/utils";
import { PLANS, PLAN_KEYS, isPlanKey, type PlanKey } from "@shared/plans";

type Invoice = {
  id: string;
  value: number;
  dueDate: string;
  status: string;
  paidAt: string | null;
  billingType: string;
  invoiceUrl: string;
};

type Billing = {
  selfService: boolean;
  plan: string | null;
  monthlyPrice: number | null;
  billingStatus: "trialing" | "active" | "overdue" | "canceled" | null;
  trialEndsAt: string | null;
  accessValidUntil: string | null;
  accessExpired: boolean;
  paymentPending: boolean;
  graceDays: number;
  subscriptionReady: boolean;
  professionals: number;
  openInvoice: Invoice | null;
  invoicesError: string | null;
};

const BILLING_KEY = ["/api/billing"];
const PAYMENTS_KEY = ["/api/billing/payments"];

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const invoiceStatus = (s: string): { label: string; tone: Tone } => {
  if (["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"].includes(s)) return { label: "Paga", tone: "success" };
  if (s === "PENDING") return { label: "Em aberto", tone: "info" };
  if (s === "OVERDUE") return { label: "Vencida", tone: "warning" };
  if (s === "REFUNDED" || s.startsWith("REFUND")) return { label: "Estornada", tone: "neutral" };
  if (s.startsWith("CHARGEBACK")) return { label: "Contestada", tone: "danger" };
  return { label: s, tone: "neutral" };
};

function situation(b: Billing): { label: string; tone: Tone } {
  if (b.accessExpired) return { label: "Bloqueada", tone: "danger" };
  if (b.billingStatus === "canceled") return { label: "Cancelada", tone: "neutral" };
  if (b.paymentPending || b.billingStatus === "overdue") return { label: "Pagamento pendente", tone: "warning" };
  if (b.billingStatus === "trialing") return { label: "Teste grátis", tone: "info" };
  return { label: "Ativa", tone: "success" };
}

const plusDays = (iso: string, days: number) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** Configurações → Assinatura (clinic admin): plan, invoices, change plan, cancel or reactivate. */
export function SubscriptionSection({ className }: { className?: string }) {
  const { data: billing, isLoading, error } = useQuery<Billing>({ queryKey: BILLING_KEY });

  // /profile#assinatura (upgrade prompts, e-mails) scrolls here once loaded
  useEffect(() => {
    if (billing && window.location.hash === "#assinatura") {
      document.getElementById("assinatura")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [billing]);

  return (
    <section id="assinatura" className={cn("scroll-mt-6", className)} aria-labelledby="subscription-title">
      <h2 id="subscription-title" className="flex items-center gap-2 text-[18px] font-semibold text-cp-ink">
        <CreditCard className="h-5 w-5 text-cp-muted" />
        Assinatura
      </h2>
      {isLoading ? (
        <div className="flex justify-center py-6">
          <Loader2 className="h-5 w-5 animate-spin text-cp-action" />
        </div>
      ) : error || !billing ? (
        <InfoBanner variant="danger" className="mt-4">
          {errorMessage(error) || "Não foi possível carregar a assinatura."}
        </InfoBanner>
      ) : billing.selfService ? (
        <SelfService billing={billing} />
      ) : (
        <ManualBilling billing={billing} />
      )}
    </section>
  );
}

function ManualBilling({ billing }: { billing: Billing }) {
  const plan = isPlanKey(billing.plan) ? PLANS[billing.plan] : null;
  return (
    <div className="mt-4 space-y-4">
      <p className="text-sm text-cp-muted">
        {plan ? (
          <>
            Plano <strong className="text-cp-ink">{plan.name}</strong>
            {billing.monthlyPrice != null && <> · {brl(billing.monthlyPrice)}/mês</>}.{" "}
          </>
        ) : null}
        {billing.accessValidUntil ? <>Acesso até {formatDay(billing.accessValidUntil)}. </> : null}
        A assinatura desta clínica é gerenciada pelo suporte.
      </p>
      <a href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Assinatura do ConsultaPsi")}`} className={cpButton.secondary}>
        <Mail className="h-4 w-4" aria-hidden="true" />
        Falar com o suporte
      </a>
    </div>
  );
}

function SelfService({ billing }: { billing: Billing }) {
  const { toast } = useToast();
  const [confirmPlan, setConfirmPlan] = useState<PlanKey | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const plan = isPlanKey(billing.plan) ? PLANS[billing.plan] : null;
  const canceled = billing.billingStatus === "canceled";
  const status = situation(billing);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: BILLING_KEY });
    queryClient.invalidateQueries({ queryKey: PAYMENTS_KEY });
    queryClient.invalidateQueries({ queryKey: ["/api/user"] });
  };

  const changePlan = useMutation({
    mutationFn: (next: PlanKey) => apiRequest("POST", canceled ? "/api/billing/reactivate" : "/api/billing/plan", { plan: next }),
    onSuccess: (_r, next) => {
      refresh();
      toast({
        title: canceled ? "Assinatura reativada" : `Plano alterado para ${PLANS[next].name}`,
        description: canceled ? "A próxima mensalidade chega por e-mail." : "Os recursos já mudaram; o novo valor vale a partir da próxima mensalidade.",
      });
    },
    onError: (e) => toast({ title: "Não foi possível concluir", description: errorMessage(e), variant: "destructive" }),
    onSettled: () => setConfirmPlan(null),
  });

  const cancel = useMutation({
    mutationFn: () => apiRequest("POST", "/api/billing/cancel"),
    onSuccess: () => {
      refresh();
      toast({ title: "Assinatura cancelada", description: billing.accessValidUntil ? `A clínica continua com acesso até ${formatDay(billing.accessValidUntil)}.` : undefined });
    },
    onError: (e) => toast({ title: "Não foi possível cancelar", description: errorMessage(e), variant: "destructive" }),
    onSettled: () => setConfirmCancel(false),
  });

  const until = billing.accessValidUntil;
  const summary = (() => {
    if (!until) return null;
    if (canceled) return `Sem novas cobranças. A clínica tem acesso até ${formatDay(until)}.`;
    if (billing.accessExpired) return `O acesso foi bloqueado: a mensalidade venceu em ${formatDay(until)}. Pague a fatura para liberar na hora.`;
    if (billing.paymentPending) return `A mensalidade venceu em ${formatDay(until)}. Pague até ${formatDay(plusDays(until, billing.graceDays))} para o acesso não ser bloqueado.`;
    if (billing.billingStatus === "trialing") return `Teste grátis até ${formatDay(until)}. A primeira mensalidade vence nesse dia.`;
    return `Pago até ${formatDay(until)}. A próxima mensalidade chega por e-mail perto dessa data.`;
  })();

  return (
    <div className="mt-4 space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-base text-cp-ink">
          Plano <strong>{plan?.name ?? "—"}</strong>
          {billing.monthlyPrice != null && <span className="text-cp-muted"> · {brl(billing.monthlyPrice)}/mês</span>}
        </p>
        <StatusBadge label={status.label} tone={status.tone} />
      </div>
      {summary && <p className="-mt-3 text-sm text-cp-muted">{summary}</p>}

      {billing.openInvoice && (
        <InfoBanner variant={billing.openInvoice.status === "OVERDUE" ? "warning" : "info"} title={`Mensalidade de ${brl(billing.openInvoice.value)} · vence em ${formatDay(billing.openInvoice.dueDate)}`}>
          <p>Pague por Pix, boleto ou cartão. O acesso é renovado assim que o pagamento é confirmado.</p>
          <a href={billing.openInvoice.invoiceUrl} target="_blank" rel="noreferrer" className={cn(cpButton.primary, "mt-3")}>
            Pagar agora
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
          </a>
        </InfoBanner>
      )}
      {!billing.subscriptionReady && !canceled && (
        <InfoBanner variant="info">Estamos preparando a cobrança desta clínica. A primeira fatura aparece aqui e chega por e-mail.</InfoBanner>
      )}
      {billing.invoicesError && <InfoBanner variant="warning">{billing.invoicesError}</InfoBanner>}

      {/* Plans */}
      <div>
        <h3 className="mb-3 text-sm font-semibold text-cp-ink">{canceled ? "Reativar a assinatura" : "Mudar de plano"}</h3>
        <div className="grid gap-3 md:grid-cols-3">
          {PLAN_KEYS.map((key) => {
            const p = PLANS[key];
            const current = key === billing.plan;
            const overLimit = p.maxProfessionals !== null && billing.professionals > p.maxProfessionals;
            return (
              <div key={key} className={cn("flex flex-col rounded-xl border p-4", current && !canceled ? "border-cp-action bg-cp-action-soft/40" : "border-cp-border bg-white")}>
                <p className="font-semibold text-cp-ink">{p.name}</p>
                <p className="mt-1 text-xl font-semibold text-cp-ink">
                  {brl(p.price)}
                  <span className="text-sm font-normal text-cp-muted">/mês</span>
                </p>
                <p className="mt-1 text-xs text-cp-muted">
                  {p.maxProfessionals === null ? "Profissionais ilimitados" : p.maxProfessionals === 1 ? "1 profissional" : `Até ${p.maxProfessionals} profissionais`}
                </p>
                <ul className="mt-3 flex-1 space-y-1.5">
                  {p.highlights.slice(0, 4).map((h) => (
                    <li key={h} className="flex items-start gap-2 text-xs text-cp-muted">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cp-success" aria-hidden="true" />
                      {h}
                    </li>
                  ))}
                  {key !== "solo" && <li className="pl-5 text-xs text-cp-muted">+ tudo do plano {key === "expert" ? "Intermediário" : "Solo"}</li>}
                </ul>
                {current && !canceled ? (
                  <p className="mt-4 text-center text-sm font-medium text-cp-action">Plano atual</p>
                ) : (
                  <button
                    type="button"
                    className={cn(current ? cpButton.primary : cpButton.secondary, "mt-4 h-10 w-full text-sm")}
                    disabled={changePlan.isPending || overLimit}
                    title={overLimit ? `A clínica tem ${billing.professionals} profissionais` : undefined}
                    onClick={() => setConfirmPlan(key)}
                  >
                    {canceled ? `Reativar no ${p.name}` : `Mudar para ${p.name}`}
                  </button>
                )}
                {overLimit && !current && <p className="mt-2 text-center text-xs text-cp-muted">A clínica tem {billing.professionals} profissionais.</p>}
              </div>
            );
          })}
        </div>
      </div>

      <InvoiceList />

      {!canceled && (
        <div className="border-t border-cp-divider pt-4">
          <button type="button" className="text-sm font-medium text-cp-danger hover:underline" onClick={() => setConfirmCancel(true)}>
            Cancelar assinatura
          </button>
        </div>
      )}

      <AlertDialog open={confirmPlan !== null} onOpenChange={(open) => !open && setConfirmPlan(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{canceled ? "Reativar a assinatura" : "Mudar de plano"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmPlan &&
                (canceled
                  ? `A assinatura volta no plano ${PLANS[confirmPlan].name}, por ${brl(PLANS[confirmPlan].price)}/mês. A próxima mensalidade chega por e-mail.`
                  : `A clínica passa para o plano ${PLANS[confirmPlan].name}. Os recursos mudam agora e o valor de ${brl(PLANS[confirmPlan].price)}/mês vale a partir da próxima mensalidade.`)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={changePlan.isPending}>Voltar</AlertDialogCancel>
            <AlertDialogAction
              disabled={changePlan.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (confirmPlan) changePlan.mutate(confirmPlan);
              }}
            >
              {changePlan.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Confirmar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancelar a assinatura?</AlertDialogTitle>
            <AlertDialogDescription>
              Não haverá novas cobranças.{" "}
              {until ? `A clínica continua funcionando até ${formatDay(until)} e depois fica bloqueada.` : "A clínica fica bloqueada quando o período pago acabar."} Os dados
              continuam guardados, e você pode reativar quando quiser.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancel.isPending}>Manter assinatura</AlertDialogCancel>
            <AlertDialogAction
              className="bg-cp-danger hover:bg-cp-danger/90"
              disabled={cancel.isPending}
              onClick={(e) => {
                e.preventDefault();
                cancel.mutate();
              }}
            >
              {cancel.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Cancelar assinatura
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function InvoiceList() {
  const { data: invoices, isLoading, error } = useQuery<Invoice[]>({ queryKey: PAYMENTS_KEY });
  return (
    <div>
      <h3 className="mb-3 text-sm font-semibold text-cp-ink">Faturas</h3>
      {isLoading ? (
        <Loader2 className="h-5 w-5 animate-spin text-cp-action" />
      ) : error ? (
        <InfoBanner variant="warning">{errorMessage(error)}</InfoBanner>
      ) : !invoices?.length ? (
        <p className="text-sm text-cp-muted">Nenhuma fatura ainda.</p>
      ) : (
        <ul className="divide-y divide-cp-divider rounded-xl border border-cp-border">
          {invoices.map((inv) => {
            const s = invoiceStatus(inv.status);
            const open = inv.status === "PENDING" || inv.status === "OVERDUE";
            return (
              <li key={inv.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                <span className="w-24 text-cp-ink">{formatDay(inv.dueDate)}</span>
                <span className="w-24 font-medium text-cp-ink">{brl(inv.value)}</span>
                <StatusBadge label={s.label} tone={s.tone} />
                <a href={inv.invoiceUrl} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 font-medium text-cp-action hover:underline">
                  {open ? "Pagar" : "Ver"}
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
