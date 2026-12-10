import { useState } from 'react';
import { View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { DateTimeField } from '@/components/ui/DateTimeField';
import { Segmented } from '@/components/ui/Segmented';
import { SelectField } from '@/components/ui/SelectField';
import { Sheet } from '@/components/ui/Sheet';
import { TextField } from '@/components/ui/TextField';
import { DurationPicker } from '@/components/agenda/DurationPicker';
import { api, ApiError } from '@/api/client';
import { useRooms } from '@/api/queries';
import { formatDate, formatTime } from '@/utils/format';
import { addMinutes, timeToMinutes } from '@/utils/time';
import { toast } from '@/utils/toast';
import type { Appointment } from '@/types/api';

// "Editar" (fixes a date/time/room typed wrong) and "Remarcar" (the patient or the psychologist
// asked for another time: history + WhatsApp to the patient). Server: routes/appointment-schedule.ts

export type ScheduleNotice = { status: 'sent' } | { status: 'skipped' | 'failed'; reason: string };
type Saved = { appointment: Appointment; googleCalendar?: string; notice?: ScheduleNotice };

const fieldOf = (e: unknown) => {
  const body = e instanceof ApiError ? (e.body as { field?: string } | undefined) : undefined;
  return typeof body?.field === 'string' ? body.field : undefined;
};

export function ScheduleSheet({
  mode,
  appointment: a,
  onClose,
  onSaved,
}: {
  mode: 'edit' | 'reschedule';
  appointment: Appointment;
  onClose: () => void;
  onSaved: (notice: ScheduleNotice | null) => void;
}) {
  const queryClient = useQueryClient();
  const rooms = useRooms();
  const reschedule = mode === 'reschedule';
  const [date, setDate] = useState(a.date.slice(0, 10));
  const [startTime, setStartTime] = useState(formatTime(a.startTime));
  const [duration, setDuration] = useState(Math.max(timeToMinutes(a.endTime) - timeToMinutes(a.startTime), 10));
  const [modality, setModality] = useState<'presential' | 'online'>(a.roomId === 0 ? 'online' : 'presential');
  const [roomId, setRoomId] = useState<number | null>(a.roomId || null);
  const [requestedBy, setRequestedBy] = useState<'patient' | 'psychologist' | ''>('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const endTime = addMinutes(startTime, duration);

  const save = useMutation({
    mutationFn: () => {
      const body = { date, startTime, endTime, roomId: modality === 'online' ? 0 : roomId };
      return reschedule
        ? api<Saved>(`/api/appointments/${a.id}/reschedule`, { method: 'POST', body: { ...body, requestedBy, reason: reason.trim() || null } })
        : api<Saved>(`/api/appointments/${a.id}/schedule`, { method: 'PATCH', body });
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ['/api/appointments'] });
      queryClient.invalidateQueries({ queryKey: ['/api/room-bookings'] });
      if (a.packageId) queryClient.invalidateQueries({ queryKey: ['/api/appointment-packages', a.packageId] });
      const when = `${formatDate(date, 'dd/MM')} às ${startTime}`;
      toast.success(
        reschedule ? `Sessão remarcada para ${when}` : `Sessão alterada para ${when}`,
        reschedule && saved.notice?.status === 'sent' ? 'O paciente recebeu a nova data por WhatsApp.' : undefined,
      );
      onSaved(reschedule ? saved.notice ?? null : null);
    },
    onError: (e: Error) => {
      const field = fieldOf(e);
      if (field && ['date', 'startTime', 'endTime', 'roomId', 'requestedBy', 'reason'].includes(field)) {
        setErrors({ [field === 'endTime' ? 'startTime' : field]: e.message });
      } else {
        toast.error(reschedule ? 'Não foi possível remarcar' : 'Não foi possível salvar', e.message);
      }
    },
  });

  const submit = () => {
    const found: Record<string, string> = {};
    if (!date) found.date = 'Informe a data.';
    if (timeToMinutes(endTime) <= timeToMinutes(startTime)) found.startTime = 'A sessão precisa terminar no mesmo dia.';
    if (modality === 'presential' && !roomId) found.roomId = 'Selecione a sala.';
    if (reschedule && !requestedBy) found.requestedBy = 'Informe quem pediu a remarcação.';
    setErrors(found);
    if (!Object.keys(found).length) save.mutate();
  };

  return (
    <Sheet
      visible
      onClose={onClose}
      title={reschedule ? 'Remarcar sessão' : 'Editar data e horário'}
      footer={<Button title={reschedule ? 'Remarcar' : 'Salvar alteração'} loading={save.isPending} onPress={submit} />}>
      <View style={{ gap: 14 }}>
        <AppText tone="muted">
          {reschedule
            ? 'O paciente ou você pediram outro horário. Fica no histórico da sessão e, com os lembretes automáticos ligados, o paciente recebe a nova data por WhatsApp.'
            : 'Corrige data, horário ou sala digitados errado. Não fica no histórico e o paciente não é avisado.'}
        </AppText>

        {reschedule && (
          <View style={{ gap: 6 }}>
            <AppText variant="label">Quem pediu?</AppText>
            <Segmented
              segments={[
                { label: 'Paciente', value: 'patient' },
                { label: 'Psicóloga', value: 'psychologist' },
              ]}
              value={requestedBy as 'patient' | 'psychologist'}
              onChange={(v) => {
                setRequestedBy(v);
                setErrors({});
              }}
            />
            {errors.requestedBy && <AppText variant="caption" tone="danger">{errors.requestedBy}</AppText>}
          </View>
        )}

        <DateTimeField
          label="Nova data"
          mode="date"
          value={date}
          onChange={setDate}
          minimumDate={reschedule ? new Date() : undefined}
          error={errors.date}
        />
        <DateTimeField label="Início" mode="time" value={startTime} onChange={setStartTime} error={errors.startTime} />
        <DurationPicker value={duration} onChange={setDuration} />
        <AppText variant="caption" tone="muted">Termina às {endTime}.</AppText>

        <Segmented
          segments={[
            { label: 'Presencial', value: 'presential' },
            { label: 'Online', value: 'online' },
          ]}
          value={modality}
          onChange={setModality}
        />
        {modality === 'presential' && (
          <SelectField
            label="Sala"
            value={roomId}
            options={(rooms.data ?? []).map((r) => ({ label: r.name, value: r.id }))}
            onChange={(v) => setRoomId(v)}
            error={errors.roomId}
          />
        )}

        {reschedule && <TextField label="Motivo (opcional)" value={reason} onChangeText={setReason} placeholder="Ex.: paciente viajou" maxLength={300} />}
      </View>
    </Sheet>
  );
}
