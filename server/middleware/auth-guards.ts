import type { Request, Response, NextFunction } from "express";
import { createHmac } from "crypto";
import { companyCan, isPlatformAdmin, resolveCompanyContext } from "../lib/companies";
import { FEATURES, cheapestPlanWith, type FeatureKey } from "@shared/plans";

export const SESSION_COOKIE_NAME = "connect.sid";

/**
 * Signs a session id the same way express-session (cookie-signature) does,
 * so a raw session id sent by the mobile app can be turned into a valid cookie.
 */
function signSessionId(sid: string, secret: string) {
  const signature = createHmac("sha256", secret).update(sid).digest("base64").replace(/=+$/, "");
  return `s:${sid}.${signature}`;
}

/**
 * Mobile clients (Expo) can't rely on the native cookie jar, so they send the
 * session id as `Authorization: Bearer <sid>`. This rewrites it into the session
 * cookie before express-session runs, keeping every existing route unchanged.
 * Must be registered BEFORE `app.use(session(...))`.
 */
export function bearerSessionBridge(secret: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (header?.startsWith("Bearer ")) {
      const sid = header.slice("Bearer ".length).trim();
      if (sid && /^[\w-]+$/.test(sid)) {
        const cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(signSessionId(sid, secret))}`;
        req.headers.cookie = cookie;
      }
    }
    next();
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated()) return res.status(401).json({ message: "Não autenticado" });
  next();
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Não autenticado" });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ message: "Acesso não autorizado" });
    }
    next();
  };
}

export const requireAdmin = requireRole("admin");

/**
 * Sets req.companyId and the per-company req.user.role on every authenticated request.
 * Must be registered right after `passport.session()`.
 */
export function companyContext(req: Request, _res: Response, next: NextFunction) {
  if (!req.isAuthenticated()) return next();
  resolveCompanyContext(req).then(() => next(), next);
}

export function requireCompany(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated()) return res.status(401).json({ message: "Não autenticado" });
  if (!req.companyId) {
    return res.status(409).json({ message: "Selecione uma empresa para continuar.", code: "NO_COMPANY" });
  }
  // The screen tells which clinic it is showing (X-Company-Id). The active clinic lives in the
  // session, shared by every tab: when another tab switched it, refuse before anything is saved.
  // Without the header (old bundle, app without the update) nothing changes.
  const shown = Number(req.get("x-company-id"));
  if (Number.isInteger(shown) && shown > 0 && shown !== req.companyId) {
    const name = req.company?.name ?? "outra clínica";
    return res.status(409).json({
      message: `A clínica ativa foi trocada em outra aba (agora: ${name}). Nada foi salvo; a tela será atualizada.`,
      code: "COMPANY_CHANGED",
      activeCompanyId: req.companyId,
      activeCompanyName: req.company?.name ?? null,
      requestedCompanyId: shown,
    });
  }
  // Expired clinic: everyone in it is blocked (admins they create included); the platform admin
  // still gets in to support and renew it
  if (req.company?.accessExpired && !isPlatformAdmin(req.user.email)) {
    const selfService = req.company.billingProvider === "asaas";
    // The clinic admin still reaches its subscription: to pay or reactivate it, or (clinic billed by
    // hand) to switch to the automatic payment
    const billingPath = req.originalUrl.split("?")[0].startsWith("/api/billing");
    if (billingPath && req.user.role === "admin") return next();
    const [y, m, d] = req.company.accessValidUntil!.split("-");
    return res.status(403).json({
      message: selfService
        ? `O acesso desta clínica venceu em ${d}/${m}/${y}. Regularize a mensalidade em Configurações → Assinatura.`
        : `O acesso desta clínica venceu em ${d}/${m}/${y}. Fale com o suporte para renovar.`,
      code: "ACCESS_EXPIRED",
    });
  }
  next();
}

/** The feature is outside the clinic's plan: 403 telling which plan includes it. */
export function planFeatureError(feature: FeatureKey) {
  const plan = cheapestPlanWith(feature);
  return {
    message: `${FEATURES[feature]} está disponível a partir do plano ${plan.name}.`,
    code: "PLAN_FEATURE",
    feature,
    requiredPlan: plan.key,
  };
}

/** Blocks routes of a feature the active clinic's plan doesn't include (clinics without a plan pass). */
export function requireFeature(feature: FeatureKey) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!companyCan(req.company, feature)) return res.status(403).json(planFeatureError(feature));
    next();
  };
}

/** AI (Groq) is available with the server key, the clinic's switch on and a plan that includes it. */
export const aiAllowed = (req: Request) =>
  !!process.env.GROQ_API_KEY && req.company?.aiEnabled !== false && companyCan(req.company, "ai");

/** Blocks AI routes for clinics with AI switched off or outside their plan (a missing key keeps each route's own 503). */
export function requireAi(req: Request, res: Response, next: NextFunction) {
  if (!companyCan(req.company, "ai")) return res.status(403).json(planFeatureError("ai"));
  if (req.company?.aiEnabled === false) {
    return res.status(403).json({ message: "Os recursos de inteligência artificial não estão disponíveis para esta clínica.", code: "AI_DISABLED" });
  }
  next();
}

export type PublicApiRoute = { method?: string; path: RegExp };

/**
 * Gate for every /api route registered after it: clinic data needs a login with an
 * active company. Only the routes listed (public pages, password reset, company
 * switching...) pass without one — so a new route is protected by default.
 */
export function requireCompanyExcept(publicRoutes: PublicApiRoute[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith("/api/")) return next();
    const isPublic = publicRoutes.some((r) => (!r.method || r.method === req.method) && r.path.test(req.path));
    if (isPublic) return next();
    requireCompany(req, res, next);
  };
}

export function requirePlatformAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated()) return res.status(401).json({ message: "Não autenticado" });
  if (!isPlatformAdmin(req.user.email)) return res.status(403).json({ message: "Acesso não autorizado" });
  next();
}
