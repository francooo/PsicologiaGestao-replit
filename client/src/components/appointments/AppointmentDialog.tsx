import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  CalendarClock,
  Calendar as CalendarIcon,
  Clock,
  DoorOpen,
  History,
  Loader2,
  Monitor,
  Pencil,
  Repeat,
} from "lucide-react";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CharCountTextarea, IconField, InfoBanner, ModalHeader } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { WhatsAppIcon } from "@/components/cp/WhatsAppIcon";
import { appointmentStatus, statusOf, toneClasses } from "@/components/cp/status";
import { packagePosition, usePackage } from "@/components/appointments/PackageDetailsDialog";
import { DurationPicker } from "@/components/appointments/DurationPicker";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ApiError, errorMessage } from "@/lib/api-error";
import { calendarSyncNote, type CalendarSync } from "@/lib/calendar-sync";
import { timeToMinutes } from "@/lib/time";
import { cn } from "@/lib/utils";
import { confirmationLine, type WhatsappConfirmation } from "@/lib/whatsapp";

// Clicking a session in the agenda: its summary and what can be done with it — Editar (fix a date,
// time or room typed wrong), Remarcar (the patient or the psychologist asked for another time; the
// patient is told by WhatsApp), the WhatsApp reminder and the package. Server: routes/appointment-schedule.ts

export type DialogAppointment = {
  id: number;
  patientName: string;
  date: string;
  startTime: string;
  endTime: string;
  roomId: number;
  roomName: string;
  status: string;
  packageId: number | null;
  /** Session confirmation by WhatsApp buttons (server/lib/auto-confirmations.ts) */
  whatsappConfirmation?: WhatsappConfirmation | null;
};

type Room = { id: number; name: string };
type Mode = "view" | "edit" | "reschedule";
type Notice = { status: "sent" } | { status: "skipped" | "failed"; reason: string };
type Saved = { date: string; startTime: string; endTime: string; roomId: number; status: string };
type Reschedule = {
  id: number;
  fromDate: string;
  fromStartTime: string;
  toDate: string;
  toStartTime: string;
  requestedBy: "patient" | "psychologist";
  reason: string | null;
  createdAt: string;
  createdByName: string | null;
};

const ONLINE = 0;
const labelCls = "mb-1.5 block text-[13px] font-medium text-cp-ink";
const hhmm = (t: string) => t.slice(0, 5);
const localDate = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
};
const longDay = (iso: string) => format(localDate(iso), "EEEE, d 'de' MMMM", { locale: ptBR });
const shortDay = (iso: string) => format(localDate(iso), "dd/MM");
const addMinutes = (start: string, minutes: number) => {
  const total = timeToMinutes(start) + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};
const isCanceled = (s: string) => s === "canceled" || s === "cancelled";
const reschedulesKey = (id: number) => ["/api/appointments", id, "reschedules"];

export function AppointmentDialog({
  appointment,
  rooms,
  onClose,
  onOpenReminder,
  onOpenPackage,
}: {
  appointment: DialogAppointment | null;
  rooms: Room[];
  onClose: () => void;
  onOpenReminder: (appointmentId: number) => void;
  onOpenPackage: (packageId: number) => void;
}) {
  return (
    <Dialog open={appointment !== null} onOpenChange={(open) => !open && onClose()}>
      {appointment && (
        <AppointmentContent
          key={appointment.id}
          appointment={appointment}
          rooms={rooms}
          onClose={onClose}
          onOpenReminder={onOpenReminder}
          onOpenPackage={onOpenPackage}
        />
      )}
    </Dialog>
  );
}

