import { Router } from "express";
import { z } from "zod";
import { and, desc, eq, gte, isNull } from "drizzle-orm";
import { db } from "../db";
import { appointments, companies, patientGeneratedDocuments, psychologists, users, type Patient } from "@shared/schema";
import { cleanDocContent, DocContentError, type DocumentFieldValues } from "@shared/document-content";
import { professionalTitleLabel } from "@shared/professional-title";
import { clinicalCryptoReady, decryptJson, encryptJson } from "../lib/clinical-crypto";
import { findPatient, patientIndex } from "../lib/patient-phone";
import { ageOn, digits } from "../lib/billing-parties";
import { todaySaoPaulo } from "../lib/companies";
import { storage } from "../storage";
import { checkAuth, checkPatientAccess } from "./patient-records";

// Mounted at /api/patients — documents written from a template in the patient's record.
// Same access as the record (checkPatientAccess: the patient's professional and the admin).
// The body is encrypted with CLINICAL_DATA_KEY; without the key the feature stays off.
// Every view, creation, edit and archive goes to the audit log.
const router = Router();
router.use(checkAuth);

const NO_KEY = "A proteção de dados clínicos não está configurada; os documentos ficam desligados até ela ser ativada.";

const fmtCpf = (s: string | null | undefined) => {
  const d = digits(s);
  return d.length === 11 ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}` : (s ?? "");
};
const fmtCnpj = (s: string | null | undefined) => {
  const d = digits(s);
  return d.length === 14 ? `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}` : (s ?? "");
};
const isoDay = (d: unknown) => (typeof d === "string" ? d.slice(0, 10) : (d as Date).toISOString().slice(0, 10));
const fmtDate = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const longDate = (iso: string) => `${Number(iso.slice(8, 10))} de ${MONTHS[Number(iso.slice(5, 7)) - 1]} de ${iso.slice(0, 4)}`;

/** The professional who signs: the patient's, otherwise the logged-in user's own profile. */
async function signer(companyId: number, psychologistId: number | null, userId: number) {
  const base = db
    .select({
      id: psychologists.id,
      name: users.fullName,
      crp: psychologists.crpNumber,
      title: psychologists.professionalTitle,
    })
    .from(psychologists)
    .innerJoin(users, eq(users.id, psychologists.userId));
  if (psychologistId) {
    const [p] = await base.where(and(eq(psychologists.companyId, companyId), eq(psychologists.id, psychologistId)));
    if (p) return p;
  }
  const [own] = await base.where(and(eq(psychologists.companyId, companyId), eq(psychologists.userId, userId)));
  return own ?? null;
}

async function clinic(companyId: number) {
  const [c] = await db
    .select({ name: companies.name, cnpj: companies.cnpj, logoUrl: companies.logoUrl })
    .from(companies)
    .where(eq(companies.id, companyId));
  return { name: c?.name ?? "", cnpj: fmtCnpj(c?.cnpj), logoUrl: c?.logoUrl ?? null };
}

/** The patient's completed sessions (matched by name, like Recibos), newest first. */
async function completedSessions(companyId: number, patient: Patient) {
  const since = `${Number(todaySaoPaulo().slice(0, 4)) - 2}${todaySaoPaulo().slice(4)}`;
  const [rows, byName] = await Promise.all([
    db
      .select({
        id: appointments.id,
        date: appointments.date,
        startTime: appointments.startTime,
        endTime: appointments.endTime,
        patientName: appointments.patientName,
        psychologistId: appointments.psychologistId,
      })
      .from(appointments)
      .where(and(eq(appointments.companyId, companyId), eq(appointments.status, "completed"), gte(appointments.date, since)))
      .orderBy(desc(appointments.date), desc(appointments.startTime)),
    patientIndex(companyId),
  ]);
  return rows
    .filter((a) => findPatient(a, byName).patient?.id === patient.id)
    .map((a) => ({ id: a.id, date: isoDay(a.date), startTime: String(a.startTime).slice(0, 5), endTime: String(a.endTime).slice(0, 5) }));
}

const audit = (req: any, action: string, resourceId: number, patientId: number, details?: Record<string, unknown>) =>
  storage
    .createAuditLog(req.companyId!, {
      userId: req.user.id,
      action,
      resourceType: "generated_document",
      resourceId,
      patientId,
      ipAddress: req.ip || null,
      userAgent: req.get("user-agent") || null,
      details: details ?? null,
    })
    .catch(() => {});

/** Loads the document (same clinic) and checks access to its patient. */
async function checkGeneratedDocAccess(req: any, res: any, next: any) {
  const id = Number(req.params.docId);
  if (!Number.isInteger(id)) return res.status(400).json({ message: "Documento inválido." });
  const [doc] = await db
    .select()
    .from(patientGeneratedDocuments)
    .where(and(eq(patientGeneratedDocuments.id, id), eq(patientGeneratedDocuments.companyId, req.companyId!)));
  if (!doc) return res.status(404).json({ message: "Documento não encontrado." });
  req.generatedDoc = doc;
  req.params.id = String(doc.patientId);
  return checkPatientAccess(req, res, next);
}

const saveSchema = z.object({
  title: z.string().trim().min(2, "Dê um nome ao documento.").max(160),
  templateKey: z.string().max(60).nullish(),
  content: z.unknown(),
});

function parseSave(body: unknown) {
  const parsed = saveSchema.safeParse(body);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  try {
    return { ...parsed.data, content: cleanDocContent(parsed.data.content, { allowFields: false }) };
  } catch (e) {
    if (e instanceof DocContentError) return { error: e.message };
    throw e;
  }
}

// GET /:id/document-fields?appointmentId= — the patient's data for the automatic fields
router.get("/:id/document-fields", checkPatientAccess, async (req: any, res) => {
  try {
    const patient = req.patient as Patient;
    const today = todaySaoPaulo();
    const [who, place, sessions] = await Promise.all([
      signer(req.companyId!, patient.psychologistId, req.user.id),
      clinic(req.companyId!),
      completedSessions(req.companyId!, patient),
    ]);
    const birth = patient.birthDate ? isoDay(patient.birthDate) : null;
    const age = birth ? ageOn(birth, today) : null;
    const values: DocumentFieldValues = {
      "paciente.nome": patient.fullName,
      "paciente.cpf": fmtCpf(patient.cpf),
      "paciente.nascimento": fmtDate(birth),
      "paciente.idade": age === null ? "" : `${age} ${age === 1 ? "ano" : "anos"}`,
      "paciente.endereco": patient.address ?? "",
      "responsavel.nome": patient.legalGuardianName ?? "",
      "responsavel.cpf": fmtCpf(patient.legalGuardianCpf),
      "psicologa.nome": who?.name ?? "",
      "psicologa.titulo": who ? professionalTitleLabel(who.title) : "",
      "psicologa.crp": who?.crp ?? "",
      "clinica.nome": place.name,
      "clinica.cnpj": place.cnpj,
      hoje: longDate(today),
    };
    const picked = sessions.find((s) => s.id === Number(req.query.appointmentId));
    if (picked) {
      values["sessao.data"] = fmtDate(picked.date);
      values["sessao.horario"] = `${picked.startTime} às ${picked.endTime}`;
    }
    res.json({
      values,
      sessions,
      isMinorOrGuarded: (age !== null && age < 18) || !!patient.legalGuardianName,
      ready: clinicalCryptoReady(),
    });
  } catch (error) {
    console.error("document fields error:", error);
    res.status(500).json({ message: "Erro ao carregar os dados da ficha." });
  }
});

// GET /:id/generated-documents — list (no content)
router.get("/:id/generated-documents", checkPatientAccess, async (req: any, res) => {
  try {
    const rows = await db
      .select({
        id: patientGeneratedDocuments.id,
        title: patientGeneratedDocuments.title,
        templateKey: patientGeneratedDocuments.templateKey,
        createdAt: patientGeneratedDocuments.createdAt,
        updatedAt: patientGeneratedDocuments.updatedAt,
        createdByName: users.fullName,
      })
      .from(patientGeneratedDocuments)
      .leftJoin(users, eq(users.id, patientGeneratedDocuments.createdBy))
      .where(
        and(
          eq(patientGeneratedDocuments.companyId, req.companyId!),
          eq(patientGeneratedDocuments.patientId, Number(req.params.id)),
          isNull(patientGeneratedDocuments.archivedAt),
        ),
      )
      .orderBy(desc(patientGeneratedDocuments.updatedAt));
    res.json(rows);
  } catch (error) {
    console.error("generated documents list error:", error);
    res.status(500).json({ message: "Erro ao listar os documentos." });
  }
});

// POST /:id/generated-documents
router.post("/:id/generated-documents", checkPatientAccess, async (req: any, res) => {
  try {
    if (!clinicalCryptoReady()) return res.status(503).json({ message: NO_KEY });
    const body = parseSave(req.body);
    if ("error" in body) return res.status(400).json({ message: body.error });
    const patient = req.patient as Patient;
    const who = await signer(req.companyId!, patient.psychologistId, req.user.id);
    const [doc] = await db
      .insert(patientGeneratedDocuments)
      .values({
        companyId: req.companyId!,
        patientId: patient.id,
        psychologistId: who?.id ?? null,
        templateKey: body.templateKey ?? null,
        title: body.title,
        contentEnc: encryptJson(body.content),
        createdBy: req.user.id,
      })
      .returning({ id: patientGeneratedDocuments.id });
    await audit(req, "create", doc.id, patient.id, { templateKey: body.templateKey ?? null });
    res.status(201).json({ id: doc.id });
  } catch (error) {
    console.error("generated document create error:", error);
    res.status(500).json({ message: "Erro ao salvar o documento." });
  }
});

// GET /generated-documents/:docId — content + letterhead (clinic and the professional who signs)
router.get("/generated-documents/:docId", checkGeneratedDocAccess, async (req: any, res) => {
  try {
    if (!clinicalCryptoReady()) return res.status(503).json({ message: NO_KEY });
    const doc = req.generatedDoc;
    if (doc.archivedAt) return res.status(404).json({ message: "Documento arquivado." });
    const [who, place] = await Promise.all([signer(req.companyId!, doc.psychologistId, req.user.id), clinic(req.companyId!)]);
    await audit(req, "view", doc.id, doc.patientId);
    res.json({
      id: doc.id,
      patientId: doc.patientId,
      title: doc.title,
      templateKey: doc.templateKey,
      content: decryptJson(doc.contentEnc),
      updatedAt: doc.updatedAt,
      letterhead: {
        clinicName: place.name,
        clinicCnpj: place.cnpj,
        logoUrl: place.logoUrl,
        professionalName: who?.name ?? "",
        professionalTitle: who ? professionalTitleLabel(who.title) : "",
        crp: who?.crp ?? "",
      },
    });
  } catch (error) {
    console.error("generated document read error:", error);
    res.status(500).json({ message: "Erro ao abrir o documento." });
  }
});

// PUT /generated-documents/:docId
router.put("/generated-documents/:docId", checkGeneratedDocAccess, async (req: any, res) => {
  try {
    if (!clinicalCryptoReady()) return res.status(503).json({ message: NO_KEY });
    const doc = req.generatedDoc;
    if (doc.archivedAt) return res.status(404).json({ message: "Documento arquivado." });
    const body = parseSave(req.body);
    if ("error" in body) return res.status(400).json({ message: body.error });
    await db
      .update(patientGeneratedDocuments)
      .set({ title: body.title, contentEnc: encryptJson(body.content), updatedBy: req.user.id, updatedAt: new Date() })
      .where(eq(patientGeneratedDocuments.id, doc.id));
    await audit(req, "update", doc.id, doc.patientId);
    res.json({ ok: true });
  } catch (error) {
    console.error("generated document update error:", error);
    res.status(500).json({ message: "Erro ao salvar o documento." });
  }
});

// PATCH /generated-documents/:docId/archive — never deleted, only archived
router.patch("/generated-documents/:docId/archive", checkGeneratedDocAccess, async (req: any, res) => {
  try {
    const doc = req.generatedDoc;
    await db
      .update(patientGeneratedDocuments)
      .set({ archivedAt: new Date(), updatedBy: req.user.id })
      .where(eq(patientGeneratedDocuments.id, doc.id));
    await audit(req, "archive", doc.id, doc.patientId);
    res.json({ ok: true });
  } catch (error) {
    console.error("generated document archive error:", error);
    res.status(500).json({ message: "Erro ao arquivar o documento." });
  }
});

export default router;
