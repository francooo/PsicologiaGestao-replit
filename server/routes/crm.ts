import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  crmCustomFields,
  crmLeadEvents,
  crmLeads,
  crmLeadTags,
  crmOptions,
  crmPipelines,
  crmStages,
  crmTags,
  crmTasks,
  patients,
  users,
  type CrmLead,
} from "@shared/schema";
import {
  CARD_FIELDS,
  CONTACT_EVENTS,
  CRM_TONES,
  FIELD_TYPES,
  LIMITS,
  MODALITIES,
  NEW_PIPELINE_STAGES,
  OPTION_TYPES,
  STAGE_KINDS,
  phoneDigits,
} from "@shared/crm";
import { requireAuth, requireCompany } from "../middleware/auth-guards";
import {
  CrmError,
  cleanCustomValues,
  ensureCrmDefaults,
  fieldDto,
  firstStage,
  leadDto,
  leadExtras,
  loadLead,
  loadMembers,
  loadSettings,
  loadSummary,
  logEvent,
  ownedBy,
  ownOption,
  ownPipeline,
  ownStage,
  ownTagIds,
  positionIn,
  readScope,
  refreshNextAction,
  taskDto,
  viewerOf,
  writeScope,
  type CrmScope,
} from "../lib/crm";
import { createPatientForCompany, isPatientOwned, PatientCreateError } from "../lib/patients";
import { storage } from "../storage";

// Mounted at /api/crm — CRM de leads (shared/crm.ts, server/lib/crm.ts). Available on every plan.
// Reads take ?owner=<userId> (clinic admin only, read-only); writes always act on the caller's CRM.
const router = Router();
router.use(requireAuth, requireCompany);

type Handler = (req: Request, res: Response) => Promise<unknown>;
const h = (label: string, fn: Handler) => async (req: Request, res: Response) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error instanceof CrmError || error instanceof PatientCreateError) {
      return res.status(error.status).json({ message: error.message, field: error.field });
    }
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      return res.status(400).json({ message: issue.message, field: issue.path.join(".") || undefined });
    }
    console.error(`crm ${label}:`, error);
    res.status(500).json({ message: "Não foi possível concluir agora. Tente de novo." });
  }
};

const notFound = () => new CrmError("Não encontrado.", 404);
const id = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw notFound();
  return n;
};

const name = (label: string) =>
  z.string({ required_error: `Informe ${label}.` }).trim().min(1, `Informe ${label}.`).max(LIMITS.name, `Use até ${LIMITS.name} caracteres.`);
const tone = z.enum(CRM_TONES, { errorMap: () => ({ message: "Cor inválida." }) });
const idList = z.array(z.number().int().positive()).max(200);

// ================= settings =================

router.get(
  "/settings",
  h("settings", async (req, res) => {
    const scope = await readScope(req);
    if (!scope.readOnly) await ensureCrmDefaults(scope.companyId, scope.ownerId);
    res.json(await loadSettings(scope));
  }),
);

router.get(
  "/members",
  h("members", async (req, res) => {
    const viewer = viewerOf(req);
    if (viewer.role !== "admin") throw new CrmError("Só a administração da clínica vê o CRM das outras pessoas.", 403);
    res.json(await loadMembers(viewer.companyId));
  }),
);

// ---- pipelines ----

router.post(
  "/pipelines",
  h("pipeline create", async (req, res) => {
    const scope = writeScope(req);
    const body = z.object({ name: name("o nome do funil") }).parse(req.body);
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(crmPipelines).where(and(ownedBy(crmPipelines, scope), isNull(crmPipelines.archivedAt)));
    if (n >= LIMITS.pipelines) throw new CrmError(`Você já tem ${LIMITS.pipelines} funis ativos. Arquive um antes.`, 400, "name");
    const pipeline = await db.transaction(async (tx) => {
      const [p] = await tx
        .insert(crmPipelines)
        .values({ companyId: scope.companyId, ownerUserId: scope.ownerId, name: body.name, position: n, cardFields: ["tags", "source", "nextAction", "timeInStage"] })
        .returning();
      await tx.insert(crmStages).values(
        NEW_PIPELINE_STAGES.map((s, i) => ({ companyId: scope.companyId, pipelineId: p.id, name: s.name, tone: s.tone, kind: s.kind, staleDays: s.staleDays, position: i })),
      );
      return p;
    });
    res.status(201).json({ id: pipeline.id });
  }),
);

router.patch(
  "/pipelines/:id",
  h("pipeline update", async (req, res) => {
    const scope = writeScope(req);
    const pipeline = await ownPipeline(scope, id(req.params.id));
    if (!pipeline) throw notFound();
    const body = z
      .object({
        name: name("o nome do funil").optional(),
        isDefault: z.literal(true).optional(),
        cardFields: z
          .array(z.string().refine((f) => (CARD_FIELDS as readonly string[]).includes(f) || /^field:\d+$/.test(f), "Campo do cartão inválido."))
          .max(20)
          .optional(),
      })
      .parse(req.body);
    if (body.isDefault) {
      if (pipeline.archivedAt) throw new CrmError("Restaure o funil antes de torná-lo o principal.");
      await db.update(crmPipelines).set({ isDefault: false }).where(ownedBy(crmPipelines, scope));
    }
    await db
      .update(crmPipelines)
      .set({ ...(body.name ? { name: body.name } : {}), ...(body.isDefault ? { isDefault: true } : {}), ...(body.cardFields ? { cardFields: body.cardFields } : {}) })
      .where(eq(crmPipelines.id, pipeline.id));
    res.json({ ok: true });
  }),
);

