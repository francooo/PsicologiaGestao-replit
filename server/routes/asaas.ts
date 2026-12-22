import { Router, type Request } from "express";
import { timingSafeEqual } from "crypto";
import { and, eq, or } from "drizzle-orm";
import { db } from "../db";
import { asaasWebhookEvents, companies, companyMemberships, users } from "@shared/schema";
import { methodFromBillingType, type AsaasPayment, type AsaasSubscription } from "../services/asaas";
import { recordSubscriptionEvent, recordSubscriptionPayment, saoPauloDate } from "../lib/subscriptions";
import { sendAppEmail, getAppUrl } from "../services/email";
import { isPlatformAdmin } from "../lib/companies";
import { escapeHtml, syncPendingAsaasSubscriptions } from "../lib/billing";
import { brandEmailHtml, em, strong } from "../lib/email-layout";
import { hasCronSecret } from "./twilio";
import { sendRenewalReminders } from "../lib/renewal-reminders";

// Mounted at /api — Asaas webhook (no session). Configure in Asaas → Integrações → Webhooks:
//   URL  {APP_URL}/api/asaas/webhook   ·   token = ASAAS_WEBHOOK_TOKEN   ·   events: cobranças + assinaturas
// Asaas retries a delivery until it gets a 2xx and pauses the queue after repeated failures, so
// every accepted event answers 200 and redeliveries of the same event id do nothing.
const router = Router();

function hasValidToken(req: Request) {
  const expected = process.env.ASAAS_WEBHOOK_TOKEN;
  const given = req.header("asaas-access-token");
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

type WebhookBody = {
  id?: string;
  event?: string;
  dateCreated?: string;
  payment?: AsaasPayment;
  subscription?: AsaasSubscription;
};

/** The clinic of the event: by subscription id, then customer id, then our externalReference. */
async function findCompany(body: WebhookBody) {
  const subscriptionId = body.payment?.subscription ?? body.subscription?.id ?? null;
  const customerId = body.payment?.customer ?? body.subscription?.customer ?? null;
  const conds = [];
  if (subscriptionId) conds.push(eq(companies.asaasSubscriptionId, subscriptionId));
  if (customerId) conds.push(eq(companies.asaasCustomerId, customerId));
  const ref = Number(body.payment?.externalReference ?? (body.subscription as any)?.externalReference);
  if (Number.isInteger(ref) && ref > 0) conds.push(eq(companies.id, ref));
  if (!conds.length) return undefined;
  const [company] = await db
    .select({ id: companies.id, name: companies.name, billingProvider: companies.billingProvider, asaasSubscriptionId: companies.asaasSubscriptionId })
    .from(companies)
    .where(or(...conds));
  return company?.billingProvider === "asaas" ? company : undefined;
}

async function clinicAdminEmails(companyId: number) {
  const rows = await db
    .select({ email: users.email })
    .from(companyMemberships)
    .innerJoin(users, eq(users.id, companyMemberships.userId))
    .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.role, "admin"), eq(companyMemberships.status, "active")));
  return rows.map((r) => r.email).filter((e) => e && !isPlatformAdmin(e));
}

const platformEmails = () =>
  (process.env.PLATFORM_ADMIN_EMAILS || "").split(",").map((e) => e.trim()).filter(Boolean);

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brDate = (iso: string) => iso.split("-").reverse().join("/");

async function handlePaid(companyId: number, payment: AsaasPayment) {
  const paidAt = (payment.paymentDate || payment.clientPaymentDate || payment.confirmedDate || saoPauloDate(new Date())).slice(0, 10);
  const result = await recordSubscriptionPayment({
    companyId,
    amount: Number(payment.value),
    paidAt,
    referenceMonth: payment.dueDate.slice(0, 7),
    monthsCovered: 1,
    method: methodFromBillingType(payment.billingType),
    notes: "Pagamento automático (Asaas)",
    extendValidity: true,
    createdBy: null,
    externalId: payment.id,
  });
  await db.update(companies).set({ billingStatus: "active" }).where(eq(companies.id, companyId));
  return result?.duplicate ? "duplicate payment" : "access extended";
}

