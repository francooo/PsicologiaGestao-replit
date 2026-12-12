import { storage } from "../storage";
import type { InsertPatient, Patient } from "@shared/schema";

// Creating a patient, shared by "Novo paciente" (POST /api/patients) and the CRM's
// "Converter em paciente": same responsible-psychologist rule and the same LGPD audit entry.

export class PatientCreateError extends Error {
  constructor(message: string, public status = 400, public field?: string) {
    super(message);
  }
}

export type PatientActor = { id: number; role: string };
export type RequestMeta = { ip?: string | null; userAgent?: string | null };

/** A psychologist owns a patient they are responsible for or created (legacy patients). */
export function isPatientOwned(patient: { psychologistId: number | null; createdBy: number | null }, psychologistId: number, userId: number) {
  return patient.psychologistId === psychologistId || patient.createdBy === userId;
}

export async function createPatientForCompany(
  companyId: number,
  actor: PatientActor,
  data: InsertPatient,
  meta: RequestMeta,
  auditDetails: Record<string, unknown> = {},
): Promise<Patient> {
  let psychologistId = data.psychologistId ?? null;
  if (psychologistId && !(await storage.getPsychologist(companyId, psychologistId))) {
    throw new PatientCreateError("Psicólogo não encontrado.", 400, "psychologistId");
  }
  if (!psychologistId && actor.role === "psychologist") {
    const psychRecord = await storage.getPsychologistByUserId(companyId, actor.id);
    if (psychRecord) psychologistId = psychRecord.id;
  }

  let patient: Patient;
  try {
    patient = await storage.createPatient(companyId, { ...data, createdBy: actor.id, psychologistId } as InsertPatient);
  } catch (error: any) {
    // patients_company_cpf
    if (error?.code === "23505") throw new PatientCreateError("Já existe um paciente com este CPF na clínica.", 409, "cpf");
    throw error;
  }

  await storage.createAuditLog(companyId, {
    userId: actor.id,
    action: "create",
    resourceType: "patient",
    resourceId: patient.id,
    patientId: patient.id,
    ipAddress: meta.ip || null,
    userAgent: meta.userAgent || null,
    details: { name: patient.fullName, ...auditDetails },
  });
  return patient;
}
