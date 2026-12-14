import { Router } from "express";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { patients, sessionConsents, type SessionConsent } from "@shared/patient-schema";
import { psychologists, users } from "@shared/schema";
import { isValidCpf, onlyDigits } from "@shared/documents";
import { publicClinic } from "../lib/companies";
import { auditClinical, closeOpenTranscripts, expireIfDue, isMinor, sha256 } from "../lib/consents";

// IA no atendimento (fase 2): the page the patient (or guardian) opens from the consent link.
// No login: the 64-hex token is the credential and only its SHA-256 is stored.

const router = Router();

async function findByToken(token: string): Promise<SessionConsent | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const [row] = await db.select().from(sessionConsents).where(eq(sessionConsents.tokenHash, sha256(token)));
  return row ? expireIfDue(row) : null;
}

/** termText = header, sections ("Título\ncorpo"), declaration — split back for the page. */
function splitTerm(text: string) {
  const blocks = text.split("\n\n");
  const header = blocks[0];
  const declaration = blocks[blocks.length - 1];
  const sections = blocks.slice(1, -1).map((b) => {
    const i = b.indexOf("\n");
    return { title: b.slice(0, i), body: b.slice(i + 1) };
  });
  return { header, sections, declaration };
}

const audit = (c: SessionConsent, req: any, action: string, details: Record<string, unknown>) =>
  auditClinical({
    companyId: c.companyId,
    userId: c.sentBy, // the patient has no user: the entry is attached to whoever sent the link
    action,
    resourceType: "session_consent",
    resourceId: c.id,
    patientId: c.patientId,
    ip: req.ip,
    userAgent: req.get("user-agent"),
    details: { by: "patient", ...details },
  });

// GET /api/consent/:token
router.get("/:token", async (req, res) => {
  try {
    const consent = await findByToken(req.params.token);
    if (!consent) return res.status(404).json({ error: "not_found", message: "Termo não encontrado." });
    if (consent.status === "expired") {
      return res.status(410).json({ error: "expired", message: "Este link expirou. Peça um novo à profissional que te atende." });
    }

    const [patient] = await db
      .select({ fullName: patients.fullName, birthDate: patients.birthDate, legalGuardianName: patients.legalGuardianName })
      .from(patients)
      .where(eq(patients.id, consent.patientId));
    const [psych] = await db
      .select({ fullName: users.fullName, professionalTitle: psychologists.professionalTitle })
      .from(psychologists)
      .innerJoin(users, eq(users.id, psychologists.userId))
      .where(eq(psychologists.id, consent.psychologistId));
    const clinic = await publicClinic(consent.companyId);

    res.json({
      status: consent.status,
      clinicName: clinic.name,
      clinicLogoUrl: clinic.logoUrl,
      psychologistName: psych?.fullName ?? "",
      professionalTitle: psych?.professionalTitle ?? "psicologa",
      patientFirstName: patient?.fullName.split(" ")[0] ?? "Paciente",
      minor: isMinor(patient?.birthDate),
      guardianName: patient?.legalGuardianName ?? null,
      termVersion: consent.termVersion,
      termHash: consent.termHash,
      term: splitTerm(consent.termText),
      respondedAt: consent.respondedAt,
      signerName: consent.signerName,
      revokedAt: consent.revokedAt,
    });
  } catch (error) {
    console.error("GET public consent error:", error);
    res.status(500).json({ message: "Erro ao abrir o termo." });
  }
});

