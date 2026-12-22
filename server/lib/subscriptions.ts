import { z } from "zod";
import { db } from "../db";
import { eq } from "drizzle-orm";
import { companies, subscriptionEvents, subscriptionPayments, type SubscriptionPayment } from "@shared/schema";

/** Calendar date (YYYY-MM-DD) of an instant in São Paulo. */
export const saoPauloDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);

const toUtc = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};

/** YYYY-MM-DD that exists in the calendar (rejects 2026-02-30). */
export const isValidDate = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(toUtc(v)).toISOString().slice(0, 10) === v;

export const dateSchema = (message: string) =>
  z.string({ required_error: message, invalid_type_error: message }).refine(isValidDate, message);

/** Calendar months later, clamping the day to the month end (Jan 31 + 1 = Feb 28/29). */
export function addMonths(date: string, months: number) {
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

/** Days from `from` to `to` (negative when `to` is earlier). */
export const daysBetween = (from: string, to: string) => Math.round((toUtc(to) - toUtc(from)) / 86_400_000);

/** Whole months from `start` to `end` (0 when end is before start). */
export function monthsBetween(start: string, end: string) {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const months = (ey - sy) * 12 + (em - sm) - (ed < sd ? 1 : 0);
  return Math.max(0, months);
}

/** The 12 months (YYYY-MM) ending at the month of `today`, oldest first. */
export function lastTwelveMonths(today: string) {
  const first = `${today.slice(0, 7)}-01`;
  return Array.from({ length: 12 }, (_, i) => addMonths(first, i - 11).slice(0, 7));
}

/** Numeric columns come back from Postgres as strings. */
export const toNumber = (v: string | number | null | undefined) => (v === null || v === undefined ? null : Number(v));

export type SubscriptionEventType =
  | "created"
  | "plan_changed"
  | "price_changed"
  | "start_changed"
  | "validity_changed"
  | "payment_added"
  | "payment_removed"
  | "ai_toggled"
  | "suspended"
  | "reactivated"
  | "renamed"
  // Self-service subscription (Asaas)
  | "payment_overdue"
  | "payment_refunded"
  | "billing_canceled"
  | "billing_reactivated"
  | "self_signup"
  | "asaas_linked"
  | "asaas_sync_failed"
  | "billing_migrated"
  | "billing_unlinked"
  | "renewal_reminder_sent"
  // Own clinic created on the welcome screen (free trial, billed by hand until a plan is chosen)
  | "trial_started";

type Executor = Pick<typeof db, "insert">;

export async function recordSubscriptionEvent(
  companyId: number,
  type: SubscriptionEventType,
  details: Record<string, unknown> | null,
  userId: number | null,
  executor: Executor = db
) {
  await executor.insert(subscriptionEvents).values({ companyId, type, details, userId });
}

export type RecordPaymentInput = {
  companyId: number;
  amount: number;
  paidAt: string;
  referenceMonth: string;
  monthsCovered: number;
  method: string;
  notes?: string | null;
  /** Add the months to the access (after the current validity, or from today when it already passed) */
  extendValidity: boolean;
  createdBy: number | null;
  /** Asaas payment id: when already recorded, nothing happens (repeated webhook) */
  externalId?: string | null;
};

/**
 * Records a subscription payment and (by default) extends the clinic's access, with its history
 * event, in one transaction. Used by the owner panel (manual) and the Asaas webhook (automatic).
 * Undefined when the company doesn't exist; `duplicate` when the external payment was recorded before.
 */
export async function recordSubscriptionPayment(input: RecordPaymentInput): Promise<
  { payment: SubscriptionPayment; accessValidUntil: string | null; duplicate: boolean } | undefined
> {
  return db.transaction(async (tx) => {
    const [company] = await tx
      .select({ accessValidUntil: companies.accessValidUntil })
      .from(companies)
      .where(eq(companies.id, input.companyId))
      .for("update");
    if (!company) return undefined;
    if (input.externalId) {
      const [existing] = await tx.select().from(subscriptionPayments).where(eq(subscriptionPayments.externalId, input.externalId));
      if (existing) return { payment: existing, accessValidUntil: company.accessValidUntil, duplicate: true };
    }
    const before = company.accessValidUntil;
    let after = before;
    if (input.extendValidity) {
      const today = saoPauloDate(new Date());
      after = addMonths(before && before > today ? before : today, input.monthsCovered);
      await tx.update(companies).set({ accessValidUntil: after }).where(eq(companies.id, input.companyId));
    }
    const [payment] = await tx
      .insert(subscriptionPayments)
      .values({
        companyId: input.companyId,
        amount: input.amount.toFixed(2),
        paidAt: input.paidAt,
        referenceMonth: input.referenceMonth,
        monthsCovered: input.monthsCovered,
        method: input.method,
        notes: input.notes || null,
        validUntilAfter: after,
        createdBy: input.createdBy,
        externalId: input.externalId ?? null,
      })
      .returning();
    await recordSubscriptionEvent(
      input.companyId,
      "payment_added",
      {
        paymentId: payment.id,
        amount: Number(payment.amount),
        paidAt: input.paidAt,
        referenceMonth: input.referenceMonth,
        monthsCovered: input.monthsCovered,
        method: input.method,
        validUntilBefore: before,
        validUntilAfter: after,
        ...(input.externalId ? { asaasPaymentId: input.externalId } : {}),
      },
      input.createdBy,
      tx,
    );
    return { payment, accessValidUntil: after, duplicate: false };
  });
}
