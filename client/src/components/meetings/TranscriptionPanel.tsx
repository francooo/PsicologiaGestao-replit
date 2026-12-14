import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { AudioLines, FileSignature, Headphones, Loader2, Pause, Play, Sparkles, Square } from "lucide-react";
import { Link } from "wouter";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { cpButton } from "@/components/cp/PageHeader";
import { InfoBanner } from "@/components/cp/fields";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";
import { CaptureError, SessionRecorder, canTranscribeSessions, captureSessionAudio } from "./session-recorder";
import { runSummary, type SummaryProgress } from "./summary";

type TranscriptStatus = {
  available: boolean;
  inPlan: boolean;
  cryptoReady: boolean;
  patientId: number;
  consent: { status: string } | null;
  consentActive: boolean;
  openTranscript: { id: number; startedAt: string } | null;
};

export type TranscriptMeta = {
  id: number;
  meetingId: number | null;
  patientId: number;
  clinicalSessionId: number | null;
  status: "recording" | "processing" | "ready" | "failed" | "deleted";
  startedAt: string;
  durationSec: number | null;
};

type Phase = "idle" | "starting" | "recording" | "paused" | "stopping";

const clock = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;

/** Recording state of the active session; lives in the meetings page so the banner and "Encerrar" share it. */
export function useSessionTranscription(meetingId: number | null, onSummaryReady?: () => void) {
  const { user } = useAuth();
  const company = user?.activeCompany;
  const aiOn = company?.aiEnabled !== false && company?.features?.includes("ai") !== false;
  const statusUrl = `/api/transcripts/meeting/${meetingId}/status`;
  const status = useQuery<TranscriptStatus>({ queryKey: [statusUrl], enabled: !!meetingId && aiOn, retry: false });

  const recorder = useRef<SessionRecorder | null>(null);
  const transcriptId = useRef<number | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [pending, setPending] = useState(0);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!startedAt || (phase !== "recording" && phase !== "paused")) return;
    const update = () => setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [startedAt, phase]);

  // leaving the page or the meeting: release mic and tab
  useEffect(() => () => recorder.current?.abort(), []);

  const start = useCallback(async () => {
    if (!meetingId) return;
    setError(null);
    setWarning(null);
    setPhase("starting");
    try {
      const streams = await captureSessionAudio(); // first, while the click still counts as a user gesture
      let t: { id: number; startedAt: string };
      try {
        t = await (await apiRequest("POST", "/api/transcripts", { meetingId, verbalConfirmed: true })).json();
      } catch (e) {
        [streams.display, streams.mic].forEach((s) => s.getTracks().forEach((tr) => tr.stop()));
        throw e;
      }
      const began = new Date(t.startedAt).getTime();
      transcriptId.current = t.id;
      recorder.current = new SessionRecorder(
        t.id,
        streams,
        {
          onQueue: setPending,
          onWarning: setWarning,
          onFatal: (m) => {
            recorder.current = null;
            setPhase("idle");
            setError(m);
            queryClient.invalidateQueries({ queryKey: [statusUrl] });
          },
        },
        began,
      );
      recorder.current.start();
      setStartedAt(began);
      setPhase("recording");
    } catch (e) {
      setPhase("idle");
      setError(e instanceof CaptureError ? e.message : errorMessage(e));
    }
  }, [meetingId, statusUrl]);

  const pause = () => {
    recorder.current?.pause();
    setPhase("paused");
  };
  const resume = () => {
    recorder.current?.resume();
    setPhase("recording");
  };

  /** Stops, sends what is left and closes the transcript. Safe to call when nothing is recording. */
  const stop = useCallback(async () => {
    const r = recorder.current;
    const id = transcriptId.current ?? status.data?.openTranscript?.id ?? null;
    if (!r && !id) return;
    setPhase("stopping");
    try {
      await r?.stop();
      if (id) {
        await apiRequest("POST", `/api/transcripts/${id}/finish`);
        // the summary starts right away; if the page closes, it can be generated later from "Transcrição"
        runSummary(id)
          .then(() => {
            queryClient.invalidateQueries({ queryKey: ["/api/transcripts/mine"] });
            onSummaryReady?.();
          })
          .catch(() => undefined);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      recorder.current = null;
      transcriptId.current = null;
      setPhase("idle");
      setStartedAt(null);
      queryClient.invalidateQueries({ queryKey: [statusUrl] });
      queryClient.invalidateQueries({ queryKey: ["/api/transcripts/mine"] });
    }
  }, [status.data, statusUrl, onSummaryReady]);

  const { refetch } = status;
  const refresh = useCallback(() => void refetch(), [refetch]);

  return { aiOn, status: status.data, refresh, phase, elapsed, pending, warning, error, start, pause, resume, stop, setError };
}

