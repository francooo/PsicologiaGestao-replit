import { useMemo, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { addMonths, format, parse } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { CalendarCheck2, CheckCircle2, ChevronLeft, ChevronRight, TriangleAlert, Undo2, Wallet } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { DateTimeField } from '@/components/ui/DateTimeField';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { Segmented, type Segment } from '@/components/ui/Segmented';
import { SelectField } from '@/components/ui/SelectField';
import { Sheet } from '@/components/ui/Sheet';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/States';
import { TextField } from '@/components/ui/TextField';
import { usePsychologists } from '@/api/queries';
import {
  DAY_LABEL,
  PAY_METHODS,
  rowSummary,
  useChargeMessage,
  useClosing,
  useMarkCharged,
  useMarkPaid,
  useUndoPaid,
  type ClosingRow,
  type DayKind,
} from '@/api/closing';
import { useAuth } from '@/auth/AuthProvider';
import { formatDate, formatMoney, toDateKey } from '@/utils/format';
import { MESSAGE_MAX_LENGTH, toWhatsAppNumber, whatsappLink } from '@/utils/whatsapp';
import { confirm } from '@/utils/confirm';
import { toast } from '@/utils/toast';
import { colors } from '@/theme/tokens';

type Filter = 'to_charge' | 'charged' | 'paid' | 'all';
const FILTERS: Segment<Filter>[] = [
  { label: 'A cobrar', value: 'to_charge' },
  { label: 'Cobrados', value: 'charged' },
  { label: 'Recebidos', value: 'paid' },
  { label: 'Todos', value: 'all' },
];

const monthKey = (d: Date) => format(d, 'yyyy-MM');
const monthDate = (m: string) => parse(`${m}-01`, 'yyyy-MM-dd', new Date());

const DAY_STYLE: Record<DayKind, { bg: string; fg: string; border: string; dashed?: boolean; strike?: boolean }> = {
  done: { bg: colors.sageSoft, fg: colors.sageInk, border: colors.sageSoft },
  missed: { bg: colors.dangerSoft, fg: colors.danger, border: colors.dangerSoft },
  missed_notice: { bg: colors.surfaceMuted, fg: colors.textMuted, border: colors.surfaceMuted, strike: true },
  to_confirm: { bg: colors.surface, fg: colors.warning, border: colors.warning, dashed: true },
  upcoming: { bg: colors.surface, fg: colors.textMuted, border: colors.border },
};

const pair = (month: string, r: ClosingRow) => ({ month, psychologistId: r.psychologistId, patientId: r.patientId });

/** Fechamento do mês: per patient, sessions and missed sessions, the amount, Cobrar and Recebi. */
export default function ClosingScreen() {
  const { user } = useAuth();
  const isStaff = user?.role === 'admin' || user?.role === 'receptionist';
  const [month, setMonth] = useState(() => monthKey(new Date()));
  const [psychologistId, setPsychologistId] = useState<number>(0); // 0 = todas
  const [filter, setFilter] = useState<Filter>('to_charge');
  const [openKey, setOpenKey] = useState<string | null>(null);

  const { data, isLoading, error, refetch, isRefetching } = useClosing(month, isStaff && psychologistId ? psychologistId : null);
  const { data: psychologists } = usePsychologists(isStaff);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const visible = useMemo(
    () =>
      rows.filter((r) => {
        const st = r.charge?.status;
        if (filter === 'to_charge') return st !== 'paid' && st !== 'charged' && r.amount > 0;
        if (filter === 'charged') return st === 'charged';
        if (filter === 'paid') return st === 'paid';
        return true;
      }),
    [rows, filter],
  );
  const open = rows.find((r) => r.key === openKey) ?? null;
  const t = data?.totals;
  const shift = (n: number) => setMonth(monthKey(addMonths(monthDate(month), n)));
  const monthName = format(monthDate(month), 'MMMM', { locale: ptBR });

  return (
    <>
      <Stack.Screen options={{ title: 'Fechamento do mês' }} />
      <Screen refreshing={isRefetching} onRefresh={refetch}>
        <View style={styles.header}>
          <IconButton icon={ChevronLeft} label="Mês anterior" onPress={() => shift(-1)} />
          <View style={{ flex: 1, alignItems: 'center' }}>
            <AppText variant="subtitle" style={{ textTransform: 'capitalize' }}>
              {format(monthDate(month), "MMMM 'de' yyyy", { locale: ptBR })}
            </AppText>
          </View>
          <IconButton icon={ChevronRight} label="Próximo mês" onPress={() => shift(1)} />
        </View>

        {t && (
          <View style={styles.metrics}>
            <Metric label="Sessões feitas" value={String(t.sessionsDone)} sub={t.toConfirm ? `${t.toConfirm} a confirmar` : undefined} />
            <Metric label="Faltas cobradas" value={String(t.chargedMissed)} sub="sem aviso" tone="danger" />
            <Metric label={`Total de ${monthName}`} value={formatMoney(t.total)} sub={t.forecast > t.total ? `${formatMoney(t.forecast)} com as agendadas` : undefined} />
            <Metric label="Falta receber" value={formatMoney(t.toReceive)} sub={`${formatMoney(t.received)} recebido`} />
          </View>
        )}

        {data?.missingPix && (
          <Card style={{ backgroundColor: colors.warningSoft }}>
            <AppText weight="semibold">Cadastre a chave Pix</AppText>
            <AppText tone="muted" style={{ marginTop: 4, marginBottom: 12 }}>
              Ela vai na mensagem de cobrança para o paciente pagar.
            </AppText>
            <Button title={isStaff ? 'Abrir psicólogas' : 'Abrir meu perfil'} variant="secondary" onPress={() => router.push(isStaff ? '/admin/psicologas' : '/perfil')} />
          </Card>
        )}

        {!!t?.toConfirm && (
          <Card style={{ backgroundColor: colors.warningSoft }}>
            <View style={styles.inline}>
              <TriangleAlert size={16} color={colors.warning} />
              <AppText weight="semibold" style={{ flex: 1 }}>
                {t.toConfirm} {t.toConfirm === 1 ? 'sessão passou' : 'sessões passaram'} sem confirmação
              </AppText>
            </View>
            <AppText tone="muted" style={{ marginTop: 4 }}>
              Elas ainda não entram no valor. Para marcar presença ou falta, ou usar Fechar mês, abra o Fechamento no sistema pelo computador.
            </AppText>
          </Card>
        )}

        {isStaff && (
          <SelectField
            label="Psicóloga"
            value={psychologistId}
            onChange={setPsychologistId}
            options={[{ label: 'Todas', value: 0 }, ...(psychologists ?? []).map((p) => ({ label: p.user?.fullName ?? `#${p.id}`, value: p.id }))]}
          />
        )}

        <Segmented segments={FILTERS} value={filter} onChange={setFilter} scrollable />

        {isLoading ? (
          <LoadingState />
        ) : error ? (
          <ErrorState message={error.message} onRetry={refetch} />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={CalendarCheck2}
            title={rows.length === 0 ? 'Nenhuma sessão neste mês' : 'Nada neste filtro'}
            description={rows.length === 0 ? 'As sessões da agenda aparecem aqui por paciente.' : undefined}
          />
        ) : (
          <Card padded={false}>
            {visible.map((r, i) => (
              <Row key={r.key} row={r} first={i === 0} showPsychologist={isStaff} onPress={() => setOpenKey(r.key)} />
            ))}
          </Card>
        )}
      </Screen>

      {open && <RowSheet month={month} row={open} onClose={() => setOpenKey(null)} />}
    </>
  );
}

function Metric({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'danger' }) {
  return (
    <View style={styles.metric}>
      <AppText variant="caption" tone="muted">
        {label}
      </AppText>
      <AppText variant="subtitle" weight="semibold" tone={tone === 'danger' ? 'danger' : 'default'}>
        {value}
      </AppText>
      {!!sub && (
        <AppText variant="caption" tone="subtle" numberOfLines={1}>
          {sub}
        </AppText>
      )}
    </View>
  );
}

function StatusBadge({ row }: { row: ClosingRow }) {
  const st = row.charge?.status;
  if (st === 'paid') return <Badge label="Recebido" tone="success" />;
  if (st === 'charged') return <Badge label="Cobrado" tone="primary" />;
  if (row.amount > 0) return <Badge label="A cobrar" tone="sand" />;
  return <Badge label="Sem valor" tone="neutral" />;
}

function DayChips({ row }: { row: ClosingRow }) {
  return (
    <View style={styles.chips}>
      {row.days.map((d) => {
        const s = DAY_STYLE[d.kind];
        return (
          <View
            key={d.appointmentId}
            accessible
            accessibilityLabel={`${formatDate(d.date, 'dd/MM')}: ${DAY_LABEL[d.kind]}`}
            style={[styles.chip, { backgroundColor: s.bg, borderColor: s.border, borderStyle: s.dashed ? 'dashed' : 'solid' }]}>
            <AppText variant="caption" weight="semibold" style={{ color: s.fg, textDecorationLine: s.strike ? 'line-through' : 'none' }}>
              {d.date.slice(8, 10)}
            </AppText>
          </View>
        );
      })}
    </View>
  );
}

function Row({ row, first, showPsychologist, onPress }: { row: ClosingRow; first: boolean; showPsychologist: boolean; onPress: () => void }) {
  const amount = row.charge?.status === 'paid' ? row.charge.amount : row.amount;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Fechamento de ${row.patientName}`}
      style={({ pressed }) => [styles.row, !first && styles.divider, pressed && { backgroundColor: colors.surfaceMuted }]}>
      <View style={styles.inline}>
        <View style={{ flex: 1 }}>
          <AppText weight="medium" numberOfLines={1}>
            {row.patientName}
          </AppText>
          <AppText variant="caption" tone="muted" numberOfLines={2}>
            {rowSummary(row)}
            {showPsychologist ? ` · ${row.psychologistName}` : ''}
          </AppText>
        </View>
        <View style={{ alignItems: 'flex-end', gap: 4 }}>
          <AppText weight="semibold">{formatMoney(amount)}</AppText>
          <StatusBadge row={row} />
        </View>
      </View>
      <DayChips row={row} />
    </Pressable>
  );
}

type Mode = 'detail' | 'charge' | 'paid';

function RowSheet({ month, row, onClose }: { month: string; row: ClosingRow; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>('detail');
  if (mode === 'charge') return <ChargeSheet month={month} row={row} onClose={onClose} onBack={() => setMode('detail')} />;
  if (mode === 'paid') return <PaidSheet month={month} row={row} onClose={onClose} onBack={() => setMode('detail')} />;
  return <DetailSheet month={month} row={row} onClose={onClose} onCharge={() => setMode('charge')} onPaid={() => setMode('paid')} />;
}

function DetailSheet({ month, row, onClose, onCharge, onPaid }: { month: string; row: ClosingRow; onClose: () => void; onCharge: () => void; onPaid: () => void }) {
  const undo = useUndoPaid();
  const paid = row.charge?.status === 'paid';
  const amount = paid ? row.charge!.amount : row.amount;

  const onUndo = async () => {
    const ok = await confirm({
      title: 'Desfazer recebimento?',
      message: 'O lançamento sai do Financeiro e a cobrança volta a ficar em aberto.',
      confirmLabel: 'Desfazer',
      destructive: true,
    });
    if (!ok) return;
    undo.mutate(pair(month, row), {
      onSuccess: () => toast.success('Recebimento desfeito'),
      onError: (e: Error) => toast.error('Não foi possível desfazer', e.message),
    });
  };

  return (
    <Sheet
      visible
      onClose={onClose}
      title={row.patientName}
      footer={
        paid ? (
          <Button title="Desfazer recebimento" variant="outline" icon={<Undo2 size={18} color={colors.primary} />} loading={undo.isPending} onPress={onUndo} />
        ) : (
          <View style={{ gap: 10 }}>
            <Button title={row.charge?.status === 'charged' ? 'Cobrar de novo' : 'Cobrar pelo WhatsApp'} disabled={row.amount <= 0} onPress={onCharge} />
            <Button title="Recebi" variant="outline" icon={<Wallet size={18} color={colors.primary} />} disabled={row.amount <= 0} onPress={onPaid} />
          </View>
        )
      }>
      <View style={{ gap: 14 }}>
        <View style={styles.inline}>
          <View style={{ flex: 1 }}>
            <AppText variant="caption" tone="muted">
              {paid ? 'Recebido' : 'Valor do mês'}
            </AppText>
            <AppText variant="heading" weight="semibold">
              {formatMoney(amount)}
            </AppText>
          </View>
          <StatusBadge row={row} />
        </View>

        {paid && row.charge?.paidAt && (
          <View style={[styles.inline, styles.ok]}>
            <CheckCircle2 size={18} color={colors.success} />
            <AppText tone="success" weight="medium" style={{ flex: 1 }}>
              Recebido em {formatDate(row.charge.paidAt)}
              {row.charge.paidMethod ? ` · ${PAY_METHODS.find((m) => m.value === row.charge!.paidMethod)?.label ?? row.charge.paidMethod}` : ''} · lançado no Financeiro
            </AppText>
          </View>
        )}
        {row.changedAfterPaid && (
          <View style={styles.warning}>
            <AppText weight="medium">A agenda mudou depois do recebimento</AppText>
            <AppText tone="muted">O valor recebido não muda sozinho. Se precisar, desfaça o recebimento e registre de novo.</AppText>
          </View>
        )}
        {!paid && row.charge?.chargedAt && (
          <AppText tone="muted">Cobrança enviada em {formatDate(row.charge.chargedAt, "dd/MM 'às' HH:mm")}</AppText>
        )}
        {row.payer.isGuardian && <AppText tone="muted">Quem paga: {row.payer.name} (responsável)</AppText>}

        <View style={{ gap: 6 }}>
          <AppText variant="label" weight="semibold">
            Sessões do mês
          </AppText>
          {row.days.map((d) => (
            <View key={d.appointmentId} style={styles.inline}>
              <View style={[styles.dot, { backgroundColor: DAY_STYLE[d.kind].fg }]} />
              <AppText style={{ flex: 1 }}>
                {formatDate(d.date, 'dd/MM')} às {d.startTime} · {DAY_LABEL[d.kind]}
              </AppText>
              {(d.kind === 'done' || d.kind === 'missed') && <AppText tone="muted">{formatMoney(d.price)}</AppText>}
            </View>
          ))}
          <AppText variant="caption" tone="subtle" style={{ marginTop: 4 }}>
            Entram no valor as sessões realizadas e as faltas sem aviso. Para trocar o status de um dia, use a agenda.
          </AppText>
        </View>
      </View>
    </Sheet>
  );
}

function ChargeSheet({ month, row, onClose, onBack }: { month: string; row: ClosingRow; onClose: () => void; onBack: () => void }) {
  const { data, isLoading, error, refetch } = useChargeMessage(pair(month, row));
  return (
    <Sheet visible onClose={onClose} title="Cobrar pelo WhatsApp">
      {isLoading ? (
        <LoadingState />
      ) : error || !data ? (
        <ErrorState message={error?.message ?? 'Erro ao montar a mensagem'} onRetry={refetch} />
      ) : (
        <ChargeForm key={data.message} month={month} row={row} initialPhone={data.phoneDisplay ?? ''} initialMessage={data.message} phoneIssue={data.phoneIssue} pixMissing={!data.pixKey} onDone={onClose} onBack={onBack} />
      )}
    </Sheet>
  );
}

function ChargeForm({
  month,
  row,
  initialPhone,
  initialMessage,
  phoneIssue,
  pixMissing,
  onDone,
  onBack,
}: {
  month: string;
  row: ClosingRow;
  initialPhone: string;
  initialMessage: string;
  phoneIssue: string | null;
  pixMissing: boolean;
  onDone: () => void;
  onBack: () => void;
}) {
  const [phone, setPhone] = useState(initialPhone);
  const [message, setMessage] = useState(initialMessage);
  const markCharged = useMarkCharged();
  const number = phone.trim() ? toWhatsAppNumber(phone) : null;
  const phoneInvalid = !!phone.trim() && !number;
  const tooLong = message.length > MESSAGE_MAX_LENGTH;

  const open = async () => {
    try {
      await Linking.openURL(whatsappLink(number, message));
    } catch {
      toast.error('Não foi possível abrir o WhatsApp', 'Confira se o WhatsApp está instalado neste celular.');
      return;
    }
    markCharged.mutate(pair(month, row), {
      onError: (e: Error) => toast.error('A cobrança não foi marcada como enviada', e.message),
    });
    onDone();
  };

  return (
    <View style={{ gap: 14 }}>
      {pixMissing && (
        <View style={styles.warning}>
          <AppText weight="medium">Sem chave Pix cadastrada</AppText>
          <AppText tone="muted">A mensagem sai sem a chave. Cadastre em Meu perfil para as próximas cobranças.</AppText>
        </View>
      )}
      <TextField
        label={row.payer.isGuardian ? `WhatsApp de ${row.payer.name} (responsável)` : 'WhatsApp do paciente'}
        keyboardType="phone-pad"
        value={phone}
        onChangeText={setPhone}
        error={phoneInvalid ? 'Número inválido' : undefined}
        hint={!phone.trim() ? (phoneIssue ? `${phoneIssue}. Sem número, o WhatsApp pede para escolher o contato.` : 'Sem número, o WhatsApp pede para escolher o contato.') : undefined}
      />
      <TextField
        label="Mensagem"
        multiline
        value={message}
        onChangeText={setMessage}
        error={tooLong ? `Até ${MESSAGE_MAX_LENGTH} caracteres` : undefined}
        style={{ minHeight: 220, textAlignVertical: 'top' }}
      />
      <Button title="Abrir no WhatsApp" disabled={phoneInvalid || tooLong || !message.trim()} onPress={open} />
      <Button title="Voltar" variant="ghost" onPress={onBack} />
    </View>
  );
}

function PaidSheet({ month, row, onClose, onBack }: { month: string; row: ClosingRow; onClose: () => void; onBack: () => void }) {
  const [paidAt, setPaidAt] = useState(() => toDateKey());
  const [method, setMethod] = useState<string>('pix');
  const paid = useMarkPaid();

  const save = () =>
    paid.mutate(
      { ...pair(month, row), paidAt, method },
      {
        onSuccess: () => {
          toast.success('Recebimento registrado', `${formatMoney(row.amount)} lançado no Financeiro.`);
          onClose();
        },
        onError: (e: Error) => toast.error('Não foi possível registrar', e.message),
      },
    );

  return (
    <Sheet
      visible
      onClose={onClose}
      title="Registrar recebimento"
      footer={
        <View style={{ gap: 10 }}>
          <Button title={`Confirmar ${formatMoney(row.amount)}`} icon={<CheckCircle2 size={18} color={colors.onPrimary} />} loading={paid.isPending} onPress={save} />
          <Button title="Voltar" variant="ghost" onPress={onBack} />
        </View>
      }>
      <View style={{ gap: 14 }}>
        <AppText tone="muted">
          {row.patientName}: {rowSummary(row)}. O valor entra como receita no Financeiro.
        </AppText>
        <DateTimeField label="Data do pagamento" mode="date" value={paidAt} onChange={setPaidAt} maximumDate={new Date()} />
        <SelectField label="Forma de pagamento" value={method} onChange={setMethod} options={PAY_METHODS.map((m) => ({ label: m.label, value: m.value }))} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  metric: {
    flexBasis: '47%',
    flexGrow: 1,
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 12,
    gap: 2,
  },
  row: { paddingHorizontal: 16, paddingVertical: 14, gap: 10 },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { minWidth: 30, height: 26, paddingHorizontal: 6, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  ok: { backgroundColor: colors.successSoft, borderRadius: 12, padding: 12 },
  warning: { backgroundColor: colors.warningSoft, borderRadius: 12, padding: 12, gap: 4 },
});
