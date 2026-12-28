// Fechamento do mês (server/routes/monthly-closing.ts): types and small helpers.

export type DayKind = "done" | "missed" | "missed_notice" | "to_confirm" | "upcoming";

export type ClosingDay = {
  appointmentId: number;
  date: string;
  startTime: string;
  status: string;
  kind: DayKind;
  price: number;
};

export type ClosingCharge = {
  id: number;
  status: "open" | "charged" | "paid";
  amount: number;
  chargedAt: string | null;
  paidAt: string | null;
  paidMethod: string | null;
  dates: string[] | null;
};

export type ClosingRow = {
  key: string;
  patientId: number;
  patientName: string;
  psychologistId: number;
  psychologistName: string;
  pixKey: string | null;
  payer: { name: string; isGuardian: boolean };
  phone: string | null;
  phoneDisplay: string | null;
  phoneIssue: string | null;
  days: ClosingDay[];
  sessionsCount: number;
  chargedMissedCount: number;
  noticeMissedCount: number;
  toConfirmCount: number;
  upcomingCount: number;
  amount: number;
  forecast: number;
  charge: ClosingCharge | null;
  changedAfterPaid: boolean;
};

export type ClosingResponse = {
  month: string;
  totals: {
    sessionsDone: number;
    chargedMissed: number;
    toConfirm: number;
    total: number;
    received: number;
    toReceive: number;
    forecast: number;
  };
  rows: ClosingRow[];
  unmatched: { patientName: string; psychologistName: string; issue: string; count: number }[];
  missingPix: boolean;
};

export type ChargeMessage = {
  patientName: string;
  payerName: string;
  payerIsGuardian: boolean;
  phone: string | null;
  phoneDisplay: string | null;
  phoneIssue: string | null;
  pixKey: string | null;
  amount: number;
  message: string;
};

export const CLOSING_PREFIX = "/api/monthly-closing";
export const refreshClosingKeys = (q: { queryKey: readonly unknown[] }) => String(q.queryKey[0]).startsWith(CLOSING_PREFIX);

export function currentMonth() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export const monthTitle = (m: string) => {
  const s = new Date(`${m}-01T12:00:00`).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export const monthOnly = (m: string) => new Date(`${m}-01T12:00:00`).toLocaleDateString("pt-BR", { month: "long" });

export function rowSummary(r: Pick<ClosingRow, "sessionsCount" | "chargedMissedCount" | "noticeMissedCount" | "toConfirmCount" | "upcomingCount">) {
  const parts: string[] = [];
  if (r.sessionsCount) parts.push(`${r.sessionsCount} ${r.sessionsCount === 1 ? "sessão" : "sessões"}`);
  if (r.chargedMissedCount) parts.push(`${r.chargedMissedCount} ${r.chargedMissedCount === 1 ? "falta sem aviso" : "faltas sem aviso"}`);
  if (r.noticeMissedCount) parts.push(`${r.noticeMissedCount} ${r.noticeMissedCount === 1 ? "falta avisada" : "faltas avisadas"}`);
  if (r.toConfirmCount) parts.push(`${r.toConfirmCount} a confirmar`);
  if (r.upcomingCount) parts.push(`${r.upcomingCount} ${r.upcomingCount === 1 ? "agendada" : "agendadas"}`);
  if (parts.length <= 1) return parts.join("") || "Nenhuma sessão";
  return `${parts.slice(0, -1).join(", ")} e ${parts[parts.length - 1]}`;
}

export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 2 || /^[A-ZÀ-Ú]/.test(w))
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

export const DAY_STYLE: Record<DayKind, { cls: string; label: string }> = {
  done: { cls: "bg-cp-sage-soft text-cp-sage-ink border-transparent", label: "Realizada" },
  missed: { cls: "bg-cp-danger-soft text-cp-danger border-transparent", label: "Faltou sem aviso (cobrada)" },
  missed_notice: { cls: "bg-cp-hover text-cp-muted border-transparent line-through", label: "Faltou com aviso (não cobrada)" },
  to_confirm: { cls: "bg-white text-cp-warning border-cp-warning border-dashed", label: "A confirmar" },
  upcoming: { cls: "bg-white text-cp-muted border-cp-border", label: "Agendada" },
};

export const PAY_METHODS = [
  { value: "pix", label: "Pix" },
  { value: "dinheiro", label: "Dinheiro" },
  { value: "cartao", label: "Cartão" },
  { value: "transferencia", label: "Transferência" },
  { value: "outro", label: "Outro" },
] as const;
