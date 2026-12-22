import { Router } from "express";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { sessionConsents } from "@shared/patient-schema";
import { CONSENT_TERM_VERSION, consentTermText } from "@shared/consent-term";
import { professionalTitleLower } from "@shared/professional-title";
import { whatsappLink } from "@shared/whatsapp-message";
import { requireAi } from "../middleware/auth-guards";
import { generateResponseToken } from "../lib/care-token";
import { publicClinic } from "../lib/companies";
import { sendAppEmail, getAppUrl } from "../services/email";
import { brandEmailHtml, em, strong } from "../lib/email-layout";
import {
  CONSENT_LINK_DAYS,
  activeConsent,
  auditClinical,
  closeOpenTranscripts,
  deleteTranscriptsOf,
  expireIfDue,
  isMinor,
  latestConsent,
  presentConsent,
  sha256,
} from "../lib/consents";
import { checkAuth, checkPatientAccess, requireClinicalOwner } from "./patient-records";

// IA no atendimento (fase 2): the psychologist's side of the transcription consent.
// Only the psychologist responsible for the patient (requireClinicalOwner), only in plans with AI.

const router = Router();
router.use(checkAuth);

const guard = [requireAi, checkPatientAccess, requireClinicalOwner];

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// GET /api/patients/:id/consent — current status + history
router.get("/:id/consent", ...guard, async (req: any, res) => {
  try {
    const patient = req.patient;
    const own = req.ownPsychologist;
    const rows = await db
      .select()
      .from(sessionConsents)
      .where(and(eq(sessionConsents.patientId, patient.id), eq(sessionConsents.psychologistId, own.id)))
      .orderBy(desc(sessionConsents.createdAt), desc(sessionConsents.id))
      .limit(20);
    const current = rows[0] ? await expireIfDue(rows[0]) : null;
    const active = await activeConsent(patient.id, own.id);
    res.json({
      current: presentConsent(current),
      active: !!active,
      // revoked by the patient and the psychologist has not decided about the transcripts yet
      awaitingChoice: !!current && current.status === "revoked" && !current.revokeChoice,
      minor: isMinor(patient.birthDate),
      guardianName: patient.legalGuardianName ?? null,
      hasEmail: !!patient.email,
      hasPhone: !!patient.phone,
      history: rows.slice(1).map(presentConsent),
    });
  } catch (error) {
    console.error("GET consent error:", error);
    res.status(500).json({ message: "Erro ao buscar o consentimento." });
  }
});

