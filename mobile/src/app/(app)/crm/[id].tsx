import { useMemo, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, CheckCircle2, Circle, MessageCircle, Phone, ShieldAlert } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { DateTimeField } from '@/components/ui/DateTimeField';
import { InfoRow } from '@/components/ui/InfoRow';
import { Screen } from '@/components/ui/Screen';
import { SelectField } from '@/components/ui/SelectField';
import { Sheet } from '@/components/ui/Sheet';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { TextField } from '@/components/ui/TextField';
import { crmError, crmRefresh, crmSend, useCrmLead, useCrmSettings } from '@/api/crm';
import { toDateKey } from '@/utils/format';
import {
  brl,
  EVENT_LABEL,
  formatDateTime,
  MODALITY_LABEL,
  since,
  toneOf,
  whatsappLink,
  type CrmEvent,
  type CrmLeadDetail,
  type CrmStage,
} from '@/utils/crm';
import { colors, radius } from '@/theme/tokens';

function eventDetail(e: CrmEvent): string | null {
  const d = e.details ?? {};
  if (e.type === 'stage_changed') return `${d.from ?? '—'} → ${d.to ?? '—'}`;
  if (e.type === 'lost') return [d.reason, d.note].filter(Boolean).join(' — ') || null;
  if (e.type === 'edited') return Array.isArray(d.fields) ? d.fields.join(', ') : null;
  if (e.type === 'converted') return `${d.linked ? 'Vinculado a' : 'Cadastrado como'} ${d.patientName ?? 'paciente'}`;
  if (e.type === 'task_done') return d.title ?? null;
  if (e.type === 'created' && d.stage) return `Em ${d.stage}`;
  return d.text ?? null;
}

function tomorrowAt10() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return { date: toDateKey(d), time: '10:00' };
}

export default function LeadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const leadId = Number(id);
  const qc = useQueryClient();
  const lead = useCrmLead(leadId);
  const settings = useCrmSettings();

  if (lead.isLoading || settings.isLoading) return <LoadingState />;
  if (lead.isError || !lead.data) return <ErrorState message={(lead.error as Error)?.message ?? 'Lead não encontrado.'} onRetry={lead.refetch} />;
  if (settings.isError || !settings.data) return <ErrorState message={(settings.error as Error)?.message} onRetry={settings.refetch} />;

  return <LeadView lead={lead.data} settings={settings.data} refresh={() => crmRefresh(qc)} refreshing={lead.isRefetching} now={lead.dataUpdatedAt} />;
}

