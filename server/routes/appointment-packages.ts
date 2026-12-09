import { Router, type Request } from "express";
import { z } from "zod";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { appointmentPackages, appointments, roomBookings, type Appointment } from "@shared/schema";
import { MAX_PACKAGE_SESSIONS, splitPackagePrice } from "@shared/packages";
import { requireAuth, requireCompany } from "../middleware/auth-guards";
import { storage } from "../storage";
import { todaySaoPaulo } from "../lib/companies";
import { findPackageConflicts, normalizeItems, ONLINE_ROOM_ID } from "../lib/appointment-packages";
import { syncAppointmentToCalendar, type CalendarSync } from "../lib/calendar-sync";

// Mounted at /api/appointment-packages — "Agendar pacote": every session of a patient's month in
// one go. preview checks the dates (nothing saved); create saves the package, its appointments and
// the room bookings in one transaction; cancel cancels the sessions still to come.
const router = Router();
router.use(requireAuth, requireCompany);

const STAFF = ["admin", "receptionist"];
type User = { id: number; role: string };

const itemSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida."),
  startTime: z.string().min(4),
  endTime: z.string().min(4),
});

const packageSchema = z.object({
  patientName: z.string().trim().min(1, "Informe o nome do paciente.").max(200),
  psychologistId: z.coerce.number().int().min(0),
  roomId: z.coerce.number().int().min(0),
  sessionType: z.string().trim().max(80).nullish(),
  status: z.enum(["scheduled", "confirmed"]).default("scheduled"),
  notes: z.string().trim().max(500).nullish(),
  label: z.string().trim().min(1).max(60),
  totalPrice: z.coerce.number().min(0).max(1_000_000).nullish(),
  items: z
    .array(itemSchema)
    .min(1, "Escolha pelo menos uma data.")
    .max(MAX_PACKAGE_SESSIONS, `No máximo ${MAX_PACKAGE_SESSIONS} sessões por pacote.`),
});
type PackageInput = z.infer<typeof packageSchema>;

type Problem = { status: number; body: { message: string; field?: string; conflicts?: unknown } };

/**
 * Validates the package like a single appointment (psychologists always book for themselves,
 * room and psychologist belong to the clinic, valid times) and normalizes the times.
 */
async function prepare(req: Request): Promise<{ data: PackageInput & { items: { date: string; startTime: string; endTime: string }[] }; self: boolean } | Problem> {
  const parsed = packageSchema.safeParse(req.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { status: 400, body: { message: issue.message, field: String(issue.path[0] ?? "") } };
  }
  const data = parsed.data;
  const user = req.user as User;
  const companyId = req.companyId!;
  let self = false;
  if (user.role === "psychologist") {
    const profile = await storage.getPsychologistByUserId(companyId, user.id);
    if (!profile) return { status: 400, body: { message: "Perfil de psicóloga não encontrado. Peça ao administrador para criar seu perfil." } };
    data.psychologistId = profile.id;
    self = true;
  }
  if (!data.psychologistId || !(await storage.getPsychologist(companyId, data.psychologistId))) {
    return { status: 400, body: { message: "Selecione uma psicóloga.", field: "psychologistId" } };
  }
  if (data.roomId !== ONLINE_ROOM_ID && !(await storage.getRoom(companyId, data.roomId))) {
    return { status: 400, body: { message: "Selecione uma sala ou escolha a modalidade online.", field: "roomId" } };
  }
  const items = normalizeItems(data.items);
  if (!items) return { status: 400, body: { message: "Há um horário inválido na lista de sessões.", field: "items" } };
  const bad = items.findIndex((i) => i.endTime <= i.startTime);
  if (bad !== -1) return { status: 400, body: { message: "O término precisa ser depois do início.", field: "items", conflicts: [{ index: bad, reasons: ["Término antes do início"] }] } };
  const today = todaySaoPaulo();
  const past = items.findIndex((i) => i.date < today);
  if (past !== -1) return { status: 400, body: { message: "Há uma data que já passou.", field: "items", conflicts: [{ index: past, reasons: ["Data que já passou"] }] } };
  return { data: { ...data, items }, self };
}

// POST /api/appointment-packages/preview — which dates can't be booked, and why (nothing saved)
router.post("/preview", async (req, res) => {
  try {
    const prepared = await prepare(req);
    if ("status" in prepared) return res.status(prepared.status).json(prepared.body);
    const { data, self } = prepared;
    const conflicts = await findPackageConflicts(req.companyId!, data, { selfBooking: self });
    res.json({ conflicts, sessionPrices: splitPackagePrice(data.totalPrice ?? 0, data.items.length) });
  } catch (error) {
    console.error("POST /api/appointment-packages/preview:", error);
    res.status(500).json({ message: "Não foi possível conferir as datas. Tente novamente." });
  }
});