export type SessionTranscription = ReturnType<typeof useSessionTranscription>;

/** Compact control in the green "sessão em andamento" bar. */
export function TranscriptionControl({ t, onOpen }: { t: SessionTranscription; onOpen: () => void }) {
  if (!t.aiOn || !t.status || !canTranscribeSessions()) return null;
  if (t.phase === "recording" || t.phase === "paused" || t.phase === "stopping") {
    return (
      <div className="flex items-center gap-1.5 rounded-lg bg-white/15 px-2 py-1 text-xs">
        <span className={cn("inline-block h-2 w-2 rounded-full", t.phase === "recording" ? "animate-pulse bg-red-400" : "bg-white/70")} />
        <span className="font-medium">{t.phase === "paused" ? "Pausada" : t.phase === "stopping" ? "Finalizando" : "Transcrevendo"}</span>
        <span className="font-mono text-white/80">{clock(t.elapsed)}</span>
        {t.phase !== "stopping" && (
          <button
            type="button"
            className="ml-1 rounded p-0.5 hover:bg-white/20"
            onClick={t.phase === "paused" ? t.resume : t.pause}
            aria-label={t.phase === "paused" ? "Retomar transcrição" : "Pausar transcrição"}
          >
            {t.phase === "paused" ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          </button>
        )}
        {t.phase !== "stopping" && (
          <button type="button" className="rounded p-0.5 hover:bg-white/20" onClick={() => void t.stop()} aria-label="Parar transcrição">
            <Square className="h-3.5 w-3.5" />
          </button>
        )}
        {t.phase === "stopping" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex h-7 items-center gap-1 rounded-md border border-white/60 bg-white/10 px-2 text-xs font-medium hover:bg-white/20"
    >
      {t.phase === "starting" ? <Loader2 className="h-3 w-3 animate-spin" /> : <AudioLines className="h-3 w-3" />}
      Transcrever
    </button>
  );
}

/** Dialog: consent check, verbal confirmation, how to share the Meet tab's audio. */
export function TranscriptionStartDialog({ t, open, onClose }: { t: SessionTranscription; open: boolean; onClose: () => void }) {
  const [verbal, setVerbal] = useState(false);
  const s = t.status;
  const { refresh } = t;
  useEffect(() => {
    if (!open) return;
    setVerbal(false);
    refresh(); // the patient may have answered the term after this page loaded
  }, [open, refresh]);

  const begin = async () => {
    onClose();
    await t.start();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Transcrever esta sessão</DialogTitle>
        </DialogHeader>
        {!s?.cryptoReady ? (
          <InfoBanner variant="warning">A proteção de dados clínicos ainda não está configurada. Fale com o suporte.</InfoBanner>
        ) : !s.consentActive ? (
          <div className="space-y-3">
            <InfoBanner variant="warning" title="O paciente ainda não autorizou">
              {s.consent?.status === "pending"
                ? "O termo foi enviado e ainda não foi respondido."
                : "Envie o termo de consentimento pelo prontuário do paciente. Só depois do aceite por escrito a transcrição fica disponível."}
            </InfoBanner>
            <Link href={`/patients/${s.patientId}/record`} className={cn(cpButton.primary, "w-full")} onClick={onClose}>
              <FileSignature className="h-4 w-4" /> Abrir prontuário
            </Link>
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <label className="flex items-start gap-2 rounded-xl border border-cp-divider p-3 text-cp-ink">
              <Checkbox checked={verbal} onCheckedChange={(v) => setVerbal(v === true)} className="mt-0.5" />
              Confirmei verbalmente com o paciente, agora, que esta sessão pode ser transcrita.
            </label>
            <ol className="list-decimal space-y-1 pl-5 text-cp-muted">
              <li>Clique em Iniciar e escolha a <strong>aba do Meet</strong> na lista de abas.</li>
              <li>
                Deixe marcado <strong>"Compartilhar áudio da aba"</strong> e clique em Compartilhar.
              </li>
              <li>Permita o microfone, se o navegador pedir.</li>
            </ol>
            <p className="flex items-start gap-2 text-xs text-cp-muted">
              <Headphones className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              Use fone de ouvido: assim o microfone não capta a voz do paciente em dobro. O áudio não é guardado.
            </p>
          </div>
        )}
        <DialogFooter className="gap-2">
          <button type="button" className={cpButton.secondary} onClick={onClose}>
            Voltar
          </button>
          {s?.cryptoReady && s.consentActive && (
            <button type="button" className={cpButton.primary} disabled={!verbal} onClick={() => void begin()}>
              <AudioLines className="h-4 w-4" /> Iniciar
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Quote = { texto: string; minuto: string; falante: string };
type Summary = {
  temas: string[];
  relatos: string[];
  emocoes: string[];
  eventos: string[];
  combinados: string[];
  frasesMarcantes: Quote[];
  pontosDeAtencao: string[];
};

type TranscriptText = {
  id: number;
  patientId: number;
  clinicalSessionId: number | null;
  status: TranscriptMeta["status"];
  startedAt: string;
  durationSec: number | null;
  verbalConfirmedAt: string;
  summary: Summary | null;
  summaryAt: string | null;
  consentActive: boolean;
  lines: { speaker: "psychologist" | "patient"; sec: number; text: string }[];
};

const SUMMARY_SECTIONS: { key: Exclude<keyof Summary, "frasesMarcantes">; title: string }[] = [
  { key: "temas", title: "Temas" },
  { key: "relatos", title: "Relatos" },
  { key: "emocoes", title: "Emoções" },
  { key: "eventos", title: "Eventos citados" },
  { key: "combinados", title: "Combinados" },
  { key: "pontosDeAtencao", title: "Pontos para retomar" },
];

function SummaryView({ s }: { s: Summary }) {
  const empty = SUMMARY_SECTIONS.every((x) => !s[x.key].length) && !s.frasesMarcantes.length;
  if (empty) return <p className="py-6 text-center text-sm text-cp-muted">A transcrição não trouxe conteúdo suficiente para um resumo.</p>;
  return (
    <div className="space-y-4">
      {SUMMARY_SECTIONS.filter((x) => s[x.key].length).map((x) => (
        <section key={x.key}>
          <h3 className="text-[13px] font-semibold uppercase tracking-wide text-cp-muted">{x.title}</h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-cp-ink">
            {s[x.key].map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </section>
      ))}
      {s.frasesMarcantes.length > 0 && (
        <section>
          <h3 className="text-[13px] font-semibold uppercase tracking-wide text-cp-muted">Frases marcantes</h3>
          <div className="mt-1 space-y-1.5">
            {s.frasesMarcantes.map((q, i) => (
              <blockquote key={i} className="border-l-2 border-cp-sage pl-3 text-sm italic text-cp-ink">
                "{q.texto}" <span className="not-italic text-xs text-cp-muted">({q.falante}{q.minuto ? `, ${q.minuto}` : ""})</span>
              </blockquote>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** Reads a transcript and its summary (only the responsible psychologist; each opening is audited). */
export function TranscriptDialog({ transcriptId, onClose }: { transcriptId: number | null; onClose: () => void }) {
  const url = `/api/transcripts/${transcriptId}`;
  const { data, isLoading, error, refetch } = useQuery<TranscriptText>({
    queryKey: [url],
    enabled: !!transcriptId,
    staleTime: 0,
    gcTime: 0,
  });
  const [tab, setTab] = useState<"summary" | "text">("summary");
  const [progress, setProgress] = useState<SummaryProgress | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setTab("summary");
    setProgress(null);
    setSummaryError(null);
  }, [transcriptId]);

  const summarize = async (restart: boolean) => {
    if (!transcriptId) return;
    setBusy(true);
    setSummaryError(null);
    try {
      await runSummary(transcriptId, { restart, onProgress: setProgress });
      await refetch();
      queryClient.invalidateQueries({ queryKey: ["/api/transcripts/mine"] });
    } catch (e) {
      setSummaryError(errorMessage(e));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <Dialog open={!!transcriptId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>Sessão transcrita</DialogTitle>
        </DialogHeader>
        {isLoading && (
          <div className="flex justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-cp-action" />
          </div>
        )}
        {error && <InfoBanner variant="danger">{errorMessage(error)}</InfoBanner>}
        {data && (
          <div className="space-y-3">
            <p className="text-xs text-cp-muted">
              {format(new Date(data.startedAt), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
              {data.durationSec ? ` · ${Math.round(data.durationSec / 60)} min` : ""} · texto gerado por IA, pode conter erros
            </p>
            <div className="flex gap-1 rounded-xl bg-cp-bg p-1">
              {(["summary", "text"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTab(k)}
                  className={cn("flex-1 rounded-lg py-1.5 text-sm font-medium", tab === k ? "bg-white text-cp-ink shadow-sm" : "text-cp-muted")}
                >
                  {k === "summary" ? "Resumo" : "Transcrição"}
                </button>
              ))}
            </div>

            <div className="max-h-[55vh] overflow-y-auto pr-1">
              {tab === "text" && (
                <div className="space-y-2">
                  {data.lines.length === 0 && <p className="py-6 text-center text-sm text-cp-muted">Nenhuma fala foi transcrita.</p>}
                  {data.lines.map((l, i) => (
                    <div key={i} className={cn("rounded-xl px-3 py-2 text-sm", l.speaker === "patient" ? "bg-cp-sage-soft/60" : "bg-cp-bg")}>
                      <p className="text-[11px] font-semibold text-cp-muted">
                        {l.speaker === "patient" ? "Paciente" : "Você"} · {clock(l.sec)}
                      </p>
                      <p className="text-cp-ink">{l.text}</p>
                    </div>
                  ))}
                </div>
              )}

              {tab === "summary" && (
                <div className="space-y-3">
                  {data.summary && <SummaryView s={data.summary} />}
                  {!data.summary && !busy && data.consentActive && data.status !== "recording" && (
                    <div className="space-y-3 py-4 text-center">
                      <p className="text-sm text-cp-muted">
                        {data.status === "failed" ? "O resumo não pôde ser gerado." : "O resumo desta sessão ainda não foi gerado."}
                      </p>
                      <button type="button" className={cpButton.primary} onClick={() => void summarize(data.status === "failed")}>
                        <Sparkles className="h-4 w-4" /> {data.status === "failed" ? "Tentar de novo" : "Gerar resumo"}
                      </button>
                    </div>
                  )}
                  {!data.summary && !data.consentActive && (
                    <InfoBanner variant="warning">O consentimento foi revogado: esta transcrição não pode mais ser processada pela IA.</InfoBanner>
                  )}
                  {busy && (
                    <div className="flex flex-col items-center gap-2 py-6 text-sm text-cp-muted">
                      <Loader2 className="h-6 w-6 animate-spin text-cp-action" />
                      {progress?.waiting
                        ? "A IA pediu uma pausa. Continuando em instantes…"
                        : progress && progress.total > 1
                          ? `Resumindo a sessão: etapa ${progress.step} de ${progress.total}`
                          : "Resumindo a sessão…"}
                      <p className="text-xs">Pode levar alguns minutos em sessões longas. Mantenha esta janela aberta.</p>
                    </div>
                  )}
                  {summaryError && <InfoBanner variant="danger">{summaryError}</InfoBanner>}
                </div>
              )}
            </div>

            {data.summary && (
              <div className="flex flex-wrap justify-end gap-2 border-t border-cp-divider pt-3">
                {data.consentActive && (
                  <button type="button" className={cpButton.secondary} disabled={busy} onClick={() => void summarize(true)}>
                    Refazer resumo
                  </button>
                )}
                {data.clinicalSessionId ? (
                  <span className="flex items-center text-xs text-cp-muted">Evolução já registrada a partir desta sessão.</span>
                ) : (
                  data.consentActive && (
                    <Link href={`/patients/${data.patientId}/record?evolucaoTranscricao=${data.id}`} className={cpButton.primary} onClick={onClose}>
                      <Sparkles className="h-4 w-4" /> Gerar evolução
                    </Link>
                  )
                )}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
