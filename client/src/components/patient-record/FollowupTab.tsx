import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { ArrowRight, Compass, Loader2, RefreshCw } from "lucide-react";
import { cpButton } from "@/components/cp/PageHeader";
import { InfoBanner } from "@/components/cp/fields";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ApiError, errorMessage } from "@/lib/api-error";
import { cn } from "@/lib/utils";

type Refs = Record<string, { sessionId: number | null; transcriptId: number | null; date: string }>;
type Followup = {
  temasRecorrentes: { tema: string; sessoes: string[] }[];
  mudancas: { aspecto: string; antes: string; agora: string; sessoes: string[] }[];
  combinadosPendentes: { texto: string; sessoes: string[] }[];
  pontosParaExplorar: { texto: string; sessoes: string[] }[];
};
type FollowupState = { followup: Followup | null; refs: Refs; generatedAt: string | null; stale: boolean; recordCount: number };

const br = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y.slice(2)}`;
};

function SessionChips({ codes, refs, onOpen }: { codes: string[]; refs: Refs; onOpen: () => void }) {
  if (!codes.length) return null;
  return (
    <span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
      {codes.map((c) => (
        <button
          key={c}
          type="button"
          onClick={onOpen}
          title="Ver nas evoluções"
          className="rounded-md bg-cp-bg px-1.5 py-0.5 text-[11px] font-medium text-cp-muted hover:bg-cp-action-soft hover:text-cp-action"
        >
          {refs[c] ? br(refs[c].date) : c}
        </button>
      ))}
    </span>
  );
}

function Section({ title, children, empty }: { title: string; children: React.ReactNode; empty: boolean }) {
  return (
    <section className="rounded-2xl border border-cp-divider bg-white p-5">
      <h3 className="text-[15px] font-semibold text-cp-ink">{title}</h3>
      {empty ? <p className="mt-2 text-sm text-cp-muted">Nada identificado nos registros.</p> : <div className="mt-3 space-y-2.5">{children}</div>}
    </section>
  );
}

/**
 * Acompanhamento entre sessões (IA no atendimento, fase 5): recurring themes, changes, open agreements
 * and points to explore, each citing the sessions it came from. Only the responsible psychologist.
 */
export default function FollowupTab({ patientId, onGoToSessions }: { patientId: number; onGoToSessions: () => void }) {
  const url = `/api/patients/${patientId}/followup`;
  const { data, isLoading, error } = useQuery<FollowupState, ApiError>({ queryKey: [url], retry: false, staleTime: 0 });
  const refresh = useMutation({
    mutationFn: async () => (await (await apiRequest("POST", `${url}/refresh`)).json()) as FollowupState,
    onSuccess: (d) => queryClient.setQueryData([url], d),
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-cp-action" />
      </div>
    );
  }
  if (error) {
    return (
      <InfoBanner variant={error.status === 403 ? "info" : "danger"}>
        {error.status === 403 ? "O acompanhamento é visto só pela psicóloga responsável pelo paciente, no plano com IA." : errorMessage(error)}
      </InfoBanner>
    );
  }
  if (!data) return null;

  const f = data.followup;
  const button = (
    <button type="button" className={cpButton.primary} disabled={refresh.isPending || data.recordCount < 2} onClick={() => refresh.mutate()}>
      {refresh.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
      {f ? "Atualizar" : "Gerar acompanhamento"}
    </button>
  );

  return (
    <div className="space-y-4">
      <InfoBanner variant="info" title="Apoio à reflexão clínica, não é diagnóstico">
        Leitura feita por IA a partir das últimas evoluções e dos resumos das sessões transcritas. Confira sempre nos registros de origem: cada item mostra as sessões de onde veio.
      </InfoBanner>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-cp-muted">
          {data.generatedAt
            ? `Gerado em ${format(new Date(data.generatedAt), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}.`
            : "Ainda não gerado para este paciente."}
          {data.stale && <span className="ml-1 font-medium text-cp-warning">Há registros novos desde então.</span>}
        </p>
        {button}
      </div>

      {refresh.isError && <InfoBanner variant="danger">{errorMessage(refresh.error)}</InfoBanner>}
      {data.recordCount < 2 && (
        <InfoBanner variant="warning">O acompanhamento precisa de pelo menos 2 sessões com evolução registrada.</InfoBanner>
      )}

      {!f && data.recordCount >= 2 && !refresh.isPending && (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-cp-divider py-12 text-center">
          <Compass className="h-8 w-8 text-cp-action" />
          <p className="text-sm text-cp-muted">Veja temas recorrentes, mudanças e combinados pendentes das últimas sessões.</p>
        </div>
      )}

      {f && (
        <div className={cn("grid gap-4 md:grid-cols-2", refresh.isPending && "opacity-60")}>
          <Section title="Temas recorrentes" empty={!f.temasRecorrentes.length}>
            {f.temasRecorrentes.map((x, i) => (
              <p key={i} className="text-sm text-cp-ink">
                {x.tema}
                <SessionChips codes={x.sessoes} refs={data.refs} onOpen={onGoToSessions} />
              </p>
            ))}
          </Section>
          <Section title="Mudanças ao longo das sessões" empty={!f.mudancas.length}>
            {f.mudancas.map((x, i) => (
              <div key={i} className="text-sm">
                <p className="font-medium text-cp-ink">
                  {x.aspecto}
                  <SessionChips codes={x.sessoes} refs={data.refs} onOpen={onGoToSessions} />
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-1 text-cp-muted">
                  <span>{x.antes}</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                  <span className="text-cp-ink">{x.agora}</span>
                </p>
              </div>
            ))}
          </Section>
          <Section title="Combinados pendentes" empty={!f.combinadosPendentes.length}>
            {f.combinadosPendentes.map((x, i) => (
              <p key={i} className="text-sm text-cp-ink">
                {x.texto}
                <SessionChips codes={x.sessoes} refs={data.refs} onOpen={onGoToSessions} />
              </p>
            ))}
          </Section>
          <Section title="Pontos para explorar" empty={!f.pontosParaExplorar.length}>
            {f.pontosParaExplorar.map((x, i) => (
              <p key={i} className="text-sm text-cp-ink">
                {x.texto}
                <SessionChips codes={x.sessoes} refs={data.refs} onOpen={onGoToSessions} />
              </p>
            ))}
          </Section>
        </div>
      )}
    </div>
  );
}
