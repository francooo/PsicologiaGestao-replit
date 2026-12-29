import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { db } from "../db";
import { appointments, companies, whatsappMessages } from "@shared/schema";
import { PHONE_ISSUE_TEXT, findPhone, patientIndex, toWhatsAppNumber } from "./patient-phone";
import { isTwilioConfigured, sendWhatsApp } from "../services/twilio";
import { getAppUrl } from "../services/email";
import { TRIAL_WHATSAPP_LIMIT_TEXT, trialWhatsappLeft } from "./trial-limits";
import { whatsappDay, type ReminderRunSummary } from "./auto-reminders";
import { CONFIRMABLE_STATUSES, CONFIRMATION_KIND, confirmLeadHours, sessionStartsAt } from "./session-confirmation-rules";

// Session confirmation by WhatsApp (Twilio template with two buttons), sent by the same scheduler
// as the reminders, to the clinics that turned the automatic reminders on:
//   TWILIO_CONFIRMATION_CONTENT_SID — approved template "confirmacao_consulta" (quick reply):
//   "Olá {{1}}, você tem consulta na {{2}} em {{3}} às {{4}}. Pode confirmar sua presença?"
//   buttons "Confirmar presença" (id confirmar) and "Não poderei ir" (id nao_vou).
// The patient's tap arrives at POST /api/twilio/incoming (routes/twilio.ts).
// Without the template it only goes as free text through the Sandbox (tests); in production, nothing.

const SANDBOX_FROM = "whatsapp:+14155238886";
const spDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);

export const isConfirmationReady = () =>
  isTwilioConfigured() && (!!process.env.TWILIO_CONFIRMATION_CONTENT_SID || process.env.TWILIO_WHATSAPP_FROM === SANDBOX_FROM);

