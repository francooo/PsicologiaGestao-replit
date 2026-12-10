import { Router } from "express";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { db } from "../db";
import { appointmentReschedules, users } from "@shared/schema";
import { requireAuth, requireCompany } from "../middleware/auth-guards";
import { checkScheduleChange, loadAppointmentFor, moveAppointment } from "../lib/appointment-schedule";
import { syncAppointmentToCalendar } from "../lib/calendar-sync";
import { sendRescheduleNotice } from "../lib/reschedule-notice";

// Mounted at /api/appointments — moving a session that already exists:
//   PATCH /:id/schedule     "Editar": fixes date/time/room typed wrong (no history, patient not told)
//   POST  /:id/reschedule   "Remarcar": the patient or the psychologist asked for another time
//                           (history row + WhatsApp to the patient; also brings a canceled one back)
//   GET   /:id/reschedules  the session's reschedules, newest first
const router = Router();
router.use(requireAuth, requireCompany);

const scheduleSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida."),
  startTime: z.string().min(4, "Horário de início inválido."),
  endTime: z.string().min(4, "Horário de término inválido."),
  roomId: z.coerce.number().int().min(0, "Selecione uma sala."),
});

const rescheduleSchema = scheduleSchema.extend({
  requestedBy: z.enum(["patient", "psychologist"], { errorMap: () => ({ message: "Informe quem pediu a remarcação." }) }),
  reason: z.string().trim().max(300, "Motivo muito longo (até 300 caracteres).").nullish(),
});

const firstIssue = (error: z.ZodError) => {
  const issue = error.issues[0];
  return { message: issue.message, field: String(issue.path[0] ?? "") };
};

router.patch("/:id/schedule", async (req, res) => {
  try {
    const companyId = req.companyId!;
    const appt = await loadAppointmentFor(req, Number(req.params.id));
    if (!appt) return res.status(404).json({ message: "Sessão não encontrada." });
    const parsed = scheduleSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(firstIssue(parsed.error));

    const check = await checkScheduleChange(req, appt, parsed.data, "edit");
    if (!check.ok) return res.status(check.status).json(check.body);

    const updated = await db.transaction((tx) => moveAppointment(tx, companyId, appt, check.data));
    const googleCalendar = await syncAppointmentToCalendar(companyId, updated);
    res.json({ appointment: updated, googleCalendar });
  } catch (error) {
    console.error("PATCH /api/appointments/:id/schedule:", error);
    res.status(500).json({ message: "Não foi possível salvar a alteração. Tente novamente." });
  }
});

router.post("/:id/reschedule", async (req, res) => {
  try {
    const companyId = req.companyId!;
    const appt = await loadAppointmentFor(req, Number(req.params.id));
    if (!appt) return res.status(404).json({ message: "Sessão não encontrada." });
    const parsed = rescheduleSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(firstIssue(parsed.error));

    const check = await checkScheduleChange(req, appt, parsed.data, "reschedule");
    if (!check.ok) return res.status(check.status).json(check.body);
    const data = check.data;

    const updated = await db.transaction(async (tx) => {
      const moved = await moveAppointment(
        tx,
        companyId,
        appt,
        data,
        appt.status === "canceled" || appt.status === "cancelled" ? { status: "scheduled" } : {},
      );
      await tx.insert(appointmentReschedules).values({
        companyId,
        appointmentId: appt.id,
        fromDate: appt.date,
        fromStartTime: appt.startTime,
        fromEndTime: appt.endTime,
        fromRoomId: appt.roomId,
        toDate: data.date,
        toStartTime: data.startTime,
        toEndTime: data.endTime,
        toRoomId: data.roomId,
        requestedBy: parsed.data.requestedBy,
        reason: parsed.data.reason || null,
        createdBy: (req.user as { id: number }).id,
      });
      return moved;
    });

    const googleCalendar = await syncAppointmentToCalendar(companyId, updated);
    const notice = await sendRescheduleNotice(companyId, updated);
    res.json({ appointment: updated, googleCalendar, notice });
  } catch (error) {
    console.error("POST /api/appointments/:id/reschedule:", error);
    res.status(500).json({ message: "Não foi possível remarcar a sessão. Tente novamente." });
  }
});

router.get("/:id/reschedules", async (req, res) => {
  try {
    const appt = await loadAppointmentFor(req, Number(req.params.id));
    if (!appt) return res.status(404).json({ message: "Sessão não encontrada." });
    const rows = await db
      .select({
        id: appointmentReschedules.id,
        fromDate: appointmentReschedules.fromDate,
        fromStartTime: appointmentReschedules.fromStartTime,
        fromEndTime: appointmentReschedules.fromEndTime,
        fromRoomId: appointmentReschedules.fromRoomId,
        toDate: appointmentReschedules.toDate,
        toStartTime: appointmentReschedules.toStartTime,
        toEndTime: appointmentReschedules.toEndTime,
        toRoomId: appointmentReschedules.toRoomId,
        requestedBy: appointmentReschedules.requestedBy,
        reason: appointmentReschedules.reason,
        createdAt: appointmentReschedules.createdAt,
        createdByName: users.fullName,
      })
      .from(appointmentReschedules)
      .leftJoin(users, eq(users.id, appointmentReschedules.createdBy))
      .where(eq(appointmentReschedules.appointmentId, appt.id))
      .orderBy(desc(appointmentReschedules.createdAt));
    res.json(rows);
  } catch (error) {
    console.error("GET /api/appointments/:id/reschedules:", error);
    res.status(500).json({ message: "Não foi possível carregar o histórico." });
  }
});

export default router;
