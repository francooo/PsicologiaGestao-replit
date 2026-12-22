import { eq } from "drizzle-orm";
import { db } from "../db";
import { companies, whatsappMessages, type Appointment } from "@shared/schema";
import { PHONE_ISSUE_TEXT, findPhone, patientIndex, toWhatsAppNumber } from "./patient-phone";
import { whatsappDay } from "./auto-reminders";
import { isTwilioConfigured, sendWhatsApp } from "../services/twilio";
import { getAppUrl } from "../services/email";
import { TRIAL_WHATSAPP_LIMIT_TEXT, trialWhatsappLeft } from "./trial-limits";

// "Remarcar": tells the patient the new date by WhatsApp (Twilio), right after the move. Same
// rules as the automatic reminders: only clinics that turned them on, through the platform sender.
//   TWILIO_RESCHEDULE_CONTENT_SID — approved template "consulta_remarcada" (HX...):
//   "Olá {{1}}, sua consulta na {{2}} foi remarcada para {{3}} às {{4}}. Em caso de dúvida, fale com a clínica."
//   Without it the text below goes as free text, which only the Sandbox / a 24h session accepts.

export const RESCHEDULE_KIND = "appointment_rescheduled";

/** What happened to the notice; the screen explains it and offers the manual WhatsApp when not sent. */
export type RescheduleNotice =
  | { status: "sent" }
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string };

/** Never throws: a failed notice must not undo the reschedule. */
export async function sendRescheduleNotice(companyId: number, appt: Appointment): Promise<RescheduleNotice> {
  try {
    const [clinic] = await db
      .select({ name: companies.name, auto: companies.whatsappAutoReminders, billingStatus: companies.billingStatus })
      .from(companies)
      .where(eq(companies.id, companyId));
    if (!clinic?.auto) return { status: "skipped", reason: "Os lembretes automáticos por WhatsApp estão desligados na clínica" };
    if (!isTwilioConfigured()) return { status: "skipped", reason: "O envio automático de WhatsApp não está configurado" };
    if ((await trialWhatsappLeft(companyId, clinic.billingStatus)) <= 0) return { status: "skipped", reason: TRIAL_WHATSAPP_LIMIT_TEXT };

    const found = findPhone(appt, await patientIndex(companyId));
    const phone = found.phone ? toWhatsAppNumber(found.phone) : null;

    // One row per appointment and kind: each reschedule reopens it
    const [row] = await db
      .insert(whatsappMessages)
      .values({ companyId, appointmentId: appt.id, kind: RESCHEDULE_KIND, toPhone: phone, status: "sending" })
      .onConflictDoUpdate({
        target: [whatsappMessages.appointmentId, whatsappMessages.kind],
        set: { status: "sending", toPhone: phone, twilioSid: null, error: null, updatedAt: new Date() },
      })
      .returning({ id: whatsappMessages.id });

    if (!phone) {
      const reason = PHONE_ISSUE_TEXT[found.issue ?? "no_phone"];
      await db.update(whatsappMessages).set({ status: "skipped", error: reason, updatedAt: new Date() }).where(eq(whatsappMessages.id, row.id));
      return { status: "skipped", reason };
    }

    const firstName = appt.patientName.trim().split(/\s+/)[0] ?? "";
    const day = whatsappDay(appt.date);
    const time = appt.startTime.slice(0, 5);
    const contentSid = process.env.TWILIO_RESCHEDULE_CONTENT_SID || undefined;
    const result = await sendWhatsApp({
      to: phone,
      contentSid,
      contentVariables: { "1": firstName, "2": clinic.name, "3": day, "4": time },
      body: contentSid
        ? undefined
        : `Olá, ${firstName}! Sua consulta na ${clinic.name} foi remarcada para *${day}* às *${time}*. Em caso de dúvida, fale com a clínica.`,
      statusCallback: `${getAppUrl()}/api/twilio/status`,
    });

    await db
      .update(whatsappMessages)
      .set(
        result.ok
          ? { status: "sent", twilioSid: result.sid, error: null, updatedAt: new Date() }
          : { status: "failed", error: result.error.slice(0, 500), updatedAt: new Date() },
      )
      .where(eq(whatsappMessages.id, row.id));
    return result.ok ? { status: "sent" } : { status: "failed", reason: "O WhatsApp não aceitou a mensagem" };
  } catch (error) {
    console.error("sendRescheduleNotice:", error);
    return { status: "failed", reason: "Erro ao enviar o WhatsApp" };
  }
}
