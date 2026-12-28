import { useMutation } from "@tanstack/react-query";
import { Ban, Check, Loader2, UserX, UserMinus } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { cn } from "@/lib/utils";
import { DAY_STYLE, refreshClosingKeys, type ClosingDay } from "@/lib/monthly-closing";

const OPTIONS = [
  { status: "completed", label: "Realizada", icon: Check, pastOnly: true },
  { status: "missed", label: "Faltou sem aviso (cobrar)", icon: UserX, pastOnly: true },
  { status: "missed-notice", label: "Faltou com aviso (não cobrar)", icon: UserMinus, pastOnly: true },
  { status: "canceled", label: "Cancelada", icon: Ban, pastOnly: false },
] as const;

/** One day of a patient's month; click to mark it as done, missed or canceled. */
export function DayChip({ day, readOnly }: { day: ClosingDay; readOnly?: boolean }) {
  const { toast } = useToast();
  const style = DAY_STYLE[day.kind];
  const dayNum = String(Number(day.date.slice(8, 10)));
  const dateLabel = `${day.date.split("-").reverse().slice(0, 2).join("/")} às ${day.startTime}`;

  const update = useMutation({
    mutationFn: async (status: string) => (await apiRequest("PUT", `/api/appointments/${day.appointmentId}`, { status })).json(),
    onSuccess: (_d, status) => {
      queryClient.invalidateQueries({ predicate: refreshClosingKeys });
      queryClient.invalidateQueries({ queryKey: ["/api/appointments"] });
      if (status === "canceled") toast({ title: "Sessão cancelada", description: "Ela sai do fechamento e a sala fica livre." });
    },
    onError: (e) => toast({ title: "Não foi possível alterar", description: errorMessage(e), variant: "destructive" }),
  });

  const chip = (
    <span
      className={cn(
        "inline-flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-[13px] font-semibold tabular-nums",
        style.cls,
        !readOnly && "cursor-pointer hover:ring-2 hover:ring-cp-action/30",
      )}
      title={`${dateLabel} · ${style.label}`}
    >
      {update.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : dayNum}
    </span>
  );

  if (readOnly) return chip;

  const future = day.kind === "upcoming";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Sessão de ${dateLabel}: ${style.label}. Alterar`} className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cp-action">
          {chip}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel className="text-[13px]">{dateLabel}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {OPTIONS.filter((o) => !(future && o.pastOnly)).map((o) => (
          <DropdownMenuItem key={o.status} disabled={day.status === o.status} onSelect={() => update.mutate(o.status)} className="gap-2">
            <o.icon className="h-4 w-4" />
            {o.label}
          </DropdownMenuItem>
        ))}
        {future && <p className="px-2 py-1.5 text-[12px] text-cp-muted">Presença e falta só depois do horário da sessão.</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