async function handleOverdue(company: { id: number; name: string }, payment: AsaasPayment) {
  await db.update(companies).set({ billingStatus: "overdue" }).where(eq(companies.id, company.id));
  await recordSubscriptionEvent(company.id, "payment_overdue", { asaasPaymentId: payment.id, dueDate: payment.dueDate, value: payment.value }, null);
  const html = brandEmailHtml({
    appUrl: getAppUrl(),
    title: "Mensalidade do ConsultaPsi em aberto",
    preheader: `A mensalidade da clínica ${escapeHtml(company.name)} venceu em ${brDate(payment.dueDate)}.`,
    label: "ASSINATURA",
    eyebrow: "MENSALIDADE EM ABERTO",
    headline: `Sua mensalidade está em ${em("aberto")}.`,
    paragraphs: [
      `A mensalidade de ${strong(brl(Number(payment.value)))} da clínica ${strong(escapeHtml(company.name))} venceu em ${brDate(payment.dueDate)}. Você pode pagar por Pix, boleto ou cartão.`,
    ],
    cta: { label: "Pagar agora", href: payment.invoiceUrl },
    note: `${strong("O sistema continua funcionando por mais 5 dias.")} Depois disso o acesso fica bloqueado até o pagamento (os dados ficam guardados).`,
    footer: "Você recebe este aviso por ser administrador(a) da clínica. Se já pagou, desconsidere.",
  });
  for (const to of await clinicAdminEmails(company.id)) {
    await sendAppEmail({ to, subject: "Mensalidade do ConsultaPsi em aberto", html, kind: "payment_overdue", companyId: company.id });
  }
  return "marked overdue";
}

async function notifyPlatform(subject: string, lines: string[], companyId: number) {
  const html = brandEmailHtml({
    appUrl: getAppUrl(),
    title: escapeHtml(subject),
    preheader: escapeHtml(subject),
    label: "AVISO INTERNO",
    eyebrow: "COBRANÇA NO ASAAS",
    headline: `Aviso de ${em("cobrança")}.`,
    paragraphs: lines,
    cta: { label: "Abrir o sistema", href: getAppUrl() },
    linkFallback: false,
    footer: "Aviso interno para o dono da plataforma ConsultaPsi.",
  });
  for (const to of platformEmails()) await sendAppEmail({ to, subject, html, kind: "owner_asaas_notice", companyId });
}

async function handleEvent(body: WebhookBody): Promise<{ companyId: number | null; result: string }> {
  const event = body.event ?? "";
  const company = await findCompany(body);
  if (!company) return { companyId: null, result: "no clinic for this event" };
  const payment = body.payment;

  switch (event) {
    case "PAYMENT_CONFIRMED":
    case "PAYMENT_RECEIVED":
      return { companyId: company.id, result: payment ? await handlePaid(company.id, payment) : "no payment" };
    case "PAYMENT_OVERDUE":
      return { companyId: company.id, result: payment ? await handleOverdue(company, payment) : "no payment" };
    case "PAYMENT_REFUNDED":
    case "PAYMENT_CHARGEBACK_REQUESTED":
    case "PAYMENT_CHARGEBACK_DISPUTE":
      await recordSubscriptionEvent(company.id, "payment_refunded", { event, asaasPaymentId: payment?.id, value: payment?.value }, null);
      await notifyPlatform(`Asaas: ${event} — ${company.name}`, [
        `Evento ${strong(escapeHtml(event))} na mensalidade da clínica ${strong(escapeHtml(company.name))} (cobrança ${payment?.id ?? "?"}, ${payment ? brl(Number(payment.value)) : ""}).`,
        "O acesso da clínica não foi alterado. Confira no painel do Asaas e ajuste a validade no painel do dono, se for o caso.",
      ], company.id);
      return { companyId: company.id, result: "owner notified" };
    case "SUBSCRIPTION_DELETED":
    case "SUBSCRIPTION_INACTIVATED":
      // An old subscription (canceled and later replaced by a reactivation) doesn't cancel the new one
      if (body.subscription?.id && body.subscription.id !== company.asaasSubscriptionId) {
        return { companyId: company.id, result: "old subscription ignored" };
      }
      // The clinic keeps the days it paid for (accessValidUntil); no new charges
      await db.update(companies).set({ billingStatus: "canceled" }).where(eq(companies.id, company.id));
      await recordSubscriptionEvent(company.id, "billing_canceled", { event, asaasSubscriptionId: body.subscription?.id }, null);
      return { companyId: company.id, result: "subscription canceled" };
    default:
      return { companyId: company.id, result: "ignored" };
  }
}

