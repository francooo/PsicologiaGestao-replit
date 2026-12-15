import { Router } from "express";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { patientIntakeLinks, patients } from "@shared/patient-schema";
import { storage } from "../storage";
import { generateResponseToken } from "../lib/care-token";
import { sha256 } from "../lib/consents";
import { publicClinic } from "../lib/companies";
import { activeLinkOf, hasHomonym, intakeUrl, sealToken, unsealToken } from "../lib/patient-intake";
import { checkAuth, checkPatientAccess } from "./patient-records";

// Autocadastro do paciente por link: the psychologist's side (her link) and "Marcar como conferido".
// A psychologist manages her own link; an admin manages any psychologist's link of the clinic.

const router = Router();
router.use(checkAuth);

class IntakeError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Whose link: the psychologist herself, or (admin) the psychologist chosen. The front desk has no link. */
async function targetPsychologist(req: any) {
  const user = req.user as { id: number; role: string };
  const raw = req.query.psychologistId ?? req.body?.psychologistId;
  if (user.role === "admin" && raw) {
    const p = await storage.getPsychologist(req.companyId, Number(raw));
    if (!p) throw new IntakeError(404, "Psicóloga não encontrada nesta clínica.");
    return p;
  }
  if (user.role === "psychologist" || user.role === "admin") {
    const own = await storage.getPsychologistByUserId(req.companyId, user.id);
    if (own) return own;
    throw new IntakeError(400, user.role === "admin" ? "Escolha a psicóloga do link." : "Seu perfil de psicóloga não foi encontrado.");
  }
  throw new IntakeError(403, "A recepção não gera link de cadastro.");
}

function fail(res: any, error: unknown, context: string) {
  if (error instanceof IntakeError) return res.status(error.status).json({ message: error.message });
  console.error(context, error);
  return res.status(500).json({ message: "Erro no link de cadastro." });
}

const audit = (req: any, action: string, resourceId: number, details: Record<string, unknown>) =>
  storage.createAuditLog(req.companyId, {
    userId: req.user.id,
    action,
    resourceType: "patient_intake_link",
    resourceId,
    patientId: null,
    ipAddress: req.ip || null,
    userAgent: req.get("user-agent") || null,
    details,
  });

function present(link: Awaited<ReturnType<typeof activeLinkOf>>) {
  if (!link) return null;
  const token = unsealToken(link);
  return {
    url: token ? intakeUrl(token) : null, // null: created before the encryption key, generate a new one to copy
    createdAt: link.createdAt,
    usesCount: link.usesCount,
    lastUsedAt: link.lastUsedAt,
    duplicateCount: link.duplicateCount,
    lastDuplicateAt: link.lastDuplicateAt,
  };
}

async function shareText(req: any, psychologistUserId: number, url: string) {
  const clinic = await publicClinic(req.companyId);
  const u = await storage.getUser(psychologistUserId);
  const who = u?.fullName || clinic.name;
  return `Olá! Para começarmos, preencha seu cadastro de paciente com ${who}${clinic.name !== who ? ` (${clinic.name})` : ""} por este link: ${url}`;
}

// GET /api/patient-intake/link[?psychologistId=]
router.get("/link", async (req: any, res) => {
  try {
    const p = await targetPsychologist(req);
    const link = await activeLinkOf(p.id);
    const shown = present(link);
    res.json({ psychologistId: p.id, link: shown, message: shown?.url ? await shareText(req, p.userId, shown.url) : null });
  } catch (error) {
    fail(res, error, "GET intake link error:");
  }
});

// POST /api/patient-intake/link — new link (the previous one stops working)
router.post("/link", async (req: any, res) => {
  try {
    const p = await targetPsychologist(req);
    const previous = await activeLinkOf(p.id);
    if (previous) {
      await db
        .update(patientIntakeLinks)
        .set({ status: "revoked", revokedAt: new Date(), revokedBy: req.user.id })
        .where(eq(patientIntakeLinks.id, previous.id));
    }
    const token = generateResponseToken();
    const [link] = await db
      .insert(patientIntakeLinks)
      .values({ companyId: req.companyId, psychologistId: p.id, createdBy: req.user.id, tokenHash: sha256(token), tokenEnc: sealToken(token) })
      .returning();
    await audit(req, "intake_link_created", link.id, { psychologistId: p.id, replaced: previous?.id ?? null });
    const url = intakeUrl(token);
    res.status(201).json({ psychologistId: p.id, link: { ...present(link), url }, message: await shareText(req, p.userId, url) });
  } catch (error) {
    fail(res, error, "POST intake link error:");
  }
});

// POST /api/patient-intake/link/revoke
router.post("/link/revoke", async (req: any, res) => {
  try {
    const p = await targetPsychologist(req);
    const link = await activeLinkOf(p.id);
    if (!link) return res.status(404).json({ message: "Não há link ativo." });
    await db
      .update(patientIntakeLinks)
      .set({ status: "revoked", revokedAt: new Date(), revokedBy: req.user.id })
      .where(eq(patientIntakeLinks.id, link.id));
    await audit(req, "intake_link_revoked", link.id, { psychologistId: p.id });
    res.json({ ok: true });
  } catch (error) {
    fail(res, error, "POST intake link revoke error:");
  }
});

// GET /api/patient-intake/patients/:id — banner data of a self-registered patient
router.get("/patients/:id", checkPatientAccess, async (req: any, res) => {
  try {
    const p = req.patient;
    res.json({
      source: p.source,
      reviewedAt: p.intakeReviewedAt,
      privacyAcceptedAt: p.privacyAcceptedAt,
      homonym: await hasHomonym(req.companyId, p.fullName, p.id),
    });
  } catch (error) {
    fail(res, error, "GET intake patient error:");
  }
});

// POST /api/patient-intake/patients/:id/reviewed — "Marcar como conferido"
router.post("/patients/:id/reviewed", checkPatientAccess, async (req: any, res) => {
  try {
    z.object({}).strict().parse(req.body ?? {});
    const p = req.patient;
    if (p.source !== "intake_link") return res.status(409).json({ message: "Este paciente não foi cadastrado pelo link." });
    const [updated] = await db
      .update(patients)
      .set({ intakeReviewedAt: new Date(), intakeReviewedBy: req.user.id, updatedAt: new Date() })
      .where(and(eq(patients.id, p.id), eq(patients.companyId, req.companyId)))
      .returning({ reviewedAt: patients.intakeReviewedAt });
    await storage.createAuditLog(req.companyId, {
      userId: req.user.id,
      action: "intake_reviewed",
      resourceType: "patient",
      resourceId: p.id,
      patientId: p.id,
      ipAddress: req.ip || null,
      userAgent: req.get("user-agent") || null,
      details: null,
    });
    res.json({ reviewedAt: updated?.reviewedAt ?? null });
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ message: "Dados inválidos." });
    fail(res, error, "POST intake reviewed error:");
  }
});

export default router;
