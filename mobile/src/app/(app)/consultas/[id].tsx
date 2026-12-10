import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, CalendarDays, CalendarPlus, Clock, DoorOpen, History, MessageCircle, Pencil, Repeat, UserRound } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { DateTimeField } from '@/components/ui/DateTimeField';
import { Screen } from '@/components/ui/Screen';
import { Sheet } from '@/components/ui/Sheet';
import { SelectField } from '@/components/ui/SelectField';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { TextField } from '@/components/ui/TextField';
import { api } from '@/api/client';
import { usePsychologists, useRooms } from '@/api/queries';
import { formatDate, formatDateLong, formatTime, fromDateKey } from '@/utils/format';
import { MAX_PACKAGE_MONTHS_AHEAD, MAX_PACKAGE_SESSIONS, packageLastDate } from '@/utils/packages';
import { appointmentStatusInfo } from '@/utils/status';
import { toast } from '@/utils/toast';
import { confirm } from '@/utils/confirm';
import { colors } from '@/theme/tokens';
import type { Appointment, AppointmentReschedule } from '@/types/api';
import { ScheduleSheet, type ScheduleNotice } from '@/components/agenda/ScheduleSheet';

const statusOptions = [
  { label: 'Aguardando', value: 'scheduled' },
  { label: 'Confirmado', value: 'confirmed' },
  { label: 'Concluído', value: 'completed' },
  { label: 'Cancelado', value: 'canceled' },
  { label: 'Primeira sessão', value: 'first-session' },
];

export default function AppointmentDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['/api/appointments', Number(id)],
    queryFn: () => api<Appointment>(`/api/appointments/${id}`),
  });

  // Result of the last reschedule's WhatsApp (kept here: the detail remounts with the new data)
  const [notice, setNotice] = useState<ScheduleNotice | null>(null);

  if (isLoading) return <LoadingState />;
  if (error || !data) return <ErrorState message={error?.message} onRetry={refetch} />;
  return (
    <AppointmentDetail
      key={`${data.date}|${data.startTime}|${data.roomId}|${data.status}`}
      data={data}
      notice={notice}
      onNotice={setNotice}
    />
  );
}

