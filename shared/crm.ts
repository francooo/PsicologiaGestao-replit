// CRM de leads: constants and shapes shared by server, web (and copied by hand into
// mobile/src/utils/crm.ts — the app doesn't import @shared).

/** Card / column colours: the same palette as client/src/components/cp/status.ts (Tone). */
export const CRM_TONES = ["info", "lavender", "sage", "sand", "success", "warning", "danger", "neutral"] as const;
export type CrmTone = (typeof CRM_TONES)[number];

/** open = still working it; won = became a patient; lost = didn't go ahead (needs a reason). */
export const STAGE_KINDS = ["open", "won", "lost"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];
export const STAGE_KIND_LABEL: Record<StageKind, string> = { open: "Em andamento", won: "Ganho (virou paciente)", lost: "Perdido" };

export const OPTION_TYPES = ["source", "lost_reason"] as const;
export type CrmOptionType = (typeof OPTION_TYPES)[number];

export const FIELD_TYPES = ["text", "textarea", "number", "money", "date", "select", "multiselect", "boolean"] as const;
export type CrmFieldType = (typeof FIELD_TYPES)[number];
export const FIELD_TYPE_LABEL: Record<CrmFieldType, string> = {
  text: "Texto curto",
  textarea: "Texto longo",
  number: "Número",
  money: "Valor (R$)",
  date: "Data",
  select: "Lista (uma opção)",
  multiselect: "Lista (várias opções)",
  boolean: "Sim / Não",
};

export const MODALITIES = ["presencial", "online", "indiferente"] as const;
export type CrmModality = (typeof MODALITIES)[number];
export const MODALITY_LABEL: Record<CrmModality, string> = { presencial: "Presencial", online: "Online", indiferente: "Tanto faz" };

/** Things the card can show besides the name (pipeline.cardFields); custom fields add "field:<id>". */
export const CARD_FIELDS = ["phone", "source", "interest", "modality", "estimatedValue", "tags", "nextAction", "timeInStage"] as const;
export type CrmCardField = (typeof CARD_FIELDS)[number];
export const CARD_FIELD_LABEL: Record<CrmCardField, string> = {
  phone: "Telefone",
  source: "Origem",
  interest: "O que procura",
  modality: "Modalidade",
  estimatedValue: "Valor estimado",
  tags: "Tags",
  nextAction: "Próximo follow-up",
  timeInStage: "Tempo na raia",
};
export const DEFAULT_CARD_FIELDS: string[] = ["tags", "source", "nextAction", "timeInStage"];

/** Contact log kinds the user registers by hand (the rest are written by the system). */
export const CONTACT_EVENTS = ["note", "call", "whatsapp", "email", "meeting"] as const;
export type CrmContactEvent = (typeof CONTACT_EVENTS)[number];
export const EVENT_LABEL: Record<string, string> = {
  created: "Lead criado",
  stage_changed: "Mudou de raia",
  note: "Anotação",
  call: "Ligação",
  whatsapp: "WhatsApp",
  email: "E-mail",
  meeting: "Conversa / reunião",
  task_done: "Follow-up concluído",
  edited: "Dados alterados",
  converted: "Virou paciente",
  lost: "Marcado como perdido",
  reopened: "Reaberto",
  archived: "Arquivado",
  restored: "Restaurado",
  anonymized: "Dados pessoais excluídos",
};

export const LIMITS = {
  pipelines: 10,
  stagesPerPipeline: 12,
  tags: 40,
  options: 30,
  fields: 30,
  fieldOptions: 30,
  name: 80,
  text: 2000,
};

