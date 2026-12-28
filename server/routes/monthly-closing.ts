import { Router, type Request } from "express";
import { z } from "zod";
import { and, asc, eq, gte, inArray, lte, notInArray } from "drizzle-orm";
import { db } from "../db";
import { appointments, companies, monthlyCharges, psychologists, transactions, users } from "@shared/schema";
import { DEFAULT_MESSAGES, fillMessage } from "@shared/whatsapp-message";
import { MISSED, MISSED_NOTICE } from "@shared/appointment-status";
import { requireAuth, requireCompany } from "../middleware/auth-guards";
import { storage } from "../storage";
import { todaySaoPaulo } from "../lib/companies";
import { nowSaoPaulo, sessionPassed, settlePastSessions } from "../lib/session-settle";
import { findPatient, findPhone, patientIndex, PHONE_ISSUE_TEXT } from "../lib/patient-phone";
import { monthName, monthRange, monthSchema, ownPsychologistId, parties } from "../lib/billing-parties";
import { displayPhone, templateBody } from "./whatsapp";

// Mounted at /api/monthly-closing — Fechamento do mês. For each patient: the month's sessions and
// missed sessions, what is owed, the WhatsApp charge (wa.me, with the psychologist's Pix key) and
// "Recebi", which books the income in the Financeiro. Sessions only keep the patient's name, so
// they are matched to the patient record the same way as Recibos and the WhatsApp reminders.
const router = Router();
router.use(requireAuth, requireCompany);

type User = { id: number; role: string; fullName: string };

export type DayKind = "done" | "missed" | "missed_notice" | "to_confirm" | "upcoming";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const cents = (n: number) => Math.round(n * 100) / 100;

async function loadSessions(companyId: number, from: string, to: string, psychologistId: number | null) {
  const conds = [
    eq(appointments.companyId, companyId),
    gte(appointments.date, from),
    lte(appointments.date, to),
    notInArray(appointments.status, ["canceled", "cancelled"]),
  ];
  if (psychologistId !== null) conds.push(eq(appointments.psychologistId, psychologistId));
  const rows = await db
    .select({
      id: appointments.id,
      date: appointments.date,
      startTime: appointments.startTime,
      endTime: appointments.endTime,
      status: appointments.status,
      patientName: appointments.patientName,
      psychologistId: appointments.psychologistId,
      packagePrice: appointments.sessionPrice,
      psychologistName: users.fullName,
      psychologistUserId: psychologists.userId,
      rate: psychologists.hourlyRate,
      pixKey: psychologists.pixKey,
    })
    .from(appointments)
    .leftJoin(psychologists, eq(psychologists.id, appointments.psychologistId))
    .leftJoin(users, eq(users.id, psychologists.userId))
    .where(and(...conds))
    .orderBy(asc(appointments.date), asc(appointments.startTime));
  // Passed sessions get their outcome from the confirmation (confirmed → done, not confirmed → missed)
  await settlePastSessions(companyId, rows);
  return rows;
}

type Session = Awaited<ReturnType<typeof loadSessions>>[number];

function dayKind(s: Session, today: string, now: string): DayKind {
  if (s.status === "completed") return "done";
  if (s.status === MISSED) return "missed";
  if (s.status === MISSED_NOTICE) return "missed_notice";
  return sessionPassed(s.date, s.endTime, today, now) ? "to_confirm" : "upcoming";
}

const BILLABLE: DayKind[] = ["done", "missed"];

