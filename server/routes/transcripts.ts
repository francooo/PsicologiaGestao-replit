import { Router } from "express";
import multer from "multer";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { toFile } from "groq-sdk";
import { z } from "zod";
import { db } from "../db";
import { meetings } from "@shared/schema";
import { sessionTranscripts, sessionTranscriptParts, type SessionTranscript } from "@shared/patient-schema";
import { storage } from "../storage";
import { groq, logGroqError, AIQuotaError, AIServiceError, GROQ_TEXT_MODEL } from "../services/ai";
import { aiAllowed, requireAi } from "../middleware/auth-guards";
import { aiTrialQuota } from "../lib/trial-limits";
import { isPatientOwned } from "../lib/patients";
import { clinicalCryptoReady, decryptJson, encryptJson } from "../lib/clinical-crypto";
import {
  draftEvolutionFromSession,
  emptySummary,
  mergeTranscriptSummary,
  summarizeTranscriptBlock,
  transcriptBlocks,
  type SessionSummary,
} from "../lib/clinical-ai";
import { activeConsent, auditClinical, latestConsent, presentConsent } from "../lib/consents";
import { checkAuth } from "./patient-records";

// IA no atendimento (fase 3): transcription of online sessions, captured in the psychologist's
// browser in ~2 min pieces per speaker. Audio lives only in memory for the Whisper call; the text
// is stored encrypted. Only the psychologist responsible for the patient, with an active consent.

const router = Router();
router.use(checkAuth);

const STT_MODEL = "whisper-large-v3-turbo";
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024 } });

type Segment = { s: number; t: string };

// Whisper invents these on silence or noise (trained on subtitled videos)
const HALLUCINATION = /(obrigad[oa] por (assistir|ver)|legendas? (pela|por|feitas)|amara\.org|inscreva-se|se inscreva|ative o sininho|deixe (seu|o) like|tchau,? tchau|^\W*$)/i;

// a piece whose only "speech" is one of these is noise (Whisper answers "Obrigado." to static)
const LONE_FILLER = /^(obrigad[oa]s?|tchau|até mais|até a próxima|valeu|hum+|ah+)[.!…]*$/i;

function clean(segments: any[], offset: number): Segment[] {
  const out = segments
    .filter((s) => (s.no_speech_prob ?? 0) < 0.6 && (s.compression_ratio ?? 0) < 2.4)
    .map((s) => ({ s: Math.round(offset + (s.start ?? 0)), t: String(s.text ?? "").trim() }))
    .filter((s) => s.t && !HALLUCINATION.test(s.t));
  return out.length === 1 && LONE_FILLER.test(out[0].t) ? [] : out;
}

class AccessError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** The meeting must be the user's, and its patient must be in the user's own caseload. */
async function ownMeeting(req: any, meetingId: number) {
  const [meeting] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  if (!meeting || meeting.psychologistId !== req.user.id || meeting.companyId !== req.companyId) {
    throw new AccessError(404, "Sessão não encontrada.");
  }
  const psychologist = await storage.getPsychologistByUserId(req.companyId, req.user.id);
  const patient = await storage.getPatient(req.companyId, meeting.patientId);
  if (!psychologist || !patient || !isPatientOwned(patient, psychologist.id, req.user.id)) {
    throw new AccessError(403, "Só a psicóloga responsável pelo paciente pode transcrever a sessão.", "NOT_OWNER");
  }
  return { meeting, psychologist, patient };
}

/** Transcripts are seen only by the psychologist responsible for the patient; anyone else gets 404. */
async function ownTranscript(req: any, id: number): Promise<SessionTranscript> {
  const [t] = await db.select().from(sessionTranscripts).where(eq(sessionTranscripts.id, id));
  if (!t || t.companyId !== req.companyId) throw new AccessError(404, "Transcrição não encontrada.");
  const psychologist = await storage.getPsychologistByUserId(req.companyId, req.user.id);
  const patient = await storage.getPatient(req.companyId, t.patientId);
  if (!psychologist || psychologist.id !== t.psychologistId || !patient || !isPatientOwned(patient, psychologist.id, req.user.id)) {
    throw new AccessError(404, "Transcrição não encontrada.");
  }
  return t;
}

