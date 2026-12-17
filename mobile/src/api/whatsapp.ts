import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from './client';
import { formatDate } from '@/utils/format';

// Reminders opened in WhatsApp with wa.me links. Same API as the web (server/routes/whatsapp.ts).

export type PhoneIssue = 'not_found' | 'no_phone' | 'invalid' | 'ambiguous' | null;

export interface ReminderItem {
  appointmentId: number;
  patientId: number | null;
  patientName: string;
  psychologistId: number;
  psychologistName: string | null;
  roomName: string | null;
  date: string;
  startTime: string;
  endTime: string;
  status: string;
  phone: string | null;
  phoneDisplay: string | null;
  phoneIssue: PhoneIssue;
  message: string;
  reminderSentAt: string | null;
  reminderSentByName: string | null;
  /** Automatic reminder (Twilio): sending, sent, delivered, read, failed, undelivered, skipped */
  autoStatus: string | null;
  autoError: string | null;
  autoAt: string | null;
}

export interface RemindersResponse {
  date: string;
  tomorrow: string;
  items: ReminderItem[];
}

export const REMINDERS_KEY = ['/api/whatsapp/reminders'];
export const reminderKey = (id: number) => ['/api/whatsapp/appointments', id, 'reminder'];

export const PHONE_ISSUE_TEXT: Record<Exclude<PhoneIssue, null>, string> = {
  not_found: 'Não encontramos esse paciente no cadastro de pacientes.',
  no_phone: 'O cadastro do paciente está sem telefone.',
  invalid: 'O telefone do cadastro do paciente está incompleto.',
  ambiguous: 'Há mais de um paciente com esse nome e telefones diferentes.',
};

/** The automatic (Twilio) reminder reached the patient's WhatsApp, or is on its way (same rule as the web). */
export const autoSent = (item: Pick<ReminderItem, 'autoStatus'>) => ['sending', 'sent', 'delivered', 'read'].includes(item.autoStatus ?? '');

export const AUTO_STATUS_TEXT: Record<string, string> = {
  sending: 'Enviando automaticamente',
  sent: 'Enviado automaticamente',
  delivered: 'Entregue automaticamente',
  read: 'Lido pelo paciente',
  failed: 'Falha no envio automático',
  undelivered: 'Não entregue',
  skipped: 'Não enviado automaticamente',
};

export type ReminderStateKey = 'read' | 'delivered' | 'sent' | 'failed' | 'manual' | 'none';
/** Badge of one appointment: Twilio's progress (read > delivered > sent > failed), else the manual reminder, else "Lembrar". */
export function reminderState(item: Pick<ReminderItem, 'autoStatus' | 'reminderSentAt'>): { key: ReminderStateKey; label: string } {
  switch (item.autoStatus) {
    case 'read':
      return { key: 'read', label: 'Lido' };
    case 'delivered':
      return { key: 'delivered', label: 'Entregue' };
    case 'sent':
    case 'sending':
      return { key: 'sent', label: 'Enviado' };
    case 'failed':
    case 'undelivered':
      if (!item.reminderSentAt) return { key: 'failed', label: 'Não entregue' };
  }
  return item.reminderSentAt ? { key: 'manual', label: 'Enviado por você' } : { key: 'none', label: 'Lembrar' };
}

/** "Lido pelo paciente · 16/12 21:14" (autoAt = when Twilio last reported a change) */
export const autoStatusLine = (item: Pick<ReminderItem, 'autoStatus' | 'autoAt'>) =>
  item.autoStatus
    ? `${AUTO_STATUS_TEXT[item.autoStatus] ?? item.autoStatus}${item.autoAt ? ` · ${formatDate(item.autoAt, 'dd/MM HH:mm')}` : ''}`
    : null;

/** date null = tomorrow (the server decides, São Paulo time) */
export const useReminders = (date: string | null) =>
  useQuery({
    queryKey: [...REMINDERS_KEY, date],
    queryFn: () => api<RemindersResponse>(`/api/whatsapp/reminders${date ? `?date=${date}` : ''}`),
  });

export const useAppointmentReminder = (id: number) =>
  useQuery({ queryKey: reminderKey(id), queryFn: () => api<ReminderItem>(`/api/whatsapp/appointments/${id}/reminder`) });

export function useMarkReminderSent(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api(`/api/whatsapp/appointments/${id}/reminder-sent`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: REMINDERS_KEY });
      queryClient.invalidateQueries({ queryKey: reminderKey(id) });
    },
  });
}