// POST /api/consent/:token — accept or decline
router.post("/:token", async (req, res) => {
  try {
    const consent = await findByToken(req.params.token);
    if (!consent) return res.status(404).json({ error: "not_found", message: "Termo não encontrado." });
    if (consent.status === "expired") return res.status(410).json({ error: "expired", message: "Este link expirou." });
    if (consent.status !== "pending") return res.status(409).json({ error: "already_answered", message: "Este termo já foi respondido." });

    const body = z
      .object({
        decision: z.enum(["accept", "decline"]),
        signerName: z.string().trim().max(120).optional(),
        signerCpf: z.string().trim().max(20).optional(),
        agree: z.boolean().optional(),
      })
      .parse(req.body ?? {});

    const [patient] = await db
      .select({ cpf: patients.cpf, birthDate: patients.birthDate, legalGuardianCpf: patients.legalGuardianCpf })
      .from(patients)
      .where(eq(patients.id, consent.patientId));
    const minor = isMinor(patient?.birthDate);

    if (body.decision === "decline") {
      await db
        .update(sessionConsents)
        .set({ status: "declined", respondedAt: new Date(), ip: req.ip ?? null, userAgent: req.get("user-agent") ?? null })
        .where(and(eq(sessionConsents.id, consent.id), eq(sessionConsents.status, "pending")));
      await audit(consent, req, "consent_declined", {});
      return res.json({ status: "declined" });
    }

    const name = body.signerName ?? "";
    const cpf = onlyDigits(body.signerCpf ?? "");
    if (name.length < 5 || !name.includes(" ")) {
      return res.status(400).json({ field: "signerName", message: "Informe o nome completo." });
    }
    if (!isValidCpf(cpf)) return res.status(400).json({ field: "signerCpf", message: "CPF inválido." });
    if (!body.agree) return res.status(400).json({ field: "agree", message: "Marque que leu e concorda com o termo." });

    // when the clinic has the CPF on file, the signer must match it
    const expected = onlyDigits((minor ? patient?.legalGuardianCpf : patient?.cpf) ?? "");
    if (expected.length === 11 && expected !== cpf) {
      return res.status(400).json({
        field: "signerCpf",
        message: minor
          ? "O CPF não confere com o do responsável cadastrado na clínica. Confira ou fale com a profissional."
          : "O CPF não confere com o cadastro na clínica. Confira ou fale com a profissional.",
      });
    }

    const [updated] = await db
      .update(sessionConsents)
      .set({
        status: "accepted",
        respondedAt: new Date(),
        signerName: name,
        signerCpf: cpf,
        signerRole: minor ? "guardian" : "patient",
        ip: req.ip ?? null,
        userAgent: req.get("user-agent") ?? null,
      })
      .where(and(eq(sessionConsents.id, consent.id), eq(sessionConsents.status, "pending")))
      .returning();
    if (!updated) return res.status(409).json({ error: "already_answered", message: "Este termo já foi respondido." });

    await audit(consent, req, "consent_accepted", { signerRole: updated.signerRole, termVersion: consent.termVersion, cpfMatchedRecord: expected.length === 11 });
    res.json({ status: "accepted", respondedAt: updated.respondedAt, termHash: updated.termHash, termVersion: updated.termVersion });
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ message: "Dados inválidos." });
    console.error("POST public consent error:", error);
    res.status(500).json({ message: "Erro ao registrar a resposta." });
  }
});

// POST /api/consent/:token/revoke — the patient withdraws (the psychologist then decides about past transcripts)
router.post("/:token/revoke", async (req, res) => {
  try {
    const consent = await findByToken(req.params.token);
    if (!consent) return res.status(404).json({ error: "not_found", message: "Termo não encontrado." });
    if (consent.status !== "accepted" || consent.revokedAt) {
      return res.status(409).json({ message: "Não há autorização ativa neste termo." });
    }
    const body = z.object({ wantsDeletion: z.boolean().optional() }).parse(req.body ?? {});
    await db
      .update(sessionConsents)
      .set({
        status: "revoked",
        revokedAt: new Date(),
        revokedBy: "patient",
        revokeReason: body.wantsDeletion ? "O paciente pediu que as transcrições já feitas sejam apagadas." : null,
      })
      .where(eq(sessionConsents.id, consent.id));
    await closeOpenTranscripts(consent.patientId, consent.psychologistId);
    await audit(consent, req, "consent_revoked", { wantsDeletion: !!body.wantsDeletion });
    res.json({ status: "revoked" });
  } catch (error) {
    console.error("POST public consent revoke error:", error);
    res.status(500).json({ message: "Erro ao revogar." });
  }
});

export default router;