export async function runAutoConfirmations(budget: number, now = new Date()): Promise<ReminderRunSummary> {
  const summary: ReminderRunSummary = { configured: isConfirmationReady(), clinics: 0, sent: 0, skipped: 0, failed: 0 };
  if (!summary.configured || budget <= 0) return summary;

  const today = spDate(now);
  const clinics = await db
    .select({ id: companies.id, name: companies.name, leadHours: companies.reminderLeadHours, billingStatus: companies.billingStatus })
    .from(companies)
    .where(
      and(
        eq(companies.whatsappAutoReminders, true),
        eq(companies.status, "active"),
        or(isNull(companies.accessValidUntil), gte(companies.accessValidUntil, today)),
      ),
    );
  summary.clinics = clinics.length;

  for (const clinic of clinics) {
    if (budget <= 0) break;
    const lead = confirmLeadHours(clinic.leadHours) * 3600_000;
    const until = spDate(new Date(now.getTime() + lead));

    // Nobody confirmed yet, from today to the end of the window, and no confirmation row yet
    // (or only a "skipped" one: the phone may have been fixed since)
    const rows = await db
      .select({
        id: appointments.id,
        patientName: appointments.patientName,
        psychologistId: appointments.psychologistId,
        date: appointments.date,
        startTime: appointments.startTime,
      })
      .from(appointments)
      .leftJoin(
        whatsappMessages,
        and(eq(whatsappMessages.appointmentId, appointments.id), eq(whatsappMessages.kind, CONFIRMATION_KIND)),
      )
      .where(
        and(
          eq(appointments.companyId, clinic.id),
          gte(appointments.date, today),
          lte(appointments.date, until),
          inArray(appointments.status, CONFIRMABLE_STATUSES),
          or(isNull(whatsappMessages.id), eq(whatsappMessages.status, "skipped")),
        ),
      )
      .orderBy(appointments.date, appointments.startTime);

    const due = rows.filter((a) => {
      const ms = sessionStartsAt(String(a.date), String(a.startTime)).getTime() - now.getTime();
      return ms > 0 && ms <= lead;
    });
    if (due.length === 0) continue;

    let trialLeft = await trialWhatsappLeft(clinic.id, clinic.billingStatus);
    if (trialLeft <= 0) {
      console.warn(`auto confirmations: clinic ${clinic.id} — ${TRIAL_WHATSAPP_LIMIT_TEXT}`);
      continue;
    }
    const byName = await patientIndex(clinic.id);

    for (const a of due) {
      if (budget <= 0 || trialLeft <= 0) break;
      const found = findPhone(a, byName);
      const phone = found.phone ? toWhatsAppNumber(found.phone) : null;

      // Claim first: a parallel run (or a retry) can't send it twice
      const [claimed] = await db
        .insert(whatsappMessages)
        .values({ companyId: clinic.id, appointmentId: a.id, kind: CONFIRMATION_KIND, toPhone: phone, status: "sending" })
        .onConflictDoUpdate({
          target: [whatsappMessages.appointmentId, whatsappMessages.kind],
          set: { status: "sending", toPhone: phone, error: null, updatedAt: new Date() },
          where: eq(whatsappMessages.status, "skipped"),
        })
        .returning({ id: whatsappMessages.id });
      if (!claimed) continue;

      if (!phone) {
        await db
          .update(whatsappMessages)
          .set({ status: "skipped", error: PHONE_ISSUE_TEXT[found.issue ?? "no_phone"], updatedAt: new Date() })
          .where(eq(whatsappMessages.id, claimed.id));
        summary.skipped++;
        continue;
      }

      budget--;
      trialLeft--;
      const date = String(a.date).slice(0, 10);
      const firstName = a.patientName.trim().split(/\s+/)[0] ?? "";
      const day = whatsappDay(date);
      const time = String(a.startTime).slice(0, 5);
      const contentSid = process.env.TWILIO_CONFIRMATION_CONTENT_SID || undefined;

      const result = await sendWhatsApp({
        to: phone,
        // Approved template: {{1}} first name, {{2}} clinic, {{3}} day, {{4}} time + the two buttons
        contentSid,
        contentVariables: { "1": firstName, "2": clinic.name, "3": day, "4": time },
        // Sandbox only (no buttons there): the patient answers 1 or 2
        body: contentSid
          ? undefined
          : `Olá, ${firstName}! Você tem consulta na ${clinic.name} em *${day}* às *${time}*. Pode confirmar sua presença?\n\nResponda *1* para confirmar ou *2* se não puder ir.`,
        statusCallback: `${getAppUrl()}/api/twilio/status`,
      });

      await db
        .update(whatsappMessages)
        .set(
          result.ok
            ? { status: "sent", twilioSid: result.sid, error: null, updatedAt: new Date() }
            : { status: "failed", error: result.error.slice(0, 500), updatedAt: new Date() },
        )
        .where(eq(whatsappMessages.id, claimed.id));
      if (result.ok) summary.sent++;
      else summary.failed++;
    }
  }
  return summary;
}

export type ConfirmationInfo = { status: string; reply: string | null; repliedAt: Date | null; sentAt: Date };

/** The confirmation message of each appointment (what the agenda shows next to the status). */
export async function confirmationsByAppointment(ids: number[]) {
  const map = new Map<number, ConfirmationInfo>();
  if (ids.length === 0) return map;
  const rows = await db
    .select({
      appointmentId: whatsappMessages.appointmentId,
      status: whatsappMessages.status,
      reply: whatsappMessages.reply,
      repliedAt: whatsappMessages.repliedAt,
      sentAt: whatsappMessages.createdAt,
    })
    .from(whatsappMessages)
    .where(and(inArray(whatsappMessages.appointmentId, ids), eq(whatsappMessages.kind, CONFIRMATION_KIND)));
  for (const r of rows) if (r.appointmentId) map.set(r.appointmentId, { status: r.status, reply: r.reply, repliedAt: r.repliedAt, sentAt: r.sentAt });
  return map;
}
