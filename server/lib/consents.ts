import { createHash } from "crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db";
import { patientFollowups, sessionConsents, sessionTranscripts, sessionTranscriptParts, type SessionConsent } from "@shared/patient-schema";
import { storage } from "../storage";

// IA no atendimento (fase 2): consent for session transcription is per patient + psychologist
// (psychologists.id). Only an "accepted" consent that was not revoked allows a new transcript.

export const CONSENT_LINK_DAYS = 7;

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Age in full years on today's date (birthDate "YYYY-MM-DD"); null when unknown. */
export function ageOf(birthDate: string | null | undefined, now = new Date()): number | null {
  if (!birthDate) return null;
  const [y, m, d] = birthDate.split("-").map(Number);
  if (!y || !m || !d) return null;
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age--;
  return age;
}

export const isMinor = (birthDate: string | null | undefined) => {
  const age = ageOf(birthDate);
  return age !== null && age < 18;
};

/** Latest consent of the pair (any status), or null. */
export async function latestConsent(patientId: number, psychologistId: number): Promise<SessionConsent | null> {
  const [row] = await db
    .select()
    .from(sessionConsents)
    .where(and(eq(sessionConsents.patientId, patientId), eq(sessionConsents.psychologistId, psychologistId)))
    .orderBy(desc(sessionConsents.createdAt), desc(sessionConsents.id))
    .limit(1);
  return row ?? null;
}

/** The accepted, not revoked consent of the pair, or null. */
export async function activeConsent(patientId: number, psychologistId: number): Promise<SessionConsent | null> {
  const [row] = await db
    .select()
    .from(sessionConsents)
    .where(
      and(
        eq(sessionConsents.patientId, patientId),
        eq(sessionConsents.psychologistId, psychologistId),
        eq(sessionConsents.status, "accepted"),
        isNull(sessionConsents.revokedAt),
      ),
    )
    .orderBy(desc(sessionConsents.respondedAt))
    .limit(1);
  return row ?? null;
}

/** Pending links past their deadline become "expired" (lazy, on read). */
export async function expireIfDue(consent: SessionConsent): Promise<SessionConsent> {
  if (consent.status !== "pending" || consent.expiresAt > new Date()) return consent;
  const [row] = await db.update(sessionConsents).set({ status: "expired" }).where(eq(sessionConsents.id, consent.id)).returning();
  return row ?? consent;
}

/**
 * "Apagar" chosen on revocation: removes the transcript text and summaries of the pair, keeps the
 * transcript rows with deleted_at + reason (history), stops any recording in progress.
 */
export async function deleteTranscriptsOf(patientId: number, psychologistId: number, reason: string) {
  const rows = await db
    .select({ id: sessionTranscripts.id })
    .from(sessionTranscripts)
    .where(and(eq(sessionTranscripts.patientId, patientId), eq(sessionTranscripts.psychologistId, psychologistId), isNull(sessionTranscripts.deletedAt)));
  const ids = rows.map((r) => r.id);
  // the "Acompanhamento" reading may carry content from these summaries: drop it (it can be regenerated)
  await db.delete(patientFollowups).where(and(eq(patientFollowups.patientId, patientId), eq(patientFollowups.psychologistId, psychologistId)));
  if (!ids.length) return 0;
  await db.delete(sessionTranscriptParts).where(inArray(sessionTranscriptParts.transcriptId, ids));
  await db
    .update(sessionTranscripts)
    .set({ status: "deleted", summaryEnc: null, deletedAt: new Date(), deletedReason: reason })
    .where(inArray(sessionTranscripts.id, ids));
  return ids.length;
}

/** Stops recordings still marked "recording" (consent revoked): they keep what was already sent. */
export async function closeOpenTranscripts(patientId: number, psychologistId: number) {
  await db
    .update(sessionTranscripts)
    .set({ status: "ready", endedAt: new Date() })
    .where(and(eq(sessionTranscripts.patientId, patientId), eq(sessionTranscripts.psychologistId, psychologistId), eq(sessionTranscripts.status, "recording")));
}

type AuditInput = {
  companyId: number;
  userId: number;
  action: string;
  patientId: number;
  resourceType: string;
  resourceId: number;
  ip?: string | null;
  userAgent?: string | null;
  details?: Record<string, unknown>;
};

/** Audit entry without clinical content (never pass transcript or summary text here). */
export function auditClinical(a: AuditInput) {
  return storage.createAuditLog(a.companyId, {
    userId: a.userId,
    action: a.action,
    resourceType: a.resourceType,
    resourceId: a.resourceId,
    patientId: a.patientId,
    ipAddress: a.ip ?? null,
    userAgent: a.userAgent ?? null,
    details: a.details ?? null,
  });
}

/** What the psychologist's screens need (no token, no signer CPF in full). */
export function presentConsent(c: SessionConsent | null) {
  if (!c) return null;
  return {
    id: c.id,
    status: c.status,
    termVersion: c.termVersion,
    sentAt: c.sentAt,
    expiresAt: c.expiresAt,
    respondedAt: c.respondedAt,
    signerName: c.signerName,
    signerRole: c.signerRole,
    signerCpfMasked: c.signerCpf ? `***.${c.signerCpf.slice(3, 6)}.***-**` : null,
    revokedAt: c.revokedAt,
    revokedBy: c.revokedBy,
    revokeChoice: c.revokeChoice,
  };
}
