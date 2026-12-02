import { Router, type Request } from "express";
import { desc, eq } from "drizzle-orm";
import { db } from "../db";
import { asaasWebhookEvents, companies, subscriptionPayments } from "@shared/schema";
import { asaasEnvironment, getSubscription, listCustomerPayments, listWebhooks } from "../services/asaas";
import { hasCronSecret } from "./twilio";

// Mounted at /api — read-only diagnosis of the Asaas billing, guarded by CRON_SECRET.
//   GET /api/cron/asaas-status               webhook config + recent webhook deliveries
//   GET /api/cron/asaas-status?companyId=2   also that clinic's Asaas subscription/charges vs our records
// Only GET calls to Asaas: it never creates, changes or cancels anything. No API key or webhook token in the answer.
const router = Router();

/** Runs an Asaas call and reports its error instead of failing the whole diagnosis. */
async function safe<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (error) {
    return { error: (error as Error).message };
  }
}

router.get("/cron/asaas-status", async (req: Request, res) => {
  if (!hasCronSecret(req)) return res.status(401).json({ message: "Não autorizado" });
  try {
    const webhookEvents = await db
      .select({
        id: asaasWebhookEvents.id,
        event: asaasWebhookEvents.event,
        companyId: asaasWebhookEvents.companyId,
        receivedAt: asaasWebhookEvents.receivedAt,
        processedAt: asaasWebhookEvents.processedAt,
        error: asaasWebhookEvents.error,
      })
      .from(asaasWebhookEvents)
      .orderBy(desc(asaasWebhookEvents.receivedAt))
      .limit(15);

    const out: Record<string, unknown> = {
      environment: asaasEnvironment(),
      webhookTokenSet: !!process.env.ASAAS_WEBHOOK_TOKEN,
      webhooks: await safe(listWebhooks),
      recentWebhookEvents: webhookEvents,
    };

    const companyId = Number(req.query.companyId);
    if (Number.isInteger(companyId) && companyId > 0) {
      const [company] = await db
        .select({
          id: companies.id,
          name: companies.name,
          billingProvider: companies.billingProvider,
          billingStatus: companies.billingStatus,
          accessValidUntil: companies.accessValidUntil,
          asaasCustomerId: companies.asaasCustomerId,
          asaasSubscriptionId: companies.asaasSubscriptionId,
        })
        .from(companies)
        .where(eq(companies.id, companyId));
      if (!company) return res.status(404).json({ ...out, message: "Clínica não encontrada." });

      const ourPayments = await db
        .select({
          amount: subscriptionPayments.amount,
          paidAt: subscriptionPayments.paidAt,
          method: subscriptionPayments.method,
          validUntilAfter: subscriptionPayments.validUntilAfter,
          externalId: subscriptionPayments.externalId,
        })
        .from(subscriptionPayments)
        .where(eq(subscriptionPayments.companyId, companyId))
        .orderBy(desc(subscriptionPayments.createdAt))
        .limit(12);

      const sub = company.asaasSubscriptionId;
      const subscription = sub
        ? await safe(async () => {
            const s = await getSubscription(sub);
            return { id: s.id, status: s.status, value: s.value, cycle: s.cycle, nextDueDate: s.nextDueDate, deleted: s.deleted ?? false };
          })
        : null;
      const asaasPayments = company.asaasCustomerId
        ? await safe(async () =>
            (await listCustomerPayments(company.asaasCustomerId!)).slice(0, 12).map((p) => ({
              id: p.id,
              subscription: p.subscription ?? null,
              status: p.status,
              value: p.value,
              billingType: p.billingType,
              dueDate: p.dueDate,
              paymentDate: p.paymentDate ?? null,
              confirmedDate: p.confirmedDate ?? null,
              inOurRecords: ourPayments.some((o) => o.externalId === p.id),
            })),
          )
        : null;

      out.company = company;
      out.ourPayments = ourPayments;
      out.asaasSubscription = subscription;
      out.asaasPayments = asaasPayments;
    }

    res.json(out);
  } catch (error) {
    console.error("cron asaas-status error:", error);
    res.status(500).json({ message: "Falha ao consultar o status do Asaas" });
  }
});

export default router;
