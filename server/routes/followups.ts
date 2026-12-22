import { Router } from "express";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "../db";
import { patientFollowups, sessionTranscripts } from "@shared/patient-schema";
import { storage } from "../storage";
import { requireAi } from "../middleware/auth-guards";
import { aiTrialQuota } from "../lib/trial-limits";
import { AIQuotaError, AIServiceError, GROQ_TEXT_MODEL } from "../services/ai";
import { clinicalCryptoReady, decryptJson, encryptJson } from "../lib/clinical-crypto";
import { buildFollowup, type Followup, type SessionSummary } from "../lib/clinical-ai";
import { activeConsent, auditClinical } from "../lib/consents";
import { checkAuth, checkPatientAccess, requireClinicalOwner } from "./patient-records";

// IA no atendimento (fase 5): "Acompanhamento" — an AI reading of the last evolutions (+ summaries of
// transcribed sessions whose consent is still active), cached per patient + psychologist, encrypted.
// Only the psychologist responsible for the patient. Support for reflection, never a diagnosis.

const router = Router();
router.use(checkAuth);
const guard = [requireAi, checkPatientAccess, requireClinicalOwner];

const MAX_RECORDS = 10;
const RECORD_CHARS = 1400;
const TOTAL_CHARS = 14000;

type Ref = { sessionId: number | null; transcriptId: number | null; date: string };
type Stored = { data: Followup; refs: Record<string, Ref> };

const br = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
};
const cut = (s: string | null | undefined, n: number) => {
  const t = (s ?? "").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

function summaryText(s: SessionSummary) {
  const parts = [
    s.temas.length && `temas: ${s.temas.join("; ")}`,
    s.relatos.length && `relatos: ${s.relatos.join("; ")}`,
    s.emocoes.length && `emoções: ${s.emocoes.join("; ")}`,
    s.combinados.length && `combinados: ${s.combinados.join("; ")}`,
    s.pontosDeAtencao.length && `pontos de atenção: ${s.pontosDeAtencao.join("; ")}`,
  ].filter(Boolean);
  return parts.join(" | ");
}

/** The material the AI reads: up to 10 most recent sessions (evolution text + transcript summary), oldest first. */
async function collect(patientId: number, psychologistId: number) {
  const sessions = (await storage.listSessionsByPatientId(patientId)).filter(
    (s) => s.isActive !== false && (s.evolutionNotes?.trim() || s.clinicalObservations?.trim() || s.nextSteps?.trim()),
  );

  // summaries only from transcripts whose consent is still active (a revoked consent stops AI processing)
  const consent = await activeConsent(patientId, psychologistId);
  const transcripts = consent
    ? await db
        .select()
        .from(sessionTranscripts)
        .where(
          and(
            eq(sessionTranscripts.patientId, patientId),
            eq(sessionTranscripts.psychologistId, psychologistId),
            eq(sessionTranscripts.consentId, consent.id),
            isNotNull(sessionTranscripts.summaryEnc),
            isNull(sessionTranscripts.deletedAt),
          ),
        )
    : [];
  const bySession = new Map(transcripts.filter((t) => t.clinicalSessionId).map((t) => [t.clinicalSessionId!, t]));

  type Item = { key: string; sessionId: number | null; transcript: (typeof transcripts)[number] | null; date: string; text: (label: string) => string };
  const items: Item[] = sessions.map((s) => {
    const t = bySession.get(s.id) ?? null;
    const date = `${String(s.sessionDate).slice(0, 10)} ${s.sessionTime ?? ""}`;
    return {
      key: date,
      sessionId: s.id,
      transcript: t,
      date: String(s.sessionDate).slice(0, 10),
      text: (label) =>
        cut(
          [
            `${label} — sessão de ${br(String(s.sessionDate))}`,
            s.evolutionNotes?.trim() && `Evolução: ${s.evolutionNotes.trim()}`,
            s.clinicalObservations?.trim() && `Observações: ${s.clinicalObservations.trim()}`,
            s.nextSteps?.trim() && `Próximos passos: ${s.nextSteps.trim()}`,
            t && `Resumo da transcrição: ${summaryText(decryptJson<SessionSummary>(t.summaryEnc!))}`,
          ]
            .filter(Boolean)
            .join("\n"),
          RECORD_CHARS,
        ),
    };
  });
  // transcribed sessions not yet turned into an evolution also count
  for (const t of transcripts.filter((x) => !x.clinicalSessionId)) {
    const iso = t.startedAt.toISOString();
    items.push({
      key: iso.slice(0, 16).replace("T", " "),
      sessionId: null,
      transcript: t,
      date: iso.slice(0, 10),
      text: (label) => cut(`${label} — sessão de ${br(iso)} (transcrita, sem evolução registrada)\nResumo da transcrição: ${summaryText(decryptJson<SessionSummary>(t.summaryEnc!))}`, RECORD_CHARS),
    });
  }
  items.sort((a, b) => a.key.localeCompare(b.key));
  const recent = items.slice(-MAX_RECORDS);
  return {
    items: recent,
    sessionIds: recent.map((i) => i.sessionId).filter((x): x is number => x !== null),
    transcriptIds: recent.map((i) => i.transcript?.id).filter((x): x is number => !!x),
  };
}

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
    let items = material.items;
    let texts = items.map((it, i) => it.text(`S${i + 1}`));
    while (texts.join("\n\n").length > TOTAL_CHARS && items.length > 2) {
      items = items.slice(1);
      texts = items.map((it, i) => it.text(`S${i + 1}`));
    }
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