function fail(res: any, error: unknown, context: string) {
  if (error instanceof AccessError) return res.status(error.status).json({ message: error.message, code: error.code });
  if (error instanceof z.ZodError) return res.status(400).json({ message: "Dados inválidos." });
  console.error(context, error);
  return res.status(500).json({ message: "Erro na transcrição." });
}

const audit = (req: any, t: { id: number; patientId: number }, action: string, details: Record<string, unknown> = {}) =>
  auditClinical({
    companyId: req.companyId,
    userId: req.user.id,
    action,
    resourceType: "session_transcript",
    resourceId: t.id,
    patientId: t.patientId,
    ip: req.ip,
    userAgent: req.get("user-agent"),
    details,
  });

// GET /api/transcripts/meeting/:meetingId/status — what the session banner shows
router.get("/meeting/:meetingId/status", async (req: any, res) => {
  try {
    const { meeting, psychologist, patient } = await ownMeeting(req, Number(req.params.meetingId));
    const consent = await latestConsent(patient.id, psychologist.id);
    const active = await activeConsent(patient.id, psychologist.id);
    const [open] = await db
      .select({ id: sessionTranscripts.id, startedAt: sessionTranscripts.startedAt })
      .from(sessionTranscripts)
      .where(and(eq(sessionTranscripts.meetingId, meeting.id), eq(sessionTranscripts.status, "recording")))
      .limit(1);
    res.json({
      available: aiAllowed(req) && clinicalCryptoReady(),
      inPlan: aiAllowed(req),
      cryptoReady: clinicalCryptoReady(),
      patientId: patient.id,
      consent: presentConsent(consent),
      consentActive: !!active,
      openTranscript: open ?? null,
    });
  } catch (error) {
    fail(res, error, "GET transcript status error:");
  }
});

// GET /api/transcripts/mine — metadata of the user's transcripts (cards and evolutions)
router.get("/mine", requireAi, async (req: any, res) => {
  try {
    const psychologist = await storage.getPsychologistByUserId(req.companyId, req.user.id);
    if (!psychologist) return res.json([]);
    const rows = await db
      .select({
        id: sessionTranscripts.id,
        meetingId: sessionTranscripts.meetingId,
        patientId: sessionTranscripts.patientId,
        clinicalSessionId: sessionTranscripts.clinicalSessionId,
        status: sessionTranscripts.status,
        startedAt: sessionTranscripts.startedAt,
        durationSec: sessionTranscripts.durationSec,
      })
      .from(sessionTranscripts)
      .where(and(eq(sessionTranscripts.companyId, req.companyId), eq(sessionTranscripts.psychologistId, psychologist.id), isNull(sessionTranscripts.deletedAt)))
      .orderBy(desc(sessionTranscripts.startedAt))
      .limit(300);
    res.json(rows);
  } catch (error) {
    fail(res, error, "GET transcripts mine error:");
  }
});

// POST /api/transcripts — start (consent accepted + verbal confirmation now)
router.post("/", requireAi, aiTrialQuota, async (req: any, res) => {
  try {
    if (!process.env.GROQ_API_KEY) return res.status(503).json({ message: "A IA não está configurada." });
    if (!clinicalCryptoReady()) return res.status(503).json({ message: "A proteção de dados clínicos não está configurada." });
    const body = z.object({ meetingId: z.number().int().positive(), verbalConfirmed: z.literal(true) }).parse(req.body ?? {});
    const { meeting, psychologist, patient } = await ownMeeting(req, body.meetingId);
    if (meeting.status !== "active") return res.status(409).json({ message: "Inicie a sessão antes de transcrever." });
    const consent = await activeConsent(patient.id, psychologist.id);
    if (!consent) return res.status(403).json({ message: "O paciente não autorizou a transcrição.", code: "NO_CONSENT" });

    const [existing] = await db
      .select()
      .from(sessionTranscripts)
      .where(and(eq(sessionTranscripts.meetingId, meeting.id), eq(sessionTranscripts.status, "recording")));
    if (existing) return res.json(existing); // resume after a page reload

    const [t] = await db
      .insert(sessionTranscripts)
      .values({
        companyId: req.companyId,
        patientId: patient.id,
        psychologistId: psychologist.id,
        meetingId: meeting.id,
        consentId: consent.id,
        status: "recording",
        verbalConfirmedAt: new Date(),
      })
      .returning();
    await audit(req, t, "transcript_started", { meetingId: meeting.id, consentId: consent.id });
    res.status(201).json(t);
  } catch (error) {
    fail(res, error, "POST transcript error:");
  }
});