function AppointmentDetail({
  data,
  notice,
  onNotice,
}: {
  data: Appointment;
  notice: ScheduleNotice | null;
  onNotice: (n: ScheduleNotice | null) => void;
}) {
  const id = data.id;
  const queryClient = useQueryClient();
  const psychologists = usePsychologists();
  const rooms = useRooms();
  const [status, setStatus] = useState(data.status);
  const [notes, setNotes] = useState(data.notes ?? '');
  const [moving, setMoving] = useState<'edit' | 'reschedule' | null>(null);
  const canceled = data.status === 'canceled' || data.status === 'cancelled';
  const history = useQuery({
    queryKey: ['/api/appointments', id, 'reschedules'],
    queryFn: () => api<AppointmentReschedule[]>(`/api/appointments/${id}/reschedules`),
  });

  const update = useMutation({
    mutationFn: (body: Partial<Appointment>) => api(`/api/appointments/${id}`, { method: 'PUT', body }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/appointments'] });
      toast.success('Consulta atualizada');
      router.back();
    },
    onError: (e: Error) => toast.error('Erro ao salvar', e.message),
  });

  const s = appointmentStatusInfo(data.status);
  const psychName = psychologists.data?.find((p) => p.id === data.psychologistId)?.user?.fullName;
  const roomName = data.roomId === 0 ? 'Online' : rooms.data?.find((r) => r.id === data.roomId)?.name;
  const dirty = status !== data.status || notes !== (data.notes ?? '');

  return (
    <>
      <Stack.Screen options={{ title: 'Consulta' }} />
      <Screen
        footer={
          <Button title="Salvar alterações" disabled={!dirty} loading={update.isPending} onPress={() => update.mutate({ status, notes })} />
        }>
        <Card style={{ gap: 12 }}>
          <View style={styles.titleRow}>
            <AppText variant="heading" style={{ flex: 1 }}>
              {data.patientName}
            </AppText>
            <Badge label={s.label} tone={s.tone} />
          </View>
          <Info icon={CalendarDays} text={formatDateLong(data.date)} capitalize />
          <Info icon={Clock} text={`${formatTime(data.startTime)} – ${formatTime(data.endTime)}`} />
          {psychName && <Info icon={UserRound} text={psychName} />}
          {roomName && <Info icon={DoorOpen} text={roomName} />}
          {!canceled && (
            <Button
              title="Editar data e horário"
              variant="outline"
              icon={<Pencil size={18} color={colors.primary} />}
              onPress={() => setMoving('edit')}
            />
          )}
          {data.status !== 'completed' && (
            <Button
              title="Remarcar"
              variant="outline"
              icon={<CalendarClock size={18} color={colors.primary} />}
              onPress={() => setMoving('reschedule')}
            />
          )}
          {!canceled && (
            <Button
              title="Lembrar pelo WhatsApp"
              variant="secondary"
              icon={<MessageCircle size={18} color={colors.primary} />}
              onPress={() => router.push({ pathname: '/consultas/lembrete', params: { id } })}
            />
          )}
        </Card>

        {notice && notice.status !== 'sent' && (
          <Card style={{ gap: 8 }}>
            <AppText weight="semibold">O paciente não foi avisado da nova data</AppText>
            <AppText tone="muted">{notice.reason}.</AppText>
            <Button
              title="Avisar pelo WhatsApp"
              variant="secondary"
              icon={<MessageCircle size={18} color={colors.primary} />}
              onPress={() => router.push({ pathname: '/consultas/lembrete', params: { id } })}
            />
          </Card>
        )}

        {!!history.data?.length && (
          <Card style={{ gap: 10 }}>
            <View style={styles.info}>
              <History size={18} color={colors.textMuted} />
              <AppText weight="semibold">Remarcações</AppText>
            </View>
            {history.data.map((r) => (
              <View key={r.id} style={{ gap: 2 }}>
                <AppText>
                  {formatDate(r.fromDate, 'dd/MM')} {formatTime(r.fromStartTime)} → {formatDate(r.toDate, 'dd/MM')} {formatTime(r.toStartTime)}
                </AppText>
                <AppText variant="caption" tone="muted">
                  {r.requestedBy === 'patient' ? 'Pedido do paciente' : 'Pedido da psicóloga'}
                  {r.createdByName ? ` · por ${r.createdByName}` : ''}
                  {r.reason ? ` · ${r.reason}` : ''}
                </AppText>
              </View>
            ))}
          </Card>
        )}

        {moving && (
          <ScheduleSheet
            mode={moving}
            appointment={data}
            onClose={() => setMoving(null)}
            onSaved={(n) => {
              onNotice(n);
              setMoving(null);
            }}
          />
        )}

        {data.packageId ? <PackageCard packageId={data.packageId} appointmentId={data.id} /> : null}

        <Card style={{ gap: 14 }}>
          <SelectField label="Status" value={status} options={statusOptions} onChange={setStatus} />
          <TextField label="Observações" multiline value={notes} onChangeText={setNotes} placeholder="Opcional" />
        </Card>
      </Screen>
    </>
  );
}

type PackageDetails = {
  id: number;
  label: string;
  totalPrice: string | null;
  sessionPrice: string | null;
  status: string;
  appointments: { id: number; date: string; startTime: string; status: string; sessionPrice: string | null }[];
};
const brl = (v: string | number) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** This appointment is a session of a package: position, price, and "cancel the remaining sessions". */
function PackageCard({ packageId, appointmentId }: { packageId: number; appointmentId: number }) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const pkg = useQuery({
    queryKey: ['/api/appointment-packages', packageId],
    queryFn: () => api<PackageDetails>(`/api/appointment-packages/${packageId}`),
  });
  const cancel = useMutation({
    mutationFn: () => api<{ canceled: number }>(`/api/appointment-packages/${packageId}/cancel`, { method: 'POST' }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['/api/appointments'] });
      queryClient.invalidateQueries({ queryKey: ['/api/room-bookings'] });
      queryClient.invalidateQueries({ queryKey: ['/api/appointment-packages', packageId] });
      toast.success(r.canceled === 1 ? '1 sessão cancelada' : `${r.canceled} sessões canceladas`, 'As salas foram liberadas.');
      router.back();
    },
    onError: (e: Error) => toast.error('Não foi possível cancelar', e.message),
  });
  if (!pkg.data) return null;
  const p = pkg.data;
  const i = p.appointments.findIndex((a) => a.id === appointmentId);
  const price = i >= 0 ? p.appointments[i].sessionPrice : null;
  const today = new Date().toLocaleDateString('en-CA');
  const upcoming = p.appointments.filter((a) => a.date >= today && !['canceled', 'cancelled', 'completed'].includes(a.status)).length;

  return (
    <Card style={{ gap: 10 }}>
      <View style={styles.info}>
        <Repeat size={18} color={colors.primary} />
        <AppText weight="semibold" style={{ flex: 1 }}>
          Sessão {i + 1} de {p.appointments.length} · Pacote {p.label}
        </AppText>
      </View>
      {price && <AppText tone="muted">Valor desta sessão: {brl(price)}{p.totalPrice ? ` (pacote de ${brl(p.totalPrice)})` : ''}</AppText>}
      {p.status !== 'canceled' && p.appointments.length < MAX_PACKAGE_SESSIONS && (
        <Button title="Adicionar sessão ao pacote" variant="outline" icon={<CalendarPlus size={18} color={colors.primary} />} onPress={() => setAdding(true)} />
      )}
      {adding && <AddSessionSheet pkg={p} onClose={() => setAdding(false)} />}
      {upcoming > 0 && (
        <Button
          title={upcoming === 1 ? 'Cancelar a sessão restante' : `Cancelar as ${upcoming} sessões restantes`}
          variant="ghost"
          loading={cancel.isPending}
          onPress={async () => {
            const ok = await confirm({
              title: 'Cancelar as sessões que ainda vão acontecer?',
              message: 'Elas ficam como canceladas e as salas são liberadas. As sessões que já aconteceram não mudam.',
              confirmLabel: 'Cancelar sessões',
              destructive: true,
            });
            if (ok) cancel.mutate();
          }}
        />
      )}
    </Card>
  );
}

