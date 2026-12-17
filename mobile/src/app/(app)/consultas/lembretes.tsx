import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { addDays } from 'date-fns';
import { AlertTriangle, BellRing, Check, CheckCheck, CheckCircle2, ChevronLeft, ChevronRight, MessageCircle, PhoneOff } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/States';
import { autoSent, autoStatusLine, reminderState, useReminders, type ReminderItem, type ReminderStateKey } from '@/api/whatsapp';
import { useAuth } from '@/auth/AuthProvider';
import { formatDate, fromDateKey, toDateKey } from '@/utils/format';
import { colors } from '@/theme/tokens';

// WhatsApp-like ticks: blue double tick = read
const BADGE: Record<Exclude<ReminderStateKey, 'none'>, { color: string; bg: string; Icon: typeof Check }> = {
  read: { color: colors.info, bg: colors.infoSoft, Icon: CheckCheck },
  delivered: { color: colors.success, bg: colors.successSoft, Icon: CheckCheck },
  sent: { color: colors.success, bg: colors.successSoft, Icon: Check },
  manual: { color: colors.success, bg: colors.successSoft, Icon: CheckCircle2 },
  failed: { color: colors.warning, bg: colors.warningSoft, Icon: AlertTriangle },
};

const shift = (date: string, days: number) => toDateKey(addDays(fromDateKey(date), days));

/** Lembretes de amanhã: the day's appointments, each opening its WhatsApp reminder. */
export default function RemindersScreen() {
  const { user } = useAuth();
  const showPsychologist = user?.role === 'admin' || user?.role === 'receptionist';
  const [date, setDate] = useState<string | null>(null);
  const { data, isLoading, error, refetch, isRefetching } = useReminders(date);

  const items = data?.items ?? [];
  const sentCount = items.filter((i) => i.reminderSentAt || autoSent(i)).length;
  const readCount = items.filter((i) => i.autoStatus === 'read').length;
  const title = !data || data.date === data.tomorrow ? 'Lembretes de amanhã' : `Lembretes de ${formatDate(data.date, 'dd/MM')}`;

  return (
    <>
      <Stack.Screen options={{ title: 'Lembretes' }} />
      <Screen refreshing={isRefetching} onRefresh={refetch}>
        <View style={styles.header}>
          <IconButton icon={ChevronLeft} label="Dia anterior" onPress={() => data && setDate(shift(data.date, -1))} />
          <View style={{ flex: 1, alignItems: 'center' }}>
            <AppText variant="subtitle">{title}</AppText>
            {data && (
              <AppText variant="caption" tone="muted" style={{ textTransform: 'capitalize' }}>
                {formatDate(data.date, 'EEEE, dd/MM')}
              </AppText>
            )}
          </View>
          <IconButton icon={ChevronRight} label="Próximo dia" onPress={() => data && setDate(shift(data.date, 1))} />
        </View>

        {isLoading ? (
          <LoadingState />
        ) : error ? (
          <ErrorState message={error.message} onRetry={refetch} />
        ) : items.length === 0 ? (
          <EmptyState icon={MessageCircle} title="Nenhuma consulta neste dia" />
        ) : (
          <>
            <AppText tone="muted" center>
              {sentCount} de {items.length} lembretes enviados{readCount > 0 ? ` · ${readCount} ${readCount === 1 ? 'lido' : 'lidos'}` : ''}
            </AppText>
            <Card padded={false}>
              {items.map((item, i) => (
                <Row key={item.appointmentId} item={item} first={i === 0} showPsychologist={showPsychologist} />
              ))}
            </Card>
          </>
        )}
      </Screen>
    </>
  );
}

function Row({ item, first, showPsychologist }: { item: ReminderItem; first: boolean; showPsychologist: boolean }) {
  const detail = [showPsychologist ? item.psychologistName : null, item.phoneDisplay ?? 'Sem telefone']
    .filter(Boolean)
    .join(' · ');
  const state = reminderState(item);
  const badge = state.key === 'none' ? null : BADGE[state.key];
  const line = autoStatusLine(item);
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/consultas/lembrete', params: { id: item.appointmentId } })}
      accessibilityRole="button"
      accessibilityLabel={`Lembrar ${item.patientName} pelo WhatsApp`}
      style={({ pressed }) => [styles.row, !first && styles.divider, pressed && { backgroundColor: colors.surfaceMuted }]}>
      <AppText weight="semibold" style={styles.time}>
        {item.startTime}
      </AppText>
      <View style={{ flex: 1 }}>
        <AppText weight="medium" numberOfLines={1}>
          {item.patientName}
        </AppText>
        <View style={styles.detail}>
          {!item.phone && <PhoneOff size={13} color={colors.warning} />}
          <AppText variant="caption" tone="muted" numberOfLines={1} style={{ flex: 1 }}>
            {detail}
          </AppText>
        </View>
        {line && (
          <View style={styles.detail}>
            <BellRing size={12} color={autoSent(item) ? colors.success : colors.warning} />
            <AppText variant="caption" numberOfLines={1} style={{ flex: 1, color: autoSent(item) ? colors.success : colors.warning }}>
              {line}
            </AppText>
          </View>
        )}
      </View>
      {badge ? (
        <View style={[styles.sent, { backgroundColor: badge.bg }]}>
          <badge.Icon size={15} color={badge.color} />
          <AppText variant="caption" weight="medium" style={{ color: badge.color }}>
            {state.label}
          </AppText>
        </View>
      ) : (
        <Badge label="Lembrar" tone="primary" />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  time: { width: 48 },
  detail: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  sent: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
});
