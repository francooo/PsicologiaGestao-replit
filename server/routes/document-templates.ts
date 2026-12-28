import { Router } from "express";
import { z } from "zod";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db } from "../db";
import { CLINIC_TEMPLATE, documentTemplates } from "@shared/schema";
import { cleanDocContent, DocContentError } from "@shared/document-content";
import { systemTemplate } from "@shared/document-templates";
import { requireAuth, requireCompany } from "../middleware/auth-guards";
import { storage } from "../storage";

// Mounted at /api/document-templates — Documentos com modelos. The admin keeps the clinic's text of
// each template (and creates new ones); each professional can keep her own version, used only in
// her patients. Without a row the system default text (shared/document-templates.ts) is used —
// the browser merges the three levels: own version > clinic > system.
const router = Router();
router.use(requireAuth, requireCompany);

type User = { id: number; role: string };

async function whoIs(req: any) {
  const user = req.user as User;
  const psychologist = await storage.getPsychologistByUserId(req.companyId!, user.id);
  return { user, isAdmin: user.role === "admin", psychologistId: psychologist?.id ?? null };
}

const bodySchema = z.object({
  title: z.string().trim().min(2, "Dê um nome ao modelo.").max(120),
  content: z.unknown(),
});

function parseBody(body: unknown) {
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  try {
    return { title: parsed.data.title, content: cleanDocContent(parsed.data.content, { allowFields: true }) };
  } catch (e) {
    if (e instanceof DocContentError) return { error: e.message };
    throw e;
  }
}

const keyOk = async (companyId: number, key: string) => {
  if (systemTemplate(key)) return true;
  if (!/^custom_\d+$/.test(key)) return false;
  const [row] = await db
    .select({ id: documentTemplates.id })
    .from(documentTemplates)
    .where(and(eq(documentTemplates.companyId, companyId), eq(documentTemplates.psychologistId, CLINIC_TEMPLATE), eq(documentTemplates.key, key)));
  return !!row;
};

async function upsert(companyId: number, psychologistId: number, key: string, title: string, content: unknown, userId: number) {
  const [row] = await db
    .insert(documentTemplates)
    .values({ companyId, psychologistId, key, title, content, updatedBy: userId })
    .onConflictDoUpdate({
      target: [documentTemplates.companyId, documentTemplates.psychologistId, documentTemplates.key],
      set: { title, content, updatedBy: userId, updatedAt: new Date() },
    })
    .returning();
  return row;
}

// GET / — the clinic's rows and the user's own versions
router.get("/", async (req: any, res) => {
  try {
    const me = await whoIs(req);
    if (!me.isAdmin && me.psychologistId === null) return res.status(403).json({ message: "Sem acesso aos modelos de documentos." });
    const scopes = me.psychologistId !== null ? [CLINIC_TEMPLATE, me.psychologistId] : [CLINIC_TEMPLATE];
    const rows = await db
      .select({
        key: documentTemplates.key,
        psychologistId: documentTemplates.psychologistId,
        title: documentTemplates.title,
        content: documentTemplates.content,
        active: documentTemplates.active,
        updatedAt: documentTemplates.updatedAt,
      })
      .from(documentTemplates)
      .where(and(eq(documentTemplates.companyId, req.companyId!), inArray(documentTemplates.psychologistId, scopes)));
    res.json({
      clinic: rows.filter((r) => r.psychologistId === CLINIC_TEMPLATE).map(({ psychologistId, ...r }) => r),
      mine: rows.filter((r) => r.psychologistId !== CLINIC_TEMPLATE).map(({ psychologistId, ...r }) => r),
      canEditClinic: me.isAdmin,
      canHaveOwn: me.psychologistId !== null,
    });
  } catch (error) {
    console.error("document templates list error:", error);
    res.status(500).json({ message: "Erro ao carregar os modelos." });
  }
});

// POST /clinic — a new clinic template (admin)
router.post("/clinic", async (req: any, res) => {
  try {
    const me = await whoIs(req);
    if (!me.isAdmin) return res.status(403).json({ message: "Só a administração cria modelos da clínica." });
    const body = parseBody(req.body);
    if ("error" in body) return res.status(400).json({ message: body.error });
    const [{ next }] = await db
      .select({ next: sql<number>`coalesce(max(substring(${documentTemplates.key} from 8)::int), 0) + 1` })
      .from(documentTemplates)
      .where(and(eq(documentTemplates.companyId, req.companyId!), like(documentTemplates.key, "custom\\_%")));
    const row = await upsert(req.companyId!, CLINIC_TEMPLATE, `custom_${next}`, body.title, body.content, me.user.id);
    res.status(201).json({ key: row.key });
  } catch (error) {
    console.error("document template create error:", error);
    res.status(500).json({ message: "Erro ao criar o modelo." });
  }
});