// POST /api/transcripts/:id/parts (multipart: audio, seq, speaker, startSec)
router.post("/:id/parts", requireAi, (req: any, res) => {
  upload.single("audio")(req, res, async (err) => {
    if (err) {
      const tooBig = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE";
      return res.status(400).json({ message: tooBig ? "Trecho de áudio grande demais." : "Não foi possível ler o áudio." });
    }
    try {
      const t = await ownTranscript(req, Number(req.params.id));
      if (t.status !== "recording") return res.status(409).json({ message: "A transcrição já foi encerrada.", code: "NOT_RECORDING" });
      // consent re-checked on every piece: a revocation stops the recording right away
      const consent = await activeConsent(t.patientId, t.psychologistId);
      if (!consent || consent.id !== t.consentId) {
        await db.update(sessionTranscripts).set({ status: "ready", endedAt: new Date() }).where(eq(sessionTranscripts.id, t.id));
        return res.status(403).json({ message: "O consentimento foi revogado. A transcrição foi interrompida.", code: "CONSENT_REVOKED" });
      }
      const meta = z
        .object({
          seq: z.coerce.number().int().min(0).max(6 * 3600),
          speaker: z.enum(["psychologist", "patient"]),
          startSec: z.coerce.number().int().min(0).max(6 * 3600),
        })
        .parse(req.body ?? {});
      if (!req.file) return res.status(400).json({ message: "Envie o áudio." });

      let segments: Segment[] = [];
      try {
        const ext = req.file.mimetype.includes("ogg") ? "ogg" : req.file.mimetype.includes("mp4") ? "m4a" : "webm";
        const result: any = await groq.audio.transcriptions.create(
          {
            file: await toFile(req.file.buffer, `part.${ext}`, { type: req.file.mimetype }),
            model: STT_MODEL,
            language: "pt",
            temperature: 0,
            response_format: "verbose_json",
          },
          { timeout: 60_000, maxRetries: 1 },
        );
        segments = Array.isArray(result.segments)
          ? clean(result.segments, meta.startSec)
          : clean([{ start: 0, text: result.text ?? "" }], meta.startSec);
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 429) return res.status(503).json({ message: "A transcrição está com muitos pedidos. Tentando de novo.", code: "RETRY" });
        logGroqError("transcript part", STT_MODEL, error);
        return res.status(502).json({ message: "Não foi possível transcrever este trecho.", code: "RETRY" });
      }

      await db
        .insert(sessionTranscriptParts)
        .values({ transcriptId: t.id, seq: meta.seq, speaker: meta.speaker, startSec: meta.startSec, textEnc: encryptJson(segments) })
        .onConflictDoNothing(); // a resent piece is kept once
      res.json({ ok: true, segments: segments.length });
    } catch (error) {
      fail(res, error, "POST transcript part error:");
    }
  });
});

// POST /api/transcripts/:id/finish
router.post("/:id/finish", requireAi, async (req: any, res) => {
  try {
    const t = await ownTranscript(req, Number(req.params.id));
    if (t.status !== "recording") return res.json(t);
    const endedAt = new Date();
    const [updated] = await db
      .update(sessionTranscripts)
      .set({ status: "processing", endedAt, durationSec: Math.round((endedAt.getTime() - t.startedAt.getTime()) / 1000) })
      .where(eq(sessionTranscripts.id, t.id))
      .returning();
    await audit(req, t, "transcript_finished", { durationSec: updated.durationSec });
    res.json(updated);
  } catch (error) {
    fail(res, error, "POST transcript finish error:");
  }
});

type Line = { speaker: string; sec: number; text: string };

