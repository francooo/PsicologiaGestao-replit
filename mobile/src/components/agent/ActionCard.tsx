import type { ComponentType } from 'react';
import { StyleSheet, View } from 'react-native';
import { CalendarCheck, CalendarClock, CalendarX, ClipboardList, DoorOpen, MessageCircle, Package, Sparkles, UserRound, Video, Wallet } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import type { AgentAction } from '@/api/agent';
import { colors, radius } from '@/theme/tokens';

const STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  confirmed: { label: 'Feito', tone: 'success' },
  cancelled: { label: 'Cancelado', tone: 'neutral' },
  expired: { label: 'Expirado', tone: 'neutral' },
  failed: { label: 'Não concluído', tone: 'danger' },
  processing: { label: 'Processando', tone: 'primary' },
};

const ICONS: Record<string, ComponentType<{ size?: number; color?: string }>> = {
  calendar: CalendarCheck,
  'calendar-x': CalendarX,
  'calendar-clock': CalendarClock,
  door: DoorOpen,
  package: Package,
  user: UserRound,
  form: ClipboardList,
  video: Video,
  money: Wallet,
  whatsapp: MessageCircle,
};

/** The assistant's proposal, as the server built it (server/agent/card.ts): nothing is written until Confirmar. */
export function ActionCard({
  action,
  busy,
  onConfirm,
  onCancel,
}: {
  action: AgentAction;
  busy: 'confirm' | 'cancel' | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const card = action.card;
  const warning = card.tone === 'warning';
  const Icon = ICONS[card.icon ?? ''] ?? Sparkles;
  const status = STATUS[action.status];

  return (
    <Card style={{ gap: 10, marginTop: 8 }}>
      <View style={styles.header}>
        <View style={[styles.icon, { backgroundColor: warning ? colors.dangerSoft : colors.sageSoft }]}>
          <Icon size={18} color={warning ? colors.danger : colors.sageInk} />
        </View>
        <AppText variant="label" weight="semibold" style={{ flex: 1 }}>
          {card.title}
        </AppText>
        {status && <Badge label={status.label} tone={status.tone} />}
      </View>
      {card.rows.map((r, i) => (
        <View key={i} style={styles.row}>
          <AppText variant="caption" tone="muted" style={styles.label}>
            {r.label}
          </AppText>
          <AppText variant="caption" style={{ flex: 1, color: colors.ink }}>
            {r.value}
          </AppText>
        </View>
      ))}
      {action.status === 'failed' && action.result?.error ? (
        <AppText variant="caption" tone="danger">
          {action.result.error}
        </AppText>
      ) : null}
      {action.status === 'pending' && (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button title={card.cancelLabel} size="sm" variant="outline" style={{ flex: 1 }} loading={busy === 'cancel'} disabled={!!busy} onPress={onCancel} />
          <Button
            title={card.confirmLabel}
            size="sm"
            variant={warning ? 'danger' : 'primary'}
            style={{ flex: 1 }}
            loading={busy === 'confirm'}
            disabled={!!busy}
            onPress={onConfirm}
          />
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  icon: { width: 34, height: 34, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  label: { width: 88 },
});
