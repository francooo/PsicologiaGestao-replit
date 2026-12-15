import { Router, type Request } from "express";
import { eq, sql } from "drizzle-orm";
import { ZodError } from "zod";
import { db } from "../db";
import { patientIntakeLinks } from "@shared/patient-schema";
import { patientIntakeSchema, intakeToPatient } from "@shared/patient-intake";
import { createPatientForCompany, PatientCreateError } from "../lib/patients";
import { publicClinic } from "../lib/companies";
import { cpfTaken, hasHomonym, INTAKE_PER_DAY, INTAKE_PER_HOUR, recentUses, usableLink } from "../lib/patient-intake";

// Autocadastro do paciente por link: the public form (no login). The 64-hex token is the only
// credential; the clinic and the psychologist come from the link. Every invalid link answers the
// same 404, and a CPF already in the clinic answers the same "success" (nothing is revealed).

const router = Router();

const NOT_FOUND = { error: "not_found", message: "Link de cadastro inválido ou desativado. Peça um novo link à sua psicóloga." };

// Per-instance guard against scripted submissions (the per-link limit in the database covers all instances)
const attempts = new Map<string, number[]>();
const IP_WINDOW_MS = 60 * 60 * 1000;
const IP_MAX = 15;
function tooManyFromIp(req: Request) {
  const ip = (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() || req.ip || "?";
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter((t) => now - t < IP_WINDOW_MS);
  recent.push(now);
  attempts.set(ip, recent);
  return recent.length > IP_MAX;
}

// GET /api/intake/:token — only what the page shows
router.get("/:token", async (req, res) => {
  try {
    const row = await usableLink(req.params.token);
    if (!row) return res.status(404).json(NOT_FOUND);
    const clinic = await publicClinic(row.link.companyId);
    res.json({
      clinicName: clinic.name,
      clinicLogoUrl: clinic.logoUrl,
      psychologistName: row.psychologistName ?? "",
      professionalTitle: row.professionalTitle ?? "psicologa",
    });
  } catch (error) {
    console.error("GET public intake error:", error);
    res.status(500).json({ message: "Erro ao abrir o cadastro." });
  }
});

// POST /api/intake/:token — create the patient
router.post("/:token", async (req, res) => {
  try {
    const { website, ...form } = (req.body ?? {}) as Record<string, unknown>;
    // honeypot: people never see this field; bots fill everything
    if (typeof website === "string" && website.trim()) return res.json({ ok: true, firstName: "" });
    if (tooManyFromIp(req)) return res.status(429).json({ message: "Muitas tentativas. Tente de novo mais tarde." });

    const row = await usableLink(req.params.token);
    if (!row) return res.status(404).json(NOT_FOUND);
    const link = row.link;
    if ((await recentUses(link.id, 3_600_000)) >= INTAKE_PER_HOUR || (await recentUses(link.id, 86_400_000)) >= INTAKE_PER_DAY) {
      return res.status(429).json({ message: "Este link recebeu muitos cadastros agora. Tente de novo mais tarde ou fale com sua psicóloga." });
    }

    const data = patientIntakeSchema.parse(form);
    const firstName = data.fullName.split(" ")[0];

    const duplicate = async () => {
      await db
        .update(patientIntakeLinks)
        .set({ duplicateCount: sql`${patientIntakeLinks.duplicateCount} + 1`, lastDuplicateAt: new Date() })
        .where(eq(patientIntakeLinks.id, link.id));
      return res.json({ ok: true, firstName });
    };
    if (await cpfTaken(link.companyId, data.cpf)) return duplicate();

    const homonym = await hasHomonym(link.companyId, data.fullName, -1);
    const meta = { ip: req.ip ?? null, userAgent: req.get("user-agent") ?? null };
    try {
      await createPatientForCompany(
        link.companyId,
        { id: row.psychUserId, role: "psychologist" },
        {
          ...intakeToPatient(data),
          psychologistId: link.psychologistId,
          source: "intake_link",
          intakeLinkId: link.id,
          privacyAcceptedAt: new Date(),
          intakeIp: meta.ip,
          intakeUserAgent: meta.userAgent?.slice(0, 300) ?? null,
        } as any,
        meta,
        { source: "intake_link", linkId: link.id, homonym },
      );
    } catch (error) {
      // same CPF submitted twice at the same moment
      if (error instanceof PatientCreateError && error.status === 409) return duplicate();
      throw error;
    }

    await db
      .update(patientIntakeLinks)
      .set({ usesCount: sql`${patientIntakeLinks.usesCount} + 1`, lastUsedAt: new Date() })
      .where(eq(patientIntakeLinks.id, link.id));
    res.json({ ok: true, firstName });
  } catch (error) {
    if (error instanceof ZodError) {
      const issue = error.issues[0];
      return res.status(400).json({ field: issue?.path?.[0], message: issue?.message ?? "Confira os campos." });
    }
    // never log the form (personal data)
    console.error("POST public intake error:", (error as Error)?.message);
    res.status(500).json({ message: "Não foi possível enviar o cadastro. Tente de novo." });
  }
});

export default router;