function LeadView({
  lead,
  settings,
  refresh,
  refreshing,
  now,
}: {
  now: number;
  lead: CrmLeadDetail;
  settings: NonNullable<ReturnType<typeof useCrmSettings>['data']>;
  refresh: () => void;
  refreshing: boolean;
}) {
  const locked = settings.readOnly || !!lead.archivedAt || !!lead.anonymizedAt;
  const stages = useMemo(
    () => settings.stages.filter((s) => s.pipelineId === lead.pipelineId && !s.archivedAt).sort((a, b) => a.position - b.position),
    [settings.stages, lead.pipelineId],
  );
  const stage = settings.stages.find((s) => s.id === lead.stageId);
  const source = settings.options.find((o) => o.id === lead.sourceId);
  const lostReason = settings.options.find((o) => o.id === lead.lostReasonId);
  const tags = lead.tagIds.map((tid) => settings.tags.find((t) => t.id === tid)).filter((t): t is NonNullable<typeof t> => !!t);
  const lostReasons = settings.options.filter((o) => o.type === 'lost_reason' && !o.archivedAt).sort((a, b) => a.position - b.position);
  const fields = settings.fields.filter((f) => !f.archivedAt && (f.pipelineId === null || f.pipelineId === lead.pipelineId));

  const [moveOpen, setMoveOpen] = useState(false);
  const [lostStage, setLostStage] = useState<CrmStage | null>(null);
  const [lostReasonId, setLostReasonId] = useState<number | null>(null);
  const [lostNote, setLostNote] = useState('');
  const [note, setNote] = useState('');
  const [taskOpen, setTaskOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDue, setTaskDue] = useState(tomorrowAt10);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const move = useMutation({
    mutationFn: (body: { stageId: number; lostReasonId?: number; lostNote?: string | null }) => crmSend('POST', `/leads/${lead.id}/move`, body),
    onSuccess: () => {
      setMoveOpen(false);
      setLostStage(null);
      setLostReasonId(null);
      setLostNote('');
      refresh();
    },
    onError: (e) => setErrors(crmError(e, 'Não foi possível mover')),
  });

  const addEvent = useMutation({
    mutationFn: (body: { type: string; text?: string }) => crmSend('POST', `/leads/${lead.id}/events`, body),
    onSuccess: (_d, v) => {
      if (v.type === 'note') setNote('');
      refresh();
    },
    onError: (e) => setErrors(crmError(e)),
  });

  const addTask = useMutation({
    mutationFn: () => {
      const [y, m, d] = taskDue.date.split('-').map(Number);
      const [hh, mm] = taskDue.time.split(':').map(Number);
      return crmSend('POST', `/leads/${lead.id}/tasks`, { title: taskTitle, dueAt: new Date(y, m - 1, d, hh, mm).toISOString() });
    },
    onSuccess: () => {
      setTaskOpen(false);
      setTaskTitle('');
      setTaskDue(tomorrowAt10());
      refresh();
    },
    onError: (e) => setErrors(crmError(e)),
  });

  const toggleTask = useMutation({
    mutationFn: (t: { id: number; done: boolean }) => crmSend('PATCH', `/tasks/${t.id}`, { done: t.done }),
    onSuccess: refresh,
    onError: (e) => crmError(e, 'Não foi possível atualizar'),
  });

  const pickStage = (s: CrmStage) => {
    if (s.id === lead.stageId) return setMoveOpen(false);
    if (s.kind === 'lost') {
      setMoveOpen(false);
      setErrors({});
      setLostStage(s);
      return;
    }
    move.mutate({ stageId: s.id });
  };

  const openWhatsapp = () => {
    const link = whatsappLink(lead.phone);
    if (!link) return;
    Linking.openURL(link);
    if (!locked) addEvent.mutate({ type: 'whatsapp' });
  };
  const call = () => {
    Linking.openURL(`tel:${lead.phone}`);
    if (!locked) addEvent.mutate({ type: 'call' });
  };

  const tone = toneOf(stage?.tone ?? 'neutral');
  const openTasks = lead.tasks.filter((t) => !t.doneAt).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const doneTasks = lead.tasks.filter((t) => t.doneAt);

  return (
    <>
      <Stack.Screen options={{ title: lead.anonymizedAt ? 'Lead anonimizado' : lead.name }} />
      <Screen refreshing={refreshing} onRefresh={refresh}>
        {settings.readOnly && <Banner text="Você está vendo o CRM de outra pessoa (somente leitura)." />}
        {lead.anonymizedAt && <Banner text="Os dados pessoais deste lead foram excluídos." />}
        {lead.archivedAt && !lead.anonymizedAt && <Banner text="Lead arquivado. Restaure pelo computador para editar." />}
        {lead.patientId && <Banner tone="success" text={`Já é paciente${lead.patientName ? `: ${lead.patientName}` : ''}.`} />}

        <Card style={{ gap: 10 }}>
          <Pressable
            disabled={locked}
            onPress={() => setMoveOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="Mover para outra raia"
            style={[styles.stagePill, { backgroundColor: tone.bg }]}>
            <View style={[styles.dot, { backgroundColor: tone.dot }]} />
            <AppText weight="semibold" style={{ color: tone.fg }}>
              {stage?.name ?? 'Raia'}
            </AppText>
            {!locked && <ArrowRightLeft size={14} color={tone.fg} />}
          </Pressable>
          <AppText variant="caption" tone="muted">
            Na raia há {since(lead.stageEnteredAt)} · criado em {formatDateTime(lead.createdAt)}
          </AppText>
          {lead.status === 'lost' && lostReason && (
            <AppText variant="caption" style={{ color: colors.danger }}>
              Perdido: {lostReason.label}
              {lead.lostNote ? ` — ${lead.lostNote}` : ''}
            </AppText>
          )}
          {tags.length > 0 && (
            <View style={styles.tags}>
              {tags.map((t) => {
                const c = toneOf(t.tone);
                return (
                  <View key={t.id} style={[styles.tag, { backgroundColor: c.bg }]}>
                    <AppText variant="caption" style={{ color: c.fg }}>
                      {t.name}
                    </AppText>
                  </View>
                );
              })}
            </View>
          )}
          {lead.phone && !lead.anonymizedAt && (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button title="WhatsApp" variant="secondary" size="sm" style={{ flex: 1 }} icon={<MessageCircle size={16} color={colors.primary} />} onPress={openWhatsapp} />
              <Button title="Ligar" variant="outline" size="sm" style={{ flex: 1 }} icon={<Phone size={16} color={colors.ink} />} onPress={call} />
            </View>
          )}
        </Card>

        <Card padded={false} style={{ paddingHorizontal: 16 }}>
          <InfoRow label="Telefone" value={lead.phone} />
          <InfoRow label="E-mail" value={lead.email} />
          <InfoRow label="Origem" value={source?.label} />
          <InfoRow label="O que procura" value={lead.interest} />
          <InfoRow label="Modalidade" value={lead.modality ? MODALITY_LABEL[lead.modality] : null} />
          <InfoRow label="Valor estimado" value={brl(lead.estimatedValue) || null} last={fields.length === 0} />
          {fields.map((f, i) => (
            <InfoRow key={f.id} label={f.label} value={customText(lead.customValues[String(f.id)], f.type)} last={i === fields.length - 1} />
          ))}
        </Card>

        <AppText variant="subtitle">Follow-ups</AppText>
        {openTasks.length === 0 && doneTasks.length === 0 && (
          <AppText tone="muted" variant="caption">
            Nenhum follow-up.
          </AppText>
        )}
        {[...openTasks, ...doneTasks.slice(0, 5)].map((t) => {
          const overdue = !t.doneAt && new Date(t.dueAt).getTime() < now;
          return (
            <Pressable
              key={t.id}
              disabled={locked || toggleTask.isPending}
              onPress={() => toggleTask.mutate({ id: t.id, done: !t.doneAt })}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: !!t.doneAt }}
              style={styles.task}>
              {t.doneAt ? <CheckCircle2 size={20} color={colors.success} /> : <Circle size={20} color={overdue ? colors.danger : colors.textSubtle} />}
              <View style={{ flex: 1 }}>
                <AppText style={t.doneAt ? styles.done : undefined}>{t.title}</AppText>
                <AppText variant="caption" style={{ color: overdue ? colors.danger : colors.textMuted }}>
                  {formatDateTime(t.dueAt)}
                  {overdue ? ' · atrasado' : ''}
                </AppText>
              </View>
            </Pressable>
          );
        })}
        {!locked && <Button title="Novo follow-up" variant="outline" size="sm" onPress={() => { setErrors({}); setTaskOpen(true); }} />}

        <AppText variant="subtitle">Atividades</AppText>
        {!locked && (
          <View style={{ gap: 8 }}>
            <TextField placeholder="Escreva uma anotação…" value={note} onChangeText={setNote} multiline error={errors.text} />
            <Button title="Adicionar anotação" size="sm" disabled={!note.trim()} loading={addEvent.isPending} onPress={() => addEvent.mutate({ type: 'note', text: note })} />
          </View>
        )}
        <View style={{ gap: 12 }}>
          {lead.events.map((e) => {
            const detail = eventDetail(e);
            return (
              <View key={e.id} style={styles.event}>
                <AppText weight="semibold">{EVENT_LABEL[e.type] ?? e.type}</AppText>
                {detail && <AppText tone="muted">{detail}</AppText>}
                <AppText variant="caption" tone="subtle">
                  {formatDateTime(e.createdAt)}
                  {e.userName ? ` · ${e.userName}` : ''}
                </AppText>
              </View>
            );
          })}
        </View>
      </Screen>

      <Sheet visible={moveOpen} onClose={() => setMoveOpen(false)} title="Mover para…">
        {stages.map((s) => {
          const c = toneOf(s.tone);
          const current = s.id === lead.stageId;
          return (
            <Pressable key={s.id} disabled={move.isPending} onPress={() => pickStage(s)} style={[styles.stageRow, current && { backgroundColor: c.bg }]} accessibilityRole="button">
              <View style={[styles.dot, { backgroundColor: c.dot }]} />
              <AppText weight={current ? 'semibold' : 'regular'} style={{ flex: 1 }}>
                {s.name}
              </AppText>
              {s.kind !== 'open' && (
                <AppText variant="caption" tone="muted">
                  {s.kind === 'won' ? 'ganho' : 'perda'}
                </AppText>
              )}
            </Pressable>
          );
        })}
        <AppText variant="caption" tone="muted">
          Para converter em paciente, use o CRM no computador.
        </AppText>
      </Sheet>

      <Sheet
        visible={!!lostStage}
        onClose={() => setLostStage(null)}
        title="Por que não seguiu?"
        footer={
          <Button
            title="Marcar como perdido"
            variant="danger"
            loading={move.isPending}
            onPress={() => {
              if (!lostReasonId) return setErrors({ lostReasonId: 'Escolha o motivo.' });
              move.mutate({ stageId: lostStage!.id, lostReasonId, lostNote: lostNote || null });
            }}
          />
        }>
        <SelectField label="Motivo *" value={lostReasonId} options={lostReasons.map((o) => ({ label: o.label, value: o.id }))} onChange={setLostReasonId} error={errors.lostReasonId} />
        <TextField label="Observação" value={lostNote} onChangeText={setLostNote} multiline />
      </Sheet>

      <Sheet
        visible={taskOpen}
        onClose={() => setTaskOpen(false)}
        title="Novo follow-up"
        footer={<Button title="Criar follow-up" loading={addTask.isPending} disabled={!taskTitle.trim()} onPress={() => addTask.mutate()} />}>
        <TextField label="O que fazer" value={taskTitle} onChangeText={setTaskTitle} placeholder="Ex.: retornar sobre horário" error={errors.title} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <DateTimeField label="Dia" mode="date" value={taskDue.date} onChange={(date) => setTaskDue((v) => ({ ...v, date }))} error={errors.dueAt} />
          </View>
          <View style={{ flex: 1 }}>
            <DateTimeField label="Hora" mode="time" value={taskDue.time} onChange={(time) => setTaskDue((v) => ({ ...v, time }))} />
          </View>
        </View>
      </Sheet>
    </>
  );
}

