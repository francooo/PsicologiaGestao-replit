import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "../db";
import { sessionTranscripts } from "@shared/patient-schema";
import { storage } from "../storage";
import { decryptJson } from "./clinical-crypto";
import type { SessionSummary } from "./clinical-ai";
import { activeConsent } from "./consents";

// What the clinical AI reads about a patient: the most recent sessions with an evolution (plus the
// summaries of transcribed sessions whose consent is still active), oldest first. Shared by the
// "Acompanhamento" tab (routes/followups.ts) and the AI-written documents (routes/ai-documents.ts).

export const MAX_RECORDS = 10;
export const RECORD_CHARS = 1400;
export const TOTAL_CHARS = 14000;

const br = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
};
const cut = (s: string | null | undefined, n: number) => {
  const t = (s ?? "").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

export function summaryText(s: SessionSummary) {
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
export async function collect(patientId: number, psychologistId: number) {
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

/** Labels the items S1..Sn (oldest first), dropping the oldest until the text fits `maxChars`. */
export function fitRecords<T extends { text: (label: string) => string }>(all: T[], maxChars: number, minItems = 1) {
  let items = all;
  let texts = items.map((it, i) => it.text(`S${i + 1}`));
  while (texts.join("\n\n").length > maxChars && items.length > minItems) {
    items = items.slice(1);
    texts = items.map((it, i) => it.text(`S${i + 1}`));
  }
  return { items, texts };
}