async function buildMonth(req: Request, month: string, psychologistFilter: number | null) {
  const companyId = req.companyId!;
  const { from, to } = monthRange(month);
  const [sessions, byName, charges] = await Promise.all([
    loadSessions(companyId, from, to, psychologistFilter),
    patientIndex(companyId),
    db.select().from(monthlyCharges).where(and(eq(monthlyCharges.companyId, companyId), eq(monthlyCharges.month, month))),
  ]);
  const today = todaySaoPaulo();
  const now = nowSaoPaulo();
  const chargeByKey = new Map(charges.map((c) => [`${c.psychologistId}-${c.patientId}`, c]));

  type Row = ReturnType<typeof newRow>;
  function newRow(s: Session, patient: NonNullable<ReturnType<typeof findPatient>["patient"]>) {
    const p = parties(patient, s.date);
    const phone = findPhone(s, byName);
    return {
      key: `${s.psychologistId}-${patient.id}`,
      patientId: patient.id,
      patientName: patient.fullName,
      psychologistId: s.psychologistId,
      psychologistName: s.psychologistName ?? "",
      psychologistUserId: s.psychologistUserId ?? null,
      pixKey: s.pixKey?.trim() || null,
      payer: { name: p.payer.name, isGuardian: p.payer.isGuardian },
      phone: phone.phone,
      phoneDisplay: phone.phone ? displayPhone(phone.phone) : null,
      phoneIssue: phone.issue ? PHONE_ISSUE_TEXT[phone.issue] : null,
      days: [] as { appointmentId: number; date: string; startTime: string; status: string; kind: DayKind; price: number }[],
      sessionsCount: 0,
      chargedMissedCount: 0,
      noticeMissedCount: 0,
      toConfirmCount: 0,
      upcomingCount: 0,
      amount: 0,
      forecast: 0,
      charge: null as null | {
        id: number;
        status: string;
        amount: number;
        chargedAt: Date | null;
        paidAt: string | null;
        paidMethod: string | null;
        dates: string[] | null;
      },
      changedAfterPaid: false,
    };
  }

  const rows = new Map<string, Row>();
  const unmatched = new Map<string, { patientName: string; psychologistName: string; issue: string; count: number }>();

  for (const s of sessions) {
    const { patient, issue } = findPatient(s, byName);
    if (!patient) {
      const k = `${s.psychologistId}-${s.patientName.trim().toLowerCase()}`;
      const u = unmatched.get(k) ?? {
        patientName: s.patientName,
        psychologistName: s.psychologistName ?? "",
        issue: issue === "ambiguous" ? "Mais de um paciente com esse nome" : "Paciente não encontrado no cadastro de pacientes",
        count: 0,
      };
      u.count++;
      unmatched.set(k, u);
      continue;
    }
    const key = `${s.psychologistId}-${patient.id}`;
    const row = rows.get(key) ?? newRow(s, patient);
    rows.set(key, row);
    const kind = dayKind(s, today, now);
    // Package session → its share of the package; else the patient's price; else the psychologist's rate
    const price = Number(s.packagePrice ?? patient.sessionPrice ?? s.rate ?? 0) || 0;
    row.days.push({ appointmentId: s.id, date: s.date, startTime: String(s.startTime).slice(0, 5), status: s.status, kind, price });
    if (kind === "done") row.sessionsCount++;
    if (kind === "missed") row.chargedMissedCount++;
    if (kind === "missed_notice") row.noticeMissedCount++;
    if (kind === "to_confirm") row.toConfirmCount++;
    if (kind === "upcoming") row.upcomingCount++;
    if (BILLABLE.includes(kind)) row.amount = cents(row.amount + price);
    if (kind !== "missed_notice") row.forecast = cents(row.forecast + price);
  }

  // A paid month keeps what was received; the row flags agenda changes made afterwards
  for (const row of Array.from(rows.values())) {
    const c = chargeByKey.get(row.key);
    if (!c) continue;
    const billedDates = row.days.filter((d) => BILLABLE.includes(d.kind)).map((d) => d.date);
    row.charge = {
      id: c.id,
      status: c.status,
      amount: Number(c.amount),
      chargedAt: c.chargedAt,
      paidAt: c.paidAt,
      paidMethod: c.paidMethod,
      dates: c.dates ?? null,
    };
    if (c.status === "paid") {
      row.changedAfterPaid = Number(c.amount) !== row.amount || JSON.stringify(c.dates ?? []) !== JSON.stringify(billedDates);
    }
  }

  const list = Array.from(rows.values()).sort((a, b) => a.patientName.localeCompare(b.patientName, "pt-BR"));
  const paidAmount = (r: Row) => (r.charge?.status === "paid" ? r.charge.amount : 0);
  const totals = {
    sessionsDone: list.reduce((n, r) => n + r.sessionsCount, 0),
    chargedMissed: list.reduce((n, r) => n + r.chargedMissedCount, 0),
    toConfirm: list.reduce((n, r) => n + r.toConfirmCount, 0),
    total: cents(list.reduce((n, r) => n + (r.charge?.status === "paid" ? r.charge.amount : r.amount), 0)),
    received: cents(list.reduce((n, r) => n + paidAmount(r), 0)),
    toReceive: cents(list.reduce((n, r) => n + (r.charge?.status === "paid" ? 0 : r.amount), 0)),
    forecast: cents(list.reduce((n, r) => n + (r.charge?.status === "paid" ? r.charge.amount : r.forecast), 0)),
  };
  return { month, rows: list, unmatched: Array.from(unmatched.values()), totals };
}

