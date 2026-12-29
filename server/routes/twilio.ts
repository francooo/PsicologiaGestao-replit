import { Router, type Request } from "express";
import { timingSafeEqual } from "crypto";
import { and, desc, eq, ne } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { appointments, companies, whatsappMessages } from "@shared/schema";
import { MAX_PER_RUN, runAutoReminders, updateMessageStatus, whatsappDay } from "../lib/auto-reminders";
import { runAutoConfirmations } from "../lib/auto-confirmations";
import { CONFIRMATION_KIND, parseReply, replyStatus, sessionStartsAt } from "../lib/session-confirmation-rules";
import { syncAppointmentToCalendar } from "../lib/calendar-sync";
import { isValidTwilioSignature } from "../services/twilio";
import { getAppUrl } from "../services/email";

// Mounted at /api — machine-to-machine routes, outside the session/company gate:
//   /api/cron/whatsapp-reminders  scheduler (cron-job.org every 15 min, Vercel Cron daily) — CRON_SECRET
//   /api/twilio/status            Twilio status callback — X-Twilio-Signature
//   /api/twilio/incoming          patient messages to the sender (confirmation buttons) — X-Twilio-Signature
const router = Router();

export function hasCronSecret(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  // Vercel Cron sends "Authorization: Bearer <CRON_SECRET>"; cron-job.org can send it too, or ?key=
  const header = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  const given = header || (typeof req.query.key === "string" ? req.query.key : "");
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const runReminders = async (req: Request, res: any) => {
  if (!hasCronSecret(req)) return res.status(401).json({ message: "Não autorizado" });
  try {
    const reminders = await runAutoReminders();
    // Confirmations share the run's budget; reminders (closer to the session) go first
    const used = reminders.sent + reminders.failed;
    const confirmations = await runAutoConfirmations(MAX_PER_RUN - used);
    res.json({ ...reminders, confirmations });
  } catch (error) {
    console.error("cron whatsapp-reminders error:", error);
    res.status(500).json({ message: "Falha ao enviar lembretes" });
  }
};
router.get("/cron/whatsapp-reminders", runReminders);
router.post("/cron/whatsapp-reminders", runReminders);

// Twilio posts form fields (MessageSid, MessageStatus, ErrorCode, ...) for each status change
router.post("/twilio/status", async (req, res) => {
  const params = Object.fromEntries(Object.entries(req.body ?? {}).map(([k, v]) => [k, String(v)]));
  const url = `${getAppUrl()}/api/twilio/status`;
  if (!isValidTwilioSignature(url, params, req.header("X-Twilio-Signature"))) {
    return res.status(403).send("invalid signature");
  }
  try {
    if (params.MessageSid && params.MessageStatus) {
      await updateMessageStatus(params.MessageSid, params.MessageStatus, params.ErrorCode || undefined);
    }
    res.status(204).end();
  } catch (error) {
    console.error("twilio status error:", error);
    res.status(500).end();
  }
});

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const twiml = (res: any, text: string | null) =>
  res
    .type("text/xml")
    .send(text ? `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${xml(text)}</Message></Response>` : "<Response/>");

/** The confirmation message this reply answers: the one tapped (buttons) or the last sent to the number. */
async function findConfirmation(repliedSid: string | undefined, fromDigits: string) {
  const cols = {
    id: whatsappMessages.id,
    companyId: whatsappMessages.companyId,
    appointmentId: whatsappMessages.appointmentId,
    kind: whatsappMessages.kind,
    reply: whatsappMessages.reply,
  };
  if (repliedSid) {
    const [row] = await db.select(cols).from(whatsappMessages).where(eq(whatsappMessages.twilioSid, repliedSid));
    // A tap on another kind of message (e.g. the reminder) is not a confirmation
    return row ? (row.kind === CONFIRMATION_KIND ? row : null) : undefined;
  }
  if (!fromDigits) return undefined;
  const [row] = await db
    .select(cols)
    .from(whatsappMessages)
    .where(and(eq(whatsappMessages.toPhone, fromDigits), eq(whatsappMessages.kind, CONFIRMATION_KIND), ne(whatsappMessages.status, "skipped")))
    .orderBy(desc(whatsappMessages.createdAt))
    .limit(1);
  return row;
}

async function clinicName(companyId: number | undefined, fromDigits: string) {
  if (companyId) {
    const [c] = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId));
    if (c) return c.name;
  }
  if (fromDigits) {
    const [m] = await db
      .select({ name: companies.name })
      .from(whatsappMessages)
      .innerJoin(companies, eq(companies.id, whatsappMessages.companyId))
      .where(eq(whatsappMessages.toPhone, fromDigits))
      .orderBy(desc(whatsappMessages.createdAt))
      .limit(1);
    if (m) return m.name;
  }
  return null;
}

// The patient answered the sender: a tap on "Confirmar presença" / "Não poderei ir" (or, in the
// Sandbox, "1" / "2"). Never logs the phone, the name or the text (LGPD).
router.post("/twilio/incoming", async (req, res) => {
  const params = Object.fromEntries(Object.entries(req.body ?? {}).map(([k, v]) => [k, String(v)]));
  const url = `${getAppUrl()}/api/twilio/incoming`;
  if (!isValidTwilioSignature(url, params, req.header("X-Twilio-Signature"))) {
    return res.status(403).send("invalid signature");
  }
  try {
    const fromDigits = (params.From ?? "").replace(/\D/g, "");
    const reply = parseReply(params.ButtonPayload, params.Body);
    const row = reply ? await findConfirmation(params.OriginalRepliedMessageSid || undefined, fromDigits) : undefined;
    const clinic = (await clinicName(row?.companyId, fromDigits)) ?? "clínica";

    if (!reply) return twiml(res, `Este número só envia avisos automáticos. Para falar sobre sua consulta, fale direto com a ${clinic}.`);
    if (!row || !row.appointmentId) return twiml(res, `Essa consulta mudou. Para confirmar, fale direto com a ${clinic}.`);

    const [appt] = await db
      .select()
      .from(appointments)
      .where(and(eq(appointments.id, row.appointmentId), eq(appointments.companyId, row.companyId)));
    const date = appt ? String(appt.date).slice(0, 10) : "";
    const time = appt ? String(appt.startTime).slice(0, 5) : "";
    const next = appt ? replyStatus({ status: appt.status, startsAt: sessionStartsAt(date, time) }, reply, row.reply) : null;
    if (!appt || !next) {
      console.log(`twilio incoming: appointment ${row.appointmentId} ${reply} ignored (status ${appt?.status ?? "gone"})`);
      return twiml(res, `Essa consulta mudou. Para confirmar, fale direto com a ${clinic}.`);
    }

    const updated = appt.status === next ? appt : await storage.updateAppointment(row.companyId, appt.id, { status: next });
    await db
      .update(whatsappMessages)
      .set({ reply, repliedAt: new Date(), updatedAt: new Date() })
      .where(eq(whatsappMessages.id, row.id));
    if (updated && updated !== appt) await syncAppointmentToCalendar(row.companyId, updated).catch(() => undefined);
    console.log(`twilio incoming: appointment ${appt.id} ${reply} → ${next}`);

    return twiml(
      res,
      reply === "confirm"
        ? `Presença confirmada ✅ Até ${whatsappDay(date)} às ${time}.`
        : `Tudo bem, avisamos a ${clinic}. Para remarcar, fale com a clínica.`,
    );
  } catch (error) {
    console.error("twilio incoming error:", error instanceof Error ? error.message : error);
    res.status(500).end();
  }
});

export default router;
