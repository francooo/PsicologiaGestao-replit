import type { Request } from "express";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import {
  appointmentReminders,
  appointments,
  roomBookings,
  whatsappMessages,
  type Appointment,
} from "@shared/schema";
import { MAX_PACKAGE_MONTHS_AHEAD, packageLastDate } from "@shared/packages";
import { isMissedStatus } from "@shared/appointment-status";
import { storage } from "../storage";
import { todaySaoPaulo } from "./companies";
import { findPackageConflicts, ONLINE_ROOM_ID } from "./appointment-packages";
import { normalizeTime } from "./room-bookings";
import { REMINDER_KIND } from "./auto-reminders";
import { CONFIRMATION_KIND } from "./session-confirmation-rules";

// Moving a session that already exists ("Editar" and "Remarcar"): who may do it, which new
// date/time/room is valid, and the move itself (appointment + its room booking + reminders).

export const STAFF_ROLES = ["admin", "receptionist"];
type User = { id: number; role: string };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type FieldProblem = { message: string; field: string };

const minutes = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

/** What is wrong with an appointment's data, pointing at the form field to fix (null when valid). */
export async function appointmentProblem(
  companyId: number,
  data: { patientName: string; psychologistId: number; roomId: number; date: string; startTime: string; endTime: string },
): Promise<FieldProblem | null> {
  if (!data.patientName.trim()) return { field: "patientName", message: "Informe o nome do paciente." };
  if (!data.psychologistId) return { field: "psychologistId", message: "Selecione uma psicóloga." };
  if (!(await storage.getPsychologist(companyId, data.psychologistId))) {
    return { field: "psychologistId", message: "Psicóloga não encontrada nesta clínica." };
  }
  if (data.roomId !== ONLINE_ROOM_ID && !(await storage.getRoom(companyId, data.roomId))) {
    return { field: "roomId", message: "Sala não encontrada nesta clínica." };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date) || Number.isNaN(new Date(data.date).getTime())) {
    return { field: "date", message: "Data inválida." };
  }
  const time = /^\d{2}:\d{2}(:\d{2})?$/;
  if (!time.test(data.startTime)) return { field: "startTime", message: "Horário de início inválido." };
  if (!time.test(data.endTime)) return { field: "endTime", message: "Horário de término inválido." };
  if (minutes(data.endTime) <= minutes(data.startTime)) {
    return { field: "endTime", message: "O término precisa ser depois do início." };
  }
  return null;
}

/** The text saved on the room booking made together with an appointment. */
export const bookingPurpose = (patientName: string) => `Appointment with ${patientName}`;

/** The room booking made with an appointment (same room, psychologist, day, start and purpose). */
export function bookingWhere(
  companyId: number,
  a: { roomId: number; psychologistId: number; date: string; startTime: string; patientName: string },
) {
  return and(
    eq(roomBookings.companyId, companyId),
    eq(roomBookings.roomId, a.roomId),
    eq(roomBookings.psychologistId, a.psychologistId),
    eq(roomBookings.date, a.date),
    eq(roomBookings.startTime, a.startTime),
    eq(roomBookings.purpose, bookingPurpose(a.patientName)),
  );
}

const isStaff = (req: Request) => STAFF_ROLES.includes((req.user as User).role);

/** The appointment, when the user may change it: staff any of the clinic, a psychologist only hers. */
export async function loadAppointmentFor(req: Request, id: number): Promise<Appointment | null> {
  if (!Number.isInteger(id)) return null;
  const appt = await storage.getAppointment(req.companyId!, id);
  if (!appt) return null;
  if (!isStaff(req)) {
    const profile = await storage.getPsychologistByUserId(req.companyId!, (req.user as User).id);
    if (profile?.id !== appt.psychologistId) return null;
  }
  return appt;
}

export type ScheduleInput = { date: string; startTime: string; endTime: string; roomId: number };
export type ScheduleCheck =
  | { ok: true; data: ScheduleInput }
  | { ok: false; status: number; body: { message: string; field?: string; conflicts?: unknown } };

const brDate = (iso: string) => iso.split("-").reverse().join("/");
const isCanceled = (s: string) => s === "canceled" || s === "cancelled";

/**
 * Whether the session may move to `input`. mode "edit" corrects data (not for canceled sessions;
 * a past or completed one may be fixed); mode "reschedule" moves it to a future date (also brings
 * a canceled one back; not for completed ones). Both keep a package session inside the package's
 * limit and check the psychologist's agenda and the room, ignoring the session itself.
 */
