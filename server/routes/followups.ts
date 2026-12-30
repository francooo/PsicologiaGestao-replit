import { Router } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { patientFollowups } from "@shared/patient-schema";
import { requireAi } from "../middleware/auth-guards";
import { aiTrialQuota } from "../lib/trial-limits";
import { AIQuotaError, AIServiceError, GROQ_TEXT_MODEL } from "../services/ai";
import { clinicalCryptoReady, decryptJson, encryptJson } from "../lib/clinical-crypto";
import { TOTAL_CHARS, collect, fitRecords } from "../lib/clinical-material";
import { buildFollowup, type Followup } from "../lib/clinical-ai";
import { auditClinical } from "../lib/consents";
import { checkAuth, checkPatientAccess, requireClinicalOwner } from "./patient-records";

// IA no atendimento (fase 5): "Acompanhamento" — an AI reading of the last evolutions (+ summaries of
// transcribed sessions whose consent is still active), cached per patient + psychologist, encrypted.
// Only the psychologist responsible for the patient. Support for reflection, never a diagnosis.

const router = Router();
router.use(checkAuth);
const guard = [requireAi, checkPatientAccess, requireClinicalOwner];

type Ref = { sessionId: number | null; transcriptId: number | null; date: string };
type Stored = { data: Followup; refs: Record<string, Ref> };

const sameIds = (a: number[], b: number[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

async function cached(patientId: number, psychologistId: number) {
  const [row] = await db
    .select()
    .from(patientFollowups)
    .where(and(eq(patientFollowups.patientId, patientId), eq(patientFollowups.psychologistId, psychologistId)));
  return row ?? null;
}

// GET /api/patients/:id/followup — the last reading, and whether there is newer material
router.get("/:id/followup", ...guard, async (req: any, res) => {
  try {
    if (!clinicalCryptoReady()) return res.status(503).json({ message: "A proteção de dados clínicos não está configurada." });
    const patient = req.patient;
    const own = req.ownPsychologist;
    const [row, material] = await Promise.all([cached(patient.id, own.id), collect(patient.id, own.id)]);
    if (row) {
      await auditClinical({
        companyId: req.companyId,
        userId: req.user.id,
        action: "followup_view",
        resourceType: "patient_followup",
        resourceId: row.id,
        patientId: patient.id,
        ip: req.ip,
        userAgent: req.get("user-agent"),
      });
    }
    const stored = row ? decryptJson<Stored>(row.contentEnc) : null;
    res.json({
      followup: stored?.data ?? null,
      refs: stored?.refs ?? {},
      generatedAt: row?.generatedAt ?? null,
      stale: !!row && (!sameIds(row.sourceSessionIds, material.sessionIds) || !sameIds(row.sourceTranscriptIds, material.transcriptIds)),
      recordCount: material.items.length,
    });
  } catch (error) {
    console.error("GET followup error:", error);
    res.status(500).json({ message: "Erro ao abrir o acompanhamento." });
  }
});

// POST /api/patients/:id/followup/refresh — new reading by the AI (nothing in the record changes)
router.post("/:id/followup/refresh", ...guard, aiTrialQuota, async (req: any, res) => {
  try {
    if (!process.env.GROQ_API_KEY) return res.status(503).json({ message: "A IA não está configurada." });
    if (!clinicalCryptoReady()) return res.status(503).json({ message: "A proteção de dados clínicos não está configurada." });
    const patient = req.patient;
    const own = req.ownPsychologist;
    const material = await collect(patient.id, own.id);
    if (material.items.length < 2) {
      return res.status(409).json({ message: "O acompanhamento precisa de pelo menos 2 sessões com evolução registrada.", code: "TOO_FEW" });
    }

    // labels S1..Sn, oldest first; total kept under the AI budget by dropping the oldest
    const { items, texts } = fitRecords(material.items, TOTAL_CHARS, 2);
    const refs: Record<string, Ref> = Object.fromEntries(
      items.map((it, i) => [`S${i + 1}`, { sessionId: it.sessionId, transcriptId: it.transcript?.id ?? null, date: it.date }]),
    );

    const raw = await buildFollowup(texts, patient);
    // drop references the AI may have invented
    const keep = (codes: string[]) => Array.from(new Set(codes.map((c) => c.trim().toUpperCase()))).filter((c) => refs[c]);
    const data: Followup = {
      temasRecorrentes: raw.temasRecorrentes.filter((x) => x.tema.trim()).slice(0, 6).map((x) => ({ ...x, sessoes: keep(x.sessoes) })),
      mudancas: raw.mudancas.filter((x) => x.aspecto.trim()).slice(0, 6).map((x) => ({ ...x, sessoes: keep(x.sessoes) })),
      combinadosPendentes: raw.combinadosPendentes.filter((x) => x.texto.trim()).slice(0, 6).map((x) => ({ ...x, sessoes: keep(x.sessoes) })),
      pontosParaExplorar: raw.pontosParaExplorar.filter((x) => x.texto.trim()).slice(0, 6).map((x) => ({ ...x, sessoes: keep(x.sessoes) })),
    };

    const values = {
      contentEnc: encryptJson({ data, refs } satisfies Stored),
      // the whole candidate set (not only what fit the budget) decides "stale"
      sourceSessionIds: material.sessionIds,
      sourceTranscriptIds: material.transcriptIds,
      model: GROQ_TEXT_MODEL,
      generatedAt: new Date(),
    };
    const [row] = await db
      .insert(patientFollowups)
      .values({ companyId: req.companyId, patientId: patient.id, psychologistId: own.id, ...values })
      .onConflictDoUpdate({ target: [patientFollowups.patientId, patientFollowups.psychologistId], set: values })
      .returning();

    await auditClinical({
      companyId: req.companyId,
      userId: req.user.id,
      action: "followup_generated",
      resourceType: "patient_followup",
      resourceId: row.id,
      patientId: patient.id,
      ip: req.ip,
      userAgent: req.get("user-agent"),
      details: { sessions: items.length },
    });
    res.json({ followup: data, refs, generatedAt: row.generatedAt, stale: false, recordCount: material.items.length });
  } catch (error) {
    if (error instanceof AIQuotaError) return res.status(503).json({ message: error.message });
    if (error instanceof AIServiceError) return res.status(502).json({ message: error.message });
    console.error("POST followup refresh error:", error);
    res.status(500).json({ message: "Erro ao gerar o acompanhamento." });
  }
});

export default router;
