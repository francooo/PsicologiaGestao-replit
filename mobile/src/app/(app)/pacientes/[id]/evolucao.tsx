import { useCallback, useState } from 'react';
import { Pressable, View } from 'react-native';
import { CheckSquare, Lock, Mic, Sparkles, Square } from 'lucide-react-native';
import { format } from 'date-fns';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { DateTimeField } from '@/components/ui/DateTimeField';
import { Screen } from '@/components/ui/Screen';
import { Segmented } from '@/components/ui/Segmented';
import { SelectField } from '@/components/ui/SelectField';
import { TextField } from '@/components/ui/TextField';
import { api } from '@/api/client';
import { patientKeys, usePatient } from '@/api/patients';
import { useMyPsychologist } from '@/hooks/useMyPsychologist';
import { toDateKey } from '@/utils/format';
import { toast } from '@/utils/toast';
import { confirm } from '@/utils/confirm';
import { transcribeAudio } from '@/api/agent';
import { useVoiceRecorder } from '@/components/agent/voice';
import { useAuth } from '@/auth/AuthProvider';
import { colors } from '@/theme/tokens';

type EvolutionDraft = { evolutionNotes: string; clinicalObservations: string; nextSteps: string; missing: string[]; usedPrevious: boolean };

const statusOptions = [
  { label: 'Realizada', value: 'completed' },
  { label: 'Cancelada', value: 'cancelled' },
  { label: 'Falta', value: 'no-show' },
];

/**
 * New clinical session (evolution). The web shows a "Nova Evolução" button with no form;
 * the API (POST /api/patients/:id/sessions) already exists, so the app implements it.
 */