function AppointmentContent({
  appointment: initial,
  rooms,
  onClose,
  onOpenReminder,
  onOpenPackage,
}: {
  appointment: DialogAppointment;
  rooms: Room[];
  onClose: () => void;
  onOpenReminder: (appointmentId: number) => void;
  onOpenPackage: (packageId: number) => void;
}) {
  const [mode, setMode] = useState<Mode>("view");
  // What the server returned on the last save: the agenda may not list the session any more (other month)
  const [saved, setSaved] = useState<Saved | null>(null);
  const a: DialogAppointment = saved
    ? { ...initial, ...saved, roomName: saved.roomId === ONLINE ? "Online" : rooms.find((r) => r.id === saved.roomId)?.name ?? initial.roomName }
    : initial;
  // Result of the last reschedule's WhatsApp, when it didn't go: offers the manual one
  const [notice, setNotice] = useState<Notice | null>(null);
  const pkg = usePackage(a.packageId);
  const position = packagePosition(pkg.data, a.id);
  const history = useQuery<Reschedule[]>({
    queryKey: reschedulesKey(a.id),
    queryFn: async () => {
      const res = await fetch(`/api/appointments/${a.id}/reschedules`, { credentials: "include" });
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    },
  });

  const st = statusOf(appointmentStatus, a.status);
  const canceled = isCanceled(a.status);
  const missed = a.status === "missed" || a.status === "missed-notice";
  const where = a.roomId === ONLINE ? "Online" : a.roomName;
  // What the patient answered to the WhatsApp confirmation (or that it is still waiting)
  const confirm = confirmationLine(a.whatsappConfirmation);

  if (mode !== "view") {
    return (
      <ScheduleForm
        mode={mode}
        appointment={a}
        rooms={rooms}
        onBack={() => setMode("view")}
        onSaved={(n, appt) => {
          setNotice(n);
          setSaved(appt);
          setMode("view");
        }}
      />
    );
  }

  return (
    <DialogContent className="flex max-h-[92vh] max-w-xl flex-col overflow-hidden rounded-2xl p-0">
      <div className="border-b border-cp-divider px-6 py-4">
        <ModalHeader
          icon={CalendarClock}
          tone="action"
          title={a.patientName}
          description={`${longDay(a.date)} · ${hhmm(a.startTime)}–${hhmm(a.endTime)} · ${where}`}
        />
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
        <div className="flex items-center gap-2 text-[14px] text-cp-ink">
          <span className={cn("h-2.5 w-2.5 rounded-full", toneClasses[st.tone].dot)} />
          <span className="font-medium">{st.label}</span>
        </div>
        {confirm && (
          <p
            className={cn(
              "-mt-2 flex items-center gap-1.5 text-[13px]",
              confirm.tone === "success" ? "text-cp-sage-ink" : confirm.tone === "warning" ? "text-cp-warning" : "text-cp-muted",
            )}
          >
            <WhatsAppIcon className="h-3.5 w-3.5 shrink-0" />
            {confirm.text}
          </p>
        )}

        {a.packageId && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cp-action/30 bg-cp-action-soft px-4 py-2.5">
            <span className="flex items-center gap-2 text-[14px] font-medium text-cp-ink">
              <Repeat className="h-4 w-4 text-cp-action" />
              {position ?? "Sessão de um pacote"}
            </span>
            <button type="button" onClick={() => onOpenPackage(a.packageId!)} className="text-[13px] font-semibold text-cp-action hover:underline">
              Ver pacote
            </button>
          </div>
        )}

        {notice && notice.status !== "sent" && (
          <InfoBanner variant="warning" title="O paciente não foi avisado da nova data">
            {notice.reason}.{" "}
            <button type="button" onClick={() => onOpenReminder(a.id)} className="font-semibold text-cp-action hover:underline">
              Avisar pelo WhatsApp
            </button>
          </InfoBanner>
        )}
        {missed && (
          <InfoBanner variant="info" title={a.status === "missed" ? "O paciente faltou sem avisar" : "O paciente faltou e avisou"}>
            {a.status === "missed"
              ? "Esta falta entra na cobrança do mês, no Fechamento. Sessão que passa sem confirmação é marcada como falta automaticamente; se o paciente veio ou avisou, use Editar para trocar o status."
              : "Esta falta não entra na cobrança do mês."}{" "}
            Para repor, agende uma nova sessão.
          </InfoBanner>
        )}
        {canceled && (
          <InfoBanner variant="info" title="Sessão cancelada">
            Se o paciente quiser outro horário, use Remarcar: a sessão volta para a agenda na nova data.
          </InfoBanner>
        )}

        <div className="grid gap-2 sm:grid-cols-2">
          {!canceled && (
            <button type="button" onClick={() => setMode("edit")} className={cpButton.secondary} data-testid="button-edit-appointment">
              <Pencil className="h-4 w-4" /> Editar
            </button>
          )}
          {a.status !== "completed" && !missed && (
            <button type="button" onClick={() => setMode("reschedule")} className={cpButton.secondary} data-testid="button-reschedule-appointment">
              <CalendarClock className="h-4 w-4" /> Remarcar
            </button>
          )}
          {!canceled && !missed && (
            <button type="button" onClick={() => onOpenReminder(a.id)} className={cn(cpButton.secondary, "sm:col-span-2")}>
              <WhatsAppIcon className="h-4 w-4" /> Lembrar pelo WhatsApp
            </button>
          )}
        </div>
        <p className="text-[12px] text-cp-subtle">
          Editar corrige data, horário ou sala digitados errado. Remarcar é quando o paciente ou você pedem outro horário: fica no histórico e o paciente é avisado.
        </p>

        {!!history.data?.length && (
          <div>
            <h3 className="mb-2 flex items-center gap-2 text-[14px] font-semibold text-cp-ink">
              <History className="h-4 w-4 text-cp-muted" /> Remarcações
            </h3>
            <ul className="space-y-2">
              {history.data.map((r) => (
                <li key={r.id} className="rounded-xl border border-cp-divider px-4 py-2.5 text-[13px]">
                  <span className="font-medium text-cp-ink">
                    {shortDay(r.fromDate)} {hhmm(r.fromStartTime)} → {shortDay(r.toDate)} {hhmm(r.toStartTime)}
                  </span>
                  <span className="text-cp-muted">
                    {" · "}
                    {r.requestedBy === "patient" ? "pedido do paciente" : "pedido da psicóloga"}
                    {r.createdByName ? ` · por ${r.createdByName}` : ""}
                  </span>
                  {r.reason && <p className="mt-0.5 text-cp-muted">{r.reason}</p>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <DialogFooter className="border-t border-cp-divider px-6 py-4">
        <button type="button" onClick={onClose} className={cpButton.subtle}>Fechar</button>
      </DialogFooter>
    </DialogContent>
  );
}

function ScheduleForm({
  mode,
  appointment: a,
  rooms,
  onBack,
  onSaved,
}: {
  mode: "edit" | "reschedule";
  appointment: DialogAppointment;
  rooms: Room[];
  onBack: () => void;
  onSaved: (notice: Notice | null, appointment: Saved) => void;
}) {
  const { toast } = useToast();
  const reschedule = mode === "reschedule";
  const [date, setDate] = useState(a.date.slice(0, 10));
  const [startTime, setStartTime] = useState(hhmm(a.startTime));
  const [duration, setDuration] = useState(Math.max(timeToMinutes(a.endTime) - timeToMinutes(a.startTime), 10));
  const [online, setOnline] = useState(a.roomId === ONLINE);
  const [roomId, setRoomId] = useState(a.roomId === ONLINE ? 0 : a.roomId);
  const [requestedBy, setRequestedBy] = useState<"patient" | "psychologist" | "">("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const endTime = startTime ? addMinutes(startTime, duration) : "";

  useEffect(() => setErrors({}), [date, startTime, duration, online, roomId, requestedBy]);

  const save = useMutation({
    mutationFn: async () => {
      const body = { date, startTime, endTime, roomId: online ? ONLINE : roomId };
      const res = reschedule
        ? await apiRequest("POST", `/api/appointments/${a.id}/reschedule`, { ...body, requestedBy, reason: reason.trim() || null })
        : await apiRequest("PATCH", `/api/appointments/${a.id}/schedule`, body);
      return res.json() as Promise<{ appointment: Saved; googleCalendar?: CalendarSync; notice?: Notice }>;
    },
    onSuccess: (saved) => {
      queryClient.invalidateQueries({ queryKey: ["/api/appointments"] });
      queryClient.invalidateQueries({ queryKey: reschedulesKey(a.id) });
      queryClient.invalidateQueries({ queryKey: ["/api/room-bookings"] });
      if (a.packageId) queryClient.invalidateQueries({ queryKey: ["/api/appointment-packages", a.packageId] });
      const when = `${shortDay(date)} às ${startTime}`;
      const notes = [
        reschedule && saved.notice?.status === "sent" ? "O paciente recebeu a nova data por WhatsApp." : null,
        calendarSyncNote(saved.googleCalendar),
      ].filter(Boolean);
      toast({
        title: reschedule ? `Sessão remarcada para ${when}` : `Sessão alterada para ${when}`,
        description: notes.join(" ") || undefined,
      });
      onSaved(reschedule ? saved.notice ?? null : null, saved.appointment);
    },
    onError: (e) => {
      const field = e instanceof ApiError ? e.field : undefined;
      if (field && ["date", "startTime", "endTime", "roomId", "requestedBy", "reason"].includes(field)) {
        setErrors({ [field === "endTime" ? "startTime" : field]: e.message });
        setFormError(null);
      } else {
        setFormError(errorMessage(e));
      }
    },
  });

  const submit = () => {
    const found: Record<string, string> = {};
    if (!date) found.date = "Informe a data.";
    if (!startTime) found.startTime = "Informe o horário de início.";
    else if (timeToMinutes(endTime) <= timeToMinutes(startTime) || timeToMinutes(endTime) >= 24 * 60) found.startTime = "A sessão precisa terminar no mesmo dia.";
    if (!online && !roomId) found.roomId = "Selecione uma sala ou marque a sessão como online.";
    if (reschedule && !requestedBy) found.requestedBy = "Informe quem pediu a remarcação.";
    setErrors(found);
    setFormError(null);
    if (!Object.keys(found).length) save.mutate();
  };

  const err = (name: string) => errors[name] && <p className="mt-1.5 text-[13px] text-cp-danger">{errors[name]}</p>;
  const chip = (active: boolean) =>
    cn(
      "inline-flex h-10 items-center gap-2 rounded-xl border px-4 text-[14px] font-medium transition-colors",
      active ? "border-cp-action bg-cp-action-soft text-cp-ink" : "border-cp-border bg-white text-cp-muted hover:text-cp-ink",
    );

  return (
    <DialogContent className="flex max-h-[92vh] max-w-xl flex-col overflow-hidden rounded-2xl p-0">
      <div className="border-b border-cp-divider px-6 py-4">
        <ModalHeader
          icon={reschedule ? CalendarClock : Pencil}
          tone={reschedule ? "lavender" : "sage"}
          title={reschedule ? "Remarcar sessão" : "Editar data e horário"}
          description={`${a.patientName} · hoje em ${shortDay(a.date)} às ${hhmm(a.startTime)}`}
        />
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
        {reschedule && (
          <div>
            <span className={labelCls}>Quem pediu?</span>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Quem pediu a remarcação">
              <button type="button" role="radio" aria-checked={requestedBy === "patient"} onClick={() => setRequestedBy("patient")} className={chip(requestedBy === "patient")}>
                Paciente
              </button>
              <button type="button" role="radio" aria-checked={requestedBy === "psychologist"} onClick={() => setRequestedBy("psychologist")} className={chip(requestedBy === "psychologist")}>
                Psicóloga
              </button>
            </div>
            {err("requestedBy")}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="sched-date" className={labelCls}>Nova data</label>
            <IconField icon={CalendarIcon}>
              <Input id="sched-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={!!errors.date} />
            </IconField>
            {err("date")}
          </div>
          <div>
            <label htmlFor="sched-start" className={labelCls}>Início</label>
            <IconField icon={Clock}>
              <Input id="sched-start" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} aria-invalid={!!errors.startTime} />
            </IconField>
            {err("startTime")}
          </div>
        </div>

        <div>
          <DurationPicker value={duration} onChange={setDuration} />
          {endTime && <p className="mt-1.5 text-[13px] text-cp-muted">Termina às {endTime}.</p>}
        </div>

        <div>
          <span className={labelCls}>Onde</span>
          <div className="mb-2 flex flex-wrap gap-2">
            <button type="button" aria-pressed={!online} onClick={() => setOnline(false)} className={chip(!online)}>
              <DoorOpen className="h-4 w-4" /> Presencial
            </button>
            <button type="button" aria-pressed={online} onClick={() => setOnline(true)} className={chip(online)}>
              <Monitor className="h-4 w-4" /> Online
            </button>
          </div>
          {!online && (
            <IconField icon={DoorOpen}>
              <Select value={roomId ? String(roomId) : ""} onValueChange={(v) => setRoomId(Number(v))}>
                <SelectTrigger aria-invalid={!!errors.roomId} aria-label="Sala">
                  <SelectValue placeholder="Selecione a sala" />
                </SelectTrigger>
                <SelectContent>
                  {rooms.map((r) => (
                    <SelectItem key={r.id} value={String(r.id)}>{r.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </IconField>
          )}
          {err("roomId")}
        </div>

        {reschedule && (
          <div>
            <label htmlFor="sched-reason" className={labelCls}>Motivo (opcional)</label>
            <CharCountTextarea id="sched-reason" max={300} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: paciente viajou" />
            {err("reason")}
          </div>
        )}

        {reschedule ? (
          <InfoBanner variant="info" title="O paciente é avisado por WhatsApp">
            Quando os lembretes automáticos estão ligados na clínica, o paciente recebe a nova data na hora. A remarcação fica no histórico da sessão.
          </InfoBanner>
        ) : (
          <InfoBanner variant="info" title="Só corrige os dados">
            Use para corrigir algo digitado errado. Não fica no histórico e o paciente não é avisado. Se o paciente pediu outro horário, use Remarcar.
          </InfoBanner>
        )}
        {formError && <InfoBanner variant="danger" title={formError} />}
      </div>

      <DialogFooter className="flex-row justify-between gap-3 border-t border-cp-divider px-6 py-4 sm:justify-between">
        <button type="button" onClick={onBack} className={cpButton.subtle}>Voltar</button>
        <button type="button" onClick={submit} disabled={save.isPending} className={cpButton.primary} data-testid="button-save-schedule">
          {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
          {reschedule ? "Remarcar" : "Salvar alteração"}
        </button>
      </DialogFooter>
    </DialogContent>
  );
}
