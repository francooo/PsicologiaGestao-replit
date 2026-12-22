import type { NextFunction, Request, Response } from "express";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { aiUsageDaily, whatsappMessages } from "@shared/schema";
import { todaySaoPaulo } from "./companies";

// Daily caps while a clinic is on its free trial (billingStatus "trialing"): everything works,
// but automatic WhatsApp messages (Twilio cost, risk to the platform number) and AI calls (Groq
// cost) are limited, so a throwaway account can't run up costs or spam through our sender.

/** Automatic WhatsApp messages per clinic in the last 24 hours, during the trial. */
export const TRIAL_WHATSAPP_PER_DAY = 20;
/** AI calls per clinic and day (São Paulo), during the trial. */
export const TRIAL_AI_PER_DAY = 30;

export const isTrialing = (billingStatus: string | null | undefined) => billingStatus === "trialing";

const SENT_STATUSES = ["sending", "sent", "delivered", "read", "failed", "undelivered"];

/** How many more automatic WhatsApp messages a trial clinic may send now (Infinity when not on trial). */
export async function trialWhatsappLeft(companyId: number, billingStatus: string | null | undefined): Promise<number> {
  if (!isTrialing(billingStatus)) return Infinity;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.companyId, companyId),
        inArray(whatsappMessages.status, SENT_STATUSES),
        gte(whatsappMessages.updatedAt, sql`now() - interval '24 hours'`),
      ),
    );
  return Math.max(0, TRIAL_WHATSAPP_PER_DAY - (row?.n ?? 0));
}

export const TRIAL_WHATSAPP_LIMIT_TEXT = `Limite diário de ${TRIAL_WHATSAPP_PER_DAY} mensagens automáticas do teste grátis atingido`;

/**
 * Guard for routes that call the AI: during the trial each call takes one of the clinic's daily
 * uses; past the cap it answers 429. Clinics not on trial pass untouched.
 */
export async function aiTrialQuota(req: Request, res: Response, next: NextFunction) {
  const company = req.company;
  if (!company || !isTrialing(company.billingStatus)) return next();
  try {
    const day = todaySaoPaulo();
    const [row] = await db
      .insert(aiUsageDaily)
      .values({ companyId: company.id, day, count: 1 })
      .onConflictDoUpdate({
        target: [aiUsageDaily.companyId, aiUsageDaily.day],
        set: { count: sql`${aiUsageDaily.count} + 1` },
        where: sql`${aiUsageDaily.count} < ${TRIAL_AI_PER_DAY}`,
      })
      .returning({ count: aiUsageDaily.count });
    if (!row) {
      return res.status(429).json({
        message: `Limite diário de ${TRIAL_AI_PER_DAY} usos de IA do teste grátis atingido. Volta amanhã, ou escolha seu plano em Perfil → Assinatura.`,
        code: "TRIAL_AI_LIMIT",
      });
    }
    next();
  } catch (error) {
    next(error);
  }
}
