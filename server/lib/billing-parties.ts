import type { Request } from "express";
import { z } from "zod";
import { storage } from "../storage";
import type { PatientRow } from "./patient-phone";

// Shared by Recibos (Receita Saúde) and Fechamento do mês: who pays for a patient's sessions,
// which sessions a user may see, and month helpers.

export const STAFF_ROLES = ["admin", "receptionist"];

export const digits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
export const validCpf = (s: string | null | undefined) => digits(s).length === 11;

/** Psychologists only reach their own sessions; admin and reception reach the whole clinic. */
export async function ownPsychologistId(req: Request) {
  const user = req.user as { id: number; role: string };
  if (STAFF_ROLES.includes(user.role)) return null;
  const profile = await storage.getPsychologistByUserId(req.companyId!, user.id);
  return profile?.id ?? -1;
}

export function ageOn(birthDate: string | null, on: string) {
  if (!birthDate) return null;
  const [by, bm, bd] = birthDate.split("-").map(Number);
  const [y, m, d] = on.split("-").map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/**
 * Who pays (the receipt's "pagador") and who was treated ("beneficiário"). A minor, or a patient
 * with a legal guardian on file, is paid for by the guardian; otherwise the patient pays.
 */
export function parties(p: PatientRow, sessionDate: string) {
  const age = ageOn(p.birthDate, sessionDate);
  const guardianPays = !!p.legalGuardianName?.trim() && (age === null || age < 18);
  const beneficiary = { name: p.fullName, cpf: digits(p.cpf) || null };
  const payer = guardianPays
    ? { name: p.legalGuardianName!.trim(), cpf: digits(p.legalGuardianCpf) || null, isGuardian: true }
    : { ...beneficiary, isGuardian: false };
  return { payer, beneficiary, minor: age !== null && age < 18 };
}

export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

const MONTH_NAMES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/** "2026-11" → "novembro" (withYear: "novembro/2026") */
export function monthName(month: string, withYear = false) {
  const [y, m] = month.split("-").map(Number);
  const name = MONTH_NAMES[m - 1] ?? month;
  return withYear ? `${name}/${y}` : name;
}
