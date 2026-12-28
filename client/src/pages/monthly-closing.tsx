import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  CalendarCheck2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  TriangleAlert,
  Undo2,
  UserX,
  Wallet,
  Hourglass,
} from "lucide-react";
import Sidebar from "@/components/sidebar";
import MobileNav from "@/components/mobile-nav";
import { PageHeader, cpButton } from "@/components/cp/PageHeader";
import { MetricCard } from "@/components/cp/MetricCard";
import { InfoBanner } from "@/components/cp/fields";
import { WhatsAppIcon } from "@/components/cp/WhatsAppIcon";
import { cpCard } from "@/components/invoices/invoice-ui";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DayChip } from "@/components/closing/DayChip";
import { ChargeDialog } from "@/components/closing/ChargeDialog";
import { PaidDialog } from "@/components/closing/PaidDialog";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { formatBRL } from "@/lib/money";
import { cn } from "@/lib/utils";
import {
  DAY_STYLE,
  currentMonth,
  initials,
  monthOnly,
  monthTitle,
  refreshClosingKeys,
  rowSummary,
  shiftMonth,
  type ClosingResponse,
  type ClosingRow,
  type DayKind,
} from "@/lib/monthly-closing";

// Fechamento do mês: per patient, the month's sessions and missed sessions, what is owed, the
// WhatsApp charge (with the psychologist's Pix key) and "Recebi" (books the income in the Financeiro).

const STAFF = ["admin", "receptionist"];
type Psychologist = { id: number; user: { fullName: string } | null };
type Filter = "all" | "to_charge" | "charged" | "paid";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "to_charge", label: "A cobrar" },
  { value: "charged", label: "Cobrados" },
  { value: "paid", label: "Recebidos" },
];
const LEGEND: DayKind[] = ["done", "missed", "missed_notice", "to_confirm", "upcoming"];

