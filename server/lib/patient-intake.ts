import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "../db";
import { companies, companyMemberships, psychologists, users } from "@shared/schema";
import { patientIntakeLinks, patients, type PatientIntakeLink } from "@shared/patient-schema";
import { onlyDigits } from "@shared/documents";
import { sha256 } from "./consents";
import { isAccessExpired, PAYMENT_GRACE_DAYS } from "./companies";
import { clinicalCryptoReady, decryptText, encryptText } from "./clinical-crypto";
import { getAppUrl } from "../services/email";
import { normalizeName } from "./patient-phone";

// Autocadastro do paciente por link. One active link per psychologist; the link is the only thing
// that decides the clinic and the psychologist of the new patient.

export const INTAKE_PER_HOUR = 10;
export const INTAKE_PER_DAY = 30;

export const intakeUrl = (token: string) => `${getAppUrl()}/cadastro/${token}`;

/** Encrypted copy of the token so its owner can copy the link again (null without the key). */
export const sealToken = (token: string) => (clinicalCryptoReady() ? encryptText(token) : null);
export function unsealToken(link: PatientIntakeLink): string | null {
  if (!link.tokenEnc || !clinicalCryptoReady()) return null;
  try {
    return decryptText(link.tokenEnc);
  } catch {
    return null;
  }
}

export async function activeLinkOf(psychologistId: number) {
  const [row] = await db
    .select()
    .from(patientIntakeLinks)
    .where(and(eq(patientIntakeLinks.psychologistId, psychologistId), eq(patientIntakeLinks.status, "active")));
  return row ?? null;
}

/**
 * The link behind a public token, only when everything around it is still valid: link active,
 * psychologist still in the clinic with an active account, clinic active with access. Anything
 * else is "not found" for the visitor (no detail is revealed).
 */
export async function usableLink(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const [row] = await db
    .select({
      link: patientIntakeLinks,
      psychologistName: users.fullName,
      professionalTitle: psychologists.professionalTitle,
      psychUserId: psychologists.userId,
      userStatus: users.status,
      companyStatus: companies.status,
      accessValidUntil: companies.accessValidUntil,
      billingProvider: companies.billingProvider,
    })
    .from(patientIntakeLinks)
    .innerJoin(psychologists, eq(psychologists.id, patientIntakeLinks.psychologistId))
    .innerJoin(users, eq(users.id, psychologists.userId))
    .innerJoin(companies, eq(companies.id, patientIntakeLinks.companyId))
    .where(eq(patientIntakeLinks.tokenHash, sha256(token)));
  if (!row || row.link.status !== "active") return null;
  if (row.link.companyId === null || row.companyStatus !== "active" || row.userStatus !== "active") return null;
  if (isAccessExpired(row.accessValidUntil, row.billingProvider === "asaas" ? PAYMENT_GRACE_DAYS : 0)) return null;
  const [member] = await db
    .select({ status: companyMemberships.status })
    .from(companyMemberships)
    .where(and(eq(companyMemberships.userId, row.psychUserId), eq(companyMemberships.companyId, row.link.companyId)));
  if (!member || member.status !== "active") return null;
  return row;
}

/** Patients created through this link in the last `ms` (the limit shared by every server instance). */
export async function recentUses(linkId: number, ms: number) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(patients)
    .where(and(eq(patients.intakeLinkId, linkId), gte(patients.createdAt, new Date(Date.now() - ms))));
  return r?.n ?? 0;
}

/** A patient of the clinic with this CPF, comparing digits only (old records are formatted, some are not). */
export async function cpfTaken(companyId: number, cpf: string) {
  const [r] = await db
    .select({ id: patients.id })
    .from(patients)
    .where(and(eq(patients.companyId, companyId), sql`regexp_replace(coalesce(${patients.cpf}, ''), '\\D', '', 'g') = ${onlyDigits(cpf)}`))
    .limit(1);
  return !!r;
}

/** Another patient of the clinic with the same name: reminders match by name, so it must be fixed. */
export async function hasHomonym(companyId: number, fullName: string, exceptId: number) {
  const rows = await db.select({ id: patients.id, fullName: patients.fullName }).from(patients).where(eq(patients.companyId, companyId));
  const key = normalizeName(fullName);
  return rows.some((p) => p.id !== exceptId && normalizeName(p.fullName) === key);
}