router.patch(
  "/pipelines-order",
  h("pipeline reorder", async (req, res) => {
    const scope = writeScope(req);
    const { ids } = z.object({ ids: idList }).parse(req.body);
    await reorder(ids, async (pid, position) =>
      db.update(crmPipelines).set({ position }).where(and(eq(crmPipelines.id, pid), ownedBy(crmPipelines, scope))),
    );
    res.json({ ok: true });
  }),
);

// ---- stages ----

const stageBody = z.object({
  name: name("o nome da raia"),
  tone: tone.default("info"),
  kind: z.enum(STAGE_KINDS).default("open"),
  staleDays: z.number().int().min(1, "Use de 1 a 365 dias.").max(365, "Use de 1 a 365 dias.").nullable().default(null),
});

router.post(
  "/stages",
  h("stage create", async (req, res) => {
    const scope = writeScope(req);
    const body = stageBody.extend({ pipelineId: z.number().int().positive() }).parse(req.body);
    const pipeline = await ownPipeline(scope, body.pipelineId);
    if (!pipeline) throw notFound();
    const [{ n, maxPos }] = await db
      .select({ n: sql<number>`count(*)::int`, maxPos: sql<number>`coalesce(max(${crmStages.position}), -1)::int` })
      .from(crmStages)
      .where(and(eq(crmStages.pipelineId, pipeline.id), isNull(crmStages.archivedAt)));
    if (n >= LIMITS.stagesPerPipeline) throw new CrmError(`Um funil aceita até ${LIMITS.stagesPerPipeline} raias.`, 400, "name");
    const [stage] = await db
      .insert(crmStages)
      .values({ companyId: scope.companyId, pipelineId: pipeline.id, name: body.name, tone: body.tone, kind: body.kind, staleDays: body.staleDays, position: maxPos + 1 })
      .returning({ id: crmStages.id });
    res.status(201).json(stage);
  }),
);

router.patch(
  "/stages/:id",
  h("stage update", async (req, res) => {
    const scope = writeScope(req);
    const stage = await ownStage(scope, id(req.params.id));
    if (!stage) throw notFound();
    const body = stageBody.partial().parse(req.body);
    if (body.kind && body.kind !== stage.kind) {
      const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(crmLeads).where(and(eq(crmLeads.stageId, stage.id), isNull(crmLeads.archivedAt)));
      if (n > 0) throw new CrmError("Mova os leads desta raia antes de mudar o tipo dela.", 400, "kind");
      if (stage.kind === "open") await assertAnotherOpenStage(stage.pipelineId, stage.id);
    }
    await db.update(crmStages).set(body).where(eq(crmStages.id, stage.id));
    res.json({ ok: true });
  }),
);

router.patch(
  "/stages-order",
  h("stage reorder", async (req, res) => {
    const scope = writeScope(req);
    const { pipelineId, ids } = z.object({ pipelineId: z.number().int().positive(), ids: idList }).parse(req.body);
    if (!(await ownPipeline(scope, pipelineId))) throw notFound();
    await reorder(ids, async (sid, position) =>
      db.update(crmStages).set({ position }).where(and(eq(crmStages.id, sid), eq(crmStages.pipelineId, pipelineId))),
    );
    res.json({ ok: true });
  }),
);

async function assertAnotherOpenStage(pipelineId: number, exceptId: number) {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(crmStages)
    .where(and(eq(crmStages.pipelineId, pipelineId), eq(crmStages.kind, "open"), isNull(crmStages.archivedAt), ne(crmStages.id, exceptId)));
  if (n === 0) throw new CrmError("O funil precisa de pelo menos uma raia em andamento.");
}

/** Archive a stage; its leads go to another stage of the same pipeline first. */
router.post(
  "/stages/:id/archive",
  h("stage archive", async (req, res) => {
    const scope = writeScope(req);
    const stage = await ownStage(scope, id(req.params.id));
    if (!stage) throw notFound();
    if (stage.kind === "open") await assertAnotherOpenStage(stage.pipelineId, stage.id);
    const { moveToStageId } = z.object({ moveToStageId: z.number().int().positive().nullable().optional() }).parse(req.body ?? {});
    const leads = await db.select({ id: crmLeads.id }).from(crmLeads).where(eq(crmLeads.stageId, stage.id));
    if (leads.length > 0) {
      if (!moveToStageId) throw new CrmError("Escolha para qual raia vão os leads desta.", 400, "moveToStageId");
      const target = await ownStage(scope, moveToStageId);
      if (!target || target.pipelineId !== stage.pipelineId || target.archivedAt || target.id === stage.id) {
        throw new CrmError("Raia de destino inválida.", 400, "moveToStageId");
      }
      if (target.kind === "lost") throw new CrmError("Leads perdidos precisam de motivo: escolha uma raia em andamento ou de ganho.", 400, "moveToStageId");
      await db.transaction(async (tx) => {
        let pos = await positionIn(target.id, null);
        for (const l of leads) {
          await tx
            .update(crmLeads)
            .set({ stageId: target.id, position: pos, status: target.kind, stageEnteredAt: new Date(), updatedAt: new Date(), ...(target.kind === "won" ? { closedAt: new Date() } : { closedAt: null, lostReasonId: null }) })
            .where(eq(crmLeads.id, l.id));
          await tx.insert(crmLeadEvents).values({
            companyId: scope.companyId,
            leadId: l.id,
            userId: scope.userId,
            type: "stage_changed",
            details: { from: stage.name, to: target.name, reason: "Raia arquivada" },
          });
          pos += 1024;
        }
      });
    }
    await db.update(crmStages).set({ archivedAt: new Date() }).where(eq(crmStages.id, stage.id));
    res.json({ ok: true, moved: leads.length });
  }),
);

