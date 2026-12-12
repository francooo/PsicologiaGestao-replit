import { useEffect, useMemo, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { AlarmClock, Monitor, Phone, Plus, Search } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { SelectField } from '@/components/ui/SelectField';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/States';
import { TextField } from '@/components/ui/TextField';
import { useCrmLeads, useCrmSettings, useCrmSummary } from '@/api/crm';
import { formatDateTime, since, toneOf, whatsappLink, type CrmLead, type CrmTag } from '@/utils/crm';
import { colors, radius } from '@/theme/tokens';

export default function CrmScreen() {
  const settings = useCrmSettings();
  const pipelines = useMemo(() => (settings.data?.pipelines ?? []).filter((p) => !p.archivedAt), [settings.data]);
  const [picked, setPicked] = useState<number | null>(null);
  const pipelineId = picked ?? pipelines.find((p) => p.isDefault)?.id ?? pipelines[0]?.id ?? null;

  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  const leads = useCrmLeads(pipelineId, q);
  const summary = useCrmSummary(pipelineId);

  const stages = useMemo(
    () => (settings.data?.stages ?? []).filter((s) => s.pipelineId === pipelineId && !s.archivedAt).sort((a, b) => a.position - b.position),
    [settings.data, pipelineId],
  );
  const [stagePick, setStagePick] = useState<number | null>(null);
  const stageId = stages.some((s) => s.id === stagePick) ? stagePick : stages[0]?.id ?? null;

  const byStage = useMemo(() => {
    const m = new Map<number, CrmLead[]>();
    for (const l of leads.data ?? []) {
      if (l.archivedAt) continue;
      m.set(l.stageId, [...(m.get(l.stageId) ?? []), l]);
    }
    for (const list of Array.from(m.values())) list.sort((a, b) => a.position - b.position);
    return m;
  }, [leads.data]);
  const tagsById = useMemo(() => new Map((settings.data?.tags ?? []).map((t) => [t.id, t])), [settings.data]);
  const stage = stages.find((s) => s.id === stageId);
  const list = stageId ? byStage.get(stageId) ?? [] : [];

  const refresh = () => {
    settings.refetch();
    leads.refetch();
    summary.refetch();
  };

  if (settings.isLoading) return <LoadingState />;
  if (settings.isError) return <ErrorState message={(settings.error as Error).message} onRetry={settings.refetch} />;

  const due = summary.data?.dueTasks ?? [];
  // Reference time = when the list was fetched (no impure Date.now() during render)
  const now = leads.dataUpdatedAt || summary.dataUpdatedAt;

  return (
    <>
      <Stack.Screen options={{ title: 'CRM de leads' }} />
      <Screen refreshing={leads.isRefetching} onRefresh={refresh}>
        <AppText tone="muted">Acompanhe quem entrou em contato até virar paciente.</AppText>

        {pipelines.length > 1 && (
          <SelectField
            label="Funil"
            value={pipelineId}
            options={pipelines.map((p) => ({ label: p.name, value: p.id }))}
            onChange={(v) => {
              setPicked(v);
              setStagePick(null);
            }}
          />
        )}

        <Button
          title="Novo lead"
          icon={<Plus size={18} color={colors.onPrimary} />}
          onPress={() => router.push({ pathname: '/crm/novo', params: { pipelineId: String(pipelineId ?? ''), stageId: String(stageId ?? '') } })}
        />

        {summary.data && (
          <View style={styles.stats}>
            {[
              ['Em aberto', String(summary.data.open)],
              ['Novos no mês', String(summary.data.newThisMonth)],
              ['Conversão', summary.data.conversionRate === null ? '—' : `${Math.round(summary.data.conversionRate * 100)}%`],
            ].map(([label, value]) => (
              <Card key={label} style={styles.stat}>
                <AppText variant="overline" tone="subtle">
                  {label}
                </AppText>
                <AppText variant="heading">{value}</AppText>
              </Card>
            ))}
          </View>
        )}

        {due.length > 0 && (
          <Card style={{ gap: 8 }}>
            <View style={styles.row}>
              <AlarmClock size={18} color={summary.data?.overdueTasks ? colors.danger : colors.warning} />
              <AppText weight="semibold" style={{ flex: 1 }}>
                Follow-ups: {summary.data?.overdueTasks ?? 0} atrasado(s), {summary.data?.todayTasks ?? 0} hoje
              </AppText>
            </View>
            {due.slice(0, 5).map((t) => (
              <Pressable key={t.id} onPress={() => router.push(`/crm/${t.leadId}`)} style={styles.dueRow}>
                <AppText numberOfLines={1} style={{ flex: 1 }}>
                  {t.leadName} · {t.title}
                </AppText>
                <AppText variant="caption" style={{ color: new Date(t.dueAt).getTime() < now ? colors.danger : colors.textMuted }}>
                  {formatDateTime(t.dueAt)}
                </AppText>
              </Pressable>
            ))}
          </Card>
        )}

        <TextField icon={Search} placeholder="Buscar por nome, telefone ou e-mail" value={search} onChangeText={setSearch} autoCorrect={false} />

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {stages.map((s) => {
            const active = s.id === stageId;
            const t = toneOf(s.tone);
            return (
              <Pressable
                key={s.id}
                onPress={() => setStagePick(s.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[styles.chip, { backgroundColor: active ? t.bg : colors.surface, borderColor: active ? t.dot : colors.border }]}>
                <View style={[styles.dot, { backgroundColor: t.dot }]} />
                <AppText weight={active ? 'semibold' : 'medium'} style={{ color: active ? t.fg : colors.text }}>
                  {s.name} · {byStage.get(s.id)?.length ?? 0}
                </AppText>
              </Pressable>
            );
          })}
        </ScrollView>

        {leads.isLoading ? (
          <LoadingState />
        ) : leads.isError ? (
          <ErrorState message={(leads.error as Error).message} onRetry={leads.refetch} />
        ) : list.length === 0 ? (
          <EmptyState title={q ? 'Nenhum lead encontrado' : 'Nenhum lead nesta raia'} description={q ? 'Tente outra busca.' : undefined} />
        ) : (
          list.map((l) => <LeadRow key={l.id} lead={l} now={now} staleDays={stage?.staleDays ?? null} tagsById={tagsById} />)
        )}

        <View style={styles.hint}>
          <Monitor size={16} color={colors.textMuted} />
          <AppText variant="caption" tone="muted" style={{ flex: 1 }}>
            Para criar funis, raias, tags e campos, e para arrastar os cartões, use o CRM no computador.
          </AppText>
        </View>
      </Screen>
    </>
  );
}

function LeadRow({ lead, now, staleDays, tagsById }: { lead: CrmLead; now: number; staleDays: number | null; tagsById: Map<number, CrmTag> }) {
  const overdue = !!lead.nextActionAt && new Date(lead.nextActionAt).getTime() < now;
  const stale = staleDays !== null && now - new Date(lead.stageEnteredAt).getTime() > staleDays * 86400000;
  const wa = whatsappLink(lead.phone);
  return (
    <Card onPress={() => router.push(`/crm/${lead.id}`)} style={{ gap: 6 }} accessibilityLabel={`Abrir ${lead.name}`}>
      <View style={styles.row}>
        <AppText weight="semibold" numberOfLines={1} style={{ flex: 1 }}>
          {lead.name}
        </AppText>
        {wa && (
          <Pressable onPress={() => Linking.openURL(wa)} hitSlop={8} accessibilityLabel="Abrir WhatsApp" style={styles.iconBtn}>
            <AppText weight="bold" style={{ color: colors.success, fontSize: 12 }}>
              WA
            </AppText>
          </Pressable>
        )}
        {lead.phone && (
          <Pressable onPress={() => Linking.openURL(`tel:${lead.phone}`)} hitSlop={8} accessibilityLabel="Ligar" style={styles.iconBtn}>
            <Phone size={16} color={colors.primary} />
          </Pressable>
        )}
      </View>
      {lead.tagIds.length > 0 && (
        <View style={styles.tags}>
          {lead.tagIds.map((id) => {
            const tag = tagsById.get(id);
            if (!tag) return null;
            const t = toneOf(tag.tone);
            return (
              <View key={id} style={[styles.tag, { backgroundColor: t.bg }]}>
                <AppText variant="caption" style={{ color: t.fg }}>
                  {tag.name}
                </AppText>
              </View>
            );
          })}
        </View>
      )}
      <View style={styles.row}>
        <AppText variant="caption" style={{ flex: 1, color: stale ? colors.warning : colors.textMuted }}>
          Na raia há {since(lead.stageEnteredAt)}
          {stale ? ' · parado' : ''}
        </AppText>
        {lead.nextActionAt && (
          <AppText variant="caption" style={{ color: overdue ? colors.danger : colors.textMuted }}>
            Follow-up {formatDateTime(lead.nextActionAt)}
          </AppText>
        )}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  stats: { flexDirection: 'row', gap: 8 },
  stat: { flex: 1, gap: 2, padding: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dueRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  chips: { gap: 8, paddingVertical: 2 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 7 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tag: { borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  iconBtn: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceMuted },
  hint: { flexDirection: 'row', gap: 8, alignItems: 'center', paddingTop: 8 },
});
