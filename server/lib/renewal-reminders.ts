import { and, eq, gte, isNotNull, lte } from "drizzle-orm";
import { db } from "../db";
import { companies, companyMemberships, subscriptionEvents, users } from "@shared/schema";
import { PLANS, isPlanKey } from "@shared/plans";
import { isAsaasConfigured, listCustomerPayments } from "../services/asaas";
import { getAppUrl, sendAppEmail } from "../services/email";
import { escapeHtml, plusDays } from "./billing";
import { brandEmailHtml, em, strong } from "./email-layout";
import { isPlatformAdmin, PAYMENT_GRACE_DAYS, todaySaoPaulo } from "./companies";
import { daysBetween, recordSubscriptionEvent } from "./subscriptions";

// Daily (Vercel Cron): e-mails the admins of each clinic whose paid period is about to end.
// Two notices per period: "before" (1–2 days left; a missed run still sends it the next day)
// and "due_today". The event renewal_reminder_sent {kind, validUntil} keeps each one single:
// once the validity moves forward (payment), the clinic leaves the window and a new period starts.

/** Days before the end of the period when the first notice goes out. */
export const RENEWAL_NOTICE_DAYS = 2;

export type ReminderKind = "before" | "due_today";

type Options = {
  today?: string;
  /** List who would get it; sends nothing and records nothing. */
  dryRun?: boolean;
  /** Preview: only this clinic, and the e-mail goes to `to` instead of its admins (nothing recorded). */
  companyId?: number;
  to?: string;
};

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brDate = (iso: string) => iso.split("-").reverse().join("/");

type Clinic = {
  id: number;
  name: string;
  accessValidUntil: string;
  plan: string | null;
  monthlyPrice: string | null;
  billingProvider: string | null;
  billingStatus: string | null;
  asaasCustomerId: string | null;
};

async function clinicAdmins(companyId: number) {
  const rows = await db
    .select({ email: users.email, fullName: users.fullName })
    .from(companyMemberships)
    .innerJoin(users, eq(users.id, companyMemberships.userId))
    .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.role, "admin"), eq(companyMemberships.status, "active")));
  return rows.filter((r) => r.email && !isPlatformAdmin(r.email));
}

/** Link of the open Asaas charge, or null when there is none or Asaas did not answer. */
async function openInvoiceUrl(customerId: string | null) {
  if (!customerId || !isAsaasConfigured()) return null;
  try {
    const open = (await listCustomerPayments(customerId))
      .filter((p) => p.status === "PENDING" || p.status === "OVERDUE")
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
    return open?.invoiceUrl ?? null;
  } catch (error) {
    console.error("renewal reminder: could not read Asaas charges:", error);
    return null;
  }
}

/** Subject and body of the notice. */
export function renewalReminderEmail(p: {
  clinicName: string;
  adminName: string;
  validUntil: string;
  daysLeft: number;
  selfService: boolean;
  trialing: boolean;
  price: number | null;
  payUrl: string | null;
}) {
  const when = p.daysLeft === 0 ? "hoje" : p.daysLeft === 1 ? "amanhã" : `em ${p.daysLeft} dias`;
  const what = p.trialing ? "O teste grátis" : "A assinatura";
  const subject = p.daysLeft === 0
    ? `${p.trialing ? "Seu teste grátis" : "Sua assinatura"} do ConsultaPsi vence hoje`
    : `${p.trialing ? "Seu teste grátis" : "Sua assinatura"} do ConsultaPsi vence ${when} (${brDate(p.validUntil)})`;
  const firstName = p.adminName.trim().split(/\s+/)[0] || "";
  const appUrl = getAppUrl();
  const clinic = escapeHtml(p.clinicName);
  const lines = [
    `Olá${firstName ? `, ${escapeHtml(firstName)}` : ""}! ${what} da clínica ${strong(clinic)} no ConsultaPsi vence ${strong(when)}, em ${brDate(p.validUntil)}.`,
  ];
  let cta: { label: string; href: string };
  let note: string;
  if (p.selfService) {
    lines.push(
      `${p.price != null ? `A mensalidade de ${strong(brl(p.price))}` : "A mensalidade"} pode ser paga por Pix, boleto ou cartão. Assim que o pagamento é confirmado, o acesso renova sozinho por mais um mês.`,
    );
    note = `${strong("Se o pagamento atrasar,")} o sistema continua funcionando por mais ${PAYMENT_GRACE_DAYS} dias; depois disso o acesso fica bloqueado até o pagamento (os dados ficam guardados).`;
    cta = { label: "Pagar agora", href: p.payUrl ?? `${appUrl}/profile` };
  } else if (p.trialing) {
    // Own clinic created on the welcome screen: no plan yet
    lines.push(
      `Para continuar usando o sistema sem interrupção, escolha seu plano em ${strong("Perfil → Assinatura")} e ative o pagamento automático: a primeira mensalidade vence no último dia do teste e pode ser paga por Pix, boleto ou cartão.`,
    );
    note = `${strong("Se o teste terminar sem um plano,")} o acesso fica bloqueado até a escolha (os dados ficam guardados).`;
    cta = { label: "Escolher meu plano", href: `${appUrl}/profile` };
  } else {
    lines.push(
      "Para continuar usando o sistema sem interrupção, renove a mensalidade com a gente antes do vencimento. Depois dessa data o acesso fica bloqueado até a renovação (os dados ficam guardados).",
    );
    note = `${strong("Prefere não se preocupar com isso?")} Ative o pagamento automático em ${strong("Perfil → Assinatura")}: a mensalidade chega por e-mail para pagar por Pix, boleto ou cartão, e o acesso renova sozinho.`;
    cta = { label: "Ativar pagamento automático", href: `${appUrl}/profile` };
  }
  const html = brandEmailHtml({
    appUrl,
    title: escapeHtml(subject),
    preheader: `${what} da clínica ${clinic} vence ${when}, em ${brDate(p.validUntil)}.`,
    label: p.trialing ? "TESTE GRÁTIS" : "ASSINATURA",
    eyebrow: p.trialing ? "FIM DO TESTE GRÁTIS" : "VENCIMENTO DA ASSINATURA",
    headline: p.trialing ? `Seu teste grátis termina ${em(when)}.` : `Sua assinatura vence ${em(when)}.`,
    paragraphs: lines,
    cta,
    note,
    footer: "Você recebe este aviso por ser administrador(a) da clínica. Se já pagou, desconsidere.",
  });
  return { subject, html };
}

