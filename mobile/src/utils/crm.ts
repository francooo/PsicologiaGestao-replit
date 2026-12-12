// CRM de leads — copy of what the app needs from shared/crm.ts (the app doesn't import @shared).
// Keep in sync with shared/crm.ts.
import { colors } from '@/theme/tokens';

export type CrmTone = 'info' | 'lavender' | 'sage' | 'sand' | 'success' | 'warning' | 'danger' | 'neutral';
export type StageKind = 'open' | 'won' | 'lost';
export type CrmModality = 'presencial' | 'online' | 'indiferente';

export const MODALITY_LABEL: Record<CrmModality, string> = { presencial: 'Presencial', online: 'Online', indiferente: 'Tanto faz' };

export const CONTACT_EVENTS = ['note', 'call', 'whatsapp', 'email', 'meeting'] as const;
export type CrmContactEvent = (typeof CONTACT_EVENTS)[number];

export const EVENT_LABEL: Record<string, string> = {
  created: 'Lead criado',
  stage_changed: 'Mudou de raia',
  note: 'Anotação',
  call: 'Ligação',
  whatsapp: 'WhatsApp',
  email: 'E-mail',
  meeting: 'Conversa / reunião',
  task_done: 'Follow-up concluído',
  edited: 'Dados alterados',
  converted: 'Virou paciente',
  lost: 'Marcado como perdido',
  reopened: 'Reaberto',
  archived: 'Arquivado',
  restored: 'Restaurado',
  anonymized: 'Dados pessoais excluídos',
};

/** Background / text colour of each tone (web: toneClasses). */
export const TONE_COLORS: Record<CrmTone, { bg: string; fg: string; dot: string }> = {
  info: { bg: colors.primarySoft, fg: colors.primary, dot: colors.primary },
  lavender: { bg: colors.lilacSoft, fg: colors.lilacInk, dot: colors.lilacInk },
  sage: { bg: colors.sageSoft, fg: colors.sageInk, dot: colors.sage },
  sand: { bg: colors.sandSoft, fg: colors.sandInk, dot: colors.sandInk },
  success: { bg: colors.successSoft, fg: colors.success, dot: colors.success },
  warning: { bg: colors.warningSoft, fg: colors.warning, dot: colors.warning },
  danger: { bg: colors.dangerSoft, fg: colors.danger, dot: colors.danger },
  neutral: { bg: colors.surfaceMuted, fg: colors.textMuted, dot: colors.textSubtle },
};
export const toneOf = (t: string) => TONE_COLORS[(t as CrmTone) in TONE_COLORS ? (t as CrmTone) : 'neutral'];

export const phoneDigits = (phone: string | null | undefined) => (phone ?? '').replace(/\D/g, '');

export function whatsappLink(phone: string | null | undefined, text?: string) {
  let d = phoneDigits(phone);
  if (!d) return null;
  if (d.length <= 11) d = `55${d}`;
  return `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

export const brl = (n: number | string | null | undefined) =>
  n === null || n === undefined || n === '' ? '' : `R$ ${Number(n).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;

export function formatDateTime(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function since(iso: string) {
  const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  const days = Math.floor(h / 24);
  return days === 1 ? '1 dia' : `${days} dias`;
}

// ---- API shapes (same as shared/crm.ts) ----

export type CrmPipeline = { id: number; name: string; position: number; isDefault: boolean; cardFields: string[]; archivedAt: string | null };
export type CrmStage = { id: number; pipelineId: number; name: string; tone: CrmTone; kind: StageKind; position: number; staleDays: number | null; archivedAt: string | null };
export type CrmTag = { id: number; name: string; tone: CrmTone; archivedAt: string | null };
export type CrmOption = { id: number; type: 'source' | 'lost_reason'; label: string; position: number; archivedAt: string | null };
export type CrmField = { id: number; pipelineId: number | null; label: string; type: string; options: string[]; required: boolean; showOnCard: boolean; position: number; archivedAt: string | null };
export type CrmSettings = { ownerUserId: number; readOnly: boolean; pipelines: CrmPipeline[]; stages: CrmStage[]; tags: CrmTag[]; options: CrmOption[]; fields: CrmField[] };
export type CrmTask = { id: number; leadId: number; title: string; dueAt: string; doneAt: string | null; createdAt: string };
export type CrmLead = {
  id: number;
  ownerUserId: number;
  pipelineId: number;
  stageId: number;
  position: number;
  name: string;
  phone: string | null;
  email: string | null;
  sourceId: number | null;
  interest: string | null;
  modality: CrmModality | null;
  estimatedValue: string | null;
  status: StageKind;
  lostReasonId: number | null;
  lostNote: string | null;
  nextActionAt: string | null;
  stageEnteredAt: string;
  customValues: Record<string, unknown>;
  patientId: number | null;
  archivedAt: string | null;
  anonymizedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tagIds: number[];
  openTasks: number;
};
export type CrmEvent = { id: number; type: string; details: Record<string, any>; userId: number | null; userName: string | null; createdAt: string };
export type CrmLeadDetail = CrmLead & { events: CrmEvent[]; tasks: CrmTask[]; patientName: string | null };
export type CrmSummary = {
  open: number;
  newThisMonth: number;
  wonThisMonth: number;
  lostThisMonth: number;
  conversionRate: number | null;
  overdueTasks: number;
  todayTasks: number;
  openValue: number;
  dueTasks: (CrmTask & { leadName: string })[];
};
