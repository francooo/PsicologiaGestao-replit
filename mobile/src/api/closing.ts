import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api } from './client';

// Fechamento do mês. Same API as the web (server/routes/monthly-closing.ts): for each patient the
// month's sessions and missed sessions, what is owed, the WhatsApp charge and "Recebi", which books
// the income in the Financeiro. Changing a day's status and "Fechar mês" stay on the web.

export type DayKind = 'done' | 'missed' | 'missed_notice' | 'to_confirm' | 'upcoming';

export interface ClosingDay {
  appointmentId: number;
  date: string;
  startTime: string;
  status: string;
  kind: DayKind;
  price: number;
}

export interface ClosingCharge {
  id: number;
  status: 'open' | 'charged' | 'paid';
  amount: number;
  chargedAt: string | null;
  paidAt: string | null;
  paidMethod: string | null;
}

export interface ClosingRow {
  key: string;
  patientId: number;
  patientName: string;
  psychologistId: number;
  psychologistName: string;
  payer: { name: string; isGuardian: boolean };
  days: ClosingDay[];
  sessionsCount: number;
  chargedMissedCount: number;
  noticeMissedCount: number;
  toConfirmCount: number;
  upcomingCount: number;
  amount: number;
  forecast: number;
  charge: ClosingCharge | null;
  changedAfterPaid: boolean;
}

export interface ClosingResponse {
  month: string;
  totals: { sessionsDone: number; chargedMissed: number; toConfirm: number; total: number; received: number; toReceive: number; forecast: number };
  rows: ClosingRow[];
  unmatched: { patientName: string; psychologistName: string; issue: string; count: number }[];
  missingPix: boolean;
}

export interface ChargeMessage {
  payerName: string;
  payerIsGuardian: boolean;
  phoneDisplay: string | null;
  phoneIssue: string | null;
  pixKey: string | null;
  amount: number;
  message: string;
}

type Pair = { month: string; psychologistId: number; patientId: number };

export const CLOSING_KEY = ['/api/monthly-closing'];

export const DAY_LABEL: Record<DayKind, string> = {
  done: 'Realizada',
  missed: 'Faltou sem aviso (cobrada)',
  missed_notice: 'Faltou com aviso (não cobrada)',
  to_confirm: 'A confirmar',
  upcoming: 'Agendada',
};

export const PAY_METHODS = [
  { label: 'Pix', value: 'pix' },
  { label: 'Dinheiro', value: 'dinheiro' },
  { label: 'Cartão', value: 'cartao' },
  { label: 'Transferência', value: 'transferencia' },
  { label: 'Outro', value: 'outro' },
] as const;

export const useClosing = (month: string, psychologistId: number | null) =>
  useQuery({
    queryKey: [...CLOSING_KEY, month, psychologistId],
    queryFn: () => api<ClosingResponse>('/api/monthly-closing', { query: { month, psychologistId } }),
  });

export const useChargeMessage = (p: Pair) =>
  useQuery({
    queryKey: [...CLOSING_KEY, 'message', p.month, p.psychologistId, p.patientId],
    queryFn: () => api<ChargeMessage>('/api/monthly-closing/message', { query: p }),
    gcTime: 0,
  });

function useClosingMutation<V>(path: string, alsoTransactions = false) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: V) => api(path, { method: 'POST', body: v }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CLOSING_KEY });
      if (alsoTransactions) queryClient.invalidateQueries({ queryKey: ['/api/transactions'] });
    },
  });
}

export const useMarkCharged = () => useClosingMutation<Pair>('/api/monthly-closing/charged');
export const useMarkPaid = () => useClosingMutation<Pair & { paidAt: string; method: string }>('/api/monthly-closing/paid', true);
export const useUndoPaid = () => useClosingMutation<Pair>('/api/monthly-closing/undo-paid', true);

export function rowSummary(r: Pick<ClosingRow, 'sessionsCount' | 'chargedMissedCount' | 'noticeMissedCount' | 'toConfirmCount' | 'upcomingCount'>) {
  const parts: string[] = [];
  if (r.sessionsCount) parts.push(`${r.sessionsCount} ${r.sessionsCount === 1 ? 'sessão' : 'sessões'}`);
  if (r.chargedMissedCount) parts.push(`${r.chargedMissedCount} ${r.chargedMissedCount === 1 ? 'falta sem aviso' : 'faltas sem aviso'}`);
  if (r.noticeMissedCount) parts.push(`${r.noticeMissedCount} ${r.noticeMissedCount === 1 ? 'falta avisada' : 'faltas avisadas'}`);
  if (r.toConfirmCount) parts.push(`${r.toConfirmCount} a confirmar`);
  if (r.upcomingCount) parts.push(`${r.upcomingCount} ${r.upcomingCount === 1 ? 'agendada' : 'agendadas'}`);
  if (parts.length <= 1) return parts.join('') || 'Nenhuma sessão';
  return `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`;
}