// POST /api/appointment-packages — creates the package and all its sessions (all or nothing)
router.post("/", async (req, res) => {
  try {
    const prepared = await prepare(req);
    if ("status" in prepared) return res.status(prepared.status).json(prepared.body);
    const { data, self } = prepared;
    const companyId = req.companyId!;
    const conflicts = await findPackageConflicts(companyId, data, { selfBooking: self });
    if (conflicts.length) {
      return res.status(409).json({
        message: conflicts.length === 1 ? "Uma data tem conflito de horário. Ajuste ou remova antes de criar." : `${conflicts.length} datas têm conflito de horário. Ajuste ou remova antes de criar.`,
        field: "items",
        conflicts,
      });
    }

    const items = [...data.items].sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
    const prices = splitPackagePrice(data.totalPrice ?? 0, items.length);
    const online = data.roomId === ONLINE_ROOM_ID;
    const user = req.user as User;

    const { pkg, created } = await db.transaction(async (tx) => {
      const [pkg] = await tx
        .insert(appointmentPackages)
        .values({
          companyId,
          patientName: data.patientName,
          psychologistId: data.psychologistId,
          label: data.label,
          sessionsCount: items.length,
          totalPrice: data.totalPrice ? data.totalPrice.toFixed(2) : null,
          sessionPrice: prices.length ? prices[0].toFixed(2) : null,
          notes: data.notes || null,
          createdBy: user.id,
        })
        .returning();
      const created = await tx
        .insert(appointments)
        .values(
          items.map((it, i) => ({
            companyId,
            patientName: data.patientName,
            psychologistId: data.psychologistId,
            roomId: data.roomId,
            date: it.date,
            startTime: it.startTime,
            endTime: it.endTime,
            status: data.status,
            notes: data.notes || null,
            sessionType: data.sessionType || null,
            packageId: pkg.id,
            sessionPrice: prices.length ? prices[i].toFixed(2) : null,
          })),
        )
        .returning();
      if (!online) {
        await tx.insert(roomBookings).values(
          items.map((it) => ({
            companyId,
            roomId: data.roomId,
            psychologistId: data.psychologistId,
            date: it.date,
            startTime: it.startTime,
            endTime: it.endTime,
            purpose: `Appointment with ${data.patientName}`,
          })),
        );
      }
      return { pkg, created };
    });

    // Google Calendar after the commit, one at a time (never fails the request)
    const sync: Record<string, number> = {};
    for (const appt of created) {
      const r: CalendarSync = await syncAppointmentToCalendar(companyId, appt);
      sync[r] = (sync[r] ?? 0) + 1;
    }
    const googleCalendar: CalendarSync = sync.failed ? "failed" : sync.synced ? "synced" : sync.not_connected ? "not_connected" : "skipped";

    res.status(201).json({ package: pkg, appointments: created, googleCalendar, googleCalendarCounts: sync });
  } catch (error) {
    console.error("POST /api/appointment-packages:", error);
    res.status(500).json({ message: "Não foi possível criar o pacote. Nenhuma consulta foi criada; tente novamente." });
  }
});

/** The package when the user may see it: psychologists only reach their own. */
async function loadPackage(req: Request, id: number) {
  const [pkg] = await db
    .select()
    .from(appointmentPackages)
    .where(and(eq(appointmentPackages.id, id), eq(appointmentPackages.companyId, req.companyId!)));
  if (!pkg) return null;
  const user = req.user as User;
  if (!STAFF.includes(user.role)) {
    const profile = await storage.getPsychologistByUserId(req.companyId!, user.id);
    if (profile?.id !== pkg.psychologistId) return null;
  }
  return pkg;
}

const sessionsOf = (companyId: number, packageId: number) =>
  db
    .select()
    .from(appointments)
    .where(and(eq(appointments.companyId, companyId), eq(appointments.packageId, packageId)))
    .orderBy(asc(appointments.date), asc(appointments.startTime));

// GET /api/appointment-packages/:id — the package and its sessions
router.get("/:id", async (req, res) => {
  try {
    const pkg = await loadPackage(req, Number(req.params.id));
    if (!pkg) return res.status(404).json({ message: "Pacote não encontrado." });
    res.json({ ...pkg, appointments: await sessionsOf(req.companyId!, pkg.id) });
  } catch (error) {
    console.error("GET /api/appointment-packages/:id:", error);
    res.status(500).json({ message: "Não foi possível carregar o pacote." });
  }
});

// POST /api/appointment-packages/:id/cancel — cancels the sessions still to come (past and
// completed ones stay), frees their rooms and removes them from Google Calendar
router.post("/:id/cancel", async (req, res) => {
  try {
    const companyId = req.companyId!;
    const pkg = await loadPackage(req, Number(req.params.id));
    if (!pkg) return res.status(404).json({ message: "Pacote não encontrado." });
    const today = todaySaoPaulo();
    const upcoming = (await sessionsOf(companyId, pkg.id)).filter(
      (a) => a.date >= today && !["canceled", "cancelled", "completed"].includes(a.status),
    );

    const canceled: Appointment[] = await db.transaction(async (tx) => {
      const rows = upcoming.length
        ? await tx
            .update(appointments)
            .set({ status: "canceled" })
            .where(and(eq(appointments.companyId, companyId), inArray(appointments.id, upcoming.map((a) => a.id))))
            .returning()
        : [];
      // The room bookings made with the sessions (same room, psychologist, day, time and purpose)
      for (const a of rows) {
        if (a.roomId === ONLINE_ROOM_ID) continue;
        await tx
          .delete(roomBookings)
          .where(
            and(
              eq(roomBookings.companyId, companyId),
              eq(roomBookings.roomId, a.roomId),
              eq(roomBookings.psychologistId, a.psychologistId),
              eq(roomBookings.date, a.date),
              eq(roomBookings.startTime, a.startTime),
              eq(roomBookings.purpose, `Appointment with ${a.patientName}`),
            ),
          );
      }
      await tx.update(appointmentPackages).set({ status: "canceled" }).where(eq(appointmentPackages.id, pkg.id));
      return rows;
    });

    for (const a of canceled) await syncAppointmentToCalendar(companyId, a);
    res.json({ ok: true, canceled: canceled.length });
  } catch (error) {
    console.error("POST /api/appointment-packages/:id/cancel:", error);
    res.status(500).json({ message: "Não foi possível cancelar as sessões. Tente novamente." });
  }
});

export default router;