router.post("/asaas/webhook", async (req, res) => {
  if (!process.env.ASAAS_WEBHOOK_TOKEN) return res.status(503).json({ message: "Webhook do Asaas não configurado." });
  if (!hasValidToken(req)) return res.status(403).json({ message: "Token inválido." });
  const body = (req.body ?? {}) as WebhookBody;
  if (!body.event) return res.status(400).json({ message: "Evento ausente." });
  // Older payloads may lack an event id: fall back to event + object id
  const eventId = body.id || `${body.event}:${body.payment?.id ?? body.subscription?.id ?? body.dateCreated ?? Date.now()}`;

  try {
    const [inserted] = await db
      .insert(asaasWebhookEvents)
      .values({ id: eventId, event: body.event, payload: body })
      .onConflictDoNothing()
      .returning({ id: asaasWebhookEvents.id });
    if (!inserted) {
      const [previous] = await db.select({ processedAt: asaasWebhookEvents.processedAt }).from(asaasWebhookEvents).where(eq(asaasWebhookEvents.id, eventId));
      if (previous?.processedAt) return res.json({ ok: true, result: "already processed" });
    }
    const { companyId, result } = await handleEvent(body);
    await db.update(asaasWebhookEvents).set({ processedAt: new Date(), companyId, error: null }).where(eq(asaasWebhookEvents.id, eventId));
    res.json({ ok: true, result });
  } catch (error) {
    console.error("asaas webhook error:", error);
    await db
      .update(asaasWebhookEvents)
      .set({ error: (error as Error).message?.slice(0, 500) ?? "erro" })
      .where(eq(asaasWebhookEvents.id, eventId))
      .catch(() => {});
    // Asaas retries later; the event id keeps the retry idempotent
    res.status(500).json({ message: "Erro ao processar o evento." });
  }
});

// Daily (Vercel Cron): creates the Asaas subscription of self-service clinics where it failed at sign-up
const runAsaasSync = async (req: Request, res: any) => {
  if (!hasCronSecret(req)) return res.status(401).json({ message: "Não autorizado" });
  try {
    res.json(await syncPendingAsaasSubscriptions());
  } catch (error) {
    console.error("cron asaas-sync error:", error);
    res.status(500).json({ message: "Falha ao sincronizar com o Asaas" });
  }
};
router.get("/cron/asaas-sync", runAsaasSync);
router.post("/cron/asaas-sync", runAsaasSync);

// Daily (Vercel Cron): e-mails clinic admins 2 days before and on the day the paid period ends.
// ?dryRun=1 lists who would get it; ?companyId=X&to=e-mail sends a preview to that address only.
const runRenewalReminders = async (req: Request, res: any) => {
  if (!hasCronSecret(req)) return res.status(401).json({ message: "Não autorizado" });
  const q = req.query as Record<string, string | undefined>;
  const date = q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : undefined;
  const to = q.to && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q.to) ? q.to : undefined;
  const companyId = q.companyId ? Number(q.companyId) || undefined : undefined;
  if (to && !companyId) return res.status(400).json({ message: "Informe companyId para enviar a prévia." });
  try {
    res.json(await sendRenewalReminders({ dryRun: q.dryRun === "1" || (!!date && !to), today: date, companyId, to }));
  } catch (error) {
    console.error("cron renewal-reminders error:", error);
    res.status(500).json({ message: "Falha ao enviar os avisos de vencimento" });
  }
};
router.get("/cron/renewal-reminders", runRenewalReminders);
router.post("/cron/renewal-reminders", runRenewalReminders);

export default router;