/** What every user starts with (created on their first visit to the CRM). */
export const DEFAULT_PIPELINE = {
  name: "Captação de pacientes",
  stages: [
    { name: "Novo contato", tone: "info", kind: "open", staleDays: 2 },
    { name: "Primeiro contato feito", tone: "lavender", kind: "open", staleDays: 5 },
    { name: "Sessão inicial agendada", tone: "sand", kind: "open", staleDays: null },
    { name: "Em decisão", tone: "warning", kind: "open", staleDays: 7 },
    { name: "Fechou", tone: "success", kind: "won", staleDays: null },
    { name: "Não seguiu", tone: "neutral", kind: "lost", staleDays: null },
  ] as { name: string; tone: CrmTone; kind: StageKind; staleDays: number | null }[],
};
/** A pipeline created later starts with these. */
export const NEW_PIPELINE_STAGES = [
  { name: "Novo contato", tone: "info", kind: "open", staleDays: null },
  { name: "Fechou", tone: "success", kind: "won", staleDays: null },
  { name: "Não seguiu", tone: "neutral", kind: "lost", staleDays: null },
] as { name: string; tone: CrmTone; kind: StageKind; staleDays: number | null }[];
export const DEFAULT_SOURCES = ["Instagram", "Indicação", "Google", "Site", "WhatsApp", "Doctoralia", "Outro"];
export const DEFAULT_LOST_REASONS = ["Valor", "Horário", "Sem retorno", "Escolheu outro profissional", "Busca convênio", "Outro"];
export const DEFAULT_TAGS: { name: string; tone: CrmTone }[] = [
  { name: "Online", tone: "info" },
  { name: "Presencial", tone: "sage" },
  { name: "Urgente", tone: "danger" },
  { name: "Casal", tone: "lavender" },
  { name: "Infantil", tone: "sand" },
];

/** Digits only, for wa.me / tel: links and duplicate checks. */
export const phoneDigits = (phone: string | null | undefined) => (phone ?? "").replace(/\D/g, "");

/** wa.me link; Brazilian numbers without the country code get 55. */
export function whatsappLink(phone: string | null | undefined, text?: string) {
  let d = phoneDigits(phone);
  if (!d) return null;
  if (d.length <= 11) d = `55${d}`;
  return `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

// ---- API shapes (what /api/crm returns) ----

export type CrmPipelineDto = { id: number; name: string; position: number; isDefault: boolean; cardFields: string[]; archivedAt: string | null };
export type CrmStageDto = { id: number; pipelineId: number; name: string; tone: CrmTone; kind: StageKind; position: number; staleDays: number | null; archivedAt: string | null };
export type CrmTagDto = { id: number; name: string; tone: CrmTone; archivedAt: string | null };
export type CrmOptionDto = { id: number; type: CrmOptionType; label: string; position: number; archivedAt: string | null };
export type CrmFieldDto = {
  id: number;
  pipelineId: number | null;
  label: string;
  type: CrmFieldType;
  options: string[];
  required: boolean;
  showOnCard: boolean;
  position: number;
  archivedAt: string | null;
};
export type CrmSettingsDto = {
  ownerUserId: number;
  readOnly: boolean;
  pipelines: CrmPipelineDto[];
  stages: CrmStageDto[];
  tags: CrmTagDto[];
  options: CrmOptionDto[];
  fields: CrmFieldDto[];
};
export type CrmTaskDto = { id: number; leadId: number; title: string; dueAt: string; doneAt: string | null; createdAt: string };
export type CrmLeadDto = {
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
  closedAt: string | null;
  customValues: Record<string, unknown>;
  patientId: number | null;
  archivedAt: string | null;
  anonymizedAt: string | null;
  createdAt: string;
  updatedAt: string;
  tagIds: number[];
  openTasks: number;
};
export type CrmEventDto = { id: number; type: string; details: Record<string, any>; userId: number | null; userName: string | null; createdAt: string };
export type CrmLeadDetailDto = CrmLeadDto & { events: CrmEventDto[]; tasks: CrmTaskDto[]; patientName: string | null };
export type CrmSummaryDto = {
  open: number;
  newThisMonth: number;
  wonThisMonth: number;
  lostThisMonth: number;
  conversionRate: number | null;
  overdueTasks: number;
  todayTasks: number;
  openValue: number;
  dueTasks: (CrmTaskDto & { leadName: string })[];
};
export type CrmMemberDto = { userId: number; fullName: string; role: string; openLeads: number };
