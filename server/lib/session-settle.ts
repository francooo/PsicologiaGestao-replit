import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { appointments } from "@shared/schema";
import { AUTO_MISSED_FROM, MISSED } from "@shared/appointment-status";
import { todaySaoPaulo } from "./companies";

// Once a session's time has passed, its confirmation decides what happened:
// - confirmed → completed (the patient confirmed and the session happened);
// - not confirmed ("Aguardando" or "Primeira sessão") → missed, charged in the Fechamento do mês.
//   Only for sessions from AUTO_MISSED_FROM on; older ones stay "a confirmar" (decided by the user).
// WhatsApp booking requests the clinic never approved (pending-confirmation) are left alone.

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
  if (UNCONFIRMED.includes(s.status) && isoDate(s.date) >= AUTO_MISSED_FROM) return MISSED;
  return null;
}

/**
 * Saves the outcome of the passed sessions in `rows` and updates their status in place.
 * Returns how many changed.
 */
export async function settlePastSessions<T extends { id: number; date: unknown; endTime: unknown; status: string }>(companyId: number, rows: T[]) {
  const today = todaySaoPaulo();
  const now = nowSaoPaulo();
  const completed: number[] = [];
  const missed: number[] = [];
  for (const r of rows) {
    const next = settledStatus(r, today, now);
    if (next === "completed") completed.push(r.id);
    if (next === MISSED) missed.push(r.id);
  }
  if (completed.length) {
    await db.update(appointments).set({ status: "completed" }).where(and(eq(appointments.companyId, companyId), inArray(appointments.id, completed)));
  }
  if (missed.length) {
    await db.update(appointments).set({ status: MISSED }).where(and(eq(appointments.companyId, companyId), inArray(appointments.id, missed)));
  }
  const done = new Set(completed);
  const miss = new Set(missed);
  for (const r of rows) {
    if (done.has(r.id)) r.status = "completed";
    if (miss.has(r.id)) r.status = MISSED;
  }
  return completed.length + missed.length;
}
