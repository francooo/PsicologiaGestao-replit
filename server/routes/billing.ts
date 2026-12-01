import { Router, type Request, type Response, type NextFunction } from "express";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { companies, companyMemberships } from "@shared/schema";
import { FEATURES, PLANS, PLAN_KEYS, isPlanKey, type PlanKey } from "@shared/plans";
import { AsaasError, deleteSubscription, listCustomerPayments, updateSubscriptionValue, type AsaasPayment } from "../services/asaas";
import { countProfessionals, isAccessExpired, isPaymentPending, PAYMENT_GRACE_DAYS, todaySaoPaulo } from "../lib/companies";
import { ensureAsaasSubscription } from "../lib/billing";
import { recordSubscriptionEvent } from "../lib/subscriptions";

// Mounted at /api — Configurações → Assinatura (admin of the active clinic). Self-service clinics
// (billingProvider "asaas") see their invoices and change, cancel or reactivate the plan; clinics
// billed by hand only see their plan. requireCompany lets an expired self-service admin through here.
const router = Router();

function requireClinicAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated() || !req.companyId) return res.status(401).json({ message: "Não autenticado" });
  if (req.user.role !== "admin") return res.status(403).json({ message: "Só o administrador da clínica gerencia a assinatura." });
  next();
}
router.use("/billing", requireClinicAdmin);

async function loadCompany(id: number) {
  const [company] = await db.select().from(companies).where(eq(companies.id, id));
  return company;
}

const notSelfService = { message: "A assinatura desta clínica é gerenciada pelo suporte. Fale com a gente para mudar o plano.", code: "MANUAL_BILLING" };

/** Invoice as the screen shows it. */
const invoice = (p: AsaasPayment) => ({
  id: p.id,
  value: Number(p.value),
  dueDate: p.dueDate,
  status: p.status,
  paidAt: p.paymentDate ?? p.clientPaymentDate ?? p.confirmedDate ?? null,
  billingType: p.billingType,
  invoiceUrl: p.invoiceUrl,
});
const OPEN_STATUSES = ["PENDING", "OVERDUE"];

// GET /api/billing — plan, situation and the open invoice
router.get("/billing", async (req, res) => {
  try {
    const company = await loadCompany(req.companyId!);
    if (!company) return res.status(404).json({ message: "Clínica não encontrada." });
    const selfService = company.billingProvider === "asaas";
    const grace = selfService ? PAYMENT_GRACE_DAYS : 0;

    let openInvoice = null;
    let invoicesError = null;
    if (selfService && company.asaasCustomerId) {
      try {
        const payments = await listCustomerPayments(company.asaasCustomerId);
        const open = payments.filter((p) => OPEN_STATUSES.includes(p.status)).sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
        openInvoice = open ? invoice(open) : null;
      } catch (error) {
        console.error("GET /api/billing (asaas):", error);
        invoicesError = "Não foi possível consultar as faturas agora.";
      }
    }

    res.json({
      selfService,
      plan: company.plan,
      monthlyPrice: company.monthlyPrice === null ? null : Number(company.monthlyPrice),
      billingStatus: company.billingStatus,
      trialEndsAt: company.trialEndsAt,
      accessValidUntil: company.accessValidUntil,
      accessExpired: isAccessExpired(company.accessValidUntil, grace),
      paymentPending: isPaymentPending(company.accessValidUntil, company.billingProvider),
      graceDays: grace,
      subscriptionReady: !!company.asaasSubscriptionId,
      professionals: await countProfessionals(company.id),
      openInvoice,
      invoicesError,
      // The app can't import shared/plans.ts: it renders the plan choices from here
      plans: PLAN_KEYS.map((k) => {
        const p = PLANS[k];
        return { key: p.key, name: p.name, price: p.price, maxProfessionals: p.maxProfessionals, highlights: p.highlights };
      }),
    });
  } catch (error) {
    console.error("GET /api/billing:", error);
    res.status(500).json({ message: "Erro ao carregar a assinatura." });
  }
});

// GET /api/billing/payments — the subscription's invoices in Asaas, newest first
router.get("/billing/payments", async (req, res) => {
  try {
    const company = await loadCompany(req.companyId!);
    if (!company?.asaasCustomerId) return res.json([]);
    const payments = await listCustomerPayments(company.asaasCustomerId);
    res.json(payments.map(invoice).sort((a, b) => b.dueDate.localeCompare(a.dueDate)));
  } catch (error) {
    console.error("GET /api/billing/payments:", error);
    res.status(502).json({ message: "Não foi possível consultar as faturas no Asaas agora. Tente de novo em instantes." });
  }
});

/** What stops the clinic from moving to `plan` (people beyond its limits), or null. */
async function downgradeBlocker(companyId: number, plan: PlanKey) {
  const target = PLANS[plan];
  if (target.maxProfessionals !== null) {
    const count = await countProfessionals(companyId);
    if (count > target.maxProfessionals) {
      return `O plano ${target.name} permite ${target.maxProfessionals === 1 ? "1 profissional" : `até ${target.maxProfessionals} profissionais`}, e a clínica tem ${count}. Desative ${count - target.maxProfessionals} em Psicólogas antes de mudar.`;
    }
  }
  if (!target.features.includes("team")) {
    const reception = await db
      .select({ id: companyMemberships.id })
      .from(companyMemberships)
      .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.role, "receptionist"), eq(companyMemberships.status, "active")));
    if (reception.length) {
      return `O plano ${target.name} não inclui ${FEATURES.team.toLowerCase()}. Remova o acesso de ${reception.length === 1 ? "1 recepcionista" : `${reception.length} recepcionistas`} em Permissões antes de mudar.`;
    }
  }
  return null;
}

