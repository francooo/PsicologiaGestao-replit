import { and, eq, isNull, ne, or } from "drizzle-orm";
import { db } from "../db";
import { companies, companyMemberships, users } from "@shared/schema";
import { PLANS, isPlanKey } from "@shared/plans";
import { AsaasError, createCustomer, createSubscription, isAsaasConfigured } from "../services/asaas";
import { recordSubscriptionEvent } from "./subscriptions";
import { todaySaoPaulo } from "./companies";

/** Days of free trial for a self-service clinic (the sign-up day counts as the first). */
export const TRIAL_DAYS = 7;

export const plusDays = (date: string, days: number) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** First active admin of the clinic: the Asaas customer's contact. */
async function billingContact(companyId: number) {
  const [row] = await db
    .select({ email: users.email, fullName: users.fullName })
    .from(companyMemberships)
    .innerJoin(users, eq(users.id, companyMemberships.userId))
    .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.role, "admin"), eq(companyMemberships.status, "active")))
    .orderBy(companyMemberships.id)
    .limit(1);
  return row;
}

/**
 * Makes sure a self-service clinic has its customer and monthly subscription in Asaas. Safe to
 * call again: what already exists is kept. The first charge is due on the last trial day, so
 * paying it keeps the clinic working without a gap; until then nothing is charged.
 */
export async function ensureAsaasSubscription(companyId: number): Promise<{ ok: true; created: boolean } | { ok: false; message: string }> {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (!company || company.billingProvider !== "asaas") return { ok: false, message: "Clínica sem cobrança pelo Asaas." };
  if (company.asaasSubscriptionId) return { ok: true, created: false };
  if (!isAsaasConfigured()) return { ok: false, message: "Asaas não configurado." };
  if (!isPlanKey(company.plan)) return { ok: false, message: "Clínica sem plano." };
  if (!company.billingDocument) return { ok: false, message: "Clínica sem CPF/CNPJ para cobrança." };

  try {
    let customerId = company.asaasCustomerId;
    if (!customerId) {
      const contact = await billingContact(companyId);
      if (!contact?.email) return { ok: false, message: "Clínica sem administrador com e-mail." };
      const customer = await createCustomer({
        name: company.name,
        cpfCnpj: company.billingDocument,
        email: contact.email,
        mobilePhone: company.billingPhone,
        externalReference: String(companyId),
      });
      customerId = customer.id;
      await db.update(companies).set({ asaasCustomerId: customerId }).where(eq(companies.id, companyId));
    }

    const plan = PLANS[company.plan];
    const today = todaySaoPaulo();
    // Next charge on the last day already covered (trial or paid period), or today when it is over
    const due = company.accessValidUntil && company.accessValidUntil > today ? company.accessValidUntil : today;
    const subscription = await createSubscription({
      customer: customerId,
      value: plan.price,
      nextDueDate: due,
      description: `ConsultaPsi — plano ${plan.name}`,
      externalReference: String(companyId),
    });
    await db.update(companies).set({ asaasSubscriptionId: subscription.id }).where(eq(companies.id, companyId));
    await recordSubscriptionEvent(companyId, "asaas_linked", { asaasSubscriptionId: subscription.id, nextDueDate: due }, null);
    return { ok: true, created: true };
  } catch (error) {
    const message = error instanceof AsaasError ? error.message : (error as Error).message || "erro";
    console.error(`asaas sync company ${companyId}:`, error);
    await recordSubscriptionEvent(companyId, "asaas_sync_failed", { message: message.slice(0, 300) }, null).catch(() => {});
    return { ok: false, message };
  }
}

/** Daily retry for self-service clinics whose Asaas subscription could not be created at sign-up. */
export async function syncPendingAsaasSubscriptions() {
  const pending = await db
    .select({ id: companies.id })
    .from(companies)
    .where(
      and(
        eq(companies.billingProvider, "asaas"),
        eq(companies.status, "active"),
        isNull(companies.asaasSubscriptionId),
        or(isNull(companies.billingStatus), ne(companies.billingStatus, "canceled")),
      ),
    );
  const results = [];
  for (const { id } of pending) results.push({ companyId: id, ...(await ensureAsaasSubscription(id)) });
  return { checked: pending.length, results };
}

/** Simple branded e-mail body (billing notices, welcome). */
export function billingEmailHtml(title: string, paragraphs: string[], cta?: { label: string; href: string }) {
  return `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;color:#1F3347">
  <h2 style="font-size:20px">${title}</h2>
  ${paragraphs.map((p) => `<p style="font-size:15px;line-height:1.5">${p}</p>`).join("")}
  ${cta ? `<p style="margin:24px 0"><a href="${cta.href}" style="background:#2E729B;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">${cta.label}</a></p>` : ""}
  <p style="font-size:13px;color:#6B7178">ConsultaPsi</p>
</div>`;
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