export default function NewEvolutionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const patientId = Number(id);
  const queryClient = useQueryClient();
  const patient = usePatient(patientId);
  const { psychologist: me } = useMyPsychologist();
  const psychologistId = me?.id ?? patient.data?.psychologistId ?? null;

  const [sessionDate, setSessionDate] = useState(toDateKey());
  const [sessionTime, setSessionTime] = useState(format(new Date(), 'HH:mm'));
  const [duration, setDuration] = useState('50');
  const [sessionType, setSessionType] = useState<'in-person' | 'online'>('in-person');
  const [status, setStatus] = useState('completed');
  const [notes, setNotes] = useState('');
  const [observations, setObservations] = useState('');
  const [nextSteps, setNextSteps] = useState('');

  // IA no atendimento: quick notes -> AI draft of the evolution (reviewed before saving)
  const { user } = useAuth();
  const company = user?.activeCompany;
  const aiVisible = company?.aiEnabled !== false;
  const aiInPlan = company?.features?.includes('ai') !== false;
  const [quickNotes, setQuickNotes] = useState('');
  const [usePrevious, setUsePrevious] = useState(true);
  const [draft, setDraft] = useState<EvolutionDraft | null>(null);
  const [transcribing, setTranscribing] = useState(false);

  const onAudio = useCallback(async (uri: string) => {
    setTranscribing(true);
    try {
      const text = await transcribeAudio(uri);
      setQuickNotes((n) => (n.trim() ? `${n.trim()}\n${text}` : text));
    } catch {
      toast.error('Não consegui transcrever', 'Tente de novo ou digite.');
    } finally {
      setTranscribing(false);
    }
  }, []);
  const onVoiceError = useCallback((m: string) => toast.error('Microfone', m), []);
  const voice = useVoiceRecorder(onAudio, onVoiceError);

  const generate = useMutation({
    mutationFn: () =>
      api<EvolutionDraft>(`/api/patients/${patientId}/sessions/ai-draft`, {
        method: 'POST',
        body: { notes: quickNotes, includePrevious: usePrevious },
      }),
    onSuccess: async (d) => {
      const filled = notes.trim() || observations.trim() || nextSteps.trim();
      if (filled && !draft) {
        const ok = await confirm({
          title: 'Substituir o texto?',
          message: 'O rascunho vai trocar o que está em Evolução, Observações e Próximos passos.',
          confirmLabel: 'Substituir',
        });
        if (!ok) return;
      }
      setNotes(d.evolutionNotes);
      setObservations(d.clinicalObservations);
      setNextSteps(d.nextSteps);
      setDraft(d);
    },
    onError: (e: Error) => toast.error('Não foi possível gerar o rascunho', e.message),
  });

  const create = useMutation({
    mutationFn: () =>
      api(`/api/patients/${patientId}/sessions`, {
        method: 'POST',
        body: {
          psychologistId,
          sessionDate,
          sessionTime,
          durationMinutes: Number(duration) || 50,
          sessionType,
          status,
          evolutionNotes: notes.trim(),
          clinicalObservations: observations.trim() || null,
          nextSteps: nextSteps.trim() || null,
          aiDraft: !!draft,
        },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: patientKeys.sessions(patientId) });
      queryClient.invalidateQueries({ queryKey: patientKeys.counts(patientId) });
      toast.success('Evolução registrada');
      router.back();
    },
    onError: (e: Error) => toast.error('Erro ao salvar', e.message),
  });

  return (
    <>
      <Stack.Screen options={{ title: 'Nova evolução' }} />
      <Screen
        footer={
          <Button
            title="Salvar evolução"
            disabled={!notes.trim() || !psychologistId}
            loading={create.isPending}
            onPress={() => create.mutate()}
          />
        }>
        {!psychologistId && !patient.isLoading && (
          <AppText tone="danger">Vincule uma psicóloga ao paciente antes de registrar evoluções.</AppText>
        )}
        <Card style={{ gap: 14 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <DateTimeField label="Data" mode="date" value={sessionDate} onChange={setSessionDate} />
            <DateTimeField label="Horário" mode="time" value={sessionTime} onChange={setSessionTime} />
          </View>
          <TextField label="Duração (min)" keyboardType="number-pad" value={duration} onChangeText={setDuration} />
          <Segmented
            segments={[
              { label: 'Presencial', value: 'in-person' },
              { label: 'Online', value: 'online' },
            ]}
            value={sessionType}
            onChange={setSessionType}
          />
          <SelectField label="Situação" value={status} options={statusOptions} onChange={setStatus} />
        </Card>
        {aiVisible && !aiInPlan && (
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <Lock size={16} color={colors.textMuted} />
            <AppText variant="caption" tone="muted" style={{ flex: 1 }}>
              Rascunho da evolução com IA a partir das suas anotações: disponível no plano Expert.
            </AppText>
          </View>
        )}
        {aiVisible && aiInPlan && (
          <Card style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              <Sparkles size={18} color={colors.primary} />
              <AppText weight="semibold">Anotações rápidas (IA)</AppText>
            </View>
            <AppText variant="caption" tone="muted">
              Escreva ou dite em tópicos. A IA monta o rascunho e você revisa antes de salvar. Nome e CPF do paciente não vão para a IA.
            </AppText>
            <TextField
              multiline
              placeholder="Ex.: ansiedade melhor · conflito com a chefia · manter TCC"
              value={quickNotes}
              onChangeText={setQuickNotes}
            />
            <Pressable
              onPress={() => setUsePrevious((v) => !v)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: usePrevious }}
              style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
              {usePrevious ? <CheckSquare size={20} color={colors.primary} /> : <Square size={20} color={colors.textSubtle} />}
              <AppText>Considerar a última evolução</AppText>
            </Pressable>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button
                title={transcribing ? 'Transcrevendo...' : voice.recording ? `Parar (${voice.elapsed}s)` : 'Ditar'}
                variant="outline"
                size="sm"
                style={{ flex: 1 }}
                loading={transcribing}
                icon={<Mic size={16} color={voice.recording ? colors.danger : colors.ink} />}
                onPress={() => (voice.recording ? voice.stop(true) : voice.start())}
              />
              <Button
                title="Gerar rascunho"
                size="sm"
                style={{ flex: 1 }}
                disabled={quickNotes.trim().length < 10 || voice.recording}
                loading={generate.isPending}
                icon={<Sparkles size={16} color={colors.onPrimary} />}
                onPress={() => generate.mutate()}
              />
            </View>
          </Card>
        )}
        {draft && (
          <View style={{ backgroundColor: colors.primarySoft, borderRadius: 12, padding: 12, gap: 4 }}>
            <AppText weight="semibold">Rascunho gerado por IA: revise antes de salvar</AppText>
            {draft.missing.slice(0, 5).map((m, i) => (
              <AppText key={i} variant="caption">
                • {m}
              </AppText>
            ))}
          </View>
        )}
        <Card style={{ gap: 14 }}>
          <TextField label="Evolução *" multiline placeholder="Registro da sessão..." value={notes} onChangeText={setNotes} />
          <TextField label="Observações clínicas" multiline value={observations} onChangeText={setObservations} />
          <TextField label="Próximos passos" multiline value={nextSteps} onChangeText={setNextSteps} />
        </Card>
      </Screen>
    </>
  );
}
