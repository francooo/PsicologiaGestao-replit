import { Router, type Request } from "express";
import { z } from "zod";
import { and, asc, desc, eq, ilike, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import { auditLogs, companies, crmLeadEvents, crmLeads, crmOptions, crmPipelines, crmStages, crmTags, crmLeadTags, crmTasks, users } from "@shared/schema";

// Mounted at /api/platform/crm (inside the platform router: requirePlatformAdmin already ran).
// The platform owner READS every clinic's CRM; nothing here writes CRM data. Each list / lead
// view is recorded in audit_logs (LGPD: who looked at whose personal data, when, from where).
const router = Router();

const owners = alias(users, "crm_owner");

async function audit(req: Request, companyId: number, action: string, resourceId: number, details: Record<string, unknown>) {
  await db.insert(auditLogs).values({
    companyId,
    userId: (req.user as { id: number }).id,
    action,
    resourceType: "crm_lead",
    resourceId,
    ipAddress: req.ip || null,
    userAgent: req.get("user-agent") || null,
    details,
  });
}

/** Lead counts per clinic and person (no personal data). */
router.get("/overview", async (_req, res) => {
  try {
    const rows = await db
      .select({
        companyId: crmLeads.companyId,
        companyName: companies.name,
        ownerUserId: crmLeads.ownerUserId,
        ownerName: owners.fullName,
        total: sql<number>`count(*)::int`,
        open: sql<number>`count(*) filter (where ${crmLeads.status} = 'open' and ${crmLeads.archivedAt} is null)::int`,
        won: sql<number>`count(*) filter (where ${crmLeads.status} = 'won')::int`,
        lost: sql<number>`count(*) filter (where ${crmLeads.status} = 'lost')::int`,
        lastActivity: sql<string | null>`max(${crmLeads.updatedAt})::text`,
      })
      .from(crmLeads)
      .innerJoin(companies, eq(companies.id, crmLeads.companyId))
      .innerJoin(owners, eq(owners.id, crmLeads.ownerUserId))
      .groupBy(crmLeads.companyId, companies.name, crmLeads.ownerUserId, owners.fullName)
      .orderBy(asc(companies.name), asc(owners.fullName));
    res.json(rows.map((r) => ({ ...r, lastActivity: r.lastActivity ? new Date(`${r.lastActivity}Z`.replace(" ", "T")).toISOString() : null })));
  } catch (error) {
    console.error("platform crm overview:", error);
    res.status(500).json({ message: "Não foi possível carregar o resumo do CRM." });
  }
});

const PAGE = 50;

router.get("/leads", async (req, res) => {
  try {
    const q = z
      .object({
        companyId: z.coerce.number().int().positive().optional(),
        ownerUserId: z.coerce.number().int().positive().optional(),
        status: z.enum(["open", "won", "lost"]).optional(),
        q: z.string().trim().max(80).optional(),
        page: z.coerce.number().int().min(1).max(1000).default(1),
      })
      .parse(req.query);
    const conds = [];
    if (q.companyId) conds.push(eq(crmLeads.companyId, q.companyId));
    if (q.ownerUserId) conds.push(eq(crmLeads.ownerUserId, q.ownerUserId));
    if (q.status) conds.push(eq(crmLeads.status, q.status));
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      conds.push(or(ilike(crmLeads.name, like), ilike(crmLeads.email, like), ilike(crmLeads.phone, like)));
    }
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ total }]] = await Promise.all([
      db
        .select({
          lead: crmLeads,
          companyName: companies.name,
          ownerName: owners.fullName,
          stageName: crmStages.name,
          stageTone: crmStages.tone,
          pipelineName: crmPipelines.name,
          sourceLabel: crmOptions.label,
        })
        .from(crmLeads)
        .innerJoin(companies, eq(companies.id, crmLeads.companyId))
        .innerJoin(owners, eq(owners.id, crmLeads.ownerUserId))
        .innerJoin(crmStages, eq(crmStages.id, crmLeads.stageId))
        .innerJoin(crmPipelines, eq(crmPipelines.id, crmLeads.pipelineId))
        .leftJoin(crmOptions, eq(crmOptions.id, crmLeads.sourceId))
        .where(where)
        .orderBy(desc(crmLeads.updatedAt), desc(crmLeads.id))
        .limit(PAGE)
        .offset((q.page - 1) * PAGE),
      db.select({ total: sql<number>`count(*)::int` }).from(crmLeads).where(where),
    ]);

    // One audit row per clinic whose leads were shown
    const perCompany = new Map<number, number>();
    for (const r of rows) perCompany.set(r.lead.companyId, (perCompany.get(r.lead.companyId) ?? 0) + 1);
    for (const [companyId, count] of Array.from(perCompany)) {
      await audit(req, companyId, "platform_list", 0, { count, filters: { ownerUserId: q.ownerUserId, status: q.status, q: q.q ? "(busca)" : undefined, page: q.page } });
    }

    res.json({
      total,
      page: q.page,
      pageSize: PAGE,
      leads: rows.map((r) => ({
        id: r.lead.id,
        companyId: r.lead.companyId,
        companyName: r.companyName,
        ownerUserId: r.lead.ownerUserId,
        ownerName: r.ownerName,
        name: r.lead.name,
        phone: r.lead.phone,
        email: r.lead.email,
        status: r.lead.status,
        stageName: r.stageName,
        stageTone: r.stageTone,
        pipelineName: r.pipelineName,
        sourceLabel: r.sourceLabel,
        archived: !!r.lead.archivedAt,
        anonymized: !!r.lead.anonymizedAt,
        patientId: r.lead.patientId,
        nextActionAt: r.lead.nextActionAt?.toISOString() ?? null,
        createdAt: r.lead.createdAt.toISOString(),
        updatedAt: r.lead.updatedAt.toISOString(),
      })),
    });
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ message: "Filtro inválido." });
    console.error("platform crm leads:", error);
    res.status(500).json({ message: "Não foi possível carregar os leads." });
  }
});

