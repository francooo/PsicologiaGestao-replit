import { Router, type Request } from "express";
import { and, eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { companies, companyMemberships, users, type User } from "@shared/schema";
import { PLANS, PLAN_KEYS } from "@shared/plans";
import { isValidCpfCnpj, onlyDigits } from "@shared/documents";
import { storage } from "../storage";
import { hashPassword } from "../auth";
import { companyNameSchema, resolveCompanyContext, todaySaoPaulo, uniqueSlug, upsertMembership, userPayload } from "../lib/companies";
import { normalizeEmail } from "../lib/access-invites";
import { recordLogin } from "../lib/last-access";
import { recordSubscriptionEvent } from "../lib/subscriptions";
import { TRIAL_DAYS, ensureAsaasSubscription, escapeHtml, plusDays } from "../lib/billing";
import { brandEmailHtml, em, strong } from "../lib/email-layout";
import { getAppUrl, sendAppEmail } from "../services/email";

// Mounted at /api — self-service sign-up from the sales page (/assinar?plano=...). Public: a visitor
// creates the account and the clinic in one step; someone already logged in (e.g. through Google)
// only sends the clinic fields. The clinic starts a free trial and its Asaas subscription is created
// right away (first charge on the last trial day); if Asaas fails, the daily cron retries.
const router = Router();

// Per-instance guard against scripted sign-ups (serverless instances don't share it; the honeypot
// field and the one-trial-per-account rule cover the rest)
const attempts = new Map<string, number[]>();
const WINDOW_MS = 60 * 60 * 1000;
const MAX_PER_WINDOW = 5;
function tooManyAttempts(req: Request) {
  const ip = (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() || req.ip || "?";
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  attempts.set(ip, recent);
  return recent.length > MAX_PER_WINDOW;
}

const clinicSchema = z.object({
  plan: z.enum(PLAN_KEYS, { message: "Escolha um plano." }),
  clinicName: companyNameSchema,
  document: z
    .string({ required_error: "Informe o CPF ou CNPJ." })
    .transform(onlyDigits)
    .refine(isValidCpfCnpj, "CPF ou CNPJ inválido."),
  phone: z
    .string()
    .optional()
    .transform((v) => onlyDigits(v))
    .refine((v) => v === "" || v.length === 10 || v.length === 11, "Celular inválido. Use DDD + número."),
  attends: z.boolean().default(true),
  acceptTerms: z.literal(true, { errorMap: () => ({ message: "Aceite os Termos de Uso e a Política de Privacidade." }) }),
  website: z.string().optional(), // honeypot: people never fill it
});

const accountSchema = z.object({
  fullName: z.string().trim().min(3, "Informe seu nome completo.").max(120),
  email: z.string().trim().email("Informe um e-mail válido.").transform(normalizeEmail),
  password: z.string().min(8, "A senha deve ter pelo menos 8 caracteres.").max(200),
});

const fieldError = (error: z.ZodError) => ({ message: error.issues[0].message, field: error.issues[0].path[0] });

/** username from the e-mail's local part, made unique. */
async function freeUsername(email: string) {
  const base = email.split("@")[0].replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 30) || "usuario";
  for (let i = 0; i < 20; i++) {
    const candidate = i === 0 ? base : `${base}${Math.floor(Math.random() * 9000) + 1000}`;
    if (!(await storage.getUserByUsername(candidate))) return candidate;
  }
  return `${base}${Date.now()}`;
}

/** One free trial per account: an admin of a self-service or automatic-trial clinic doesn't start another. */
async function hasSelfServiceClinic(userId: number) {
  const [row] = await db
    .select({ id: companies.id })
    .from(companyMemberships)
    .innerJoin(companies, eq(companies.id, companyMemberships.companyId))
    .where(
      and(
        eq(companyMemberships.userId, userId),
        eq(companyMemberships.role, "admin"),
        or(eq(companies.billingProvider, "asaas"), eq(companies.signupSource, "auto")),
      ),
    )
    .limit(1);
  return !!row;
}

const loginAs = (req: Request, user: User) =>
  new Promise<void>((resolve, reject) => req.login(user, (err) => (err ? reject(err) : resolve())));

async function sendWelcomeEmail(to: string, companyId: number, name: string, clinicName: string, planName: string, trialEndsAt: string) {
  const day = trialEndsAt.split("-").reverse().join("/");
  const clinic = escapeHtml(clinicName);
  const html = brandEmailHtml({
    appUrl: getAppUrl(),
    title: "Sua clínica no ConsultaPsi está pronta",
    preheader: `A clínica ${clinic} está pronta no plano ${planName}.`,
    label: "BOAS-VINDAS",
    eyebrow: `PLANO ${planName.toUpperCase()}`,
    headline: `Sua clínica está ${em("pronta")}.`,
    paragraphs: [
      `Olá, ${escapeHtml(name.split(" ")[0])}! A clínica ${strong(clinic)} já está pronta no plano ${strong(planName)}.`,
      "Comece cadastrando seus pacientes e horários na agenda. Qualquer dúvida, é só responder este e-mail.",
    ],
    cta: { label: "Abrir o ConsultaPsi", href: getAppUrl() },
    note: `${strong(`Teste grátis até ${day}`)}. Nesse dia vence a primeira mensalidade: o link de pagamento (Pix, boleto ou cartão) chega por e-mail e também fica em ${strong("Configurações → Assinatura")}.`,
    footer: "Você recebeu este e-mail porque criou uma clínica no ConsultaPsi.",
  });
  await sendAppEmail({ to, subject: "Sua clínica no ConsultaPsi está pronta", html, kind: "welcome_signup", companyId });
}

// POST /api/signup — creates (account +) clinic on a free trial of the chosen plan
router.post("/signup", async (req, res, next) => {
  if (tooManyAttempts(req)) return res.status(429).json({ message: "Muitas tentativas. Tente de novo em uma hora." });

  const clinic = clinicSchema.safeParse(req.body ?? {});
  if (!clinic.success) return res.status(400).json(fieldError(clinic.error));
  if (clinic.data.website) return res.status(400).json({ message: "Não foi possível concluir o cadastro." });
  const { plan, clinicName, document, phone, attends } = clinic.data;

  try {
    let user: User;
    let createdAccount = false;
    if (req.isAuthenticated()) {
      user = req.user;
      if (await hasSelfServiceClinic(user.id)) {
        return res.status(409).json({ message: "Você já tem uma clínica cadastrada pelo site. Para mudar de plano, use Configurações → Assinatura.", code: "HAS_CLINIC" });
      }
    } else {
      const account = accountSchema.safeParse(req.body ?? {});
      if (!account.success) return res.status(400).json(fieldError(account.error));
      const { fullName, email, password } = account.data;
      const [existing] = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
      if (existing) {
        return res.status(409).json({
          message: "Já existe uma conta com este e-mail. Entre com ela para criar a clínica.",
          field: "email",
          code: "EMAIL_TAKEN",
        });
      }
      user = await storage.createUser({
        username: await freeUsername(email),
        email,
        fullName,
        password: await hashPassword(password),
        role: "admin",
        status: "active",
      } as any);
      createdAccount = true;
    }

    const today = todaySaoPaulo();
    const trialEndsAt = plusDays(today, TRIAL_DAYS - 1);
    const [company] = await db
      .insert(companies)
      .values({
        name: clinicName,
        slug: await uniqueSlug(clinicName),
        cnpj: document.length === 14 ? document : null,
        plan,
        monthlyPrice: String(PLANS[plan].price),
        subscriptionStartedAt: today,
        accessValidUntil: trialEndsAt,
        trialEndsAt,
        billingProvider: "asaas",
        billingStatus: "trialing",
        billingDocument: document,
        billingPhone: phone || null,
        aiEnabled: true,
        signupSource: "site",
      })
      .returning({ id: companies.id, name: companies.name });

    await upsertMembership(user.id, company.id, "admin");
    if (attends) {
      await storage.createPsychologist(company.id, { userId: user.id, specialization: null, bio: null, hourlyRate: 0 } as any);
    }
    await recordSubscriptionEvent(company.id, "created", { name: company.name, source: "self_signup" }, user.id);
    await recordSubscriptionEvent(company.id, "self_signup", { plan, trialEndsAt }, user.id);

    if (createdAccount) await loginAs(req, user);
    req.session.companyId = company.id;
    await recordLogin(user.id);
    await resolveCompanyContext(req);

    // Asaas and the welcome e-mail must not undo the sign-up: failures are logged and retried
    const asaas = await ensureAsaasSubscription(company.id);
    await sendWelcomeEmail(user.email, company.id, user.fullName, company.name, PLANS[plan].name, trialEndsAt).catch((error) =>
      console.error("signup welcome e-mail:", error),
    );

    res.status(201).json({ user: await userPayload(req), billingReady: asaas.ok });
  } catch (error: any) {
    if (error?.code === "23505") return res.status(409).json({ message: "Este e-mail já está cadastrado. Entre com ele para continuar.", field: "email" });
    next(error);
  }
});

export default router;