async function alreadySent(companyId: number) {
  const rows = await db
    .select({ details: subscriptionEvents.details })
    .from(subscriptionEvents)
    .where(and(eq(subscriptionEvents.companyId, companyId), eq(subscriptionEvents.type, "renewal_reminder_sent")));
  return new Set(rows.map((r) => {
    const d = (r.details ?? {}) as { kind?: string; validUntil?: string };
    return `${d.kind}|${d.validUntil}`;
  }));
}

export async function sendRenewalReminders(opts: Options = {}) {
  const today = opts.today ?? todaySaoPaulo();
  const last = plusDays(today, RENEWAL_NOTICE_DAYS);
  const conds = [
    eq(companies.status, "active"),
    isNotNull(companies.accessValidUntil),
    gte(companies.accessValidUntil, today),
    lte(companies.accessValidUntil, last),
  ];
  if (opts.companyId) conds.push(eq(companies.id, opts.companyId));
  const clinics = (await db
    .select({
      id: companies.id,
      name: companies.name,
      accessValidUntil: companies.accessValidUntil,
      plan: companies.plan,
      monthlyPrice: companies.monthlyPrice,
      billingProvider: companies.billingProvider,
      billingStatus: companies.billingStatus,
      asaasCustomerId: companies.asaasCustomerId,
    })
    .from(companies)
    .where(and(...conds))) as Clinic[];

  const preview = !!opts.to;
  const results: Array<{ companyId: number; clinic: string; validUntil: string; kind: ReminderKind; result: string; recipients?: string[] }> = [];

  for (const c of clinics) {
    const selfService = c.billingProvider === "asaas";
    const daysLeft = daysBetween(today, c.accessValidUntil);
    const kind: ReminderKind = daysLeft === 0 ? "due_today" : "before";
    const base = { companyId: c.id, clinic: c.name, validUntil: c.accessValidUntil, kind };

    if (selfService && c.billingStatus === "canceled") {
      results.push({ ...base, result: "skipped: subscription canceled" });
      continue;
    }
    if (!preview && (await alreadySent(c.id)).has(`${kind}|${c.accessValidUntil}`)) {
      results.push({ ...base, result: "skipped: already sent" });
      continue;
    }
    const admins = await clinicAdmins(c.id);
    if (!preview && !admins.length) {
      results.push({ ...base, result: "skipped: no admin" });
      continue;
    }
    if (opts.dryRun) {
      results.push({ ...base, result: "would send", recipients: preview ? [opts.to!] : admins.map((a) => a.email) });
      continue;
    }

    const price = c.monthlyPrice != null ? Number(c.monthlyPrice) : c.plan && isPlanKey(c.plan) ? PLANS[c.plan].price : null;
    const payUrl = selfService ? await openInvoiceUrl(c.asaasCustomerId) : null;
    const targets = preview ? [{ email: opts.to!, fullName: admins[0]?.fullName ?? "" }] : admins;
    let sent = 0;
    for (const a of targets) {
      const { subject, html } = renewalReminderEmail({
        clinicName: c.name,
        adminName: a.fullName,
        validUntil: c.accessValidUntil,
        daysLeft,
        selfService,
        trialing: selfService && c.billingStatus === "trialing",
        price,
        payUrl,
      });
      if (await sendAppEmail({ to: a.email, subject, html, kind: "renewal_reminder", companyId: c.id })) sent++;
    }
    if (sent && !preview) {
      await recordSubscriptionEvent(c.id, "renewal_reminder_sent", { kind, validUntil: c.accessValidUntil, recipients: sent }, null);
    }
    results.push({ ...base, result: sent ? `sent to ${sent}` : "failed: e-mail not sent" });
  }

  return {
    today,
    checked: clinics.length,
    sent: results.filter((r) => r.result.startsWith("sent")).length,
    failed: results.filter((r) => r.result.startsWith("failed")).length,
    results: results.map(({ recipients, ...r }) => (opts.dryRun ? { ...r, recipients: recipients?.length ?? 0 } : r)),
  };
}
