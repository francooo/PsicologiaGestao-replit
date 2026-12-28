import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { CalendarCheck2, CheckCircle2 } from "lucide-react";
import { formatBRL } from "@/lib/money";
import { cn } from "@/lib/utils";
import { DayChip } from "@/components/closing/DayChip";
import { monthTitle, rowSummary, type ClosingRow } from "@/lib/monthly-closing";

type PatientClosing = { months: { month: string; rows: ClosingRow[] }[] };

/** Ficha do paciente → Dados: this month and the previous one, as in the Fechamento do mês. */
export function PatientClosingCard({ patientId }: { patientId: number }) {
  const { data } = useQuery<PatientClosing>({ queryKey: [`/api/monthly-closing/patient/${patientId}`] });
  const months = (data?.months ?? []).filter((m) => m.rows.length > 0);
  if (months.length === 0) return null;

  return (
    <div className="mb-4 rounded-xl border border-neutral-100 bg-white p-5 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <CalendarCheck2 className="h-4 w-4 text-primary" />
          Fechamento do mês
        </h3>
        <Link href="/fechamento" className="text-[13px] font-semibold text-primary hover:underline">Abrir fechamento</Link>
      </div>
      <ul className="space-y-3">
        {months.flatMap((m) =>
          m.rows.map((r) => {
            const paid = r.charge?.status === "paid";
            return (
              <li key={`${m.month}-${r.key}`} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{monthTitle(m.month)}</p>
                  <p className="text-xs text-muted-foreground">{rowSummary(r)}{r.psychologistName ? ` · ${r.psychologistName}` : ""}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {r.days.map((d) => (
                      <DayChip key={d.appointmentId} day={d} readOnly />
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2 sm:flex-col sm:items-end">
                  <span className="text-sm font-semibold tabular-nums">{formatBRL(paid ? r.charge!.amount : r.amount)}</span>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold",
                      paid ? "bg-cp-sage-soft text-cp-sage-ink" : r.charge?.status === "charged" ? "bg-cp-action-soft text-cp-action" : "bg-cp-hover text-cp-muted",
                    )}
                  >
                    {paid && <CheckCircle2 className="h-3 w-3" />}
                    {paid ? "Recebido" : r.charge?.status === "charged" ? "Cobrado" : "A receber"}
                  </span>
                </div>
              </li>
            );
          }),
        )}
      </ul>
    </div>
  );
}
