import { StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Compass, RefreshCw } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/States';
import { api, ApiError } from '@/api/client';
import { formatDate } from '@/utils/format';
import { toast } from '@/utils/toast';
import { colors, radius } from '@/theme/tokens';

type Refs = Record<string, { sessionId: number | null; transcriptId: number | null; date: string }>;
type Followup = {
  temasRecorrentes: { tema: string; sessoes: string[] }[];
  mudancas: { aspecto: string; antes: string; agora: string; sessoes: string[] }[];
  combinadosPendentes: { texto: string; sessoes: string[] }[];
  pontosParaExplorar: { texto: string; sessoes: string[] }[];
};
type FollowupState = { followup: Followup | null; refs: Refs; generatedAt: string | null; stale: boolean; recordCount: number };

const key = (id: number) => ['/api/patients', id, 'followup'] as const;

function Dates({ codes, refs }: { codes: string[]; refs: Refs }) {
  if (!codes.length) return null;
  return (
    <AppText variant="caption" tone="muted">
      {codes.map((c) => (refs[c] ? formatDate(refs[c].date, 'dd/MM/yy') : c)).join(' · ')}
    </AppText>
  );
}

function Section({ title, empty, children }: { title: string; empty: boolean; children: React.ReactNode }) {
  return (
    <Card style={{ gap: 10 }}>
      <AppText variant="subtitle">{title}</AppText>
      {empty ? (
        <AppText variant="caption" tone="muted">
          Nada identificado nos registros.
        </AppText>
      ) : (
        children
      )}
    </Card>
  );
}

/** Acompanhamento entre sessões (IA no atendimento, fase 5) — same data as the web tab. */
export function FollowupTab({ patientId }: { patientId: number }) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: key(patientId),
    queryFn: () => api<FollowupState>(`/api/patients/${patientId}/followup`),
    retry: false,
    staleTime: 0,
  });
  const refresh = useMutation({
    mutationFn: () => api<FollowupState>(`/api/patients/${patientId}/followup/refresh`, { method: 'POST' }),
    onSuccess: (d) => queryClient.setQueryData(key(patientId), d),
    onError: (e: Error) => toast.error(e.message),
  });

  if (query.isLoading) return <LoadingState />;
  if (query.error) {
    const forbidden = query.error instanceof ApiError && query.error.status === 403;
    return forbidden ? (
      <EmptyState title="Acompanhamento restrito" description="Visto só pela psicóloga responsável pelo paciente, no plano com IA." icon={Compass} />
    ) : (
      <ErrorState message={query.error.message} onRetry={() => query.refetch()} />
    );
  }
  const data = query.data;
  if (!data) return null;
  const f = data.followup;

  return (
    <View style={{ gap: 12 }}>
      <View style={styles.notice}>
        <AppText variant="label">Apoio à reflexão clínica, não é diagnóstico</AppText>
        <AppText variant="caption" tone="muted">
          Leitura feita por IA a partir das últimas evoluções e dos resumos das sessões transcritas. Confira nos registros de origem.
        </AppText>
      </View>

      <AppText variant="caption" tone="muted">
        {data.generatedAt ? `Gerado em ${formatDate(data.generatedAt, "dd/MM/yyyy 'às' HH:mm")}.` : 'Ainda não gerado para este paciente.'}
        {data.stale ? ' Há registros novos desde então.' : ''}
      </AppText>
      <Button
        title={f ? 'Atualizar' : 'Gerar acompanhamento'}
        variant={f ? 'outline' : 'primary'}
        icon={<RefreshCw size={18} color={f ? colors.primary : colors.surface} />}
        loading={refresh.isPending}
        disabled={data.recordCount < 2}
        onPress={() => refresh.mutate()}
      />
      {data.recordCount < 2 && (
        <AppText variant="caption" tone="muted">
          O acompanhamento precisa de pelo menos 2 sessões com evolução registrada.
        </AppText>
      )}

      {f && (
        <>
          <Section title="Temas recorrentes" empty={!f.temasRecorrentes.length}>
            {f.temasRecorrentes.map((x, i) => (
              <View key={i} style={styles.item}>
                <AppText>{x.tema}</AppText>
                <Dates codes={x.sessoes} refs={data.refs} />
              </View>
            ))}
          </Section>
          <Section title="Mudanças ao longo das sessões" empty={!f.mudancas.length}>
            {f.mudancas.map((x, i) => (
              <View key={i} style={styles.item}>
                <AppText weight="semibold">{x.aspecto}</AppText>
                <View style={styles.change}>
                  <AppText tone="muted" style={{ flexShrink: 1 }}>
                    {x.antes}
                  </AppText>
                  <ArrowRight size={14} color={colors.textMuted} />
                  <AppText style={{ flexShrink: 1 }}>{x.agora}</AppText>
                </View>
                <Dates codes={x.sessoes} refs={data.refs} />
              </View>
            ))}
          </Section>
          <Section title="Combinados pendentes" empty={!f.combinadosPendentes.length}>
            {f.combinadosPendentes.map((x, i) => (
              <View key={i} style={styles.item}>
                <AppText>{x.texto}</AppText>
                <Dates codes={x.sessoes} refs={data.refs} />
              </View>
            ))}
          </Section>
          <Section title="Pontos para explorar" empty={!f.pontosParaExplorar.length}>
            {f.pontosParaExplorar.map((x, i) => (
              <View key={i} style={styles.item}>
                <AppText>{x.texto}</AppText>
                <Dates codes={x.sessoes} refs={data.refs} />
              </View>
            ))}
          </Section>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { gap: 4, padding: 12, borderRadius: radius.md, backgroundColor: colors.primarySoft },
  item: { gap: 2 },
  change: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
});
