import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarPlus, Loader2, Repeat } from "lucide-react";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Calendar as DayCalendar } from "@/components/ui/calendar";
import { Input } from "@/components/ui/input";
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
import { InfoBanner, ModalHeader } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { appointmentStatus, statusOf, toneClasses } from "@/components/cp/status";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { calendarSyncNote, type CalendarSync } from "@/lib/calendar-sync";
import { cn } from "@/lib/utils";
import { MAX_PACKAGE_MONTHS_AHEAD, MAX_PACKAGE_SESSIONS, WEEKDAY_SHORT, packageLastDate, weekdayOf } from "@shared/packages";

export type PackageDetails = {
  id: number;
  patientName: string;
  label: string;
  sessionsCount: number;
  totalPrice: string | null;
  sessionPrice: string | null;
  status: string;
  notes: string | null;
  appointments: { id: number; date: string; startTime: string; endTime: string; status: string; sessionPrice: string | null }[];
};

export const packageKey = (id: number) => ["/api/appointment-packages", id];

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `${res.status}`);
  return res.json();
}

export function usePackage(id: number | null | undefined) {
  return useQuery({
    queryKey: packageKey(id ?? 0),
    queryFn: () => getJson<PackageDetails>(`/api/appointment-packages/${id}`),
    enabled: !!id,
  });
}

const brl = (v: string | number) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pad = (n: number) => String(n).padStart(2, "0");
const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const toDate = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const toKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const brDate = (key: string) => key.split("-").reverse().join("/");
const dayLabel = (date: string) => {
  const [, m, d] = date.split("-");
  return `${WEEKDAY_SHORT[weekdayOf(date)]}, ${d}/${m}`;
};

/** "Sessão 2 de 4 · Pacote Dezembro/2026 · R$ 200,00" for an appointment of a package. */
export function packagePosition(pkg: PackageDetails | undefined, appointmentId: number) {
  if (!pkg) return null;
  const i = pkg.appointments.findIndex((a) => a.id === appointmentId);
  if (i === -1) return null;
  const price = pkg.appointments[i].sessionPrice;
  return `Sessão ${i + 1} de ${pkg.appointments.length} · Pacote ${pkg.label}${price ? ` · ${brl(price)}` : ""}`;
}

/** The package's sessions, with "Cancelar sessões restantes". */
export function PackageDetailsDialog({ packageId, onClose }: { packageId: number | null; onClose: () => void }) {
  return (
    <Dialog open={packageId !== null} onOpenChange={(open) => !open && onClose()}>
      {packageId !== null && <Content key={packageId} packageId={packageId} onClose={onClose} />}
    </Dialog>
  );
}

