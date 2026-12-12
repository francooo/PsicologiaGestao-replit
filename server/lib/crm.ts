import type { Request } from "express";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import {
  companyMemberships,
  crmCustomFields,
  crmLeadEvents,
  crmLeads,
  crmLeadTags,
  crmOptions,
  crmPipelines,
  crmStages,
  crmTags,
  crmTasks,
  users,
  type CrmCustomField,
  type CrmLead,
} from "@shared/schema";
import {
  DEFAULT_CARD_FIELDS,
  DEFAULT_LOST_REASONS,
  DEFAULT_PIPELINE,
  DEFAULT_SOURCES,
  DEFAULT_TAGS,
  LIMITS,
  type CrmFieldDto,
  type CrmLeadDto,
  type CrmSettingsDto,
  type CrmSummaryDto,
  type CrmTone,
  type StageKind,
} from "@shared/crm";

// CRM de leads — who may see what:
//   * every user has their own CRM inside the clinic (owner_user_id);
//   * the clinic admin may READ anyone's CRM in the clinic (?owner=<userId>);
//   * writes are always on the caller's own CRM;
//   * anything else answers 404, so a lead id from someone else reveals nothing.
// The platform owner reads everything through /api/platform/crm (audited there).

export type CrmViewer = { companyId: number; userId: number; role: string };
export type CrmScope = CrmViewer & { ownerId: number; readOnly: boolean };

export class CrmError extends Error {
  constructor(message: string, public status = 400, public field?: string) {
    super(message);
  }
}

export function viewerOf(req: Request): CrmViewer {
  const user = req.user as { id: number; role: string };
  return { companyId: req.companyId!, userId: user.id, role: user.role };
}

async function isMember(companyId: number, userId: number) {
  const [m] = await db
    .select({ id: companyMemberships.id })
    .from(companyMemberships)
    .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.userId, userId)));
  return !!m;
}

/** Whose CRM this request reads: the caller's, or (admin only) another member's, read-only. */
export async function readScope(req: Request): Promise<CrmScope> {
  const viewer = viewerOf(req);
  const raw = req.query.owner;
  const owner = raw === undefined || raw === "" || raw === "me" ? viewer.userId : Number(raw);
  if (!Number.isInteger(owner) || owner <= 0) throw new CrmError("Pessoa inválida.", 400, "owner");
  if (owner === viewer.userId) return { ...viewer, ownerId: owner, readOnly: false };
  if (viewer.role !== "admin") throw new CrmError("Você só pode ver o seu próprio CRM.", 403);
  if (!(await isMember(viewer.companyId, owner))) throw new CrmError("Pessoa não encontrada na clínica.", 404);
  return { ...viewer, ownerId: owner, readOnly: true };
}

export const writeScope = (req: Request): CrmScope => {
  const viewer = viewerOf(req);
  return { ...viewer, ownerId: viewer.userId, readOnly: false };
};

/** Mine, in this clinic (company_id + owner_user_id) — every query on CRM data goes through this. */
export const ownedBy = (table: { companyId: any; ownerUserId: any }, scope: { companyId: number; ownerId: number }) =>
  and(eq(table.companyId, scope.companyId), eq(table.ownerUserId, scope.ownerId));

/** A lead the viewer may read (owner, or clinic admin) / write (owner only). null = 404. */
export async function loadLead(req: Request, id: number, mode: "read" | "write"): Promise<CrmLead | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const viewer = viewerOf(req);
  const [lead] = await db.select().from(crmLeads).where(and(eq(crmLeads.id, id), eq(crmLeads.companyId, viewer.companyId)));
  if (!lead) return null;
  if (lead.ownerUserId === viewer.userId) return lead;
  if (mode === "read" && viewer.role === "admin") return lead;
  return null;
}

// ---------- defaults (first visit) ----------

