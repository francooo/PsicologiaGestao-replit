// Session (appointment) statuses shared by web, server and the Fechamento do mês.
// "missed" = faltou sem aviso (charged); "missed-notice" = faltou com aviso (not charged).

export const MISSED = "missed";

/**
 * From this date on, a session whose time passed without anyone changing its status becomes
 * "completed" (most sessions happen; the psychologist marks the misses). Older sessions stay
 * "a confirmar" for the user to decide.
 */
export const AUTO_COMPLETE_FROM = "2027-01-01";
export const MISSED_NOTICE = "missed-notice";

export const APPOINTMENT_STATUSES = [
  "scheduled",
  "confirmed",
  "completed",
  "canceled",
  "first-session",
  "pending-confirmation",
  MISSED,
  MISSED_NOTICE,
] as const;

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const isCanceledStatus = (s: string | null | undefined) => s === "canceled" || s === "cancelled";
export const isMissedStatus = (s: string | null | undefined) => s === MISSED || s === MISSED_NOTICE;

/** The session didn't happen and won't: canceled or the patient missed it. */
export const isClosedWithoutSession = (s: string | null | undefined) => isCanceledStatus(s) || isMissedStatus(s);

/** Still waiting to happen (or to be marked once its time passed). */
export const isPendingStatus = (s: string | null | undefined) =>
  s === "scheduled" || s === "confirmed" || s === "first-session" || s === "pending-confirmation";
