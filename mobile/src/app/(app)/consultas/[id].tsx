import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Clock, DoorOpen, MessageCircle, Repeat, UserRound } from 'lucide-react-native';

import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Screen } from '@/components/ui/Screen';
import { SelectField } from '@/components/ui/SelectField';
import { ErrorState, LoadingState } from '@/components/ui/States';
import { TextField } from '@/components/ui/TextField';
import { api } from '@/api/client';
import { usePsychologists, useRooms } from '@/api/queries';
import { formatDateLong, formatTime } from '@/utils/format';
import { appointmentStatusInfo } from '@/utils/status';
import { toast } from '@/utils/toast';
import { confirm } from '@/utils/confirm';
import { colors } from '@/theme/tokens';
import type { Appointment } from '@/types/api';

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

  if (isLoading) return <LoadingState />;
  if (error || !data) return <ErrorState message={error?.message} onRetry={refetch} />;
  return <AppointmentDetail data={data} />;
}

function AppointmentDetail({ data }: { data: Appointment }) {
  const id = data.id;
  const queryClient = useQueryClient();
  const psychologists = usePsychologists();
  const rooms = useRooms();
  const [status, setStatus] = useState(data.status);
  const [notes, setNotes] = useState(data.notes ?? '');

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
          {data.status !== 'canceled' && (
            <Button
              title="Lembrar pelo WhatsApp"
              variant="secondary"
              icon={<MessageCircle size={18} color={colors.primary} />}
              onPress={() => router.push({ pathname: '/consultas/lembrete', params: { id } })}
            />
          )}
        </Card>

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
  status: string;
  appointments: { id: number; date: string; status: string; sessionPrice: string | null }[];
};
const brl = (v: string | number) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** This appointment is a session of a package: position, price, and "cancel the remaining sessions". */
function PackageCard({ packageId, appointmentId }: { packageId: number; appointmentId: number }) {
  const queryClient = useQueryClient();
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
