import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Screen } from '@/components/ui/Screen';
import { SelectField } from '@/components/ui/SelectField';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { TextField } from '@/components/ui/TextField';
import { crmError, crmRefresh, crmSend, useCrmSettings } from '@/api/crm';
import { MODALITY_LABEL, toneOf, type CrmLead, type CrmModality } from '@/utils/crm';
import { colors, radius } from '@/theme/tokens';

export default function NewLeadScreen() {
  const params = useLocalSearchParams<{ pipelineId?: string; stageId?: string }>();
  const qc = useQueryClient();
  const settings = useCrmSettings();
  const s = settings.data;

  const pipelines = useMemo(() => (s?.pipelines ?? []).filter((p) => !p.archivedAt), [s]);
  const [pipelineId, setPipelineId] = useState<number | null>(Number(params.pipelineId) || null);
  const pid = pipelineId ?? pipelines.find((p) => p.isDefault)?.id ?? pipelines[0]?.id ?? null;
  const stages = useMemo(
    () => (s?.stages ?? []).filter((x) => x.pipelineId === pid && !x.archivedAt && x.kind !== 'lost').sort((a, b) => a.position - b.position),
    [s, pid],
  );
  const [stageId, setStageId] = useState<number | null>(Number(params.stageId) || null);
  const sid = stages.some((x) => x.id === stageId) ? stageId : stages[0]?.id ?? null;

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [sourceId, setSourceId] = useState<number | null>(null);
  const [interest, setInterest] = useState('');
  const [modality, setModality] = useState<CrmModality | null>(null);
  const [tagIds, setTagIds] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const save = useMutation({
    mutationFn: () =>
      crmSend<CrmLead>('POST', '/leads', {
        name,
        phone: phone || null,
        email: email || null,
        sourceId,
        interest: interest || null,
        modality,
        tagIds,
        pipelineId: pid ?? undefined,
        stageId: sid ?? undefined,
        note: note || null,
      }),
    onSuccess: (lead) => {
      crmRefresh(qc);
      router.replace(`/crm/${lead.id}`);
    },
    onError: (e) => setErrors(crmError(e)),
  });

  if (settings.isLoading) return <LoadingState />;
  if (settings.isError || !s) return <ErrorState message={(settings.error as Error)?.message} onRetry={settings.refetch} />;
  if (s.readOnly) return <ErrorState message="Você está vendo o CRM de outra pessoa." />;

  const sources = s.options.filter((o) => o.type === 'source' && !o.archivedAt).sort((a, b) => a.position - b.position);
  const tags = s.tags.filter((t) => !t.archivedAt);

  return (
    <>
      <Stack.Screen options={{ title: 'Novo lead' }} />
      <Screen
        footer={
          <Button
            title="Salvar lead"
            loading={save.isPending}
            onPress={() => {
              if (!name.trim()) return setErrors({ name: 'Informe o nome.' });
              setErrors({});
              save.mutate();
            }}
          />
        }>
        <TextField label="Nome *" value={name} onChangeText={setName} error={errors.name} autoCapitalize="words" />
        <TextField label="Telefone / WhatsApp" value={phone} onChangeText={setPhone} error={errors.phone} keyboardType="phone-pad" />
        <TextField label="E-mail" value={email} onChangeText={setEmail} error={errors.email} keyboardType="email-address" autoCapitalize="none" />
        <SelectField label="Origem" placeholder="Como chegou até você" value={sourceId} options={sources.map((o) => ({ label: o.label, value: o.id }))} onChange={setSourceId} />
        <TextField label="O que procura" value={interest} onChangeText={setInterest} error={errors.interest} placeholder="Ex.: terapia para ansiedade" />
        <SelectField
          label="Modalidade"
          value={modality}
          options={(Object.keys(MODALITY_LABEL) as CrmModality[]).map((m) => ({ label: MODALITY_LABEL[m], value: m }))}
          onChange={setModality}
        />
        {pipelines.length > 1 && (
          <SelectField label="Funil" value={pid} options={pipelines.map((p) => ({ label: p.name, value: p.id }))} onChange={(v) => { setPipelineId(v); setStageId(null); }} />
        )}
        <SelectField label="Raia" value={sid} options={stages.map((x) => ({ label: x.name, value: x.id }))} onChange={setStageId} error={errors.stageId} />

        {tags.length > 0 && (
          <View style={{ gap: 6 }}>
            <AppText variant="label">Tags</AppText>
            <View style={styles.tags}>
              {tags.map((t) => {
                const on = tagIds.includes(t.id);
                const c = toneOf(t.tone);
                return (
                  <Pressable
                    key={t.id}
                    onPress={() => setTagIds(on ? tagIds.filter((x) => x !== t.id) : [...tagIds, t.id])}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    style={[styles.tag, { backgroundColor: on ? c.bg : colors.surface, borderColor: on ? c.dot : colors.border }]}>
                    <AppText variant="caption" weight={on ? 'semibold' : 'regular'} style={{ color: on ? c.fg : colors.text }}>
                      {t.name}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}

        <TextField label="Primeira anotação" value={note} onChangeText={setNote} multiline placeholder="Ex.: chamou pelo Instagram, quer horário à noite" />

        <View style={styles.privacy}>
          <ShieldAlert size={16} color={colors.warning} />
          <AppText variant="caption" style={{ flex: 1 }}>
            Não registre informações clínicas no CRM. Elas pertencem ao prontuário, depois que a pessoa vira paciente.
          </AppText>
        </View>
      </Screen>
    </>
  );
}

const styles = StyleSheet.create({
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tag: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 6 },
  privacy: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: colors.warningSoft, borderRadius: radius.md, padding: 12 },
});