function customText(v: unknown, type: string): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (Array.isArray(v)) return v.join(', ') || null;
  if (type === 'boolean') return v ? 'Sim' : 'Não';
  if (type === 'money') return brl(v as number);
  if (type === 'date' && typeof v === 'string') {
    const [y, m, d] = v.split('-');
    return d ? `${d}/${m}/${y}` : v;
  }
  return String(v);
}

function Banner({ text, tone = 'warning' }: { text: string; tone?: 'warning' | 'success' }) {
  const bg = tone === 'success' ? colors.successSoft : colors.warningSoft;
  const fg = tone === 'success' ? colors.success : colors.warning;
  return (
    <View style={[styles.banner, { backgroundColor: bg }]}>
      <ShieldAlert size={16} color={fg} />
      <AppText variant="caption" style={{ flex: 1 }}>
        {text}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  stagePill: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  task: { flexDirection: 'row', gap: 10, alignItems: 'center', paddingVertical: 6 },
  done: { textDecorationLine: 'line-through', color: colors.textMuted },
  event: { borderLeftWidth: 2, borderLeftColor: colors.divider, paddingLeft: 12, gap: 2 },
  stageRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 12, borderRadius: radius.md },
  banner: { flexDirection: 'row', gap: 8, alignItems: 'center', borderRadius: radius.md, padding: 12 },
});