// PUT /clinic/:key — the clinic's text of a template (admin)
router.put("/clinic/:key", async (req: any, res) => {
  try {
    const me = await whoIs(req);
    if (!me.isAdmin) return res.status(403).json({ message: "Só a administração edita os modelos da clínica." });
    if (!(await keyOk(req.companyId!, req.params.key))) return res.status(404).json({ message: "Modelo não encontrado." });
    const body = parseBody(req.body);
    if ("error" in body) return res.status(400).json({ message: body.error });
    await upsert(req.companyId!, CLINIC_TEMPLATE, req.params.key, body.title, body.content, me.user.id);
    res.json({ ok: true });
  } catch (error) {
    console.error("document template save error:", error);
    res.status(500).json({ message: "Erro ao salvar o modelo." });
  }
});

// PATCH /clinic/:key/active — hide or show a template (admin); only templates the clinic created
router.patch("/clinic/:key/active", async (req: any, res) => {
  try {
    const me = await whoIs(req);
    if (!me.isAdmin) return res.status(403).json({ message: "Só a administração altera os modelos da clínica." });
    const active = z.boolean().safeParse(req.body?.active);
    if (!active.success) return res.status(400).json({ message: "Dados inválidos." });
    const updated = await db
      .update(documentTemplates)
      .set({ active: active.data, updatedBy: me.user.id, updatedAt: new Date() })
      .where(
        and(
          eq(documentTemplates.companyId, req.companyId!),
          eq(documentTemplates.psychologistId, CLINIC_TEMPLATE),
          eq(documentTemplates.key, req.params.key),
          like(documentTemplates.key, "custom\\_%"),
        ),
      )
      .returning({ id: documentTemplates.id });
    if (!updated.length) return res.status(404).json({ message: "Modelo não encontrado." });
    res.json({ ok: true });
  } catch (error) {
    console.error("document template active error:", error);
    res.status(500).json({ message: "Erro ao alterar o modelo." });
  }
});

// DELETE /clinic/:key — back to the system text (admin; system templates only)
router.delete("/clinic/:key", async (req: any, res) => {
  try {
    const me = await whoIs(req);
    if (!me.isAdmin) return res.status(403).json({ message: "Só a administração altera os modelos da clínica." });
    if (!systemTemplate(req.params.key)) return res.status(400).json({ message: "Modelos criados pela clínica podem ser desativados, não restaurados." });
    await db
      .delete(documentTemplates)
      .where(
        and(
          eq(documentTemplates.companyId, req.companyId!),
          eq(documentTemplates.psychologistId, CLINIC_TEMPLATE),
          eq(documentTemplates.key, req.params.key),
        ),
      );
    res.json({ ok: true });
  } catch (error) {
    console.error("document template reset error:", error);
    res.status(500).json({ message: "Erro ao restaurar o modelo." });
  }
});

// PUT /mine/:key — the professional's own version of a template
router.put("/mine/:key", async (req: any, res) => {
  try {
    const me = await whoIs(req);
    if (me.psychologistId === null) return res.status(403).json({ message: "Só profissionais com agenda têm versão própria dos modelos." });
    if (!(await keyOk(req.companyId!, req.params.key))) return res.status(404).json({ message: "Modelo não encontrado." });
    const body = parseBody(req.body);
    if ("error" in body) return res.status(400).json({ message: body.error });
    await upsert(req.companyId!, me.psychologistId, req.params.key, body.title, body.content, me.user.id);
    res.json({ ok: true });
  } catch (error) {
    console.error("document template own save error:", error);
    res.status(500).json({ message: "Erro ao salvar a sua versão." });
  }
});

// DELETE /mine/:key — back to the clinic's template
router.delete("/mine/:key", async (req: any, res) => {
  try {
    const me = await whoIs(req);
    if (me.psychologistId === null) return res.status(403).json({ message: "Sem versão própria." });
    await db
      .delete(documentTemplates)
      .where(
        and(
          eq(documentTemplates.companyId, req.companyId!),
          eq(documentTemplates.psychologistId, me.psychologistId),
          eq(documentTemplates.key, req.params.key),
        ),
      );
    res.json({ ok: true });
  } catch (error) {
    console.error("document template own reset error:", error);
    res.status(500).json({ message: "Erro ao remover a sua versão." });
  }
});

export default router;
