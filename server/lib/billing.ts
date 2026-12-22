import { and, eq, isNull, ne, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { companies, companyMemberships, users } from "@shared/schema";
import { FEATURES, PLANS, PLAN_KEYS, isPlanKey, type PlanKey } from "@shared/plans";
import { isValidCpfCnpj, onlyDigits } from "@shared/documents";
import { AsaasError, createCustomer, createSubscription, deleteSubscription, isAsaasConfigured } from "../services/asaas";
import { recordSubscriptionEvent } from "./subscriptions";
import { countProfessionals, todaySaoPaulo } from "./companies";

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

/** What stops the clinic from moving to `plan` (people beyond its limits), or null. */
export async function downgradeBlocker(companyId: number, plan: PlanKey) {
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

/** Body of "Ativar pagamento automático" (clinic admin or platform owner). */
export const activationSchema = z.object({
  plan: z.enum(PLAN_KEYS, { message: "Escolha um plano." }),
  document: z
    .string({ required_error: "Informe o CPF ou CNPJ.", invalid_type_error: "Informe o CPF ou CNPJ." })
    .transform(onlyDigits)
    .refine(isValidCpfCnpj, "CPF ou CNPJ inválido."),
  phone: z
    .string()
    .nullable()
    .optional()
    .transform((v) => onlyDigits(v ?? ""))
    .refine((v) => v === "" || v.length === 10 || v.length === 11, "Celular inválido. Use DDD + número."),
});
export type ActivationInput = z.infer<typeof activationSchema>;

type BillingResult = { ok: true; nextDueDate: string } | { ok: false; status: number; message: string; code?: string };

/**
 * Moves a clinic billed by hand to the Asaas subscription. The days it already has stay: the
 * first charge is due on its last covered day (today when it is over; a clinic without any expiry
 * gets the same 7 days as a new sign-up). The plan's limits apply from now on. If Asaas refuses,
 * everything goes back to how it was (the clinic stays manual).
 */
export async function activateAsaasBilling(companyId: number, input: ActivationInput, userId: number | null): Promise<BillingResult> {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (!company) return { ok: false, status: 404, message: "Clínica não encontrada." };
  if (company.billingProvider === "asaas") {
    return { ok: false, status: 409, message: "A clínica já paga pelo Asaas. Use a tela Assinatura para mudar de plano.", code: "ALREADY_SELF_SERVICE" };
  }
  if (!isAsaasConfigured()) return { ok: false, status: 503, message: "A cobrança online ainda não está configurada." };

  const blocker = await downgradeBlocker(companyId, input.plan);
  if (blocker) return { ok: false, status: 409, message: blocker, code: "PLAN_DOWNGRADE_BLOCKED" };

  const today = todaySaoPaulo();
  const validUntil = company.accessValidUntil ?? plusDays(today, TRIAL_DAYS - 1);
  const before = {
    billingProvider: company.billingProvider,
    billingStatus: company.billingStatus,
    plan: company.plan,
    monthlyPrice: company.monthlyPrice,
    billingDocument: company.billingDocument,
    billingPhone: company.billingPhone,
    accessValidUntil: company.accessValidUntil,
    subscriptionStartedAt: company.subscriptionStartedAt,
    asaasSubscriptionId: company.asaasSubscriptionId,
  };
  await db
    .update(companies)
    .set({
      billingProvider: "asaas",
      // A clinic still on its free trial keeps it (everything unlocked) until the first payment
      billingStatus: validUntil >= today ? (company.billingStatus === "trialing" ? "trialing" : "active") : "overdue",
      plan: input.plan,
      monthlyPrice: String(PLANS[input.plan].price),
      billingDocument: input.document,
      billingPhone: input.phone || null,
      accessValidUntil: validUntil,
      subscriptionStartedAt: company.subscriptionStartedAt ?? today,
      asaasSubscriptionId: null,
    })
    .where(eq(companies.id, companyId));

  const result = await ensureAsaasSubscription(companyId);
  if (!result.ok) {
    // Back to manual (an Asaas customer created on the way is kept for the next try)
    await db.update(companies).set(before).where(eq(companies.id, companyId));
    return { ok: false, status: 502, message: `Não foi possível ativar agora: ${result.message}` };
  }

  const nextDueDate = validUntil > today ? validUntil : today;
  if (company.plan !== input.plan) {
    await recordSubscriptionEvent(companyId, "plan_changed", { from: company.plan, to: input.plan }, userId);
  }
  await recordSubscriptionEvent(companyId, "billing_migrated", { plan: input.plan, nextDueDate, accessValidUntil: validUntil }, userId);
  return { ok: true, nextDueDate };
}

/**
 * Back to billing by hand: cancels the Asaas subscription (one that doesn't exist there any more,
 * e.g. created in the sandbox, is ignored) and forgets the Asaas ids. The clinic keeps its plan,
 * expiry and CPF/CNPJ, so it can activate again later; the old ids stay in the history.
 */
export async function unlinkAsaasBilling(companyId: number, userId: number | null): Promise<BillingResult> {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (!company) return { ok: false, status: 404, message: "Clínica não encontrada." };
  if (company.billingProvider !== "asaas") return { ok: false, status: 409, message: "A clínica já está com cobrança manual." };

  if (company.asaasSubscriptionId && isAsaasConfigured()) {
    try {
      await deleteSubscription(company.asaasSubscriptionId);
    } catch (error) {
      if (!(error instanceof AsaasError && (error.status === 404 || error.status === 400))) {
        console.error(`asaas unlink company ${companyId}:`, error);
        const detail = error instanceof AsaasError ? error.message : "sem resposta";
        return { ok: false, status: 502, message: `O Asaas não cancelou a assinatura (${detail}). Nada foi alterado.` };
      }
    }
  }
  await db
    .update(companies)
    .set({ billingProvider: null, billingStatus: null, asaasCustomerId: null, asaasSubscriptionId: null })
    .where(eq(companies.id, companyId));
  await recordSubscriptionEvent(
    companyId,
    "billing_unlinked",
    { asaasCustomerId: company.asaasCustomerId, asaasSubscriptionId: company.asaasSubscriptionId },
    userId,
  );
  return { ok: true, nextDueDate: company.accessValidUntil ?? "" };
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