export async function checkScheduleChange(
  req: Request,
  appt: Appointment,
  input: ScheduleInput,
  mode: "edit" | "reschedule",
): Promise<ScheduleCheck> {
  const companyId = req.companyId!;
  const fail = (status: number, message: string, field?: string) => ({ ok: false as const, status, body: { message, field } });

  if (mode === "edit" && isCanceled(appt.status)) {
    return fail(400, "Esta sessão está cancelada. Use Remarcar para trazê-la de volta em outra data.");
  }
  if (mode === "reschedule" && appt.status === "completed") {
    return fail(400, "Esta sessão já foi concluída e não pode ser remarcada. Use Editar para corrigir os dados.");
  }
  // A missed session stays in the agenda (it may be charged in the Fechamento do mês)
  if (mode === "reschedule" && isMissedStatus(appt.status)) {
    return fail(400, "O paciente faltou a esta sessão, por isso ela não pode ser remarcada. Para repor, agende uma nova sessão.");
  }

  const problem = await appointmentProblem(companyId, { ...input, patientName: appt.patientName, psychologistId: appt.psychologistId });
  if (problem) return { ok: false, status: 400, body: problem };
  const startTime = normalizeTime(input.startTime);
  const endTime = normalizeTime(input.endTime);
  if (!startTime || !endTime) return fail(400, "Horário inválido.", "startTime");
  const data: ScheduleInput = { date: input.date, startTime, endTime, roomId: input.roomId };

  const unchanged =
    data.date === appt.date && data.startTime === appt.startTime && data.endTime === appt.endTime && data.roomId === appt.roomId;
  if (unchanged) return fail(400, "Escolha uma data, horário ou sala diferente da atual.", "date");

  if (mode === "reschedule" && data.date < todaySaoPaulo()) return fail(400, "Essa data já passou.", "date");

  // A package session stays in the package: same limit as "Adicionar sessão"
  if (appt.packageId) {
    const [first] = await db
      .select({ date: appointments.date })
      .from(appointments)
      .where(and(eq(appointments.companyId, companyId), eq(appointments.packageId, appt.packageId)))
      .orderBy(asc(appointments.date))
      .limit(1);
    const last = packageLastDate((first?.date ?? appt.date).slice(0, 7));
    if (data.date > last) {
      return fail(
        400,
        `Sessões do pacote podem ir até ${MAX_PACKAGE_MONTHS_AHEAD} meses depois do mês do pacote (até ${brDate(last)}).`,
        "date",
      );
    }
  }

  const own = appt.roomId === ONLINE_ROOM_ID ? [] : await db.select({ id: roomBookings.id }).from(roomBookings).where(bookingWhere(companyId, appt));
  const conflicts = await findPackageConflicts(
    companyId,
    { psychologistId: appt.psychologistId, roomId: data.roomId, items: [{ date: data.date, startTime, endTime }] },
    { selfBooking: !isStaff(req), excludeAppointmentId: appt.id, excludeBookingIds: own.map((b) => b.id) },
  );
  if (conflicts.length) {
    return {
      ok: false,
      status: 409,
      body: { message: `Conflito de horário: ${conflicts[0].reasons.join("; ")}.`, field: "startTime", conflicts },
    };
  }
  return { ok: true, data };
}

/**
 * Moves the appointment to `data` inside the transaction: the appointment row, its room booking
 * (updated, removed when it became online, created when it left online) and, when the day or
 * time changed, the reminders already sent for the old time, so the new time gets its own.
 */
export async function moveAppointment(
  tx: Tx,
  companyId: number,
  appt: Appointment,
  data: ScheduleInput,
  extra: Partial<Pick<Appointment, "status">> = {},
): Promise<Appointment> {
  const [updated] = await tx
    .update(appointments)
    .set({ date: data.date, startTime: data.startTime, endTime: data.endTime, roomId: data.roomId, ...extra })
    .where(and(eq(appointments.companyId, companyId), eq(appointments.id, appt.id)))
    .returning();

  const [booking] =
    appt.roomId === ONLINE_ROOM_ID
      ? []
      : await tx.select({ id: roomBookings.id }).from(roomBookings).where(bookingWhere(companyId, appt)).limit(1);
  const toOnline = data.roomId === ONLINE_ROOM_ID;
  if (booking && toOnline) {
    await tx.delete(roomBookings).where(eq(roomBookings.id, booking.id));
  } else if (booking) {
    await tx
      .update(roomBookings)
      .set({ roomId: data.roomId, date: data.date, startTime: data.startTime, endTime: data.endTime })
      .where(eq(roomBookings.id, booking.id));
  } else if (!toOnline) {
    await tx.insert(roomBookings).values({
      companyId,
      roomId: data.roomId,
      psychologistId: appt.psychologistId,
      date: data.date,
      startTime: data.startTime,
      endTime: data.endTime,
      purpose: bookingPurpose(appt.patientName),
    });
  }

  if (data.date !== appt.date || data.startTime !== appt.startTime) {
    await tx.delete(appointmentReminders).where(eq(appointmentReminders.appointmentId, appt.id));
    await tx
      .delete(whatsappMessages)
      .where(and(eq(whatsappMessages.appointmentId, appt.id), inArray(whatsappMessages.kind, [REMINDER_KIND, CONFIRMATION_KIND])));
  }
  return updated;
}