type Month = Awaited<ReturnType<typeof buildMonth>>;
type MonthRow = Month["rows"][number];

function publicRow(r: MonthRow) {
  const { psychologistUserId: _u, ...rest } = r;
  return rest;
}

/** Psychologist filter: a psychologist always sees only her own; staff may pick one. */
async function psychologistFilter(req: Request) {
  const own = await ownPsychologistId(req);
  if (own !== null) return own;
  const q = Number(req.query.psychologistId ?? (req.body as { psychologistId?: number } | undefined)?.psychologistId);
  return Number.isInteger(q) && q > 0 ? q : null;
}

// GET /api/monthly-closing?month=AAAA-MM[&psychologistId]
router.get("/", async (req, res) => {
  const month = monthSchema.safeParse(req.query.month);
  if (!month.success) return res.status(400).json({ message: "Mês inválido (use AAAA-MM)" });
  try {
    const filter = await psychologistFilter(req);
    const data = await buildMonth(req, month.data, filter);
    let missingPix = false;
    if ((req.user as User).role === "psychologist" || filter !== null) {
      missingPix = data.rows.some((r) => !r.pixKey);
    }
    res.json({ month: data.month, totals: data.totals, rows: data.rows.map(publicRow), unmatched: data.unmatched, missingPix });
  } catch (error) {
    console.error("monthly-closing list error:", error instanceof Error ? error.message : error);
    res.status(500).json({ message: "Não foi possível carregar o fechamento do mês." });
  }
});

// GET /api/monthly-closing/patient/:patientId — current and previous month for the patient record
router.get("/patient/:patientId", async (req, res) => {
  const patientId = Number(req.params.patientId);
  if (!Number.isInteger(patientId)) return res.status(400).json({ message: "Paciente inválido" });
  try {
    const filter = await psychologistFilter(req);
    const today = todaySaoPaulo();
    const current = today.slice(0, 7);
    const [y, m] = current.split("-").map(Number);
    const previous = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
    const months = [];
    for (const month of [current, previous]) {
      const data = await buildMonth(req, month, filter);
      months.push({ month, rows: data.rows.filter((r) => r.patientId === patientId).map(publicRow) });
    }
    res.json({ months });
  } catch (error) {
    console.error("monthly-closing patient error:", error instanceof Error ? error.message : error);
    res.status(500).json({ message: "Não foi possível carregar o fechamento do paciente." });
  }
});

