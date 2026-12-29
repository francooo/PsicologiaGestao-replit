import { MISSED_NOTICE } from "@shared/appointment-status";

// Pure rules of the session confirmation by WhatsApp (no database), tested on their own.

export const CONFIRMATION_KIND = "appointment_confirmation";

/** Statuses that still get the confirmation message: nobody confirmed yet. */
export const CONFIRMABLE_STATUSES = ["scheduled", "first-session"];

/** The confirmation goes 24h before; 48h when the clinic's reminder already goes 24h before. */
export const confirmLeadHours = (reminderLeadHours: number) => (reminderLeadHours >= 24 ? 48 : 24);

export type ConfirmReply = "confirm" | "decline";

/** Button ids of the approved template, plus "1"/"2" typed in the Sandbox (free text, no buttons). */
export function parseReply(buttonPayload: string | undefined, body: string | undefined): ConfirmReply | null {
  const p = (buttonPayload ?? "").trim().toLowerCase();
  if (p === "confirmar") return "confirm";
  if (p === "nao_vou") return "decline";
  const b = (body ?? "").trim().toLowerCase();
  if (!p && (b === "1" || b === "confirmar" || b === "confirmar presença")) return "confirm";
  if (!p && (b === "2" || b === "não poderei ir" || b === "nao poderei ir")) return "decline";
  return null;
}

/**
 * What the patient's tap does to the session, or null when it can't change it anymore
 * (time passed, canceled, completed, or the clinic changed it to something else).
 * The last tap wins while the session is ahead: confirmed ↔ missed-notice (when that came from her).
 */
export function replyStatus(
  s: { status: string; startsAt: Date },
  reply: ConfirmReply,
  previousReply: string | null,
  now = new Date(),
): "confirmed" | typeof MISSED_NOTICE | null {
  if (s.startsAt.getTime() <= now.getTime()) return null;
  const open = ["scheduled", "first-session", "confirmed"].includes(s.status) || (s.status === MISSED_NOTICE && previousReply === "decline");
  if (!open) return null;
  return reply === "confirm" ? "confirmed" : MISSED_NOTICE;
}

/** Brazil has had no daylight saving time since 2019: São Paulo is always UTC-3. */
export const sessionStartsAt = (date: string, time: string) => new Date(`${date.slice(0, 10)}T${time.slice(0, 5)}:00-03:00`);