// POST /api/patients/:id/consent — new link (a pending one before it stops working)
router.post("/:id/consent", ...guard, async (req: any, res) => {
  try {
    const body = z.object({ sendEmail: z.boolean().optional() }).parse(req.body ?? {});
    const patient = req.patient;
    const own = req.ownPsychologist;
    const user = req.user as any;

    if (await activeConsent(patient.id, own.id)) {
      return res.status(409).json({ message: "O paciente já aceitou a transcrição. Para pedir de novo, revogue o atual primeiro." });
    }

    const minor = isMinor(patient.birthDate);
    const clinic = await publicClinic(req.companyId);
    const psychologistName = user.fullName || user.username;
    const termText = consentTermText({
      clinicName: clinic.name,
      psychologistName,
      professionalTitle: professionalTitleLower(own.professionalTitle),
      patientName: patient.fullName,
      isMinor: minor,
    });

    // older pending links stop working: only the newest one can be answered
    await db
      .update(sessionConsents)
      .set({ status: "expired" })
      .where(and(eq(sessionConsents.patientId, patient.id), eq(sessionConsents.psychologistId, own.id), eq(sessionConsents.status, "pending")));

    const token = generateResponseToken();
    const [consent] = await db
      .insert(sessionConsents)
      .values({
        companyId: req.companyId!,
        patientId: patient.id,
        psychologistId: own.id,
        termVersion: CONSENT_TERM_VERSION,
        termText,
        termHash: sha256(termText),
        status: "pending",
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + CONSENT_LINK_DAYS * 86_400_000),
        sentBy: user.id,
      })
      .returning();

    const link = `${getAppUrl()}/consentimento/${token}`;
    const firstName = patient.fullName.split(" ")[0];
    const greeting = minor && patient.legalGuardianName ? `Olá, ${patient.legalGuardianName.split(" ")[0]}!` : `Olá, ${firstName}!`;
    const message =
      `${greeting} ${psychologistName} enviou o termo de consentimento para a transcrição das sessões online` +
      `${minor ? ` de ${firstName}` : ""}. A autorização é opcional. Leia com calma e responda por este link (vale por ${CONSENT_LINK_DAYS} dias): ${link}`;

    let emailSent = false;
    if (body.sendEmail && patient.email) {
      emailSent = await sendAppEmail({
        to: patient.email,
        subject: `Termo de consentimento: transcrição das sessões (${clinic.name})`,
        fromName: clinic.name,
        kind: "consent_request",
        companyId: req.companyId!,
        html: brandEmailHtml({
          appUrl: getAppUrl(),
          title: `Termo de consentimento: transcrição das sessões (${escapeHtml(clinic.name)})`,
          preheader: `${escapeHtml(psychologistName)} enviou o termo de consentimento para a transcrição das sessões online.`,
          label: "CONSENTIMENTO",
          eyebrow: escapeHtml(clinic.name).toUpperCase(),
          headline: `Termo de consentimento para a ${em("transcrição")} das sessões.`,
          paragraphs: [
            strong(escapeHtml(greeting)),
            `${strong(escapeHtml(psychologistName))} enviou o termo de consentimento para a transcrição das sessões online${minor ? ` de ${strong(escapeHtml(firstName))}` : ""}. Leia com calma antes de responder.`,
          ],
          cta: { label: "Ler e responder o termo", href: link },
          note: `${strong("A autorização é opcional")} e pode ser revogada a qualquer momento. O link vale por ${CONSENT_LINK_DAYS} dias.`,
          footer: `Enviado por ${escapeHtml(psychologistName)} · ${escapeHtml(clinic.name)}. Você recebeu este e-mail porque este endereço está cadastrado no atendimento.`,
        }),
      });
    }

    await auditClinical({
      companyId: req.companyId!,
      userId: user.id,
      action: "consent_sent",
      resourceType: "session_consent",
      resourceId: consent.id,
      patientId: patient.id,
      ip: req.ip,
      userAgent: req.get("user-agent"),
      details: { termVersion: CONSENT_TERM_VERSION, emailSent, minor },
    });

    res.status(201).json({
      consent: presentConsent(consent),
      link,
      message,
      whatsappUrl: patient.phone ? whatsappLink(patient.phone, message) : null,
      emailSent,
    });
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ message: "Dados inválidos." });
    console.error("POST consent error:", error);
    res.status(500).json({ message: "Erro ao gerar o termo." });
  }
});

// POST /api/patients/:id/consent/revoke — the psychologist revokes, or decides after the patient revoked
router.post("/:id/consent/revoke", ...guard, async (req: any, res) => {
  try {
    const body = z
      .object({
        choice: z.enum(["kept", "deleted"]),
        reason: z.string().trim().max(500).optional(),
      })
      .parse(req.body ?? {});
    const patient = req.patient;
    const own = req.ownPsychologist;
    const user = req.user as any;

    const active = await activeConsent(patient.id, own.id);
    const latest = await latestConsent(patient.id, own.id);
    let consentId: number;
    let action: string;

    if (active) {
      await db
        .update(sessionConsents)
        .set({ status: "revoked", revokedAt: new Date(), revokedBy: "psychologist", revokeReason: body.reason || null, revokeChoice: body.choice })
        .where(eq(sessionConsents.id, active.id));
      consentId = active.id;
      action = "consent_revoked";
    } else if (latest && latest.status === "revoked" && !latest.revokeChoice) {
      await db.update(sessionConsents).set({ revokeChoice: body.choice }).where(eq(sessionConsents.id, latest.id));
      consentId = latest.id;
      action = "consent_revoke_choice";
    } else {
      return res.status(409).json({ message: "Não há consentimento ativo para revogar." });
    }

    await closeOpenTranscripts(patient.id, own.id);
    const deleted = body.choice === "deleted" ? await deleteTranscriptsOf(patient.id, own.id, "consent_revoked") : 0;

    await auditClinical({
      companyId: req.companyId!,
      userId: user.id,
      action,
      resourceType: "session_consent",
      resourceId: consentId,
      patientId: patient.id,
      ip: req.ip,
      userAgent: req.get("user-agent"),
      details: { by: "psychologist", choice: body.choice, transcriptsDeleted: deleted },
    });

    res.json({ ok: true, transcriptsDeleted: deleted });
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ message: "Escolha se as transcrições serão mantidas ou apagadas." });
    console.error("POST consent revoke error:", error);
    res.status(500).json({ message: "Erro ao revogar o consentimento." });
  }
});

export default router;
