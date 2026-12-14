import { useCallback, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, Lock, Mic, Sparkles, Square } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { cpButton } from "@/components/cp/PageHeader";
import { CharCountTextarea, InfoBanner } from "@/components/cp/fields";
import { apiRequest } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { canRecord, transcribe, useVoiceRecorder } from "@/components/agent/voice";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";

export type EvolutionDraft = {
  evolutionNotes: string;
  clinicalObservations: string;
  nextSteps: string;
  missing: string[];
  usedPrevious: boolean;
};

/**
 * "Anotações rápidas" → AI draft of the evolution (IA no atendimento, fase 1).
 * The draft only fills the form; the psychologist reviews and saves.
 */
export function AiDraftPanel({ patientId, onDraft }: { patientId: number; onDraft: (d: EvolutionDraft) => void }) {
  const { user } = useAuth();
  const company = user?.activeCompany;
  const inPlan = company?.features?.includes("ai") !== false;
  const enabled = company?.aiEnabled !== false;
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [usePrevious, setUsePrevious] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);

  const onAudio = useCallback(async (audio: Blob) => {
    setTranscribing(true);
    try {
      const text = await transcribe(audio);
      setNotes((n) => (n.trim() ? `${n.trim()}\n${text}` : text));
    } catch {
      setError("Não consegui transcrever o áudio. Tente de novo ou digite.");
    } finally {
      setTranscribing(false);
    }
  }, []);
  const voice = useVoiceRecorder(onAudio, setError);

  const generate = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/patients/${patientId}/sessions/ai-draft`, { notes, includePrevious: usePrevious });
      return (await res.json()) as EvolutionDraft;
    },
    onSuccess: (d) => {
      setError(null);
      onDraft(d);
    },
    onError: (e: Error) => setError(errorMessage(e)),
  });

  if (!enabled) return null;
  if (!inPlan) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-cp-divider bg-cp-surface px-3 py-2.5 text-[13px] text-cp-muted">
        <Lock className="h-4 w-4 shrink-0" /> Rascunho da evolução com IA a partir das suas anotações: disponível no plano Expert.
      </div>
    );
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={cn(cpButton.secondary, "w-full justify-center")} data-testid="button-open-ai-draft">
        <Sparkles className="h-4 w-4" /> Escrever a partir de anotações rápidas (IA)
      </button>
    );
  }

  return (
    <div className="space-y-3 rounded-2xl border border-cp-divider bg-cp-surface/60 p-4">
      <div>
        <p className="flex items-center gap-2 text-[14px] font-semibold text-cp-ink">
          <Sparkles className="h-4 w-4 text-cp-action" /> Anotações rápidas
        </p>
        <p className="text-[13px] text-cp-muted">
          Escreva ou dite em tópicos o que importa da sessão. A IA monta o rascunho da evolução; você revisa antes de salvar.
        </p>
      </div>
      <CharCountTextarea
        id="ne-quick-notes"
        max={6000}
        value={notes}
        onChange={(e) => {
          setNotes(e.target.value);
          setError(null);
        }}
        placeholder="Ex.: ansiedade melhor, dormindo 6h · conflito com a chefia · usou a respiração 2x · manter TCC, trazer registro de pensamentos"
        className="min-h-[96px]"
      />
      <div className="flex flex-wrap items-center gap-3">
        {canRecord() && (
          <button
            type="button"
            className={cn(cpButton.subtle, "h-9 px-3 text-[13px]", voice.recording && "text-cp-danger")}
            onClick={() => (voice.recording ? voice.stop(true) : voice.start())}
            disabled={transcribing}
            aria-label={voice.recording ? "Parar ditado" : "Ditar anotações"}
          >
            {transcribing ? <Loader2 className="h-4 w-4 animate-spin" /> : voice.recording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            {transcribing ? "Transcrevendo..." : voice.recording ? `Parar (${voice.elapsed}s)` : "Ditar"}
          </button>
        )}
        <label className="flex items-center gap-2 text-[13px] text-cp-ink">
          <Checkbox checked={usePrevious} onCheckedChange={(c) => setUsePrevious(c === true)} /> Considerar a última evolução
        </label>
        <button
          type="button"
          className={cn(cpButton.primary, "ml-auto h-9 px-4 text-[13px]")}
          disabled={notes.trim().length < 10 || generate.isPending || voice.recording}
          onClick={() => generate.mutate()}
          data-testid="button-generate-ai-draft"
        >
          {generate.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
          {generate.isPending ? "Gerando..." : "Gerar rascunho"}
        </button>
      </div>
      {error && <InfoBanner variant="danger" title="Não foi possível gerar o rascunho">{error}</InfoBanner>}
      <p className="text-[12px] text-cp-subtle">Nome e CPF do paciente não são enviados à IA. Nada é salvo até você clicar em "Salvar evolução".</p>
    </div>
  );
}
