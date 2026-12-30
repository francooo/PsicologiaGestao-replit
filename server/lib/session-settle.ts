import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { appointments } from "@shared/schema";
import { AUTO_COMPLETE_FROM } from "@shared/appointment-status";
import { todaySaoPaulo } from "./companies";

// Once a session's time has passed, it is taken as done unless someone said otherwise:
// - confirmed → completed;
// - "Aguardando" or "Primeira sessão" → completed too, from AUTO_COMPLETE_FROM on (older ones stay
//   "a confirmar"). Misses are marked by hand (decided by the user on 2026-12-30: most sessions
//   happen, so the psychologist only changes the few that didn't).
// Statuses someone set (missed, missed-notice, canceled) are kept. WhatsApp booking requests the
// clinic never approved (pending-confirmation) are left alone.

const UNCONFIRMED = ["scheduled", "first-session"];

/** HH:MM now in São Paulo (Brazil has had no daylight saving time since 2019). */
export const nowSaoPaulo = () =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());

const isoDate = (d: unknown) => (typeof d === "string" ? d.slice(0, 10) : (d as Date).toISOString().slice(0, 10));

export function sessionPassed(date: unknown, endTime: unknown, today = todaySaoPaulo(), now = nowSaoPaulo()) {
  const day = isoDate(date);
  return day < today || (day === today && String(endTime).slice(0, 5) <= now);
}

/** What a passed session becomes, or null when it stays as it is. */
export function settledStatus(s: { date: unknown; endTime: unknown; status: string }, today = todaySaoPaulo(), now = nowSaoPaulo()) {
  if (!sessionPassed(s.date, s.endTime, today, now)) return null;
  if (s.status === "confirmed") return "completed";
  if (UNCONFIRMED.includes(s.status) && isoDate(s.date) >= AUTO_COMPLETE_FROM) return "completed";
  return null;
}

/**
 * Saves the outcome of the passed sessions in `rows` and updates their status in place.
 * Returns how many changed.
 */
export async function settlePastSessions<T extends { id: number; date: unknown; endTime: unknown; status: string }>(companyId: number, rows: T[]) {
  const today = todaySaoPaulo();
  const now = nowSaoPaulo();
  const done = rows.filter((r) => settledStatus(r, today, now) === "completed");
  if (done.length) {
    const ids = done.map((r) => r.id);
    await db.update(appointments).set({ status: "completed" }).where(and(eq(appointments.companyId, companyId), inArray(appointments.id, ids)));
    for (const r of done) r.status = "completed";
  }
  return done.length;
}
