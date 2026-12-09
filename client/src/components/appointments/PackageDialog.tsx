import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarCheck,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Clock,
  DoorOpen,
  FileText,
  Loader2,
  MapPin,
  Monitor,
  Repeat,
  Sparkles,
  User as UserIcon,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Calendar as DayCalendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import { IconField, InfoBanner, ModalHeader } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ApiError, errorMessage } from "@/lib/api-error";
import { calendarSyncNote, type CalendarSync } from "@/lib/calendar-sync";
import { cn } from "@/lib/utils";
import {
  MAX_PACKAGE_SESSIONS,
  WEEKDAY_LETTER,
  WEEKDAY_PLURAL,
  WEEKDAY_SHORT,
  addMinutesToTime,
  expandPackageDates,
  minutesBetween,
  monthLabel,
  shiftMonth,
  splitPackagePrice,
  weekdayOf,
} from "@shared/packages";

const SESSION_TYPES = ["Terapia Individual", "Retorno", "Avaliação Inicial", "Acompanhamento", "Orientação Familiar", "Outro"];
const DURATIONS = ["50", "60", "90"];
// Monday first: how a Brazilian week reads
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

const labelCls = "text-[13px] font-semibold text-cp-ink";
const readOnlyCls = "flex h-11 items-center rounded-xl border border-cp-border bg-cp-hover px-3 text-sm text-cp-ink";
const errorCls = "mt-1.5 text-[13px] font-medium text-cp-danger";

const pad = (n: number) => String(n).padStart(2, "0");
const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
/** "1.000,50" / "1000.5" / "800" -> number (null when empty or invalid). */
function parseMoney(text: string): number | null {
  const t = text.replace(/[^\d,.]/g, "");
  if (!t) return null;
  const normalized = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}
const dayLabel = (date: string) => {
  const [, m, d] = date.split("-");
  return `${WEEKDAY_SHORT[weekdayOf(date)]}, ${d}/${m}`;
};
const toDate = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const toKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Current month while 2+ weeks are left in it, otherwise the next one. */
function defaultMonth() {
  const now = new Date();
  const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return daysInMonth - now.getDate() >= 14 ? month : shiftMonth(month, 1);
}

type Row = { key: string; date: string; startTime: string; endTime: string; included: boolean; extra?: boolean };
type Conflict = { index: number; reasons: string[] };

type Props = {
  psychologists: any[];
  rooms: any[];
  patients?: { id: number; fullName: string; email?: string | null }[];
  /** Every appointment of the clinic: the patient's last one fills the defaults. */
  allAppointments: any[];
  loggedPsychologist: any;
  user: any;
  onClose: () => void;
  /** After creating: the first session's date, to show it in the agenda. */
  onCreated: (firstDate: string) => void;
};

/**
 * "Agendar pacote": every session of a patient's month filled in once. Weekday chips + month
 * build the list of dates; the preview marks dates that clash with the room or the
 * psychologist's agenda; the optional package price is split evenly among the sessions.
 */