router.post(
  "/stages/:id/restore",
  h("stage restore", async (req, res) => {
    const scope = writeScope(req);
    const stage = await ownStage(scope, id(req.params.id));
    if (!stage) throw notFound();
    await db.update(crmStages).set({ archivedAt: null }).where(eq(crmStages.id, stage.id));
    res.json({ ok: true });
  }),
);

// ---- tags / options / fields ----

router.post(
  "/tags",
  h("tag create", async (req, res) => {
    const scope = writeScope(req);
    const body = z.object({ name: name("o nome da tag"), tone: tone.default("info") }).parse(req.body);
    await assertUnder(crmTags, scope, LIMITS.tags, "tags ativas", "name");
    await assertUniqueName(
      db.select({ id: crmTags.id }).from(crmTags).where(and(ownedBy(crmTags, scope), isNull(crmTags.archivedAt), sql`lower(${crmTags.name}) = lower(${body.name})`)),
      "Já existe uma tag com esse nome.",
    );
    const [tag] = await db.insert(crmTags).values({ companyId: scope.companyId, ownerUserId: scope.ownerId, ...body }).returning({ id: crmTags.id });
    res.status(201).json(tag);
  }),
);

router.patch(
  "/tags/:id",
  h("tag update", async (req, res) => {
    const scope = writeScope(req);
    const body = z.object({ name: name("o nome da tag").optional(), tone: tone.optional() }).parse(req.body);
    const done = await db.update(crmTags).set(body).where(and(eq(crmTags.id, id(req.params.id)), ownedBy(crmTags, scope))).returning({ id: crmTags.id });
    if (done.length === 0) throw notFound();
    res.json({ ok: true });
  }),
);

router.post(
  "/options",
  h("option create", async (req, res) => {
    const scope = writeScope(req);
    const body = z.object({ type: z.enum(OPTION_TYPES), label: name("o nome") }).parse(req.body);
    const [{ n, maxPos }] = await db
      .select({ n: sql<number>`count(*) filter (where ${crmOptions.archivedAt} is null)::int`, maxPos: sql<number>`coalesce(max(${crmOptions.position}), -1)::int` })
      .from(crmOptions)
      .where(and(ownedBy(crmOptions, scope), eq(crmOptions.type, body.type)));
    if (n >= LIMITS.options) throw new CrmError(`Limite de ${LIMITS.options} itens nesta lista.`, 400, "label");
    await assertUniqueName(
      db
        .select({ id: crmOptions.id })
        .from(crmOptions)
        .where(and(ownedBy(crmOptions, scope), eq(crmOptions.type, body.type), isNull(crmOptions.archivedAt), sql`lower(${crmOptions.label}) = lower(${body.label})`)),
      "Esse item já existe na lista.",
      "label",
    );
    const [o] = await db
      .insert(crmOptions)
      .values({ companyId: scope.companyId, ownerUserId: scope.ownerId, type: body.type, label: body.label, position: maxPos + 1 })
      .returning({ id: crmOptions.id });
    res.status(201).json(o);
  }),
);

router.patch(
  "/options/:id",
  h("option update", async (req, res) => {
    const scope = writeScope(req);
    const body = z.object({ label: name("o nome") }).parse(req.body);
    const done = await db.update(crmOptions).set(body).where(and(eq(crmOptions.id, id(req.params.id)), ownedBy(crmOptions, scope))).returning({ id: crmOptions.id });
    if (done.length === 0) throw notFound();
    res.json({ ok: true });
  }),
);

router.patch(
  "/options-order",
  h("option reorder", async (req, res) => {
    const scope = writeScope(req);
    const { ids } = z.object({ ids: idList }).parse(req.body);
    await reorder(ids, async (oid, position) => db.update(crmOptions).set({ position }).where(and(eq(crmOptions.id, oid), ownedBy(crmOptions, scope))));
    res.json({ ok: true });
  }),
);

const fieldBody = z
  .object({
    label: name("o nome do campo"),
    type: z.enum(FIELD_TYPES),
    options: z.array(z.string().trim().min(1).max(LIMITS.name)).max(LIMITS.fieldOptions).default([]),
    required: z.boolean().default(false),
    showOnCard: z.boolean().default(false),
    pipelineId: z.number().int().positive().nullable().default(null),
  })
  .refine((f) => !["select", "multiselect"].includes(f.type) || f.options.length > 0, { message: "Informe ao menos uma opção da lista.", path: ["options"] });

router.post(
  "/fields",
  h("field create", async (req, res) => {
    const scope = writeScope(req);
    const body = fieldBody.parse(req.body);
    if (body.pipelineId && !(await ownPipeline(scope, body.pipelineId))) throw new CrmError("Funil inválido.", 400, "pipelineId");
    await assertUnder(crmCustomFields, scope, LIMITS.fields, "campos ativos", "label");
    const [{ maxPos }] = await db
      .select({ maxPos: sql<number>`coalesce(max(${crmCustomFields.position}), -1)::int` })
      .from(crmCustomFields)
      .where(ownedBy(crmCustomFields, scope));
    const [f] = await db
      .insert(crmCustomFields)
      .values({ companyId: scope.companyId, ownerUserId: scope.ownerId, ...body, options: Array.from(new Set(body.options)), position: maxPos + 1 })
      .returning();
    res.status(201).json(fieldDto(f));
  }),
);