async function transcriptLines(t: SessionTranscript): Promise<Line[]> {
  const parts = await db
    .select()
    .from(sessionTranscriptParts)
    .where(eq(sessionTranscriptParts.transcriptId, t.id))
    .orderBy(asc(sessionTranscriptParts.startSec), asc(sessionTranscriptParts.seq));
  return parts
    .flatMap((p) => decryptJson<Segment[]>(p.textEnc).map((s) => ({ speaker: p.speaker, sec: s.s, text: s.t })))
    .sort((a, b) => a.sec - b.sec);
}

const mmss = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
const lineText = (l: Line) => `[${mmss(l.sec)}] ${l.speaker === "patient" ? "Paciente" : "Psicóloga"}: ${l.text}`;

/** AI may only process a transcript while the consent it was made under is still active. */
async function consentStillActive(t: SessionTranscript) {
  const consent = await activeConsent(t.patientId, t.psychologistId);
  return !!consent && consent.id === t.consentId;
}

// GET /api/transcripts/:id — the text (both speakers in time order) and the summary; every read is audited
router.get("/:id", requireAi, async (req: any, res) => {
  try {
    const t = await ownTranscript(req, Number(req.params.id));
    if (t.deletedAt) return res.status(410).json({ message: "Esta transcrição foi apagada.", deletedAt: t.deletedAt });
    if (!clinicalCryptoReady()) return res.status(503).json({ message: "A proteção de dados clínicos não está configurada." });
    const lines = await transcriptLines(t);
    await audit(req, t, "transcript_view");
    res.json({
      id: t.id,
      meetingId: t.meetingId,
      patientId: t.patientId,
      clinicalSessionId: t.clinicalSessionId,
      status: t.status,
      startedAt: t.startedAt,
      endedAt: t.endedAt,
      durationSec: t.durationSec,
      verbalConfirmedAt: t.verbalConfirmedAt,
      summary: t.summaryEnc ? decryptJson<SessionSummary>(t.summaryEnc) : null,
      summaryAt: t.summaryAt,
      consentActive: await consentStillActive(t),
      lines,
    });
  } catch (error) {
    fail(res, error, "GET transcript error:");
  }
});

function aiFail(res: any, error: unknown, context: string) {
  if (error instanceof AIQuotaError) {
    return res.status(503).json({ message: "A IA está com muitos pedidos. Continuando em instantes…", code: "RETRY", retryAfter: 20 });
  }
  if (error instanceof AIServiceError) return res.status(502).json({ message: error.message });
  return fail(res, error, context);
}

// POST /api/transcripts/:id/summary — one step per call (a block, then the merge) to fit the AI
// rate limit and the 60 s function limit; the page calls again until done: true
router.post("/:id/summary", requireAi, aiTrialQuota, async (req: any, res) => {
  try {
    if (!process.env.GROQ_API_KEY) return res.status(503).json({ message: "A IA não está configurada." });
    if (!clinicalCryptoReady()) return res.status(503).json({ message: "A proteção de dados clínicos não está configurada." });
    const body = z.object({ restart: z.boolean().optional() }).parse(req.body ?? {});
    let t = await ownTranscript(req, Number(req.params.id));
    if (t.deletedAt) return res.status(410).json({ message: "Esta transcrição foi apagada." });
    if (t.status === "recording") return res.status(409).json({ message: "Encerre a transcrição antes de resumir." });
    if (!(await consentStillActive(t))) {
      return res.status(403).json({ message: "O consentimento foi revogado: a transcrição não pode mais ser processada pela IA.", code: "CONSENT_REVOKED" });
    }
    if (t.summaryEnc && !body.restart) return res.json({ done: true, step: 1, total: 1 });

    const patient = await storage.getPatient(req.companyId, t.patientId);
    const lines = await transcriptLines(t);
    const blocks = transcriptBlocks(lines.map(lineText));
    const total = blocks.length > 1 ? blocks.length + 1 : 1;

    if (!blocks.length) {
      await db
        .update(sessionTranscripts)
        .set({ summaryEnc: encryptJson(emptySummary()), summaryModel: GROQ_TEXT_MODEL, summaryAt: new Date(), summaryBlocksEnc: null, status: "ready" })
        .where(eq(sessionTranscripts.id, t.id));
      return res.json({ done: true, step: 1, total: 1 });
    }

    if (body.restart) {
      [t] = await db.update(sessionTranscripts).set({ summaryBlocksEnc: null, status: "processing" }).where(eq(sessionTranscripts.id, t.id)).returning();
    }
    const done = t.summaryBlocksEnc ? decryptJson<SessionSummary[]>(t.summaryBlocksEnc) : [];
    const partial = done.length <= blocks.length ? done : [];

    if (partial.length < blocks.length) {
      const next = await summarizeTranscriptBlock(blocks[partial.length], partial.length, blocks.length, patient ?? {});
      partial.push(next);
      if (blocks.length > 1) {
        await db.update(sessionTranscripts).set({ summaryBlocksEnc: encryptJson(partial), status: "processing" }).where(eq(sessionTranscripts.id, t.id));
        return res.json({ done: false, step: partial.length, total });
      }
    }

    const summary = partial.length === 1 ? partial[0] : await mergeTranscriptSummary(partial);
    await db
      .update(sessionTranscripts)
      .set({ summaryEnc: encryptJson(summary), summaryModel: GROQ_TEXT_MODEL, summaryAt: new Date(), summaryBlocksEnc: null, status: "ready" })
      .where(eq(sessionTranscripts.id, t.id));
    await audit(req, t, "transcript_summarized", { blocks: blocks.length });
    res.json({ done: true, step: total, total });
  } catch (error) {
    if (error instanceof AIServiceError && !(error instanceof AIQuotaError)) {
      await db.update(sessionTranscripts).set({ status: "failed" }).where(eq(sessionTranscripts.id, Number(req.params.id))).catch(() => undefined);
    }
    aiFail(res, error, "POST transcript summary error:");
  }
});