// POST /api/monthly-closing/close { month, psychologistId? } — sessions whose time already passed
// and are still waiting become "completed" (Fechar mês)
router.post("/close", async (req, res) => {
  const month = monthSchema.safeParse(req.body?.month);
  if (!month.success) return res.status(400).json({ message: "Mês inválido (use AAAA-MM)" });
  try {
    const companyId = req.companyId!;
    const filter = await psychologistFilter(req);
    const data = await buildMonth(req, month.data, filter);
    // WhatsApp requests the clinic never approved (pending-confirmation) were never real sessions
    const ids = data.rows.flatMap((r) =>
      r.days.filter((d) => d.kind === "to_confirm" && d.status !== "pending-confirmation").map((d) => d.appointmentId),
    );
    if (ids.length > 0) {
      await db
        .update(appointments)
        .set({ status: "completed" })
        .where(and(eq(appointments.companyId, companyId), inArray(appointments.id, ids)));
    }
    const after = await buildMonth(req, month.data, filter);
    const ready = after.rows.filter((r) => r.amount > 0 && r.charge?.status !== "paid").length;
    res.json({ completed: ids.length, ready });
  } catch (error) {
    console.error("monthly-closing close error:", error instanceof Error ? error.message : error);
    res.status(500).json({ message: "Não foi possível fechar o mês." });
  }
});

const pairSchema = z.object({
  month: monthSchema,
  psychologistId: z.number().int().positive(),
  patientId: z.number().int().positive(),
});

/** The row of one patient + psychologist in a month, respecting who may see it. */
async function reachableRow(req: Request, month: string, psychologistId: number, patientId: number) {
  const own = await ownPsychologistId(req);
  if (own !== null && own !== psychologistId) return null;
  const data = await buildMonth(req, month, psychologistId);
  const row = data.rows.find((r) => r.patientId === patientId) ?? null;
  return row ? { row, data } : null;
}

function joinDays(days: string[]) {
  const nums = days.map((d) => String(Number(d.slice(8, 10))));
  if (nums.length <= 1) return nums.join("");
  return `${nums.slice(0, -1).join(", ")} e ${nums[nums.length - 1]}`;
}

function summary(sessions: number, missed: number) {
  const parts: string[] = [];
  if (sessions > 0) parts.push(`${sessions} ${sessions === 1 ? "sessão" : "sessões"}`);
  if (missed > 0) parts.push(`${missed} ${missed === 1 ? "falta sem aviso" : "faltas sem aviso"}`);
  return parts.join(" e ") || "nenhuma sessão";
}

// GET /api/monthly-closing/message?month&psychologistId&patientId — the charge text and the phone
router.get("/message", async (req, res) => {
  const parsed = pairSchema.safeParse({
    month: req.query.month,
    psychologistId: Number(req.query.psychologistId),
    patientId: Number(req.query.patientId),
  });
  if (!parsed.success) return res.status(400).json({ message: "Dados inválidos." });
  try {
    const { month, psychologistId, patientId } = parsed.data;
    const found = await reachableRow(req, month, psychologistId, patientId);
    if (!found) return res.status(404).json({ message: "Paciente não encontrado neste mês." });
    const { row } = found;
    const companyId = req.companyId!;
    const [company] = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId));
    const body = (await templateBody(companyId, "monthly_charge")) ?? DEFAULT_MESSAGES.monthly_charge;
    const amount = row.charge?.status === "paid" ? row.charge.amount : row.amount;
    const billed = row.days.filter((d) => BILLABLE.includes(d.kind)).map((d) => d.date);
    const vars = {
      paciente: row.payer.name.trim().split(/\s+/)[0] ?? "",
      paciente_nome_completo: row.patientName,
      mes: monthName(month),
      resumo: summary(row.sessionsCount, row.chargedMissedCount),
      sessoes: String(row.sessionsCount),
      faltas: String(row.chargedMissedCount),
      dias: joinDays(billed),
      total: brl.format(amount),
      pix: row.pixKey ?? "(cadastre sua chave Pix no perfil)",
      psicologa: row.psychologistName,
      clinica: company?.name ?? "",
    };
    res.json({
      patientName: row.patientName,
      payerName: row.payer.name,
      payerIsGuardian: row.payer.isGuardian,
      phone: row.phone,
      phoneDisplay: row.phoneDisplay,
      phoneIssue: row.phoneIssue,
      pixKey: row.pixKey,
      amount,
      message: fillMessage(body, vars),
    });
  } catch (error) {
    console.error("monthly-closing message error:", error instanceof Error ? error.message : error);
    res.status(500).json({ message: "Não foi possível montar a mensagem." });
  }
});