const asaasMessage = (error: unknown) =>
  error instanceof AsaasError ? `O Asaas recusou a alteração: ${error.message}` : "Não foi possível falar com o Asaas agora. Tente de novo em instantes.";

// POST /api/billing/plan { plan } — permissions change now, the new value from the next invoice
router.post("/billing/plan", async (req, res) => {
  const parsed = z.object({ plan: z.enum(PLAN_KEYS, { message: "Plano inválido." }) }).safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0].message });
  const { plan } = parsed.data;

  try {
    const company = await loadCompany(req.companyId!);
    if (!company) return res.status(404).json({ message: "Clínica não encontrada." });
    if (company.billingProvider !== "asaas") return res.status(409).json(notSelfService);
    if (company.billingStatus === "canceled") return res.status(409).json({ message: "Reative a assinatura antes de mudar de plano." });
    if (company.plan === plan) return res.json({ ok: true, plan });

    const blocker = await downgradeBlocker(company.id, plan);
    if (blocker) return res.status(409).json({ message: blocker, code: "PLAN_DOWNGRADE_BLOCKED" });

    const target = PLANS[plan];
    // Asaas first: if it refuses, the clinic keeps its plan and price
    if (company.asaasSubscriptionId) {
      try {
        await updateSubscriptionValue(company.asaasSubscriptionId, target.price, `ConsultaPsi — plano ${target.name}`);
      } catch (error) {
        console.error("POST /api/billing/plan (asaas):", error);
        return res.status(502).json({ message: asaasMessage(error) });
      }
    }
    await db.update(companies).set({ plan, monthlyPrice: String(target.price) }).where(eq(companies.id, company.id));
    await recordSubscriptionEvent(company.id, "plan_changed", { from: company.plan, to: plan }, req.user!.id);
    await recordSubscriptionEvent(company.id, "price_changed", { from: company.monthlyPrice, to: target.price }, req.user!.id);
    if (!company.asaasSubscriptionId) await ensureAsaasSubscription(company.id);
    res.json({ ok: true, plan });
  } catch (error) {
    console.error("POST /api/billing/plan:", error);
    res.status(500).json({ message: "Erro ao mudar o plano." });
  }
});

// POST /api/billing/cancel — no new charges; the clinic keeps the days already paid
router.post("/billing/cancel", async (req, res) => {
  try {
    const company = await loadCompany(req.companyId!);
    if (!company) return res.status(404).json({ message: "Clínica não encontrada." });
    if (company.billingProvider !== "asaas") return res.status(409).json(notSelfService);
    if (company.billingStatus === "canceled") return res.json({ ok: true });

    if (company.asaasSubscriptionId) {
      try {
        await deleteSubscription(company.asaasSubscriptionId);
      } catch (error) {
        // Already gone in Asaas: cancel here too
        if (!(error instanceof AsaasError && error.status === 404)) {
          console.error("POST /api/billing/cancel (asaas):", error);
          return res.status(502).json({ message: asaasMessage(error) });
        }
      }
    }
    await db.update(companies).set({ billingStatus: "canceled", asaasSubscriptionId: null }).where(eq(companies.id, company.id));
    await recordSubscriptionEvent(company.id, "billing_canceled", { by: "clinic", asaasSubscriptionId: company.asaasSubscriptionId }, req.user!.id);
    res.json({ ok: true, accessValidUntil: company.accessValidUntil });
  } catch (error) {
    console.error("POST /api/billing/cancel:", error);
    res.status(500).json({ message: "Erro ao cancelar a assinatura." });
  }
});

// POST /api/billing/reactivate { plan? } — new subscription, first charge at the end of the paid days
router.post("/billing/reactivate", async (req, res) => {
  const parsed = z.object({ plan: z.enum(PLAN_KEYS).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ message: "Plano inválido." });

  try {
    const company = await loadCompany(req.companyId!);
    if (!company) return res.status(404).json({ message: "Clínica não encontrada." });
    if (company.billingProvider !== "asaas") return res.status(409).json(notSelfService);
    if (company.billingStatus !== "canceled" && company.asaasSubscriptionId) return res.json({ ok: true });

    const plan = parsed.data.plan ?? (isPlanKey(company.plan) ? company.plan : "solo");
    const blocker = plan !== company.plan ? await downgradeBlocker(company.id, plan) : null;
    if (blocker) return res.status(409).json({ message: blocker, code: "PLAN_DOWNGRADE_BLOCKED" });

    const stillPaid = !!company.accessValidUntil && company.accessValidUntil >= todaySaoPaulo();
    await db
      .update(companies)
      .set({ plan, monthlyPrice: String(PLANS[plan].price), billingStatus: stillPaid ? "active" : "overdue" })
      .where(eq(companies.id, company.id));
    const result = await ensureAsaasSubscription(company.id);
    if (!result.ok) {
      await db.update(companies).set({ billingStatus: "canceled" }).where(eq(companies.id, company.id));
      return res.status(502).json({ message: `Não foi possível reativar agora: ${result.message}` });
    }
    await recordSubscriptionEvent(company.id, "billing_reactivated", { plan }, req.user!.id);
    res.json({ ok: true });
  } catch (error) {
    console.error("POST /api/billing/reactivate:", error);
    res.status(500).json({ message: "Erro ao reativar a assinatura." });
  }
});

export default router;