router.patch(
  "/fields/:id",
  h("field update", async (req, res) => {
    const scope = writeScope(req);
    const [field] = await db.select().from(crmCustomFields).where(and(eq(crmCustomFields.id, id(req.params.id)), ownedBy(crmCustomFields, scope)));
    if (!field) throw notFound();
    // The type stays: changing it would invalidate the values already saved
    const body = z
      .object({
        label: name("o nome do campo").optional(),
        options: z.array(z.string().trim().min(1).max(LIMITS.name)).max(LIMITS.fieldOptions).optional(),
        required: z.boolean().optional(),
        showOnCard: z.boolean().optional(),
        pipelineId: z.number().int().positive().nullable().optional(),
      })
      .parse(req.body);
    if (body.pipelineId && !(await ownPipeline(scope, body.pipelineId))) throw new CrmError("Funil inválido.", 400, "pipelineId");
    if (body.options && ["select", "multiselect"].includes(field.type) && body.options.length === 0) {
      throw new CrmError("Informe ao menos uma opção da lista.", 400, "options");
    }
    await db
      .update(crmCustomFields)
      .set({ ...body, ...(body.options ? { options: Array.from(new Set(body.options)) } : {}) })
      .where(eq(crmCustomFields.id, field.id));
    res.json({ ok: true });
  }),
);

router.patch(
  "/fields-order",
  h("field reorder", async (req, res) => {
    const scope = writeScope(req);
    const { ids } = z.object({ ids: idList }).parse(req.body);
    await reorder(ids, async (fid, position) =>
      db.update(crmCustomFields).set({ position }).where(and(eq(crmCustomFields.id, fid), ownedBy(crmCustomFields, scope))),
    );
    res.json({ ok: true });
  }),
);

/** Archive / restore pipelines, tags, options and fields (never deleted). */
const ARCHIVABLE = { pipelines: crmPipelines, tags: crmTags, options: crmOptions, fields: crmCustomFields } as const;
router.post(
  "/:kind(pipelines|tags|options|fields)/:id/:action(archive|restore)",
  h("archive", async (req, res) => {
    const scope = writeScope(req);
    const kind = req.params.kind as keyof typeof ARCHIVABLE;
    const table = ARCHIVABLE[kind];
    const rowId = id(req.params.id);
    const archive = req.params.action === "archive";
    if (kind === "pipelines" && archive) {
      const p = await ownPipeline(scope, rowId);
      if (!p) throw notFound();
      const [{ n }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(crmPipelines)
        .where(and(ownedBy(crmPipelines, scope), isNull(crmPipelines.archivedAt), ne(crmPipelines.id, rowId)));
      if (n === 0) throw new CrmError("Você precisa de pelo menos um funil ativo.");
      if (p.isDefault) {
        // The next active pipeline becomes the main one
        const [next] = await db
          .select({ id: crmPipelines.id })
          .from(crmPipelines)
          .where(and(ownedBy(crmPipelines, scope), isNull(crmPipelines.archivedAt), ne(crmPipelines.id, rowId)))
          .orderBy(asc(crmPipelines.position))
          .limit(1);
        await db.update(crmPipelines).set({ isDefault: false }).where(eq(crmPipelines.id, rowId));
        await db.update(crmPipelines).set({ isDefault: true }).where(eq(crmPipelines.id, next.id));
      }
    }
    const done = await db
      .update(table)
      .set({ archivedAt: archive ? new Date() : null })
      .where(and(eq(table.id, rowId), ownedBy(table, scope)))
      .returning({ id: table.id });
    if (done.length === 0) throw notFound();
    res.json({ ok: true });
  }),
);

async function reorder(ids: number[], update: (id: number, position: number) => Promise<unknown>) {
  for (let i = 0; i < ids.length; i++) await update(ids[i], i);
}

async function assertUnder(table: typeof crmTags | typeof crmCustomFields, scope: CrmScope, limit: number, what: string, field: string) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(table).where(and(ownedBy(table, scope), isNull(table.archivedAt)));
  if (n >= limit) throw new CrmError(`Limite de ${limit} ${what}. Arquive alguma antes.`, 400, field);
}

async function assertUniqueName(query: Promise<{ id: number }[]>, message: string, field = "name") {
  if ((await query).length > 0) throw new CrmError(message, 400, field);
}

// ================= leads =================

router.get(
  "/summary",
  h("summary", async (req, res) => {
    const scope = await readScope(req);
    const pipelineId = req.query.pipelineId ? id(req.query.pipelineId) : undefined;
    res.json(await loadSummary(scope, pipelineId));
  }),
);

router.get(
  "/leads",
  h("leads", async (req, res) => {
    const scope = await readScope(req);
    const q = z
      .object({
        pipelineId: z.coerce.number().int().positive().optional(),
        q: z.string().trim().max(80).optional(),
        tagIds: z.string().regex(/^\d+(,\d+)*$/).optional(),
        sourceId: z.coerce.number().int().positive().optional(),
        status: z.enum(STAGE_KINDS).optional(),
        overdue: z.enum(["1"]).optional(),
        archived: z.enum(["1"]).optional(),
      })
      .parse(req.query);

    const conds = [ownedBy(crmLeads, scope), q.archived ? isNotNull(crmLeads.archivedAt) : isNull(crmLeads.archivedAt)];
    if (q.pipelineId) conds.push(eq(crmLeads.pipelineId, q.pipelineId));
    if (q.sourceId) conds.push(eq(crmLeads.sourceId, q.sourceId));
    if (q.status) conds.push(eq(crmLeads.status, q.status));
    if (q.overdue) conds.push(sql`${crmLeads.nextActionAt} < now() at time zone 'UTC'`);
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const digits = phoneDigits(q.q);
      conds.push(
        or(
          ilike(crmLeads.name, like),
          ilike(crmLeads.email, like),
          ilike(crmLeads.interest, like),
          digits.length >= 4 ? sql`regexp_replace(coalesce(${crmLeads.phone}, ''), '\\D', '', 'g') like ${`%${digits}%`}` : undefined,
        ),
      );
    }
    if (q.tagIds) {
      const tagIds = q.tagIds.split(",").map(Number);
      conds.push(sql`exists (select 1 from crm_lead_tags t where t.lead_id = ${crmLeads.id} and t.tag_id in (${sql.join(tagIds.map((t) => sql`${t}`), sql`, `)}))`);
    }

    const rows = await db
      .select()
      .from(crmLeads)
      .where(and(...conds))
      .orderBy(asc(crmLeads.position), asc(crmLeads.id))
      .limit(1000);
    const { tags, tasks } = await leadExtras(rows.map((r) => r.id));
    res.json(rows.map((l) => leadDto(l, tags.get(l.id) ?? [], tasks.get(l.id) ?? 0)));
  }),
);