async function audit(req: Request, patientId: number, chargeId: number, action: string, details: Record<string, unknown>) {
  const user = req.user as User;
  await storage.createAuditLog(req.companyId!, {
    userId: user.id,
    action,
    resourceType: "monthly_charge",
    resourceId: chargeId,
    patientId,
    ipAddress: req.ip || null,
    userAgent: req.get("user-agent") || null,
    details,
  });
}

/** Creates the month's charge row when it doesn't exist yet and returns it. */
async function upsertCharge(companyId: number, row: MonthRow, month: string) {
  const billed = row.days.filter((d) => BILLABLE.includes(d.kind)).map((d) => d.date);
  const [existing] = await db
    .select()
    .from(monthlyCharges)
    .where(
      and(
        eq(monthlyCharges.companyId, companyId),
        eq(monthlyCharges.psychologistId, row.psychologistId),
        eq(monthlyCharges.patientId, row.patientId),
        eq(monthlyCharges.month, month),
      ),
    );
  if (existing) return existing;
  const [created] = await db
    .insert(monthlyCharges)
    .values({
      companyId,
      psychologistId: row.psychologistId,
      patientId: row.patientId,
      month,
      sessionsCount: row.sessionsCount,
      chargedMissedCount: row.chargedMissedCount,
      amount: row.amount.toFixed(2),
      dates: billed,
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [again] = await db
    .select()
    .from(monthlyCharges)
    .where(
      and(
        eq(monthlyCharges.companyId, companyId),
        eq(monthlyCharges.psychologistId, row.psychologistId),
        eq(monthlyCharges.patientId, row.patientId),
        eq(monthlyCharges.month, month),
      ),
    );
  return again;
}

// POST /api/monthly-closing/charged { month, psychologistId, patientId } — the charge went out by WhatsApp
router.post("/charged", async (req, res) => {
  const parsed = pairSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Dados inválidos." });
  try {
    const { month, psychologistId, patientId } = parsed.data;
    const found = await reachableRow(req, month, psychologistId, patientId);
    if (!found) return res.status(404).json({ message: "Paciente não encontrado neste mês." });
    const charge = await upsertCharge(req.companyId!, found.row, month);
    if (charge.status === "paid") return res.json({ ok: true, status: "paid" });
    const user = req.user as User;
    await db
      .update(monthlyCharges)
      .set({
        status: "charged",
        chargedAt: new Date(),
        chargedBy: user.id,
        amount: found.row.amount.toFixed(2),
        sessionsCount: found.row.sessionsCount,
        chargedMissedCount: found.row.chargedMissedCount,
        updatedAt: new Date(),
      })
      .where(eq(monthlyCharges.id, charge.id));
    await audit(req, patientId, charge.id, "charge", { month, amount: found.row.amount });
    res.json({ ok: true, status: "charged" });
  } catch (error) {
    console.error("monthly-closing charged error:", error instanceof Error ? error.message : error);
    res.status(500).json({ message: "Não foi possível marcar a cobrança." });
  }
});

const PAY_METHODS = ["pix", "dinheiro", "cartao", "transferencia", "outro"] as const;
const paidSchema = pairSchema.extend({
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  method: z.enum(PAY_METHODS).default("pix"),
});

// POST /api/monthly-closing/paid { month, psychologistId, patientId, paidAt, method } — "Recebi":
// freezes the amount and the dates and books the income in the Financeiro (responsible = psychologist)
router.post("/paid", async (req, res) => {
  const parsed = paidSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Confira a data e a forma de pagamento." });
  try {
    const companyId = req.companyId!;
    const { month, psychologistId, patientId, paidAt, method } = parsed.data;
    if (paidAt > todaySaoPaulo()) return res.status(400).json({ message: "A data do recebimento não pode ser no futuro." });
    const found = await reachableRow(req, month, psychologistId, patientId);
    if (!found) return res.status(404).json({ message: "Paciente não encontrado neste mês." });
    const { row } = found;
    if (row.amount <= 0) return res.status(400).json({ message: "Não há sessões realizadas nem faltas cobradas neste mês." });
    const charge = await upsertCharge(companyId, row, month);
    if (charge.status === "paid") return res.status(409).json({ message: "Este mês já está marcado como recebido." });
    const user = req.user as User;
    const billed = row.days.filter((d) => BILLABLE.includes(d.kind)).map((d) => d.date);

    await db.transaction(async (tx) => {
      const [income] = await tx
        .insert(transactions)
        .values({
          companyId,
          description: `Sessões de ${monthName(month, true)} — ${row.patientName}`,
          amount: row.amount.toFixed(2),
          type: "income",
          category: "Consulta",
          date: paidAt,
          responsibleId: row.psychologistUserId ?? user.id,
        })
        .returning({ id: transactions.id });
      await tx
        .update(monthlyCharges)
        .set({
          status: "paid",
          amount: row.amount.toFixed(2),
          sessionsCount: row.sessionsCount,
          chargedMissedCount: row.chargedMissedCount,
          dates: billed,
          paidAt,
          paidMethod: method,
          paidBy: user.id,
          transactionId: income.id,
          updatedAt: new Date(),
        })
        .where(eq(monthlyCharges.id, charge.id));
    });
    await audit(req, patientId, charge.id, "paid", { month, amount: row.amount, method });
    res.json({ ok: true });
  } catch (error) {
    console.error("monthly-closing paid error:", error instanceof Error ? error.message : error);
    res.status(500).json({ message: "Não foi possível marcar como recebido." });
  }
});

// POST /api/monthly-closing/undo-paid { month, psychologistId, patientId } — removes the income and reopens
router.post("/undo-paid", async (req, res) => {
  const parsed = pairSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Dados inválidos." });
  try {
    const companyId = req.companyId!;
    const { month, psychologistId, patientId } = parsed.data;
    const own = await ownPsychologistId(req);
    if (own !== null && own !== psychologistId) return res.status(404).json({ message: "Cobrança não encontrada." });
    const [charge] = await db
      .select()
      .from(monthlyCharges)
      .where(
        and(
          eq(monthlyCharges.companyId, companyId),
          eq(monthlyCharges.psychologistId, psychologistId),
          eq(monthlyCharges.patientId, patientId),
          eq(monthlyCharges.month, month),
        ),
      );
    if (!charge || charge.status !== "paid") return res.status(404).json({ message: "Este mês não está marcado como recebido." });
    await db.transaction(async (tx) => {
      if (charge.transactionId) {
        await tx.delete(transactions).where(and(eq(transactions.companyId, companyId), eq(transactions.id, charge.transactionId)));
      }
      await tx
        .update(monthlyCharges)
        .set({
          status: charge.chargedAt ? "charged" : "open",
          paidAt: null,
          paidMethod: null,
          paidBy: null,
          transactionId: null,
          updatedAt: new Date(),
        })
        .where(eq(monthlyCharges.id, charge.id));
    });
    await audit(req, patientId, charge.id, "undo_paid", { month, amount: Number(charge.amount) });
    res.json({ ok: true });
  } catch (error) {
    console.error("monthly-closing undo error:", error instanceof Error ? error.message : error);
    res.status(500).json({ message: "Não foi possível desfazer o recebimento." });
  }
});

export default router;