function Content({ packageId, onClose }: { packageId: number; onClose: () => void }) {
  const { toast } = useToast();
  const { data, isLoading, error } = usePackage(packageId);
  const [confirm, setConfirm] = useState(false);
  const [adding, setAdding] = useState(false);
  const today = todayKey();
  const upcoming = (data?.appointments ?? []).filter((a) => a.date >= today && !["canceled", "cancelled", "completed"].includes(a.status));

  const cancel = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/appointment-packages/${packageId}/cancel`)).json(),
    onSuccess: (r: { canceled: number }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/appointments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/room-bookings"] });
      queryClient.invalidateQueries({ queryKey: packageKey(packageId) });
      setConfirm(false);
      toast({ title: r.canceled === 1 ? "1 sessão cancelada" : `${r.canceled} sessões canceladas`, description: "As salas foram liberadas." });
    },
    onError: (e) => toast({ title: "Não foi possível cancelar", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <DialogContent className="flex max-h-[92vh] max-w-lg flex-col overflow-hidden rounded-2xl p-0">
      <div className="border-b border-cp-divider px-6 py-4">
        <ModalHeader
          icon={Repeat}
          tone="action"
          title={data ? `Pacote ${data.label}` : "Pacote"}
          description={data ? `${data.patientName} · ${data.appointments.length} sessões${data.totalPrice ? ` · ${brl(data.totalPrice)}` : ""}` : undefined}
        />
      </div>
      {isLoading ? (
        <div className="flex h-40 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-cp-action" /></div>
      ) : error || !data ? (
        <div className="p-6"><InfoBanner variant="warning">{error instanceof Error ? error.message : "Pacote não encontrado."}</InfoBanner></div>
      ) : (
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {data.status === "canceled" && <InfoBanner variant="warning">As sessões restantes deste pacote foram canceladas.</InfoBanner>}
          <ul className="divide-y divide-cp-divider rounded-2xl border border-cp-divider">
            {data.appointments.map((a, i) => {
              const def = statusOf(appointmentStatus, a.status);
              return (
                <li key={a.id} className="flex items-center gap-3 px-4 py-2.5 text-[14px]">
                  <span className="w-6 text-cp-subtle">{i + 1}</span>
                  <span className="w-[92px] font-medium text-cp-ink">{dayLabel(a.date)}</span>
                  <span className="text-cp-muted">{a.startTime.slice(0, 5)}–{a.endTime.slice(0, 5)}</span>
                  <span className="ml-auto flex items-center gap-3">
                    {a.sessionPrice && <span className="text-[13px] text-cp-sage-ink">{brl(a.sessionPrice)}</span>}
                    <span className={cn("flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12px]", toneClasses[def.tone].badge)}>
                      <span className={cn("h-2 w-2 rounded-full", toneClasses[def.tone].dot)} />
                      {def.label}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
          {data.notes && <p className="text-[13px] text-cp-muted">Observações: {data.notes}</p>}
          {adding && <AddSession pkg={data} onDone={() => setAdding(false)} />}
        </div>
      )}
      <DialogFooter className="flex-row justify-between gap-3 border-t border-cp-divider px-6 py-4 sm:justify-between">
        <button type="button" onClick={onClose} className={cpButton.subtle}>Fechar</button>
        {data && data.status !== "canceled" && !adding && data.appointments.length < MAX_PACKAGE_SESSIONS && (
          <button type="button" onClick={() => setAdding(true)} className={cn(cpButton.secondary, "ml-auto")}>
            <CalendarPlus className="mr-1.5 h-4 w-4" /> Adicionar sessão
          </button>
        )}
        {upcoming.length > 0 && (
          <button type="button" onClick={() => setConfirm(true)} className={cn(cpButton.secondary, "text-cp-danger")}>
            Cancelar {upcoming.length === 1 ? "a sessão restante" : `as ${upcoming.length} sessões restantes`}
          </button>
        )}
      </DialogFooter>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancelar as sessões que ainda vão acontecer?</AlertDialogTitle>
            <AlertDialogDescription>
              {upcoming.length === 1 ? "1 sessão fica" : `${upcoming.length} sessões ficam`} como cancelada{upcoming.length === 1 ? "" : "s"} e as salas são liberadas. As sessões que já aconteceram não mudam.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction className="bg-cp-danger hover:bg-cp-danger/90" onClick={(e) => { e.preventDefault(); cancel.mutate(); }}>
              {cancel.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Cancelar sessões"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DialogContent>
  );
}

/**
 * One more session in this package (e.g. a date in the next month): same psychologist, room,
 * type and length as the latest session; the server checks the agenda and the room.
 */
function AddSession({ pkg, onDone }: { pkg: PackageDetails; onDone: () => void }) {
  const { toast } = useToast();
  const today = todayKey();
  const sessions = pkg.appointments;
  const lastDate = packageLastDate((sessions[0]?.date ?? today).slice(0, 7));
  const active = sessions.filter((a) => !["canceled", "cancelled"].includes(a.status));
  const ref = active[active.length - 1] ?? sessions[sessions.length - 1];
  const [date, setDate] = useState<string | null>(null);
  const [time, setTime] = useState(ref?.startTime.slice(0, 5) ?? "09:00");
  const price = pkg.sessionPrice ? Number(pkg.sessionPrice) : null;

  const add = useMutation({
    mutationFn: async () =>
      (await apiRequest("POST", `/api/appointment-packages/${pkg.id}/sessions`, { date, startTime: time })).json() as Promise<{ googleCalendar: CalendarSync }>,
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["/api/appointments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/room-bookings"] });
      queryClient.invalidateQueries({ queryKey: packageKey(pkg.id) });
      toast({ title: `Sessão de ${brDate(date!)} adicionada ao pacote`, description: calendarSyncNote(r.googleCalendar) ?? undefined });
      onDone();
    },
    onError: (e) => toast({ title: "Não foi possível adicionar", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <section className="space-y-3 rounded-2xl border border-cp-divider bg-cp-hover/40 p-4" aria-label="Adicionar sessão">
      <p className="text-[14px] font-semibold text-cp-ink">Adicionar sessão</p>
      <p className="text-[13px] text-cp-muted">
        Mesma psicóloga, sala e duração da última sessão. Datas até {brDate(lastDate)} ({MAX_PACKAGE_MONTHS_AHEAD} meses depois do mês do pacote).
      </p>
      <div className="flex flex-wrap items-start gap-4">
        <DayCalendar
          mode="single"
          selected={date ? toDate(date) : undefined}
          onSelect={(d) => setDate(d ? toKey(d) : null)}
          defaultMonth={toDate(today)}
          fromMonth={toDate(today)}
          toMonth={toDate(lastDate)}
          disabled={[{ before: toDate(today) }, { after: toDate(lastDate) }]}
          className="rounded-xl border border-cp-divider bg-white"
        />
        <div className="space-y-3">
          <div>
            <label htmlFor="pkg-add-time" className="mb-1.5 block text-[13px] font-semibold text-cp-ink">Horário</label>
            <Input id="pkg-add-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} className="w-32" />
          </div>
          {date && <p className="text-[13px] text-cp-ink">{dayLabel(date)} às {time}</p>}
          {price != null && (
            <p className="text-[13px] text-cp-muted">
              Valor desta sessão: {brl(price)}
              {pkg.totalPrice ? ` · pacote passa a ${brl(Number(pkg.totalPrice) + price)}` : ""}
            </p>
          )}
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onDone} className={cpButton.subtle}>Cancelar</button>
        <button type="button" onClick={() => add.mutate()} disabled={!date || !time || add.isPending} className={cpButton.primary}>
          {add.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Adicionar ao pacote
        </button>
      </div>
    </section>
  );
}
