import { Router } from "express";
import { canStartTrial, startTrialClinic, startTrialSchema } from "../lib/self-onboarding";
import { userPayload } from "../lib/companies";

// Mounted at /api — welcome screen of an account without a clinic (select-company / selecionar-empresa)
const router = Router();

// POST /api/onboarding/start — creates the user's own clinic on a free trial
router.post("/onboarding/start", async (req, res, next) => {
  if (!req.isAuthenticated()) return res.status(401).json({ message: "Entre na sua conta para continuar." });
  const parsed = startTrialSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return res.status(400).json({ message: issue.message, field: issue.path[0] });
  }
  try {
    if (!(await canStartTrial(req.user))) {
      return res.status(409).json({ message: "Esta conta não pode criar uma clínica de teste. Fale com o suporte.", code: "TRIAL_NOT_ALLOWED" });
    }
    const result = await startTrialClinic(req, parsed.data);
    if (!result.ok) return res.status(result.status).json({ message: result.message, code: result.code });
    res.status(201).json({ user: await userPayload(req) });
  } catch (error) {
    next(error);
  }
});

export default router;