/** One more session in the package (e.g. a date in the next month): same psychologist, room and length. */
function AddSessionSheet({ pkg, onClose }: { pkg: PackageDetails; onClose: () => void }) {
  const queryClient = useQueryClient();
  const today = new Date().toLocaleDateString('en-CA');
  const sessions = pkg.appointments;
  const lastDate = packageLastDate((sessions[0]?.date ?? today).slice(0, 7));
  const active = sessions.filter((a) => !['canceled', 'cancelled'].includes(a.status));
  const ref = active[active.length - 1] ?? sessions[sessions.length - 1];
  const [date, setDate] = useState('');
  const [time, setTime] = useState(ref?.startTime?.slice(0, 5) ?? '09:00');
  const price = pkg.sessionPrice ? Number(pkg.sessionPrice) : null;

  const add = useMutation({
    mutationFn: () => api(`/api/appointment-packages/${pkg.id}/sessions`, { method: 'POST', body: { date, startTime: time } }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/appointments'] });
      queryClient.invalidateQueries({ queryKey: ['/api/room-bookings'] });
      queryClient.invalidateQueries({ queryKey: ['/api/appointment-packages', pkg.id] });
      toast.success('Sessão adicionada ao pacote', `${formatDate(date)} às ${time}.`);
      onClose();
    },
    onError: (e: Error) => toast.error('Não foi possível adicionar', e.message),
  });

  return (
    <Sheet
      visible
      onClose={onClose}
      title="Adicionar sessão"
      footer={<Button title="Adicionar ao pacote" disabled={!date || !time} loading={add.isPending} onPress={() => add.mutate()} />}>
      <View style={{ gap: 14 }}>
        <AppText tone="muted">
          Mesma psicóloga, sala e duração da última sessão. Datas até {formatDate(lastDate)} ({MAX_PACKAGE_MONTHS_AHEAD} meses depois do mês do
          pacote).
        </AppText>
        <DateTimeField
          label="Data"
          mode="date"
          value={date}
          placeholder="Escolher data"
          onChange={setDate}
          minimumDate={new Date()}
          maximumDate={fromDateKey(lastDate)}
        />
        <DateTimeField label="Horário" mode="time" value={time} onChange={setTime} />
        {price != null && (
          <AppText tone="muted">
            Valor desta sessão: {brl(price)}
            {pkg.totalPrice ? ` · pacote passa a ${brl(Number(pkg.totalPrice) + price)}` : ''}
          </AppText>
        )}
      </View>
    </Sheet>
  );
}

function Info({ icon: Icon, text, capitalize }: { icon: typeof Clock; text: string; capitalize?: boolean }) {
  return (
    <View style={styles.info}>
      <Icon size={18} color={colors.textMuted} />
      <AppText style={capitalize ? { textTransform: 'capitalize' } : undefined}>{text}</AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  info: { flexDirection: 'row', alignItems: 'center', gap: 10 },
});