export function PackageDialog({ psychologists, rooms, patients, allAppointments, loggedPsychologist, user, onClose, onCreated }: Props) {
  const { toast } = useToast();
  const isPsychologist = user?.role === "psychologist";

  // ── Quem e onde ──
  const [patientName, setPatientName] = useState("");
  const [patientOpen, setPatientOpen] = useState(false);
  const [patientQuery, setPatientQuery] = useState("");
  const [psychologistId, setPsychologistId] = useState<number>(loggedPsychologist?.id ?? 0);
  const [modality, setModality] = useState<"presential" | "online">("presential");
  const [roomId, setRoomId] = useState<number>(0);
  const [sessionType, setSessionType] = useState("");
  const [duration, setDuration] = useState("50");
  const [notes, setNotes] = useState("");
  const [filledFrom, setFilledFrom] = useState<string | null>(null);

  // ── Quando ──
  const [month, setMonth] = useState(defaultMonth);
  const [weekdays, setWeekdays] = useState<Record<number, string>>({}); // weekday -> "HH:MM"
  const [every, setEvery] = useState<1 | 2>(1);
  const [rows, setRows] = useState<Row[]>([]);
  const [addOpen, setAddOpen] = useState(false);

  // ── Valor ──
  const [priceText, setPriceText] = useState("");

  // ── Prévia e erros ──
  const [conflicts, setConflicts] = useState<Record<string, string[]>>({});
  const [checking, setChecking] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [triedSubmit, setTriedSubmit] = useState(false);

  useEffect(() => {
    if (loggedPsychologist?.id) setPsychologistId(loggedPsychologist.id);
  }, [loggedPsychologist?.id]);

  const today = todayKey();
  const durationMin = Number(duration);

  // The dates follow the pattern; manual changes to a row last until the pattern changes
  const weekdaysKey = JSON.stringify(weekdays);
  useEffect(() => {
    const generated = expandPackageDates({
      month,
      weekdays: Object.entries(weekdays).map(([wd, startTime]) => ({ weekday: Number(wd), startTime })),
      durationMinutes: durationMin,
      fromDate: today,
      every,
    });
    setRows((prev) => {
      const extras = prev.filter((r) => r.extra && r.date.startsWith(month) && !generated.some((g) => g.date === r.date));
      return [...generated.map((g) => ({ ...g, key: `g-${g.date}-${g.startTime}`, included: true })), ...extras]
        .map((r) => ({ ...r, endTime: addMinutesToTime(r.startTime, durationMin) }))
        .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
    });
  }, [month, weekdaysKey, every, durationMin, today]);

  const included = rows.filter((r) => r.included);
  const price = parseMoney(priceText);
  const prices = price ? splitPackagePrice(price, included.length) : [];
  const priceOf = (key: string) => {
    const i = included.findIndex((r) => r.key === key);
    return i === -1 || !prices.length ? null : prices[i];
  };

  // ── Patient: last appointment fills the defaults ──
  const choosePatient = (name: string) => {
    setPatientName(name);
    setPatientOpen(false);
    setPatientQuery("");
    setFieldErrors((e) => ({ ...e, patientName: "" }));
    const last = [...allAppointments]
      .filter((a) => a.patientName === name && a.status !== "canceled")
      .sort((a, b) => (b.date + b.startTime).localeCompare(a.date + a.startTime))[0];
    if (!last) {
      setFilledFrom(null);
      return;
    }
    if (!isPsychologist && last.psychologistId) setPsychologistId(last.psychologistId);
    if (last.roomId === 0) {
      setModality("online");
      setRoomId(0);
    } else {
      setModality("presential");
      setRoomId(last.roomId);
    }
    const mins = minutesBetween(last.startTime.slice(0, 5), last.endTime.slice(0, 5));
    if (DURATIONS.includes(String(mins))) setDuration(String(mins));
    if (last.sessionType) setSessionType(last.sessionType);
    if (!Object.keys(weekdays).length) setWeekdays({ [weekdayOf(last.date)]: last.startTime.slice(0, 5) });
    setFilledFrom(`${dayLabel(last.date)} às ${last.startTime.slice(0, 5)}`);
  };

  const toggleWeekday = (wd: number) =>
    setWeekdays((cur) => {
      const next = { ...cur };
      if (next[wd]) delete next[wd];
      else next[wd] = Object.values(cur)[0] ?? "09:00";
      return next;
    });

  const updateRow = (key: string, patch: Partial<Row>) =>
    setRows((rs) =>
      rs.map((r) => (r.key === key ? { ...r, ...patch, endTime: addMinutesToTime(patch.startTime ?? r.startTime, durationMin) } : r)),
    );
  const removeRow = (key: string) => setRows((rs) => rs.filter((r) => r.key !== key));
  const addDate = (d: Date | undefined) => {
    if (!d) return;
    const date = toKey(d);
    const startTime = weekdays[weekdayOf(date)] ?? Object.values(weekdays)[0] ?? "09:00";
    setRows((rs) =>
      [...rs, { key: `x-${date}-${Date.now()}`, date, startTime, endTime: addMinutesToTime(startTime, durationMin), included: true, extra: true }].sort((a, b) =>
        (a.date + a.startTime).localeCompare(b.date + b.startTime),
      ),
    );
    setAddOpen(false);
  };

  // ── Live preview (debounced): which dates clash ──
  const online = modality === "online";
  const canPreview = included.length > 0 && psychologistId > 0 && (online || roomId > 0);
  const payload = () => ({
    patientName: patientName.trim(),
    psychologistId,
    roomId: online ? 0 : roomId,
    sessionType: sessionType || null,
    notes: notes.trim() || null,
    label: monthLabel(month),
    totalPrice: price,
    items: included.map(({ date, startTime, endTime }) => ({ date, startTime, endTime })),
  });
  const previewKey = JSON.stringify([psychologistId, online ? 0 : roomId, included.map((r) => [r.key, r.date, r.startTime, r.endTime])]);
  const seq = useRef(0);
  useEffect(() => {
    setConflicts({});
    setPreviewError(null);
    if (!canPreview) return;
    const id = ++seq.current;
    setChecking(true);
    const sent = included;
    const timer = setTimeout(async () => {
      try {
        const res = await apiRequest("POST", "/api/appointment-packages/preview", { ...payload(), patientName: patientName.trim() || "Paciente" });
        const body: { conflicts: Conflict[] } = await res.json();
        if (id !== seq.current) return;
        setConflicts(Object.fromEntries(body.conflicts.map((c) => [sent[c.index]?.key, c.reasons])));
      } catch (e) {
        if (id !== seq.current) return;
        const c = e instanceof ApiError ? (e.body?.conflicts as Conflict[] | undefined) : undefined;
        if (c) setConflicts(Object.fromEntries(c.map((x) => [sent[x.index]?.key, x.reasons])));
        else setPreviewError(errorMessage(e));
      } finally {
        if (id === seq.current) setChecking(false);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [previewKey, canPreview]);

  const conflictCount = included.filter((r) => conflicts[r.key]?.length).length;

  // ── Create ──
  const create = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/appointment-packages", payload())).json(),
    onSuccess: (saved: { appointments: { date: string }[]; googleCalendar?: CalendarSync }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/appointments"] });
      queryClient.invalidateQueries({ queryKey: ["/api/room-bookings"] });
      const n = saved.appointments.length;
      toast({
        title: `${n} ${n === 1 ? "consulta criada" : "consultas criadas"} para ${patientName.trim()}`,
        description: calendarSyncNote(saved.googleCalendar) ?? `Pacote de ${monthLabel(month)} registrado.`,
      });
      onCreated(saved.appointments[0]?.date ?? included[0].date);
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        const c = e.body?.conflicts as Conflict[] | undefined;
        if (c) {
          setConflicts(Object.fromEntries(c.map((x) => [included[x.index]?.key, x.reasons])));
          setServerError(e.message);
          return;
        }
        if (e.field && e.field !== "items") {
          setFieldErrors((f) => ({ ...f, [e.field!]: e.message }));
          return;
        }
      }
      setServerError(errorMessage(e));
    },
  });

  const missing: string[] = [];
  if (!patientName.trim()) missing.push("o paciente");
  if (!psychologistId) missing.push("a psicóloga");
  if (!online && !roomId) missing.push("a sala");
  if (!Object.keys(weekdays).length && !rows.length) missing.push("os dias da semana");
  const blocked =
    missing.length > 0
      ? `Falta escolher ${missing.join(", ").replace(/, ([^,]*)$/, " e $1")}.`
      : !included.length
        ? "Marque pelo menos uma data."
        : included.length > MAX_PACKAGE_SESSIONS
          ? `No máximo ${MAX_PACKAGE_SESSIONS} sessões por pacote.`
          : conflictCount
            ? `Resolva ${conflictCount === 1 ? "o conflito marcado" : `os ${conflictCount} conflitos marcados`} em vermelho.`
            : checking
              ? "Conferindo a agenda…"
              : null;

  const submit = () => {
    setTriedSubmit(true);
    setServerError(null);
    if (blocked || create.isPending) return;
    create.mutate();
  };

  // "4 sessões · terças às 14:00 · Dezembro/2026 · R$ 800,00"
  const pattern = WEEK_ORDER.filter((wd) => weekdays[wd])
    .map((wd) => `${WEEKDAY_PLURAL[wd]} às ${weekdays[wd]}`)
    .join(" e ");
  const summary = [
    `${included.length} ${included.length === 1 ? "sessão" : "sessões"}`,
    pattern ? `${every === 2 ? "a cada 15 dias, " : ""}${pattern}` : null,
    monthLabel(month),
    price ? brl(price) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const filteredPatients = (patients ?? []).filter((p) => p.fullName.toLowerCase().includes(patientQuery.trim().toLowerCase()));
  const monthStart = toDate(`${month}-01`);
  const monthEnd = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0);
  const canGoBack = month > today.slice(0, 7);

  const modalityBtn = (active: boolean) =>
    cn("flex items-center gap-2 px-4 py-2 text-sm font-medium transition-colors", active ? "bg-cp-action text-white" : "bg-white text-cp-muted hover:bg-cp-hover");

  return (
    <DialogContent className="flex h-[100dvh] max-h-[100dvh] w-full max-w-3xl flex-col overflow-hidden p-0 sm:h-auto sm:max-h-[92vh] sm:rounded-2xl">
      <div className="border-b border-cp-divider px-6 py-4">
        <ModalHeader icon={Repeat} tone="action" title="Agendar pacote" description="Preencha uma vez e crie todas as sessões do mês do paciente." />
      </div>

      <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
        {/* ── 1. Quem e onde ── */}
        <section aria-labelledby="pkg-who" className="space-y-4">
          <h3 id="pkg-who" className="text-[12px] font-semibold uppercase tracking-wide text-cp-subtle">1 · Paciente e local</h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelCls} htmlFor="pkg-patient">Paciente</label>
              <Popover open={patientOpen} onOpenChange={setPatientOpen}>
                <PopoverTrigger asChild>
                  <button
                    id="pkg-patient"
                    type="button"
                    role="combobox"
                    aria-expanded={patientOpen}
                    aria-invalid={!!fieldErrors.patientName || (triedSubmit && !patientName.trim())}
                    className={cn(
                      "mt-1.5 flex h-11 w-full items-center gap-2 rounded-xl border bg-white px-3 text-left text-sm",
                      fieldErrors.patientName || (triedSubmit && !patientName.trim()) ? "border-cp-danger" : "border-cp-border",
                    )}
                  >
                    <UserIcon className="h-4 w-4 shrink-0 text-cp-muted" />
                    <span className={cn("flex-1 truncate", !patientName && "text-cp-subtle")}>{patientName || "Buscar ou digitar o nome"}</span>
                    <ChevronsUpDown className="h-4 w-4 shrink-0 text-cp-subtle" />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
                  <Command shouldFilter={false}>
                    <CommandInput placeholder="Nome do paciente..." value={patientQuery} onValueChange={setPatientQuery} />
                    <CommandList>
                      <CommandEmpty>Nenhum paciente cadastrado com esse nome.</CommandEmpty>
                      {patientQuery.trim() && !filteredPatients.some((p) => p.fullName.toLowerCase() === patientQuery.trim().toLowerCase()) && (
                        <CommandGroup>
                          <CommandItem value={`__typed__${patientQuery}`} onSelect={() => choosePatient(patientQuery.trim())}>
                            Usar “{patientQuery.trim()}”
                          </CommandItem>
                        </CommandGroup>
                      )}
                      <CommandGroup heading="Pacientes">
                        {filteredPatients.slice(0, 50).map((p) => (
                          <CommandItem key={p.id} value={`${p.id}`} onSelect={() => choosePatient(p.fullName)}>
                            <div className="flex flex-col">
                              <span className="text-sm font-medium">{p.fullName}</span>
                              {p.email && <span className="text-xs text-cp-muted">{p.email}</span>}
                            </div>
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
              {fieldErrors.patientName ? (
                <p className={errorCls}>{fieldErrors.patientName}</p>
              ) : filledFrom ? (
                <p className="mt-1.5 flex items-center gap-1.5 text-[12px] text-cp-sage-ink">
                  <Sparkles className="h-3.5 w-3.5" /> Preenchido com base na última consulta ({filledFrom}). Ajuste se precisar.
                </p>
              ) : null}
            </div>

            <div>
              <span className={labelCls}>Psicóloga</span>
              <div className="mt-1.5">
                {isPsychologist ? (
                  <div className={readOnlyCls}>{user.fullName}</div>
                ) : (
                  <IconField icon={Users}>
                    <Select value={psychologistId ? String(psychologistId) : ""} onValueChange={(v) => { setPsychologistId(Number(v)); setFieldErrors((e) => ({ ...e, psychologistId: "" })); }}>
                      <SelectTrigger aria-label="Psicóloga" aria-invalid={!!fieldErrors.psychologistId}>
                        <SelectValue placeholder="Selecione uma psicóloga" />
                      </SelectTrigger>
                      <SelectContent>
                        {psychologists.map((p: any) => (
                          <SelectItem key={p.id} value={String(p.id)}>{p.user?.fullName ?? `Psicóloga ${p.id}`}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </IconField>
                )}
                {fieldErrors.psychologistId && <p className={errorCls}>{fieldErrors.psychologistId}</p>}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <span className={labelCls}>Modalidade</span>
              <div className="mt-1.5 flex w-fit overflow-hidden rounded-xl border border-cp-border">
                <button type="button" aria-pressed={!online} onClick={() => setModality("presential")} className={modalityBtn(!online)}>
                  <MapPin className="h-3.5 w-3.5" /> Presencial
                </button>
                <button type="button" aria-pressed={online} onClick={() => { setModality("online"); setRoomId(0); }} className={cn(modalityBtn(online), "border-l border-cp-border")}>
                  <Monitor className="h-3.5 w-3.5" /> Online
                </button>
              </div>
            </div>
            <div>
              <span className={cn(labelCls, online && "text-cp-subtle")}>Sala</span>
              <div className="mt-1.5">
                <IconField icon={DoorOpen}>
                  <Select value={roomId ? String(roomId) : ""} onValueChange={(v) => { setRoomId(Number(v)); setFieldErrors((e) => ({ ...e, roomId: "" })); }} disabled={online}>
                    <SelectTrigger aria-label="Sala" aria-invalid={!!fieldErrors.roomId || (triedSubmit && !online && !roomId)} className={online ? "cursor-not-allowed opacity-50" : ""}>
                      <SelectValue placeholder={online ? "Não se aplica" : "Selecione a sala"} />
                    </SelectTrigger>
                    <SelectContent>
                      {rooms.map((r: any) => (
                        <SelectItem key={r.id} value={String(r.id)}>{r.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </IconField>
                {fieldErrors.roomId && <p className={errorCls}>{fieldErrors.roomId}</p>}
                {!online && rooms.length === 0 && <p className="mt-1.5 text-[12px] text-cp-muted">Nenhuma sala cadastrada: use Online.</p>}
              </div>
            </div>
            <div>
              <span className={labelCls}>Tipo de sessão <span className="text-xs font-normal text-cp-subtle">(opcional)</span></span>
              <div className="mt-1.5">
                <IconField icon={FileText}>
                  <Select value={sessionType} onValueChange={setSessionType}>
                    <SelectTrigger aria-label="Tipo de sessão"><SelectValue placeholder="Selecione" /></SelectTrigger>
                    <SelectContent>
                      {SESSION_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </IconField>
              </div>
            </div>
          </div>
        </section>

        {/* ── 2. Quando ── */}
        <section aria-labelledby="pkg-when" className="space-y-4 rounded-2xl border border-cp-lavender bg-cp-lavender-soft/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 id="pkg-when" className="text-[12px] font-semibold uppercase tracking-wide text-cp-subtle">2 · Dias e horários</h3>
            <div className="flex items-center gap-1.5" aria-label="Mês do pacote">
              <button type="button" onClick={() => setMonth((m) => shiftMonth(m, -1))} disabled={!canGoBack} aria-label="Mês anterior" className="flex h-9 w-9 items-center justify-center rounded-xl border border-cp-border bg-white text-cp-muted hover:bg-cp-hover disabled:opacity-40">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-[140px] text-center text-[15px] font-semibold text-cp-ink" aria-live="polite">{monthLabel(month).replace("/", " ")}</span>
              <button type="button" onClick={() => setMonth((m) => shiftMonth(m, 1))} aria-label="Próximo mês" className="flex h-9 w-9 items-center justify-center rounded-xl border border-cp-border bg-white text-cp-muted hover:bg-cp-hover">
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div>
            <span className={labelCls} id="pkg-weekdays">Em quais dias da semana?</span>
            <div className="mt-2 flex flex-wrap gap-2" role="group" aria-labelledby="pkg-weekdays">
              {WEEK_ORDER.map((wd) => {
                const active = !!weekdays[wd];
                return (
                  <button
                    key={wd}
                    type="button"
                    aria-pressed={active}
                    aria-label={WEEKDAY_PLURAL[wd]}
                    title={WEEKDAY_SHORT[wd]}
                    onClick={() => toggleWeekday(wd)}
                    className={cn(
                      "flex h-11 w-11 items-center justify-center rounded-full border text-[15px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cp-action",
                      active ? "border-cp-action bg-cp-action text-white" : "border-cp-border bg-white text-cp-ink hover:bg-cp-hover",
                      triedSubmit && !Object.keys(weekdays).length && !rows.length && "border-cp-danger",
                    )}
                  >
                    {WEEKDAY_LETTER[wd]}
                  </button>
                );
              })}
            </div>
          </div>

          {Object.keys(weekdays).length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
              {WEEK_ORDER.filter((wd) => weekdays[wd]).map((wd) => (
                <div key={wd}>
                  <label className={labelCls} htmlFor={`pkg-time-${wd}`}>Horário {WEEKDAY_PLURAL[wd].replace(/s$/, "")}</label>
                  <div className="mt-1.5">
                    <IconField icon={Clock}>
                      <Input id={`pkg-time-${wd}`} type="time" value={weekdays[wd]} onChange={(e) => e.target.value && setWeekdays((cur) => ({ ...cur, [wd]: e.target.value }))} />
                    </IconField>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-end gap-4">
            <div>
              <span className={labelCls}>Duração</span>
              <div className="mt-1.5 flex w-fit overflow-hidden rounded-xl border border-cp-border" role="group" aria-label="Duração">
                {DURATIONS.map((d, i) => (
                  <button key={d} type="button" aria-pressed={duration === d} onClick={() => setDuration(d)} className={cn(modalityBtn(duration === d), i > 0 && "border-l border-cp-border")}>
                    {d} min
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className={labelCls}>Frequência</span>
              <div className="mt-1.5 flex w-fit overflow-hidden rounded-xl border border-cp-border" role="group" aria-label="Frequência">
                <button type="button" aria-pressed={every === 1} onClick={() => setEvery(1)} className={modalityBtn(every === 1)}>Semanal</button>
                <button type="button" aria-pressed={every === 2} onClick={() => setEvery(2)} className={cn(modalityBtn(every === 2), "border-l border-cp-border")}>Quinzenal</button>
              </div>
            </div>
          </div>
        </section>

        {/* ── 3. Sessões e valor ── */}
        <section aria-labelledby="pkg-sessions" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="pkg-sessions" className="text-[12px] font-semibold uppercase tracking-wide text-cp-subtle">
              3 · Confira as sessões {checking && <Loader2 className="ml-1 inline h-3.5 w-3.5 animate-spin" aria-label="Conferindo a agenda" />}
            </h3>
            <Popover open={addOpen} onOpenChange={setAddOpen}>
              <PopoverTrigger asChild>
                <button type="button" className="inline-flex h-9 items-center gap-2 rounded-xl border border-cp-border bg-white px-3 text-[13px] font-medium text-cp-ink hover:bg-cp-hover">
                  <CalendarPlus className="h-4 w-4" /> Adicionar data
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="end">
                <DayCalendar
                  mode="single"
                  month={monthStart}
                  disableNavigation
                  disabled={[{ before: toDate(today) }, { before: monthStart }, { after: monthEnd }]}
                  onSelect={addDate}
                />
              </PopoverContent>
            </Popover>
          </div>

          {rows.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-cp-border px-4 py-8 text-center text-[14px] text-cp-muted">
              Escolha os dias da semana acima e as sessões de {monthLabel(month).replace("/", " de ")} aparecem aqui.
            </div>
          ) : (
            <ul className="divide-y divide-cp-divider overflow-hidden rounded-2xl border border-cp-divider bg-white" aria-label="Sessões do pacote">
              {rows.map((r) => {
                const reasons = r.included ? conflicts[r.key] : undefined;
                const rowPrice = priceOf(r.key);
                const label = `${dayLabel(r.date)} às ${r.startTime}`;
                return (
                  <li key={r.key} className={cn("flex flex-wrap items-center gap-3 px-4 py-2.5", reasons && "bg-cp-danger-soft", !r.included && "opacity-60")}>
                    <Checkbox
                      checked={r.included}
                      onCheckedChange={(v) => updateRow(r.key, { included: v === true })}
                      aria-label={`Incluir ${label}`}
                      className="data-[state=checked]:border-cp-action data-[state=checked]:bg-cp-action"
                    />
                    <span className={cn("w-[92px] text-[14px] font-medium text-cp-ink", !r.included && "line-through")}>{dayLabel(r.date)}</span>
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="time"
                        value={r.startTime}
                        onChange={(e) => e.target.value && updateRow(r.key, { startTime: e.target.value })}
                        aria-label={`Horário de ${dayLabel(r.date)}`}
                        aria-invalid={!!reasons}
                        className={cn("h-9 w-[110px]", reasons && "border-cp-danger")}
                        disabled={!r.included}
                      />
                      <span className="text-[13px] text-cp-muted">até {r.endTime}</span>
                    </div>
                    {r.extra && <span className="rounded-full bg-cp-sand-soft px-2 py-0.5 text-[11px] font-medium text-cp-sand-ink">extra</span>}
                    <span className="ml-auto flex items-center gap-2">
                      {rowPrice != null && r.included && <span className="text-[13px] font-medium text-cp-sage-ink">{brl(rowPrice)}</span>}
                      <button type="button" onClick={() => removeRow(r.key)} aria-label={`Remover ${label}`} className="rounded-lg p-1.5 text-cp-subtle hover:bg-cp-hover hover:text-cp-danger">
                        <X className="h-4 w-4" />
                      </button>
                    </span>
                    {reasons && (
                      <p className="flex w-full items-start gap-1.5 pl-8 text-[12.5px] font-medium text-cp-danger" role="alert">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        {reasons.join(" · ")}. Troque o horário ou desmarque esta data.
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {!canPreview && included.length > 0 && (
            <p className="text-[12.5px] text-cp-muted">Escolha a psicóloga e a sala para conferir se os horários estão livres.</p>
          )}
          {previewError && <InfoBanner variant="warning">{previewError}</InfoBanner>}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className={labelCls} htmlFor="pkg-price">Valor do pacote <span className="text-xs font-normal text-cp-subtle">(opcional)</span></label>
              <div className="mt-1.5">
                <IconField icon={Wallet}>
                  <Input id="pkg-price" inputMode="decimal" placeholder="R$ 0,00" value={priceText} onChange={(e) => setPriceText(e.target.value)} onBlur={() => price && setPriceText(price.toLocaleString("pt-BR", { minimumFractionDigits: 2 }))} />
                </IconField>
              </div>
              {price && included.length > 0 ? (
                <p className="mt-1.5 text-[13px] text-cp-sage-ink" aria-live="polite">
                  {prices.every((p) => p === prices[0])
                    ? `${included.length} ${included.length === 1 ? "sessão" : "sessões"} × ${brl(prices[0])}`
                    : `${included.length} sessões de ${brl(prices[0])} (a última fica com ${brl(prices[prices.length - 1])} para fechar o total)`}
                </p>
              ) : (
                <p className="mt-1.5 text-[12px] text-cp-muted">O valor é dividido igualmente e fica marcado em cada sessão.</p>
              )}
            </div>
            <div>
              <label className={labelCls} htmlFor="pkg-notes">Observações <span className="text-xs font-normal text-cp-subtle">(opcional)</span></label>
              <Input id="pkg-notes" className="mt-1.5" maxLength={500} placeholder="Vale para todas as sessões" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>
        </section>
      </div>

      <div className="space-y-3 border-t border-cp-divider bg-white px-6 py-4">
        {included.length > 0 && <p className="text-[14px] font-medium text-cp-ink">{summary}</p>}
        {serverError && <InfoBanner variant="danger" title="Não foi possível criar o pacote">{serverError}</InfoBanner>}
        {triedSubmit && blocked && !serverError && <p className="text-[13px] font-medium text-cp-danger">{blocked}</p>}
        <DialogFooter className="flex-row justify-between gap-3 sm:justify-between">
          <button type="button" onClick={onClose} className={cpButton.subtle}>Cancelar</button>
          <button
            type="button"
            onClick={submit}
            disabled={create.isPending || (triedSubmit && !!blocked)}
            title={blocked ?? undefined}
            className={cpButton.primary}
          >
            {create.isPending ? (
              <><Loader2 className="h-4 w-4 animate-spin" /> Criando…</>
            ) : (
              <><CalendarCheck className="h-4 w-4" /> {included.length ? `Criar ${included.length} ${included.length === 1 ? "consulta" : "consultas"}` : "Criar consultas"}</>
            )}
          </button>
        </DialogFooter>
      </div>
    </DialogContent>
  );
}
