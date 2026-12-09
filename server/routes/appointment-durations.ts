import { Router, type Request } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { companies } from "@shared/schema";
import { DEFAULT_DURATIONS, MAX_CUSTOM_DURATIONS, mergeDurations, validDuration } from "@shared/packages";
import { requireAuth, requireCompany } from "../middleware/auth-guards";

// Mounted at /api/appointment-durations — session lengths offered in "Nova consulta" and "Agendar
// pacote": 50/60/90 plus the ones the clinic added with "+ Outra". Anyone in the clinic may add one
// (whoever books is usually the psychologist); only admin and reception remove them.
const router = Router();
router.use(requireAuth, requireCompany);

const STAFF = ["admin", "receptionist"];

async function customOf(companyId: number) {
  const [c] = await db.select({ list: companies.appointmentDurations }).from(companies).where(eq(companies.id, companyId));
  return (Array.isArray(c?.list) ? c.list : []).filter((n) => typeof n === "number" && validDuration(n));
}

const answer = (custom: number[]) => ({ durations: mergeDurations(DEFAULT_DURATIONS, custom), custom: mergeDurations(custom) });

router.get("/", async (req, res) => {
  try {
    res.json(answer(await customOf(req.companyId!)));
  } catch (error) {
    console.error("GET /api/appointment-durations:", error);
    res.status(500).json({ message: "Não foi possível carregar as durações." });
  }
});

router.post("/", async (req, res) => {
  try {
    const minutes = Number(req.body?.minutes);
    if (!validDuration(minutes)) {
      return res.status(400).json({ field: "minutes", message: "Use de 10 a 240 minutos, de 5 em 5 (ex.: 40, 45, 120)." });
    }
    const custom = await customOf(req.companyId!);
    if ((DEFAULT_DURATIONS as readonly number[]).includes(minutes) || custom.includes(minutes)) return res.json(answer(custom));
    if (custom.length >= MAX_CUSTOM_DURATIONS) {
      return res.status(400).json({ field: "minutes", message: `A clínica já tem ${MAX_CUSTOM_DURATIONS} durações extras. Remova uma antes de adicionar outra.` });
    }
    const next = mergeDurations(custom, [minutes]);
    await db.update(companies).set({ appointmentDurations: next }).where(eq(companies.id, req.companyId!));
    res.status(201).json(answer(next));
  } catch (error) {
    console.error("POST /api/appointment-durations:", error);
    res.status(500).json({ message: "Não foi possível salvar a duração." });
  }
});

router.delete("/:minutes", async (req: Request, res) => {
  try {
    if (!STAFF.includes((req.user as { role: string }).role)) {
      return res.status(403).json({ message: "Só a administração ou a recepção removem durações da clínica." });
    }
    const minutes = Number(req.params.minutes);
    const custom = await customOf(req.companyId!);
    const next = custom.filter((n) => n !== minutes);
    if (next.length !== custom.length) {
      await db.update(companies).set({ appointmentDurations: next }).where(eq(companies.id, req.companyId!));
    }
    res.json(answer(next));
  } catch (error) {
    console.error("DELETE /api/appointment-durations:", error);
    res.status(500).json({ message: "Não foi possível remover a duração." });
  }
});

export default router;
