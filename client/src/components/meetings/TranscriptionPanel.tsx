import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { AudioLines, FileSignature, Headphones, Loader2, Pause, Play, Square } from "lucide-react";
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
export function useSessionTranscription(meetingId: number | null) {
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
      if (id) await apiRequest("POST", `/api/transcripts/${id}/finish`);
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
  }, [status.data, statusUrl]);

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

type TranscriptText = {
  id: number;
  startedAt: string;
  durationSec: number | null;
  verbalConfirmedAt: string;
  lines: { speaker: "psychologist" | "patient"; sec: number; text: string }[];
};

/** Reads a transcript (only the responsible psychologist; each opening is audited). */
export function TranscriptDialog({ transcriptId, onClose }: { transcriptId: number | null; onClose: () => void }) {
  const { data, isLoading, error } = useQuery<TranscriptText>({
    queryKey: [`/api/transcripts/${transcriptId}`],
    enabled: !!transcriptId,
    staleTime: 0,
    gcTime: 0,
  });
  return (
    <Dialog open={!!transcriptId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>Transcrição da sessão</DialogTitle>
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
              {data.durationSec ? ` · ${Math.round(data.durationSec / 60)} min` : ""} · confirmação verbal registrada · texto gerado por IA, pode conter erros
            </p>
            <div className="max-h-[60vh] space-y-2 overflow-y-auto pr-1">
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
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