router.get("/leads/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ message: "Lead não encontrado." });
    const [row] = await db
      .select({ lead: crmLeads, companyName: companies.name, ownerName: owners.fullName, stageName: crmStages.name, pipelineName: crmPipelines.name, sourceLabel: crmOptions.label })
      .from(crmLeads)
      .innerJoin(companies, eq(companies.id, crmLeads.companyId))
      .innerJoin(owners, eq(owners.id, crmLeads.ownerUserId))
      .innerJoin(crmStages, eq(crmStages.id, crmLeads.stageId))
      .innerJoin(crmPipelines, eq(crmPipelines.id, crmLeads.pipelineId))
      .leftJoin(crmOptions, eq(crmOptions.id, crmLeads.sourceId))
      .where(eq(crmLeads.id, id));
    if (!row) return res.status(404).json({ message: "Lead não encontrado." });
    const lead = row.lead;

    const [events, tasks, tags, lostReason] = await Promise.all([
      db
        .select({ e: crmLeadEvents, userName: users.fullName })
        .from(crmLeadEvents)
        .leftJoin(users, eq(users.id, crmLeadEvents.userId))
        .where(eq(crmLeadEvents.leadId, id))
        .orderBy(desc(crmLeadEvents.createdAt))
        .limit(200),
      db.select().from(crmTasks).where(eq(crmTasks.leadId, id)).orderBy(asc(crmTasks.dueAt)),
      db.select({ name: crmTags.name, tone: crmTags.tone }).from(crmLeadTags).innerJoin(crmTags, eq(crmTags.id, crmLeadTags.tagId)).where(eq(crmLeadTags.leadId, id)),
      lead.lostReasonId ? db.select({ label: crmOptions.label }).from(crmOptions).where(eq(crmOptions.id, lead.lostReasonId)) : Promise.resolve([]),
    ]);
    await audit(req, lead.companyId, "platform_view", id, { owner: lead.ownerUserId });

    res.json({
      id: lead.id,
      companyId: lead.companyId,
      companyName: row.companyName,
      ownerName: row.ownerName,
      pipelineName: row.pipelineName,
      stageName: row.stageName,
      status: lead.status,
      name: lead.name,
      phone: lead.phone,
      email: lead.email,
      sourceLabel: row.sourceLabel,
      interest: lead.interest,
      modality: lead.modality,
      estimatedValue: lead.estimatedValue,
      lostReason: lostReason[0]?.label ?? null,
      lostNote: lead.lostNote,
      tags,
      patientId: lead.patientId,
      archived: !!lead.archivedAt,
      anonymized: !!lead.anonymizedAt,
      createdAt: lead.createdAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
      events: events.map((r) => ({ id: r.e.id, type: r.e.type, details: r.e.details ?? {}, userName: r.userName, createdAt: r.e.createdAt.toISOString() })),
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt.toISOString(), doneAt: t.doneAt?.toISOString() ?? null })),
    });
  } catch (error) {
    console.error("platform crm lead:", error);
    res.status(500).json({ message: "Não foi possível carregar o lead." });
  }
});

export default router;
