import type { Request } from "express";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { companies, companyMemberships, psychologists, users, type User } from "@shared/schema";
import { companyNameSchema, isPlatformAdmin, resolveCompanyContext, todaySaoPaulo, uniqueSlug } from "./companies";
import { hasPendingInvite } from "./access-invites";
import { recordSubscriptionEvent } from "./subscriptions";
import { TRIAL_DAYS, escapeHtml, plusDays } from "./billing";
import { brandEmailHtml, em, strong } from "./email-layout";
import { getAppUrl, sendAppEmail } from "../services/email";

// First access of someone who created the account on their own (Google or public sign-up):
// the welcome screen creates their own clinic on a free trial with everything unlocked. The
// clinic is billed by hand until its admin picks a plan (POST /api/billing/activate).

export const startTrialSchema = z.object({
  clinicName: companyNameSchema,
  attends: z.boolean().default(true),
  acceptTerms: z.literal(true, { errorMap: () => ({ message: "Aceite os Termos de Uso e a Política de Privacidade." }) }),
});
export type StartTrialInput = z.infer<typeof startTrialSchema>;

/** Any membership, active or not: whoever was ever part of a clinic doesn't get a trial. */
async function hasAnyMembership(userId: number) {
  const [row] = await db.select({ id: companyMemberships.id }).from(companyMemberships).where(eq(companyMemberships.userId, userId)).limit(1);
  return !!row;
}

/** May create their own trial clinic: own new account, active, never in a clinic, no invite waiting. */
export async function canStartTrial(user: User): Promise<boolean> {
  if (!user.selfSignup || user.status !== "active") return false;
  if (isPlatformAdmin(user.email)) return false;
  if (await hasAnyMembership(user.id)) return false;
  if (user.email && (await hasPendingInvite(user.email))) return false;
  return true;
}

export const defaultClinicName = (fullName: string) => {
  const first = fullName.trim().split(/\s+/)[0];
  return first ? `Consultório de ${first}` : "Meu consultório";
};

const clientIp = (req: Request) =>
  ((req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() || req.ip || "").slice(0, 64) || null;

const brDate = (iso: string) => iso.split("-").reverse().join("/");

async function sendWelcome(user: User, companyId: number, clinicName: string, trialEndsAt: string) {
  const clinic = escapeHtml(clinicName);
  const html = brandEmailHtml({
    appUrl: getAppUrl(),
    title: "Sua clínica no ConsultaPsi está pronta",
    preheader: `A clínica ${clinic} está pronta, com 7 dias grátis e todos os recursos.`,
    label: "BOAS-VINDAS",
    eyebrow: "TESTE GRÁTIS",
    headline: `Sua clínica está ${em("pronta")}.`,
    paragraphs: [
      `Olá, ${escapeHtml(user.fullName.split(" ")[0])}! A clínica ${strong(clinic)} já está pronta no ConsultaPsi.`,
      "Comece cadastrando seus pacientes e horários na agenda. Qualquer dúvida, é só responder este e-mail.",
    ],
    cta: { label: "Abrir o ConsultaPsi", href: getAppUrl() },
    note: `${strong(`Teste grátis até ${brDate(trialEndsAt)}`)}, com todos os recursos liberados. Antes disso, escolha seu plano em ${strong("Perfil → Assinatura")} para continuar sem interrupção.`,
    footer: "Você recebeu este e-mail porque criou uma clínica no ConsultaPsi.",
  });
  await sendAppEmail({ to: user.email, subject: "Sua clínica no ConsultaPsi está pronta", html, kind: "welcome_trial", companyId });
}

/** Tells the platform owner(s) that a new clinic started a trial. */
async function notifyOwners(user: User, companyId: number, clinicName: string, trialEndsAt: string) {
  const owners = (process.env.PLATFORM_ADMIN_EMAILS || "").split(",").map((e) => e.trim()).filter(Boolean);
  if (!owners.length) return;
  const html = brandEmailHtml({
    appUrl: getAppUrl(),
    title: "Nova clínica em teste",
    preheader: `${escapeHtml(clinicName)} começou o teste grátis.`,
    label: "AVISO INTERNO",
    eyebrow: "NOVA CLÍNICA",
    headline: `Nova clínica em ${em("teste")}.`,
    paragraphs: [
      `${strong(escapeHtml(clinicName))} foi criada no primeiro acesso de ${strong(escapeHtml(user.fullName))} (${escapeHtml(user.email)}).`,
      `Teste grátis até ${strong(brDate(trialEndsAt))}, com todos os recursos. Clínica nº ${companyId}.`,
    ],
    footer: "Aviso interno para o dono da plataforma ConsultaPsi.",
  });
  await sendAppEmail({ to: owners.join(","), subject: `Nova clínica em teste: ${clinicName}`, html, kind: "owner_new_clinic", companyId });
}

type StartResult = { ok: true; companyId: number } | { ok: false; status: number; message: string; code?: string };

/** Creates the trial clinic, makes the user its admin (and psychologist) and activates it in the session. */
export async function startTrialClinic(req: Request, input: StartTrialInput): Promise<StartResult> {
  const user = req.user!;
  const today = todaySaoPaulo();
  const trialEndsAt = plusDays(today, TRIAL_DAYS - 1);
  const slug = await uniqueSlug(input.clinicName);

  const created = await db.transaction(async (tx) => {
    // One trial per account, even with two clicks at once: lock the user row and check again
    const [locked] = await tx.select().from(users).where(eq(users.id, user.id)).for("update");
    if (!locked) return null;
    const [member] = await tx.select({ id: companyMemberships.id }).from(companyMemberships).where(eq(companyMemberships.userId, user.id)).limit(1);
    if (member) return null;

    const [company] = await tx
      .insert(companies)
      .values({
        name: input.clinicName,
        slug,
        accessValidUntil: trialEndsAt,
        trialEndsAt,
        billingStatus: "trialing",
        subscriptionStartedAt: today,
        aiEnabled: true,
        signupSource: "auto",
      })
      .returning({ id: companies.id, name: companies.name });
    await tx.insert(companyMemberships).values({ userId: user.id, companyId: company.id, role: "admin", status: "active" } as any);
    if (input.attends) {
      await tx.insert(psychologists).values({ companyId: company.id, userId: user.id, specialization: null, bio: null, hourlyRate: "0" });
    }
    await tx
      .update(users)
      .set({ role: "admin", termsAcceptedAt: sql`now()`, termsAcceptedIp: clientIp(req) })
      .where(eq(users.id, user.id));
    return company;
  });
  if (!created) return { ok: false, status: 409, message: "Sua conta já tem uma clínica.", code: "HAS_CLINIC" };

  await recordSubscriptionEvent(created.id, "created", { name: created.name, source: "auto_trial" }, user.id);
  await recordSubscriptionEvent(created.id, "trial_started", { trialEndsAt }, user.id);

  req.session.companyId = created.id;
  await resolveCompanyContext(req);

  // E-mails must not undo the clinic
  await sendWelcome(user, created.id, created.name, trialEndsAt).catch((error) => console.error("trial welcome e-mail:", error));
  await notifyOwners(user, created.id, created.name, trialEndsAt).catch((error) => console.error("trial owner notice:", error));
  return { ok: true, companyId: created.id };
}