router.get(
  "/leads/:id",
  h("lead", async (req, res) => {
    const lead = await loadLead(req, id(req.params.id), "read");
    if (!lead) throw notFound();
    res.json(await leadDetail(lead));
  }),
);

async function leadDetail(lead: CrmLead) {
  const [{ tags, tasks }, events, taskRows, patient] = await Promise.all([
    leadExtras([lead.id]),
    db
      .select({ event: crmLeadEvents, userName: users.fullName })
      .from(crmLeadEvents)
      .leftJoin(users, eq(users.id, crmLeadEvents.userId))
      .where(eq(crmLeadEvents.leadId, lead.id))
      .orderBy(desc(crmLeadEvents.createdAt), desc(crmLeadEvents.id))
      .limit(200),
    db.select().from(crmTasks).where(eq(crmTasks.leadId, lead.id)).orderBy(asc(crmTasks.doneAt), asc(crmTasks.dueAt)),
    lead.patientId
      ? db.select({ fullName: patients.fullName }).from(patients).where(and(eq(patients.id, lead.patientId), eq(patients.companyId, lead.companyId)))
      : Promise.resolve([]),
  ]);
  return {
    ...leadDto(lead, tags.get(lead.id) ?? [], tasks.get(lead.id) ?? 0),
    events: events.map((e) => ({
      id: e.event.id,
      type: e.event.type,
      details: (e.event.details as Record<string, unknown>) ?? {},
      userId: e.event.userId,
      userName: e.userName,
      createdAt: e.event.createdAt.toISOString(),
    })),
    tasks: taskRows.map(taskDto),
    patientName: patient[0]?.fullName ?? null,
  };
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use até ${max} caracteres.`)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

const leadFields = {
  name: name("o nome"),
  phone: optionalText(30),
  email: z
    .string()
    .trim()
    .max(120)
    .nullable()
    .optional()
    .transform((v) => (v ? v.toLowerCase() : null))
    .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "E-mail inválido."),
  sourceId: z.number().int().positive().nullable().optional(),
  interest: optionalText(500),
  modality: z.enum(MODALITIES).nullable().optional(),
  estimatedValue: z.number().min(0, "Valor inválido.").max(10_000_000, "Valor inválido.").nullable().optional(),
  tagIds: idList.optional(),
  customValues: z.record(z.unknown()).optional(),
};

router.post(
  "/leads",
  h("lead create", async (req, res) => {
    const scope = writeScope(req);
    await ensureCrmDefaults(scope.companyId, scope.ownerId);
    const body = z
      .object({
        ...leadFields,
        pipelineId: z.number().int().positive().optional(),
        stageId: z.number().int().positive().optional(),
        task: z.object({ title: name("o follow-up"), dueAt: z.coerce.date() }).optional(),
        note: optionalText(LIMITS.text),
      })
      .parse(req.body);

    // Pipeline: the one asked for, else the main one
    let pipelineId = body.pipelineId;
    if (pipelineId) {
      const p = await ownPipeline(scope, pipelineId);
      if (!p || p.archivedAt) throw new CrmError("Funil inválido.", 400, "pipelineId");
    } else {
      const [p] = await db
        .select({ id: crmPipelines.id })
        .from(crmPipelines)
        .where(and(ownedBy(crmPipelines, scope), isNull(crmPipelines.archivedAt)))
        .orderBy(desc(crmPipelines.isDefault), asc(crmPipelines.position))
        .limit(1);
      if (!p) throw new CrmError("Crie um funil antes.");
      pipelineId = p.id;
    }
    let stage = body.stageId ? await ownStage(scope, body.stageId) : await firstStage(pipelineId);
    if (!stage || stage.pipelineId !== pipelineId || stage.archivedAt) throw new CrmError("Raia inválida.", 400, "stageId");
    if (stage.kind === "lost") throw new CrmError("Um lead novo não pode começar como perdido.", 400, "stageId");

    if (body.sourceId && !(await ownOption(scope, body.sourceId, "source"))) throw new CrmError("Origem inválida.", 400, "sourceId");
    const tagIds = await ownTagIds(scope, body.tagIds ?? []);
    const customValues = await cleanCustomValues(scope, pipelineId, body.customValues);
    const position = await positionIn(stage.id, null);
    const now = new Date();

    const lead = await db.transaction(async (tx) => {
      const [l] = await tx
        .insert(crmLeads)
        .values({
          companyId: scope.companyId,
          ownerUserId: scope.ownerId,
          pipelineId: pipelineId!,
          stageId: stage!.id,
          position,
          name: body.name,
          phone: body.phone ?? null,
          email: body.email ?? null,
          sourceId: body.sourceId ?? null,
          interest: body.interest ?? null,
          modality: body.modality ?? null,
          estimatedValue: body.estimatedValue != null ? body.estimatedValue.toFixed(2) : null,
          status: stage!.kind,
          closedAt: stage!.kind === "won" ? now : null,
          customValues,
          stageEnteredAt: now,
        })
        .returning();
      if (tagIds.length) await tx.insert(crmLeadTags).values(tagIds.map((tagId) => ({ leadId: l.id, tagId })));
      await tx.insert(crmLeadEvents).values({ companyId: scope.companyId, leadId: l.id, userId: scope.userId, type: "created", details: { stage: stage!.name } });
      if (body.note) await tx.insert(crmLeadEvents).values({ companyId: scope.companyId, leadId: l.id, userId: scope.userId, type: "note", details: { text: body.note } });
      if (body.task) {
        await tx.insert(crmTasks).values({ companyId: scope.companyId, ownerUserId: scope.ownerId, leadId: l.id, title: body.task.title, dueAt: body.task.dueAt });
      }
      return l;
    });
    if (body.task) await refreshNextAction(lead.id);
    const [fresh] = await db.select().from(crmLeads).where(eq(crmLeads.id, lead.id));
    res.status(201).json(leadDto(fresh, tagIds, body.task ? 1 : 0));
  }),
);

const EDIT_LABEL: Record<string, string> = {
  name: "Nome",
  phone: "Telefone",
  email: "E-mail",
  sourceId: "Origem",
  interest: "O que procura",
  modality: "Modalidade",
  estimatedValue: "Valor estimado",
  tagIds: "Tags",
  customValues: "Campos personalizados",
};

router.patch(
  "/leads/:id",
  h("lead update", async (req, res) => {
    const scope = writeScope(req);
    const lead = await loadLead(req, id(req.params.id), "write");
    if (!lead) throw notFound();
    if (lead.anonymizedAt) throw new CrmError("Os dados deste lead foram excluídos.");
    const body = z.object(leadFields).partial().parse(req.body);
    if (body.sourceId && !(await ownOption(scope, body.sourceId, "source"))) throw new CrmError("Origem inválida.", 400, "sourceId");

    const set: Partial<typeof crmLeads.$inferInsert> = { updatedAt: new Date() };
    const changed: string[] = [];
    const take = <K extends keyof typeof set>(key: K, value: (typeof set)[K], before: unknown) => {
      if (value === undefined) return;
      if ((value ?? null) !== (before ?? null)) changed.push(EDIT_LABEL[key as string] ?? String(key));
      set[key] = value;
    };
    take("name", body.name, lead.name);
    take("phone", body.phone, lead.phone);
    take("email", body.email, lead.email);
    take("sourceId", body.sourceId, lead.sourceId);
    take("interest", body.interest, lead.interest);
    take("modality", body.modality, lead.modality);
    if (body.estimatedValue !== undefined) take("estimatedValue", body.estimatedValue === null ? null : body.estimatedValue.toFixed(2), lead.estimatedValue);
    if (body.customValues) {
      const next = await cleanCustomValues(scope, lead.pipelineId, body.customValues, (lead.customValues as Record<string, unknown>) ?? {});
      if (JSON.stringify(next) !== JSON.stringify(lead.customValues ?? {})) changed.push(EDIT_LABEL.customValues);
      set.customValues = next;
    }

    await db.transaction(async (tx) => {
      await tx.update(crmLeads).set(set).where(eq(crmLeads.id, lead.id));
      if (body.tagIds) {
        const tagIds = await ownTagIds(scope, body.tagIds);
        const before = (await tx.select().from(crmLeadTags).where(eq(crmLeadTags.leadId, lead.id))).map((t) => t.tagId).sort();
        if (JSON.stringify(before) !== JSON.stringify([...tagIds].sort())) changed.push(EDIT_LABEL.tagIds);
        await tx.delete(crmLeadTags).where(eq(crmLeadTags.leadId, lead.id));
        if (tagIds.length) await tx.insert(crmLeadTags).values(tagIds.map((tagId) => ({ leadId: lead.id, tagId })));
      }
      if (changed.length) {
        await tx.insert(crmLeadEvents).values({ companyId: scope.companyId, leadId: lead.id, userId: scope.userId, type: "edited", details: { fields: changed } });
      }
    });
    const [fresh] = await db.select().from(crmLeads).where(eq(crmLeads.id, lead.id));
    res.json(await leadDetail(fresh));
  }),
);

router.post(
  "/leads/:id/move",
  h("lead move", async (req, res) => {
    const scope = writeScope(req);
    const lead = await loadLead(req, id(req.params.id), "write");
    if (!lead) throw notFound();
    const body = z
      .object({
        stageId: z.number().int().positive(),
        beforeId: z.number().int().positive().nullable().optional(),
        lostReasonId: z.number().int().positive().nullable().optional(),
        lostNote: optionalText(500),
      })
      .parse(req.body);
    const target = await ownStage(scope, body.stageId);
    if (!target || target.archivedAt) throw new CrmError("Raia inválida.", 400, "stageId");
    const from = await ownStage(scope, lead.stageId);

    const set: Partial<typeof crmLeads.$inferInsert> = {
      stageId: target.id,
      pipelineId: target.pipelineId,
      position: await positionIn(target.id, body.beforeId, lead.id),
      updatedAt: new Date(),
    };
    const stageChanged = target.id !== lead.stageId;
    const events: { type: string; details: Record<string, unknown> }[] = [];
    if (stageChanged) {
      set.stageEnteredAt = new Date();
      set.status = target.kind;
      events.push({ type: "stage_changed", details: { from: from?.name ?? null, to: target.name } });
      if (target.kind === "lost") {
        if (!body.lostReasonId) throw new CrmError("Escolha o motivo da perda.", 400, "lostReasonId");
        const reason = await ownOption(scope, body.lostReasonId, "lost_reason");
        if (!reason) throw new CrmError("Motivo inválido.", 400, "lostReasonId");
        set.lostReasonId = reason.id;
        set.lostNote = body.lostNote ?? null;
        set.closedAt = new Date();
        events.push({ type: "lost", details: { reason: reason.label, note: body.lostNote ?? null } });
      } else {
        set.lostReasonId = null;
        set.lostNote = null;
        set.closedAt = target.kind === "won" ? (lead.status === "won" ? lead.closedAt : new Date()) : null;
        if (lead.status !== "open" && target.kind === "open") events.push({ type: "reopened", details: {} });
      }
    }
    await db.transaction(async (tx) => {
      await tx.update(crmLeads).set(set).where(eq(crmLeads.id, lead.id));
      for (const e of events) await tx.insert(crmLeadEvents).values({ companyId: scope.companyId, leadId: lead.id, userId: scope.userId, ...e });
    });
    const [fresh] = await db.select().from(crmLeads).where(eq(crmLeads.id, lead.id));
    const { tags, tasks } = await leadExtras([lead.id]);
    res.json(leadDto(fresh, tags.get(lead.id) ?? [], tasks.get(lead.id) ?? 0));
  }),
);

router.post(
  "/leads/:id/events",
  h("lead event", async (req, res) => {
    const scope = writeScope(req);
    const lead = await loadLead(req, id(req.params.id), "write");
    if (!lead) throw notFound();
    const body = z
      .object({ type: z.enum(CONTACT_EVENTS), text: z.string().trim().max(LIMITS.text, `Use até ${LIMITS.text} caracteres.`).default("") })
      .refine((b) => b.type !== "note" || b.text.length > 0, { message: "Escreva a anotação.", path: ["text"] })
      .parse(req.body);
    await logEvent(scope.companyId, lead.id, scope.userId, body.type, body.text ? { text: body.text } : {});
    await db.update(crmLeads).set({ updatedAt: new Date() }).where(eq(crmLeads.id, lead.id));
    res.status(201).json({ ok: true });
  }),
);

// ---- follow-ups ----

router.post(
  "/leads/:id/tasks",
  h("task create", async (req, res) => {
    const scope = writeScope(req);
    const lead = await loadLead(req, id(req.params.id), "write");
    if (!lead) throw notFound();
    const body = z.object({ title: name("o follow-up"), dueAt: z.coerce.date({ errorMap: () => ({ message: "Data inválida." }) }) }).parse(req.body);
    const [task] = await db
      .insert(crmTasks)
      .values({ companyId: scope.companyId, ownerUserId: scope.ownerId, leadId: lead.id, title: body.title, dueAt: body.dueAt })
      .returning();
    await refreshNextAction(lead.id);
    res.status(201).json(taskDto(task));
  }),
);

router.patch(
  "/tasks/:id",
  h("task update", async (req, res) => {
    const scope = writeScope(req);
    const [task] = await db.select().from(crmTasks).where(and(eq(crmTasks.id, id(req.params.id)), ownedBy(crmTasks, scope)));
    if (!task) throw notFound();
    const body = z
      .object({ done: z.boolean().optional(), title: name("o follow-up").optional(), dueAt: z.coerce.date().optional() })
      .parse(req.body);
    const set: Partial<typeof crmTasks.$inferInsert> = {};
    if (body.title) set.title = body.title;
    if (body.dueAt) set.dueAt = body.dueAt;
    if (body.done !== undefined) set.doneAt = body.done ? (task.doneAt ?? new Date()) : null;
    const [fresh] = await db.update(crmTasks).set(set).where(eq(crmTasks.id, task.id)).returning();
    if (body.done && !task.doneAt) await logEvent(scope.companyId, task.leadId, scope.userId, "task_done", { title: fresh.title });
    await refreshNextAction(task.leadId);
    res.json(taskDto(fresh));
  }),
);

// ---- archive / anonymize ----

router.post(
  "/leads/:id/:action(archive|restore)",
  h("lead archive", async (req, res) => {
    const scope = writeScope(req);
    const lead = await loadLead(req, id(req.params.id), "write");
    if (!lead) throw notFound();
    const archive = req.params.action === "archive";
    const set: Partial<typeof crmLeads.$inferInsert> = { archivedAt: archive ? new Date() : null, updatedAt: new Date() };
    if (!archive) {
      // The stage may have been archived meanwhile: back to the first open one
      const stage = await ownStage(scope, lead.stageId);
      if (!stage || stage.archivedAt) {
        const first = await firstStage(lead.pipelineId);
        if (!first) throw new CrmError("O funil deste lead não tem raia em andamento.");
        Object.assign(set, { stageId: first.id, status: "open", lostReasonId: null, closedAt: null, stageEnteredAt: new Date() });
      }
      set.position = await positionIn((set.stageId as number) ?? lead.stageId, null, lead.id);
    }
    await db.update(crmLeads).set(set).where(eq(crmLeads.id, lead.id));
    await logEvent(scope.companyId, lead.id, scope.userId, archive ? "archived" : "restored");
    res.json({ ok: true });
  }),
);

/** LGPD: wipe personal data, keep the counts and dates (reports). Can't be undone. */
router.post(
  "/leads/:id/anonymize",
  h("lead anonymize", async (req, res) => {
    const scope = writeScope(req);
    const lead = await loadLead(req, id(req.params.id), "write");
    if (!lead) throw notFound();
    if (lead.anonymizedAt) return res.json({ ok: true });
    await db.transaction(async (tx) => {
      const now = new Date();
      await tx
        .update(crmLeads)
        .set({ name: "Lead anonimizado", phone: null, email: null, interest: null, lostNote: null, customValues: {}, anonymizedAt: now, archivedAt: lead.archivedAt ?? now, updatedAt: now })
        .where(eq(crmLeads.id, lead.id));
      await tx.update(crmLeadEvents).set({ details: {} }).where(eq(crmLeadEvents.leadId, lead.id));
      await tx.update(crmTasks).set({ title: "Follow-up" }).where(eq(crmTasks.leadId, lead.id));
      await tx.insert(crmLeadEvents).values({ companyId: scope.companyId, leadId: lead.id, userId: scope.userId, type: "anonymized", details: {} });
    });
    res.json({ ok: true });
  }),
);

// ---- lead → patient ----

/** Patients that look like this lead (same phone or name) the caller may link to. */
router.get(
  "/leads/:id/patient-matches",
  h("patient matches", async (req, res) => {
    const lead = await loadLead(req, id(req.params.id), "write");
    if (!lead) throw notFound();
    res.json(await patientMatches(req, lead));
  }),
);

async function patientMatches(req: Request, lead: CrmLead) {
  const viewer = viewerOf(req);
  const digits = phoneDigits(lead.phone).slice(-8);
  const conds = [sql`lower(${patients.fullName}) = lower(${lead.name.trim()})`];
  if (digits.length === 8) conds.push(sql`right(regexp_replace(${patients.phone}, '\\D', '', 'g'), 8) = ${digits}`);
  let rows = await db
    .select({ id: patients.id, fullName: patients.fullName, phone: patients.phone, psychologistId: patients.psychologistId, createdBy: patients.createdBy })
    .from(patients)
    .where(and(eq(patients.companyId, viewer.companyId), or(...conds)))
    .limit(10);
  // A psychologist only sees (and links to) her own patients
  if (viewer.role === "psychologist") {
    const psych = await storage.getPsychologistByUserId(viewer.companyId, viewer.userId);
    rows = rows.filter((p) => isPatientOwned(p, psych?.id ?? -1, viewer.userId));
  }
  return rows.map((p) => ({ id: p.id, fullName: p.fullName, phone: p.phone }));
}

router.post(
  "/leads/:id/convert",
  h("lead convert", async (req, res) => {
    const scope = writeScope(req);
    const lead = await loadLead(req, id(req.params.id), "write");
    if (!lead) throw notFound();
    if (lead.anonymizedAt) throw new CrmError("Os dados deste lead foram excluídos.");
    if (lead.patientId) throw new CrmError("Este lead já virou paciente.");
    const body = z
      .object({
        existingPatientId: z.number().int().positive().optional(),
        fullName: name("o nome completo").optional(),
        phone: z.string().trim().min(8, "Informe o telefone com DDD.").max(30).optional(),
        email: leadFields.email,
        cpf: z.string().trim().max(14).nullable().optional().transform((v) => (v ? v.replace(/\D/g, "") : null)),
        psychologistId: z.number().int().positive().nullable().optional(),
      })
      .parse(req.body);

    let patientId: number;
    let patientName: string;
    if (body.existingPatientId) {
      const match = (await patientMatches(req, lead)).find((p) => p.id === body.existingPatientId);
      // Also allow any patient the caller can see (staff) when it isn't a name/phone match
      const [p] = match
        ? [match]
        : viewerOf(req).role === "psychologist"
          ? []
          : await db
              .select({ id: patients.id, fullName: patients.fullName, phone: patients.phone })
              .from(patients)
              .where(and(eq(patients.id, body.existingPatientId), eq(patients.companyId, scope.companyId)));
      if (!p) throw new CrmError("Paciente não encontrado.", 404, "existingPatientId");
      patientId = p.id;
      patientName = p.fullName;
    } else {
      const phone = body.phone ?? lead.phone;
      if (!phone || phoneDigits(phone).length < 10) throw new CrmError("Informe o telefone com DDD para cadastrar o paciente.", 400, "phone");
      if (scope.role !== "psychologist" && !body.psychologistId) throw new CrmError("Escolha a psicóloga responsável.", 400, "psychologistId");
      if (body.cpf && body.cpf.length !== 11) throw new CrmError("CPF inválido.", 400, "cpf");
      const patient = await createPatientForCompany(
        scope.companyId,
        { id: scope.userId, role: scope.role },
        {
          fullName: body.fullName ?? lead.name,
          phone,
          email: body.email ?? lead.email ?? null,
          cpf: body.cpf ?? null,
          psychologistId: body.psychologistId ?? null,
        } as any,
        { ip: req.ip, userAgent: req.get("user-agent") },
        { source: "crm", leadId: lead.id },
      );
      patientId = patient.id;
      patientName = patient.fullName;
    }

    const won = lead.status === "won" ? null : await firstStage(lead.pipelineId, "won");
    await db.transaction(async (tx) => {
      const now = new Date();
      await tx
        .update(crmLeads)
        .set({
          patientId,
          updatedAt: now,
          ...(won ? { stageId: won.id, status: "won", closedAt: now, stageEnteredAt: now, lostReasonId: null, lostNote: null, position: await positionIn(won.id, null, lead.id) } : {}),
        })
        .where(eq(crmLeads.id, lead.id));
      await tx.insert(crmLeadEvents).values({
        companyId: scope.companyId,
        leadId: lead.id,
        userId: scope.userId,
        type: "converted",
        details: { patientId, patientName, linked: !!body.existingPatientId, ...(won ? { to: won.name } : {}) },
      });
    });
    res.json({ patientId, patientName });
  }),
);

export default router;