// POST /api/transcripts/:id/evolution-draft — evolution draft from the summary (+ meeting notes). Nothing is saved.
router.post("/:id/evolution-draft", requireAi, aiTrialQuota, async (req: any, res) => {
  try {
    if (!process.env.GROQ_API_KEY) return res.status(503).json({ message: "A IA não está configurada." });
    const body = z.object({ includePrevious: z.boolean().optional() }).parse(req.body ?? {});
    const t = await ownTranscript(req, Number(req.params.id));
    if (t.deletedAt) return res.status(410).json({ message: "Esta transcrição foi apagada." });
    if (!t.summaryEnc) return res.status(409).json({ message: "Gere o resumo da sessão primeiro.", code: "NO_SUMMARY" });
    if (!(await consentStillActive(t))) {
      return res.status(403).json({ message: "O consentimento foi revogado: a transcrição não pode mais ser processada pela IA.", code: "CONSENT_REVOKED" });
    }
    const patient = await storage.getPatient(req.companyId, t.patientId);
    let notes: string | null = null;
    if (t.meetingId) {
      const [m] = await db.select({ notes: meetings.notes }).from(meetings).where(eq(meetings.id, t.meetingId));
      notes = m?.notes ?? null;
    }
    let previous: { date: string; evolutionNotes: string; nextSteps?: string | null } | null = null;
    if (body.includePrevious) {
      const sessions = await storage.listSessionsByPatientId(t.patientId);
      const last = sessions
        .filter((s) => s.isActive !== false && s.evolutionNotes?.trim() && s.psychologistId === t.psychologistId)
        .sort((a, b) => `${b.sessionDate} ${b.sessionTime}`.localeCompare(`${a.sessionDate} ${a.sessionTime}`))[0];
      if (last) {
        const [y, m, d] = String(last.sessionDate).slice(0, 10).split("-");
        previous = { date: `${d}/${m}/${y}`, evolutionNotes: last.evolutionNotes!, nextSteps: last.nextSteps };
      }
    }
    const draft = await draftEvolutionFromSession({ summary: decryptJson<SessionSummary>(t.summaryEnc), notes, previous, patient: patient ?? {} });
    await audit(req, t, "ai_draft_generated", { source: "transcript", usedNotes: !!notes?.trim(), usedPrevious: !!previous });
    res.json({ ...draft, usedPrevious: !!previous, transcriptId: t.id, meetingId: t.meetingId, sessionDate: t.startedAt });
  } catch (error) {
    aiFail(res, error, "POST transcript evolution-draft error:");
  }
});

export default router;