export default function MonthlyClosingPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const isStaff = STAFF.includes(user?.role ?? "");
  const [month, setMonth] = useState(currentMonth);
  const [psychologistId, setPsychologistId] = useState("all");
  const [filter, setFilter] = useState<Filter>("all");
  const [charging, setCharging] = useState<ClosingRow | null>(null);
  const [paying, setPaying] = useState<ClosingRow | null>(null);
  const [undoing, setUndoing] = useState<ClosingRow | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  const params = new URLSearchParams({ month });
  if (isStaff && psychologistId !== "all") params.set("psychologistId", psychologistId);
  const { data, isLoading } = useQuery<ClosingResponse>({ queryKey: [`/api/monthly-closing?${params}`] });
  const { data: psychologists } = useQuery<Psychologist[]>({ queryKey: ["/api/psychologists"], enabled: isStaff });

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const visible = useMemo(
    () =>
      rows.filter((r) => {
        const st = r.charge?.status ?? "open";
        if (filter === "paid") return st === "paid";
        if (filter === "charged") return st === "charged";
        if (filter === "to_charge") return st === "open" && r.amount > 0;
        return true;
      }),
    [rows, filter],
  );

  const refresh = () => queryClient.invalidateQueries({ predicate: refreshClosingKeys });

  const closeMonth = useMutation({
    mutationFn: async () =>
      (await apiRequest("POST", "/api/monthly-closing/close", { month, psychologistId: isStaff && psychologistId !== "all" ? Number(psychologistId) : undefined })).json() as Promise<{
        completed: number;
        ready: number;
      }>,
    onSuccess: (r) => {
      refresh();
      queryClient.invalidateQueries({ queryKey: ["/api/appointments"] });
      setConfirmClose(false);
      toast({
        title: `${monthTitle(month).split(" ")[0]} fechado: ${r.ready} ${r.ready === 1 ? "conta pronta" : "contas prontas"}`,
        description: r.completed ? `${r.completed} ${r.completed === 1 ? "sessão marcada" : "sessões marcadas"} como realizada.` : undefined,
      });
    },
    onError: (e) => toast({ title: "Não foi possível fechar o mês", description: errorMessage(e), variant: "destructive" }),
  });

  const undoPaid = useMutation({
    mutationFn: async (r: ClosingRow) =>
      (await apiRequest("POST", "/api/monthly-closing/undo-paid", { month, psychologistId: r.psychologistId, patientId: r.patientId })).json(),
    onSuccess: () => {
      refresh();
      queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
      setUndoing(null);
      toast({ title: "Recebimento desfeito", description: "O lançamento saiu do Financeiro." });
    },
    onError: (e) => toast({ title: "Não foi possível desfazer", description: errorMessage(e), variant: "destructive" }),
  });

  const t = data?.totals;
  const toConfirm = t?.toConfirm ?? 0;

  return (
    <div className="flex h-screen bg-cp-bg">
      <Sidebar />
      <div className="ml-0 flex-1 overflow-x-hidden pt-16 md:ml-64 md:pt-0">
        <MobileNav />
        <main className="p-4 pb-20 sm:px-7 sm:py-6">
          <PageHeader
            className="mb-6"
            title="Fechamento do mês"
            subtitle="Sessão confirmada que passou conta como realizada; sem confirmação, conta como falta sem aviso"
            actions={
              <button
                type="button"
                className={cpButton.primary}
                disabled={toConfirm === 0 || closeMonth.isPending}
                onClick={() => setConfirmClose(true)}
                title={toConfirm === 0 ? "Nenhuma sessão passada esperando confirmação" : undefined}
                data-testid="button-close-month"
              >
                {closeMonth.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarCheck2 className="h-4 w-4" />}
                Fechar mês
              </button>
            }
          />

          {/* Mês + filtros */}
          <div className={cn(cpCard, "mb-6 flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between")}>
            <div className="flex items-center gap-2">
              <button type="button" className="rounded-xl border border-cp-border p-2 hover:bg-cp-hover" aria-label="Mês anterior" onClick={() => setMonth((m) => shiftMonth(m, -1))}>
                <ChevronLeft className="h-5 w-5" />
              </button>
              <span className="min-w-[170px] text-center text-[17px] font-semibold text-cp-ink" aria-live="polite">{monthTitle(month)}</span>
              <button type="button" className="rounded-xl border border-cp-border p-2 hover:bg-cp-hover" aria-label="Próximo mês" onClick={() => setMonth((m) => shiftMonth(m, 1))}>
                <ChevronRight className="h-5 w-5" />
              </button>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              {isStaff && (
                <Select value={psychologistId} onValueChange={setPsychologistId}>
                  <SelectTrigger className="sm:w-56" aria-label="Psicóloga"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Todas as psicólogas</SelectItem>
                    {(psychologists ?? []).map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>{p.user?.fullName ?? `#${p.id}`}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Mostrar">
                {FILTERS.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    role="radio"
                    aria-checked={filter === f.value}
                    onClick={() => setFilter(f.value)}
                    className={cn(
                      "rounded-xl border px-3 py-1.5 text-sm font-medium transition-colors",
                      filter === f.value ? "border-cp-action bg-cp-action-soft text-cp-action" : "border-cp-border bg-white text-cp-ink hover:bg-cp-hover",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Resumo */}
          <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard icon={<CheckCircle2 className="h-6 w-6 text-cp-sage-ink" />} tint="bg-cp-sage-soft" label="Sessões feitas" value={t?.sessionsDone ?? 0} sub={toConfirm ? `${toConfirm} a confirmar` : monthOnly(month)} />
            <MetricCard icon={<UserX className="h-6 w-6 text-cp-danger" />} tint="bg-cp-danger-soft" label="Faltas cobradas" value={t?.chargedMissed ?? 0} sub="sem aviso" />
            <MetricCard icon={<Wallet className="h-6 w-6 text-cp-action" />} tint="bg-cp-action-soft" label={`Total de ${monthOnly(month)}`} value={formatBRL(t?.total ?? 0)} sub={t && t.forecast > t.total ? `${formatBRL(t.forecast)} com as agendadas` : undefined} />
            <MetricCard icon={<Hourglass className="h-6 w-6 text-cp-sand-ink" />} tint="bg-cp-sand-soft" label="Falta receber" value={formatBRL(t?.toReceive ?? 0)} sub={`${formatBRL(t?.received ?? 0)} recebido`} className="bg-cp-sand-soft/40" />
          </div>

          {data?.missingPix && (
            <InfoBanner variant="warning" className="mb-6" title="Cadastre a chave Pix">
              A mensagem de cobrança usa a chave Pix do perfil da psicóloga.{" "}
              {isStaff ? (
                <Link href="/admin/psicologas" className="font-semibold text-cp-action underline">Abrir cadastro das psicólogas</Link>
              ) : (
                <Link href="/perfil" className="font-semibold text-cp-action underline">Abrir Meu perfil</Link>
              )}
            </InfoBanner>
          )}

          {toConfirm > 0 && (
            <InfoBanner variant="info" className="mb-6" title={`${toConfirm} ${toConfirm === 1 ? "sessão passada espera" : "sessões passadas esperam"} confirmação`}>
              Os dias com contorno tracejado já passaram e ainda estão como agendados (sessões de antes de janeiro/2027, quando a regra da
              confirmação começou, ou pedidos via WhatsApp que não foram aprovados). Clique no dia para marcar presença ou falta, ou use{" "}
              <strong className="font-semibold">Fechar mês</strong> para marcar todos como realizados.
            </InfoBanner>
          )}

          <div className={cn(cpCard, "p-2 sm:p-3")}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 pb-3 pt-2 text-[12px] text-cp-muted">
              {LEGEND.map((k) => (
                <span key={k} className="flex items-center gap-1.5">
                  <span className={cn("inline-block h-3.5 w-3.5 rounded border", DAY_STYLE[k].cls.replace("line-through", ""))} />
                  {DAY_STYLE[k].label}
                </span>
              ))}
            </div>
            {isLoading ? (
              <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-cp-action" /></div>
            ) : visible.length === 0 ? (
              <p className="py-10 text-center text-sm text-cp-muted">
                {rows.length === 0 ? "Nenhuma sessão neste mês." : "Nada neste filtro."}
              </p>
            ) : (
              <ul className="divide-y divide-cp-divider">
                {visible.map((r) => (
                  <ClosingRowItem
                    key={r.key}
                    row={r}
                    showPsychologist={isStaff}
                    onCharge={() => setCharging(r)}
                    onPaid={() => setPaying(r)}
                    onUndo={() => setUndoing(r)}
                  />
                ))}
              </ul>
            )}
          </div>

          {!!data?.unmatched.length && (
            <InfoBanner variant="warning" className="mt-6" title="Sessões fora do fechamento">
              Estas sessões não foram ligadas a um cadastro de paciente (a agenda guarda só o nome). Confira o nome na agenda ou no cadastro:
              <ul className="mt-2 list-disc pl-5">
                {data.unmatched.map((u) => (
                  <li key={`${u.psychologistName}-${u.patientName}`}>
                    <strong className="font-semibold">{u.patientName}</strong> ({u.count} {u.count === 1 ? "sessão" : "sessões"}
                    {isStaff && u.psychologistName ? ` · ${u.psychologistName}` : ""}): {u.issue}
                  </li>
                ))}
              </ul>
            </InfoBanner>
          )}
        </main>
      </div>

      <ChargeDialog month={month} row={charging} onClose={() => setCharging(null)} />
      <PaidDialog month={month} row={paying} onClose={() => setPaying(null)} />

      <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Fechar {monthOnly(month)}?</AlertDialogTitle>
            <AlertDialogDescription>
              {toConfirm === 1 ? "A sessão passada que ainda está como agendada será marcada" : `As ${toConfirm} sessões passadas que ainda estão como agendadas serão marcadas`} como
              realizada. Faltas que você já marcou continuam como estão. Dá para mudar qualquer dia depois.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); closeMonth.mutate(); }} disabled={closeMonth.isPending}>
              {closeMonth.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Fechar mês
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!undoing} onOpenChange={(o) => !o && setUndoing(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Desfazer o recebimento?</AlertDialogTitle>
            <AlertDialogDescription>
              {undoing ? `${undoing.patientName}: ${formatBRL(undoing.charge?.amount ?? 0)} sai do Financeiro e o mês volta a aparecer como a receber.` : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); if (undoing) undoPaid.mutate(undoing); }} disabled={undoPaid.isPending}>
              {undoPaid.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Desfazer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function ClosingRowItem({
  row: r,
  showPsychologist,
  onCharge,
  onPaid,
  onUndo,
}: {
  row: ClosingRow;
  showPsychologist: boolean;
  onCharge: () => void;
  onPaid: () => void;
  onUndo: () => void;
}) {
  const status = r.charge?.status ?? "open";
  const paid = status === "paid";
  const shownAmount = paid ? r.charge!.amount : r.amount;
  return (
    <li className="flex flex-col gap-3 px-3 py-3.5 lg:flex-row lg:items-center" data-testid={`closing-row-${r.key}`}>
      <div className="flex min-w-0 items-center gap-3 lg:w-[30%]">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-cp-sand-soft text-[13px] font-semibold text-cp-sand-ink">
          {initials(r.patientName)}
        </span>
        <div className="min-w-0">
          <Link href={`/patients/${r.patientId}/record`} className="block truncate font-semibold text-cp-ink hover:underline">
            {r.patientName}
          </Link>
          <p className="truncate text-[13px] text-cp-muted">
            {rowSummary(r)}
            {showPsychologist && r.psychologistName ? ` · ${r.psychologistName}` : ""}
          </p>
        </div>
      </div>

      <div className="flex flex-1 flex-wrap gap-1.5">
        {r.days.map((d) => (
          <DayChip key={d.appointmentId} day={d} />
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 lg:w-[34%] lg:justify-end">
        <div className="text-right">
          <p className="text-[16px] font-semibold tabular-nums text-cp-ink">{formatBRL(shownAmount)}</p>
          {!paid && r.forecast > r.amount && <p className="text-[12px] text-cp-muted">{formatBRL(r.forecast)} previsto</p>}
        </div>
        {paid ? (
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-cp-sage-soft px-3 py-1 text-xs font-semibold text-cp-sage-ink" title={r.charge?.paidAt ? `Recebido em ${r.charge.paidAt.split("-").reverse().join("/")}` : undefined}>
              <CheckCircle2 className="h-3.5 w-3.5" />
              Recebido
            </span>
            <button type="button" className="rounded-lg p-2 text-cp-muted hover:bg-cp-hover hover:text-cp-ink" aria-label="Desfazer recebimento" title="Desfazer recebimento" onClick={onUndo}>
              <Undo2 className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCharge}
              disabled={r.amount <= 0}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#25A244] px-3 text-[14px] font-medium text-white hover:bg-[#1E8A39] disabled:opacity-50"
              data-testid={`button-charge-${r.key}`}
            >
              <WhatsAppIcon className="h-4 w-4" />
              {status === "charged" ? "Cobrar de novo" : "Cobrar"}
            </button>
            <button
              type="button"
              onClick={onPaid}
              disabled={r.amount <= 0}
              className="inline-flex h-9 items-center rounded-xl border border-cp-border bg-white px-3 text-[14px] font-medium text-cp-ink hover:bg-cp-hover disabled:opacity-50"
              data-testid={`button-paid-${r.key}`}
            >
              Recebi
            </button>
          </div>
        )}
      </div>
      {(paid && r.changedAfterPaid) || status === "charged" ? (
        <p className="flex items-center gap-1 text-[12px] lg:hidden">
          {paid && r.changedAfterPaid ? (
            <span className="flex items-center gap-1 text-cp-warning"><TriangleAlert className="h-3.5 w-3.5" /> A agenda mudou depois do recebimento</span>
          ) : (
            <span className="text-cp-muted">Cobrança enviada{r.charge?.chargedAt ? ` em ${new Date(r.charge.chargedAt).toLocaleDateString("pt-BR")}` : ""}</span>
          )}
        </p>
      ) : null}
      {paid && r.changedAfterPaid && (
        <span className="hidden items-center gap-1 text-[12px] text-cp-warning lg:flex" title="O valor recebido foi mantido. Confira as sessões deste mês.">
          <TriangleAlert className="h-3.5 w-3.5" /> Agenda mudou
        </span>
      )}
    </li>
  );
}