/** Creates the starter pipeline, sources, lost reasons and tags once per user and clinic. */
export async function ensureCrmDefaults(companyId: number, userId: number) {
  const [any] = await db
    .select({ id: crmPipelines.id })
    .from(crmPipelines)
    .where(and(eq(crmPipelines.companyId, companyId), eq(crmPipelines.ownerUserId, userId)))
    .limit(1);
  if (any) return;

  await db.transaction(async (tx) => {
    // Two tabs (or a web + app cold start) may arrive together
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`crm_defaults:${companyId}:${userId}`}))`);
    const [again] = await tx
      .select({ id: crmPipelines.id })
      .from(crmPipelines)
      .where(and(eq(crmPipelines.companyId, companyId), eq(crmPipelines.ownerUserId, userId)))
      .limit(1);
    if (again) return;

    const [pipeline] = await tx
      .insert(crmPipelines)
      .values({ companyId, ownerUserId: userId, name: DEFAULT_PIPELINE.name, position: 0, isDefault: true, cardFields: DEFAULT_CARD_FIELDS })
      .returning();
    await tx.insert(crmStages).values(
      DEFAULT_PIPELINE.stages.map((s, i) => ({ companyId, pipelineId: pipeline.id, name: s.name, tone: s.tone, kind: s.kind, staleDays: s.staleDays, position: i })),
    );
    await tx.insert(crmOptions).values([
      ...DEFAULT_SOURCES.map((label, i) => ({ companyId, ownerUserId: userId, type: "source", label, position: i })),
      ...DEFAULT_LOST_REASONS.map((label, i) => ({ companyId, ownerUserId: userId, type: "lost_reason", label, position: i })),
    ]);
    await tx.insert(crmTags).values(DEFAULT_TAGS.map((t) => ({ companyId, ownerUserId: userId, name: t.name, tone: t.tone })));
  });
}

// ---------- settings ----------

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export async function loadSettings(scope: CrmScope): Promise<CrmSettingsDto> {
  const [pipelines, tags, options, fields] = await Promise.all([
    db.select().from(crmPipelines).where(ownedBy(crmPipelines, scope)).orderBy(asc(crmPipelines.position), asc(crmPipelines.id)),
    db.select().from(crmTags).where(ownedBy(crmTags, scope)).orderBy(asc(crmTags.name)),
    db.select().from(crmOptions).where(ownedBy(crmOptions, scope)).orderBy(asc(crmOptions.position), asc(crmOptions.id)),
    db.select().from(crmCustomFields).where(ownedBy(crmCustomFields, scope)).orderBy(asc(crmCustomFields.position), asc(crmCustomFields.id)),
  ]);
  const pipelineIds = pipelines.map((p) => p.id);
  const stages = pipelineIds.length
    ? await db
        .select()
        .from(crmStages)
        .where(and(eq(crmStages.companyId, scope.companyId), inArray(crmStages.pipelineId, pipelineIds)))
        .orderBy(asc(crmStages.position), asc(crmStages.id))
    : [];
  return {
    ownerUserId: scope.ownerId,
    readOnly: scope.readOnly,
    pipelines: pipelines.map((p) => ({
      id: p.id,
      name: p.name,
      position: p.position,
      isDefault: p.isDefault,
      cardFields: Array.isArray(p.cardFields) ? p.cardFields : DEFAULT_CARD_FIELDS,
      archivedAt: iso(p.archivedAt),
    })),
    stages: stages.map((s) => ({
      id: s.id,
      pipelineId: s.pipelineId,
      name: s.name,
      tone: s.tone as CrmTone,
      kind: s.kind as StageKind,
      position: s.position,
      staleDays: s.staleDays,
      archivedAt: iso(s.archivedAt),
    })),
    tags: tags.map((t) => ({ id: t.id, name: t.name, tone: t.tone as CrmTone, archivedAt: iso(t.archivedAt) })),
    options: options.map((o) => ({ id: o.id, type: o.type as "source" | "lost_reason", label: o.label, position: o.position, archivedAt: iso(o.archivedAt) })),
    fields: fields.map(fieldDto),
  };
}

export const fieldDto = (f: CrmCustomField): CrmFieldDto => ({
  id: f.id,
  pipelineId: f.pipelineId,
  label: f.label,
  type: f.type as CrmFieldDto["type"],
  options: Array.isArray(f.options) ? f.options : [],
  required: f.required,
  showOnCard: f.showOnCard,
  position: f.position,
  archivedAt: iso(f.archivedAt),
});

/** A pipeline / stage / tag / option of the caller (any of them archived or not). */
export async function ownPipeline(scope: CrmScope, id: number) {
  const [p] = await db.select().from(crmPipelines).where(and(eq(crmPipelines.id, id), ownedBy(crmPipelines, scope)));
  return p ?? null;
}

export async function ownStage(scope: CrmScope, id: number) {
  const [row] = await db
    .select({ stage: crmStages })
    .from(crmStages)
    .innerJoin(crmPipelines, eq(crmPipelines.id, crmStages.pipelineId))
    .where(and(eq(crmStages.id, id), ownedBy(crmPipelines, scope)));
  return row?.stage ?? null;
}

export async function ownOption(scope: CrmScope, id: number, type: "source" | "lost_reason") {
  const [o] = await db.select().from(crmOptions).where(and(eq(crmOptions.id, id), eq(crmOptions.type, type), ownedBy(crmOptions, scope)));
  return o ?? null;
}

export async function ownTagIds(scope: CrmScope, ids: number[]) {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: crmTags.id })
    .from(crmTags)
    .where(and(inArray(crmTags.id, ids), ownedBy(crmTags, scope), isNull(crmTags.archivedAt)));
  return rows.map((r) => r.id);
}

// ---------- custom field values ----------

/** Checks values against the caller's fields; returns only known keys, typed. */
export async function cleanCustomValues(
  scope: CrmScope,
  pipelineId: number,
  values: Record<string, unknown> | undefined,
  previous: Record<string, unknown> = {},
) {
  const fields = await db
    .select()
    .from(crmCustomFields)
    .where(and(ownedBy(crmCustomFields, scope), isNull(crmCustomFields.archivedAt)));
  const applicable = fields.filter((f) => f.pipelineId === null || f.pipelineId === pipelineId);
  const out: Record<string, unknown> = { ...previous };
  const input = values ?? {};

  for (const f of applicable) {
    const key = String(f.id);
    if (!(key in input)) continue;
    const raw = input[key];
    const empty = raw === null || raw === undefined || raw === "" || (Array.isArray(raw) && raw.length === 0);
    if (empty) {
      delete out[key];
      continue;
    }
    const opts = Array.isArray(f.options) ? f.options : [];
    const bad = () => new CrmError(`Valor inválido em "${f.label}".`, 400, `custom.${key}`);
    switch (f.type) {
      case "text":
      case "textarea": {
        const s = String(raw).trim();
        if (s.length > LIMITS.text) throw new CrmError(`"${f.label}" passou de ${LIMITS.text} caracteres.`, 400, `custom.${key}`);
        out[key] = s;
        break;
      }
      case "number":
      case "money": {
        // "1.234,56" (pt-BR) or "1234.56"
        const txt = String(raw).trim();
        const n = typeof raw === "number" ? raw : Number(txt.includes(",") ? txt.replace(/\./g, "").replace(",", ".") : txt);
        if (!Number.isFinite(n)) throw bad();
        out[key] = f.type === "money" ? Math.round(n * 100) / 100 : n;
        break;
      }
      case "date": {
        const s = String(raw);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw bad();
        out[key] = s;
        break;
      }
      case "select": {
        const s = String(raw);
        if (!opts.includes(s)) throw bad();
        out[key] = s;
        break;
      }
      case "multiselect": {
        if (!Array.isArray(raw) || raw.some((v) => !opts.includes(String(v)))) throw bad();
        out[key] = raw.map(String);
        break;
      }
      case "boolean":
        out[key] = raw === true || raw === "true";
        break;
      default:
        throw bad();
    }
  }
  for (const f of applicable) {
    const v = out[String(f.id)];
    if (f.required && (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0))) {
      throw new CrmError(`Preencha "${f.label}".`, 400, `custom.${f.id}`);
    }
  }
  return out;
}

// ---------- leads ----------

export function leadDto(lead: CrmLead, tagIds: number[] = [], openTasks = 0): CrmLeadDto {
  return {
    id: lead.id,
    ownerUserId: lead.ownerUserId,
    pipelineId: lead.pipelineId,
    stageId: lead.stageId,
    position: lead.position,
    name: lead.name,
    phone: lead.phone,
    email: lead.email,
    sourceId: lead.sourceId,
    interest: lead.interest,
    modality: (lead.modality as CrmLeadDto["modality"]) ?? null,
    estimatedValue: lead.estimatedValue,
    status: lead.status as StageKind,
    lostReasonId: lead.lostReasonId,
    lostNote: lead.lostNote,
    nextActionAt: iso(lead.nextActionAt),
    stageEnteredAt: lead.stageEnteredAt.toISOString(),
    closedAt: iso(lead.closedAt),
    customValues: (lead.customValues as Record<string, unknown>) ?? {},
    patientId: lead.patientId,
    archivedAt: iso(lead.archivedAt),
    anonymizedAt: iso(lead.anonymizedAt),
    createdAt: lead.createdAt.toISOString(),
    updatedAt: lead.updatedAt.toISOString(),
    tagIds,
    openTasks,
  };
}

/** Tag ids and open task counts for a page of leads. */
export async function leadExtras(leadIds: number[]) {
  const tags = new Map<number, number[]>();
  const tasks = new Map<number, number>();
  if (leadIds.length === 0) return { tags, tasks };
  const [tagRows, taskRows] = await Promise.all([
    db.select().from(crmLeadTags).where(inArray(crmLeadTags.leadId, leadIds)),
    db
      .select({ leadId: crmTasks.leadId, n: sql<number>`count(*)::int` })
      .from(crmTasks)
      .where(and(inArray(crmTasks.leadId, leadIds), isNull(crmTasks.doneAt)))
      .groupBy(crmTasks.leadId),
  ]);
  for (const r of tagRows) tags.set(r.leadId, [...(tags.get(r.leadId) ?? []), r.tagId]);
  for (const r of taskRows) tasks.set(r.leadId, r.n);
  return { tags, tasks };
}

export async function logEvent(companyId: number, leadId: number, userId: number | null, type: string, details: Record<string, unknown> = {}) {
  await db.insert(crmLeadEvents).values({ companyId, leadId, userId, type, details });
}

/** next_action_at = the earliest open follow-up of the lead. */
export async function refreshNextAction(leadId: number) {
  await db.execute(sql`
    UPDATE crm_leads SET next_action_at = (
      SELECT min(due_at) FROM crm_tasks WHERE lead_id = ${leadId} AND done_at IS NULL
    ) WHERE id = ${leadId}
  `);
}

/** Position for a lead dropped before `beforeId` in a stage (or at the end). */
export async function positionIn(stageId: number, beforeId: number | null | undefined, movingId?: number) {
  const rows = await db
    .select({ id: crmLeads.id, position: crmLeads.position })
    .from(crmLeads)
    .where(and(eq(crmLeads.stageId, stageId), isNull(crmLeads.archivedAt)))
    .orderBy(asc(crmLeads.position), asc(crmLeads.id));
  const list = rows.filter((r) => r.id !== movingId);
  if (!beforeId) return (list.at(-1)?.position ?? 0) + 1024;
  const i = list.findIndex((r) => r.id === beforeId);
  if (i === -1) return (list.at(-1)?.position ?? 0) + 1024;
  const next = list[i].position;
  const prev = i > 0 ? list[i - 1].position : next - 2048;
  return (prev + next) / 2;
}

/** First open stage of a pipeline (where new leads land). */
export async function firstStage(pipelineId: number, kind: StageKind = "open") {
  const [s] = await db
    .select()
    .from(crmStages)
    .where(and(eq(crmStages.pipelineId, pipelineId), eq(crmStages.kind, kind), isNull(crmStages.archivedAt)))
    .orderBy(asc(crmStages.position), asc(crmStages.id))
    .limit(1);
  return s ?? null;
}

// ---------- summary ----------

// Brazil has had no DST since 2019: São Paulo is UTC-3
const SP_OFFSET_MS = 3 * 3600_000;
/** A moment as a UTC "timestamp without time zone" literal (how these columns are stored). */
const ts = (d: Date) => sql`${d.toISOString()}::timestamp`;
function spDayBounds(now = new Date()) {
  const local = new Date(now.getTime() - SP_OFFSET_MS);
  const dayStart = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + SP_OFFSET_MS);
  const monthStart = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) + SP_OFFSET_MS);
  return { dayStart, dayEnd: new Date(dayStart.getTime() + 86_400_000), monthStart };
}

export async function loadSummary(scope: CrmScope, pipelineId?: number): Promise<CrmSummaryDto> {
  const { dayStart, dayEnd, monthStart } = spDayBounds();
  const now = new Date();
  const leadWhere = and(ownedBy(crmLeads, scope), isNull(crmLeads.archivedAt), pipelineId ? eq(crmLeads.pipelineId, pipelineId) : undefined);

  const [[counts], dueRows] = await Promise.all([
    db
      .select({
        open: sql<number>`count(*) filter (where ${crmLeads.status} = 'open')::int`,
        newThisMonth: sql<number>`count(*) filter (where ${crmLeads.createdAt} >= ${ts(monthStart)})::int`,
        wonThisMonth: sql<number>`count(*) filter (where ${crmLeads.status} = 'won' and ${crmLeads.closedAt} >= ${ts(monthStart)})::int`,
        lostThisMonth: sql<number>`count(*) filter (where ${crmLeads.status} = 'lost' and ${crmLeads.closedAt} >= ${ts(monthStart)})::int`,
        openValue: sql<string>`coalesce(sum(${crmLeads.estimatedValue}) filter (where ${crmLeads.status} = 'open'), 0)::text`,
      })
      .from(crmLeads)
      .where(leadWhere),
    db
      .select({ task: crmTasks, leadName: crmLeads.name })
      .from(crmTasks)
      .innerJoin(crmLeads, eq(crmLeads.id, crmTasks.leadId))
      .where(
        and(
          ownedBy(crmTasks, scope),
          isNull(crmTasks.doneAt),
          isNull(crmLeads.archivedAt),
          sql`${crmTasks.dueAt} < ${ts(dayEnd)}`,
          pipelineId ? eq(crmLeads.pipelineId, pipelineId) : undefined,
        ),
      )
      .orderBy(asc(crmTasks.dueAt))
      .limit(50),
  ]);

  const overdue = dueRows.filter((r) => r.task.dueAt < now).length;
  const today = dueRows.filter((r) => r.task.dueAt >= dayStart && r.task.dueAt < dayEnd && r.task.dueAt >= now).length;
  const closed = counts.wonThisMonth + counts.lostThisMonth;
  return {
    open: counts.open,
    newThisMonth: counts.newThisMonth,
    wonThisMonth: counts.wonThisMonth,
    lostThisMonth: counts.lostThisMonth,
    conversionRate: closed > 0 ? Math.round((counts.wonThisMonth / closed) * 100) : null,
    overdueTasks: overdue,
    todayTasks: today,
    openValue: Number(counts.openValue),
    dueTasks: dueRows.slice(0, 20).map((r) => ({ ...taskDto(r.task), leadName: r.leadName })),
  };
}

export const taskDto = (t: typeof crmTasks.$inferSelect) => ({
  id: t.id,
  leadId: t.leadId,
  title: t.title,
  dueAt: t.dueAt.toISOString(),
  doneAt: iso(t.doneAt),
  createdAt: t.createdAt.toISOString(),
});

/** Clinic members with their open lead count (the admin's "CRM de: …" picker). */
export async function loadMembers(companyId: number) {
  const rows = await db
    .select({
      userId: users.id,
      fullName: users.fullName,
      role: companyMemberships.role,
      openLeads: sql<number>`(select count(*)::int from crm_leads l where l.company_id = ${companyId} and l.owner_user_id = ${users.id} and l.status = 'open' and l.archived_at is null)`,
    })
    .from(companyMemberships)
    .innerJoin(users, eq(users.id, companyMemberships.userId))
    .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.status, "active")))
    .orderBy(asc(users.fullName));
  return rows;
}
