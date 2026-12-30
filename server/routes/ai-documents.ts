import { Router } from "express";
import { z } from "zod";
import { requireAi } from "../middleware/auth-guards";
import { aiTrialQuota } from "../lib/trial-limits";
import { AIQuotaError, AIServiceError } from "../services/ai";
import { clinicalCryptoReady } from "../lib/clinical-crypto";
import { collect, fitRecords } from "../lib/clinical-material";
import { draftReferral, draftReport, draftSupportMaterial, type AiDocumentDraft } from "../lib/clinical-ai";
import { auditClinical } from "../lib/consents";
import { checkAuth, checkPatientAccess, requireClinicalOwner } from "./patient-records";
import { AI_DOCUMENT_INFO, MATERIAL_FORMATS, aiDraftToDoc, aiTemplateKey, type AiDocumentInput } from "@shared/ai-document";
import { DocContentError, cleanDocContent } from "@shared/document-content";

// Documentos escritos pela IA (fase 2 dos Documentos): a draft of a report, a referral or a support
// material, built from the last evolutions (same material as the "Acompanhamento" tab) and what the
// psychologist typed. Only the psychologist responsible for the patient, on a plan with AI.
// NOTHING is saved here: the draft opens in the document editor and is saved only after review
// (POST /api/patients/:id/generated-documents, encrypted).

const router = Router();
router.use(checkAuth);
const guard = [requireAi, checkPatientAccess, requireClinicalOwner];

// Fits the Groq free tier (~8k tokens/min) with the prompt and the answer
const DOC_RECORD_CHARS = 9000;

const text = (min: number, max: number, msg: string) => z.string().trim().min(min, msg).max(max);
const inputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("relatorio"), recipient: text(2, 120, "Diga para quem é o relatório."), question: text(10, 1200, "Diga o que o relatório precisa responder.") }),
  z.object({ kind: z.literal("encaminhamento"), professional: text(2, 120, "Diga para qual profissional."), reason: text(10, 1200, "Descreva o motivo do encaminhamento.") }),
  z.object({
    kind: z.literal("material"),
    topic: text(3, 300, "Diga o tema do material."),
    format: z.enum(MATERIAL_FORMATS.map((f) => f.value) as ["explicacao", "exercicio", "ambos"]),
  }),
]);

// GET /api/patients/:id/ai-documents — how many sessions the AI would read (shown before generating)
router.get("/:id/ai-documents", ...guard, async (req: any, res) => {
  try {
    const material = await collect(req.patient.id, req.ownPsychologist.id);
    const { items } = fitRecords(material.items, DOC_RECORD_CHARS);
    res.json({ sessionsAvailable: material.items.length, sessionsRead: material.items.length ? items.length : 0, ready: !!process.env.GROQ_API_KEY && clinicalCryptoReady() });
  } catch (error) {
    console.error("GET ai-documents error:", error);
    res.status(500).json({ message: "Erro ao preparar a IA." });
  }
});

// POST /api/patients/:id/ai-documents/draft — the draft (editor JSON with the record's fields)
router.post("/:id/ai-documents/draft", ...guard, aiTrialQuota, async (req: any, res) => {
  try {
    if (!process.env.GROQ_API_KEY) return res.status(503).json({ message: "A IA não está configurada." });
    if (!clinicalCryptoReady()) return res.status(503).json({ message: "A proteção de dados clínicos não está configurada." });
    const parsed = inputSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Dados inválidos." });
    const input = parsed.data as AiDocumentInput;
    const patient = req.patient;

    let draft: AiDocumentDraft;
    let sessionsRead = 0;
    if (input.kind === "material") {
      draft = await draftSupportMaterial({ topic: input.topic, format: input.format, patient });
    } else {
      const material = await collect(patient.id, req.ownPsychologist.id);
      if (material.items.length === 0) {
        return res.status(409).json({ message: "Para a IA escrever, o paciente precisa ter pelo menos uma evolução registrada no prontuário.", code: "NO_RECORDS" });
      }
      const { items, texts } = fitRecords(material.items, DOC_RECORD_CHARS);
      sessionsRead = items.length;
      draft =
        input.kind === "relatorio"
          ? await draftReport({ recipient: input.recipient, question: input.question, records: texts, patient })
          : await draftReferral({ professional: input.professional, reason: input.reason, records: texts, patient });
    }

    const content = cleanDocContent(aiDraftToDoc(input, draft), { allowFields: true });
    await auditClinical({
      companyId: req.companyId,
      userId: req.user.id,
      action: "ai_document_draft",
      resourceType: "patient",
      resourceId: patient.id,
      patientId: patient.id,
      ip: req.ip,
      userAgent: req.get("user-agent"),
      details: { kind: input.kind, sessions: sessionsRead },
    });
    res.json({
      title: AI_DOCUMENT_INFO[input.kind].title,
      templateKey: aiTemplateKey(input.kind),
      content,
      missing: draft.missing.map((m) => m.trim()).filter(Boolean).slice(0, 8),
      sessionsRead,
    });
  } catch (error) {
    if (error instanceof AIQuotaError) return res.status(503).json({ message: error.message });
    if (error instanceof AIServiceError) return res.status(502).json({ message: error.message });
    if (error instanceof DocContentError) return res.status(502).json({ message: "A IA devolveu um texto fora do formato. Tente de novo." });
    console.error("POST ai-documents draft error:", error instanceof Error ? error.message : error);
    res.status(500).json({ message: "Erro ao gerar o rascunho." });
  }
});

export default router;
