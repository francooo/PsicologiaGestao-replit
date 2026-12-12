import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  CalendarClock,
  CheckCircle2,
  Circle,
  Loader2,
  Mail,
  MessageCircle,
  MoreHorizontal,
  Phone,
  ShieldX,
  StickyNote,
  UserCheck,
  Users,
  XCircle,
} from "lucide-react";
import { EVENT_LABEL, phoneDigits, whatsappLink, type CrmLeadDetailDto, type CrmLeadDto, type CrmSettingsDto, type CrmStageDto } from "@shared/crm";
import { SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InfoBanner } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { toneClasses } from "@/components/cp/status";
import { useToast } from "@/hooks/use-toast";
import { ApiError, errorMessage } from "@/lib/api-error";
import { cn } from "@/lib/utils";
import { crmRefresh, crmSend, formatDateTime, since, toLocalInput, useCrmLead } from "./api";
import { ToneDot } from "./bits";
import { LeadFields, formToBody, leadToForm, type LeadFormValues } from "./LeadFields";

// Lead sheet (right drawer): stage + quick actions on top; tabs Dados / Atividades / Follow-ups.

const EVENT_ICON: Record<string, typeof StickyNote> = {
  note: StickyNote,
  call: Phone,
  whatsapp: MessageCircle,
  email: Mail,
  meeting: Users,
  task_done: CheckCircle2,
  converted: UserCheck,
  lost: XCircle,
};

export function LeadSheet({
  leadId,
  settings,
  readOnly,
  onMove,
  onConvert,
}: {
  leadId: number;
  settings: CrmSettingsDto;
  readOnly: boolean;
  onMove: (lead: CrmLeadDto, stage: CrmStageDto) => void;
  onConvert: (lead: CrmLeadDto) => void;
}) {
  const { toast } = useToast();
  const { data: lead, isLoading } = useCrmLead(leadId);
  const [tab, setTab] = useState("dados");
  const [form, setForm] = useState<LeadFormValues | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (lead) setForm(leadToForm(lead));
    setErrors({});
  }, [lead?.id, lead?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () => crmSend("PATCH", `/leads/${leadId}`, formToBody(form!)),
    onSuccess: () => {
      crmRefresh();
      toast({ title: "Lead atualizado" });
    },
    onError: (e) => {
      setErrors(e instanceof ApiError && e.field ? { [e.field]: e.message } : {});
      toast({ title: "Não foi possível salvar", description: errorMessage(e), variant: "destructive" });
    },
  });

  const action = useMutation({
    mutationFn: (path: string) => crmSend("POST", `/leads/${leadId}/${path}`),
    onSuccess: (_r, path) => {
      crmRefresh();
      toast({ title: path === "archive" ? "Lead arquivado" : path === "restore" ? "Lead restaurado" : "Dados pessoais excluídos" });
    },
    onError: (e) => toast({ title: "Não foi possível concluir", description: errorMessage(e), variant: "destructive" }),
  });

  if (isLoading || !lead || !form) {
    return (
      <SheetContent className="w-full bg-cp-bg sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Lead</SheetTitle>
        </SheetHeader>
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-cp-action" />
        </div>
      </SheetContent>
    );
  }

  const stages = settings.stages.filter((s) => s.pipelineId === lead.pipelineId && !s.archivedAt).sort((a, b) => a.position - b.position);
  const stage = settings.stages.find((s) => s.id === lead.stageId);
  const pipeline = settings.pipelines.find((p) => p.id === lead.pipelineId);
  const wa = whatsappLink(lead.phone);
  const locked = readOnly || !!lead.anonymizedAt;
  const lostReason = settings.options.find((o) => o.id === lead.lostReasonId);

  const logWhatsapp = () => crmSend("POST", `/leads/${lead.id}/events`, { type: "whatsapp", text: "" }).then(crmRefresh, () => undefined);

  return (
    <SheetContent className="w-full overflow-y-auto bg-cp-bg sm:max-w-xl">
      <SheetHeader className="space-y-3 text-left">
        <div className="flex items-start gap-3 pr-6">
          <div className="min-w-0 flex-1">
            <SheetTitle className="break-words text-[22px] font-bold text-cp-ink">{lead.name}</SheetTitle>
            <p className="text-[13px] text-cp-muted">
              {pipeline?.name} · criado {since(lead.createdAt)}
            </p>
          </div>
          {!locked && (
            <DropdownMenu>
              <DropdownMenuTrigger className="rounded-lg p-2 hover:bg-cp-hover" aria-label="Mais ações">
                <MoreHorizontal className="h-5 w-5 text-cp-muted" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {lead.archivedAt ? (
                  <DropdownMenuItem onClick={() => action.mutate("restore")}>
                    <ArchiveRestore className="mr-2 h-4 w-4" /> Restaurar
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onClick={() => action.mutate("archive")}>
                    <Archive className="mr-2 h-4 w-4" /> Arquivar
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-cp-danger"
                  onClick={() => {
                    if (window.confirm("Excluir os dados pessoais deste lead (nome, contato, anotações)? Não dá para desfazer. Os números dos relatórios continuam.")) {
                      action.mutate("anonymize");
                    }
                  }}
                >
                  <ShieldX className="mr-2 h-4 w-4" /> Excluir dados pessoais (LGPD)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {/* Stage + actions */}
        <div className="flex flex-wrap items-center gap-2">
          {locked ? (
            stage && (
              <span className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-medium", toneClasses[stage.tone].badge)}>
                <ToneDot tone={stage.tone} /> {stage.name}
              </span>
            )
          ) : (
            <Select
              value={String(lead.stageId)}
              onValueChange={(v) => {
                const target = stages.find((s) => s.id === Number(v));
                if (target && target.id !== lead.stageId) onMove(lead, target);
              }}
            >
              <SelectTrigger className="h-9 w-auto min-w-[180px] rounded-full bg-white" aria-label="Raia">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {stages.map((s) => (
                  <SelectItem key={s.id} value={String(s.id)}>
                    <span className="inline-flex items-center gap-2">
                      <ToneDot tone={s.tone} /> {s.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {wa && !lead.anonymizedAt && (
            <a href={wa} target="_blank" rel="noreferrer" onClick={() => !readOnly && logWhatsapp()} className={cn(cpButton.secondary, "h-9 px-3 text-[14px]")}>
              <MessageCircle className="h-4 w-4 text-cp-sage-ink" /> WhatsApp
            </a>
          )}
          {phoneDigits(lead.phone) && !lead.anonymizedAt && (
            <a href={`tel:${phoneDigits(lead.phone)}`} className={cn(cpButton.secondary, "h-9 px-3 text-[14px]")}>
              <Phone className="h-4 w-4 text-cp-action" /> Ligar
            </a>
          )}
          {!locked && !lead.patientId && (
            <button type="button" onClick={() => onConvert(lead)} className={cn(cpButton.primary, "h-9 px-3 text-[14px]")}>
              <UserCheck className="h-4 w-4" /> Converter em paciente
            </button>
          )}
        </div>

        {readOnly && <InfoBanner variant="info">Somente leitura: este é o CRM de outra pessoa da clínica.</InfoBanner>}
        {lead.anonymizedAt && <InfoBanner variant="warning">Os dados pessoais deste lead foram excluídos em {formatDateTime(lead.anonymizedAt)}.</InfoBanner>}
        {lead.archivedAt && !lead.anonymizedAt && <InfoBanner variant="info">Lead arquivado. Restaure pelo menu ⋯ para voltar ao quadro.</InfoBanner>}
        {lead.patientId && (
          <InfoBanner variant="success" title="Já é paciente">
            {lead.patientName ?? "Paciente"} — <a className="underline" href={`/patients/${lead.patientId}/record`}>abrir ficha</a>
          </InfoBanner>
        )}
        {lead.status === "lost" && lostReason && (
          <InfoBanner variant="warning" title={`Perdido: ${lostReason.label}`}>
            {lead.lostNote}
          </InfoBanner>
        )}
      </SheetHeader>

      <Tabs value={tab} onValueChange={setTab} className="mt-5">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="dados">Dados</TabsTrigger>
          <TabsTrigger value="atividades">Atividades</TabsTrigger>
          <TabsTrigger value="tarefas">
            Follow-ups{lead.openTasks ? ` (${lead.openTasks})` : ""}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="dados" className="mt-4">
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <LeadFields value={form} onChange={setForm} settings={settings} pipelineId={lead.pipelineId} errors={errors} disabled={locked} />
            {!locked && (
              <div className="flex justify-end">
                <button type="submit" className={cpButton.primary} disabled={save.isPending}>
                  {save.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                  Salvar
                </button>
              </div>
            )}
          </form>
        </TabsContent>

        <TabsContent value="atividades" className="mt-4 space-y-4">
          {!locked && <ActivityComposer leadId={lead.id} />}
          <Timeline lead={lead} />
        </TabsContent>

        <TabsContent value="tarefas" className="mt-4 space-y-4">
          <Tasks lead={lead} locked={locked} />
        </TabsContent>
      </Tabs>
    </SheetContent>
  );
}

function ActivityComposer({ leadId }: { leadId: number }) {
  const { toast } = useToast();
  const [type, setType] = useState<"note" | "call" | "whatsapp" | "email" | "meeting">("note");
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: () => crmSend("POST", `/leads/${leadId}/events`, { type, text }),
    onSuccess: () => {
      setText("");
      crmRefresh();
    },
    onError: (e) => toast({ title: "Não foi possível registrar", description: errorMessage(e), variant: "destructive" }),
  });
  const kinds = [
    ["note", "Anotação", StickyNote],
    ["call", "Ligação", Phone],
    ["whatsapp", "WhatsApp", MessageCircle],
    ["email", "E-mail", Mail],
    ["meeting", "Conversa", Users],
  ] as const;
  return (
    <form
      className="space-y-2 rounded-2xl border border-cp-divider bg-white p-3"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate();
      }}
    >
      <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Tipo de registro">
        {kinds.map(([k, label, Icon]) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={type === k}
            onClick={() => setType(k)}
            className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[13px]", type === k ? "bg-cp-action-soft font-medium text-cp-action" : "text-cp-muted hover:bg-cp-hover")}
          >
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
      </div>
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={2}
        maxLength={2000}
        placeholder={type === "note" ? "Escreva a anotação…" : "O que foi conversado (opcional)"}
      />
      <div className="flex justify-end">
        <button type="submit" className={cn(cpButton.primary, "h-9 px-4 text-[14px]")} disabled={add.isPending || (type === "note" && !text.trim())}>
          Registrar
        </button>
      </div>
    </form>
  );
}

function Timeline({ lead }: { lead: CrmLeadDetailDto }) {
  if (lead.events.length === 0) return <p className="text-[14px] text-cp-muted">Nada registrado ainda.</p>;
  return (
    <ol className="relative space-y-4 border-l border-cp-divider pl-5">
      {lead.events.map((e) => {
        const Icon = EVENT_ICON[e.type] ?? Circle;
        const d = e.details ?? {};
        let detail: string | null = null;
        if (e.type === "stage_changed") detail = `${d.from ?? "—"} → ${d.to ?? "—"}${d.reason ? ` (${d.reason})` : ""}`;
        else if (e.type === "lost") detail = [d.reason, d.note].filter(Boolean).join(" — ");
        else if (e.type === "edited") detail = Array.isArray(d.fields) ? (d.fields as string[]).join(", ") : null;
        else if (e.type === "converted") detail = `${d.linked ? "Vinculado a" : "Cadastrado como"} ${d.patientName ?? "paciente"}`;
        else if (e.type === "task_done") detail = (d.title as string) ?? null;
        else if (e.type === "created" && d.stage) detail = `Em ${d.stage}`;
        else if (d.text) detail = d.text as string;
        return (
          <li key={e.id} className="relative">
            <span className="absolute -left-[29px] flex h-5 w-5 items-center justify-center rounded-full border border-cp-divider bg-white">
              <Icon className="h-3 w-3 text-cp-muted" />
            </span>
            <p className="text-[14px] font-medium text-cp-ink">{EVENT_LABEL[e.type] ?? e.type}</p>
            {detail && <p className="whitespace-pre-wrap text-[14px] text-cp-muted">{detail}</p>}
            <p className="text-[12px] text-cp-subtle">
              {formatDateTime(e.createdAt)}
              {e.userName ? ` · ${e.userName}` : ""}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function Tasks({ lead, locked }: { lead: CrmLeadDetailDto; locked: boolean }) {
  const { toast } = useToast();
  const tomorrow = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(10, 0, 0, 0);
    return toLocalInput(d);
  };
  const [title, setTitle] = useState("");
  const [due, setDue] = useState(tomorrow);
  const add = useMutation({
    mutationFn: () => crmSend("POST", `/leads/${lead.id}/tasks`, { title, dueAt: new Date(due).toISOString() }),
    onSuccess: () => {
      setTitle("");
      setDue(tomorrow());
      crmRefresh();
    },
    onError: (e) => toast({ title: "Não foi possível criar", description: errorMessage(e), variant: "destructive" }),
  });
  const toggle = useMutation({
    mutationFn: (t: { id: number; done: boolean }) => crmSend("PATCH", `/tasks/${t.id}`, { done: t.done }),
    onSuccess: () => crmRefresh(),
    onError: (e) => toast({ title: "Não foi possível atualizar", description: errorMessage(e), variant: "destructive" }),
  });
  const now = Date.now();

  return (
    <>
      {!locked && (
        <form
          className="grid gap-2 rounded-2xl border border-cp-divider bg-white p-3 sm:grid-cols-[1fr_auto_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim() && due) add.mutate();
          }}
        >
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ex.: Retornar com horários" maxLength={80} aria-label="Follow-up" />
          <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Quando" />
          <button type="submit" className={cn(cpButton.primary, "h-10 px-4 text-[14px]")} disabled={add.isPending || !title.trim()}>
            Adicionar
          </button>
        </form>
      )}
      {lead.tasks.length === 0 ? (
        <p className="text-[14px] text-cp-muted">Nenhum follow-up.</p>
      ) : (
        <ul className="space-y-2">
          {lead.tasks.map((t) => {
            const late = !t.doneAt && new Date(t.dueAt).getTime() < now;
            return (
              <li key={t.id} className="flex items-center gap-3 rounded-xl border border-cp-divider bg-white px-3 py-2">
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => toggle.mutate({ id: t.id, done: !t.doneAt })}
                  aria-label={t.doneAt ? "Reabrir" : "Concluir"}
                  className="text-cp-action disabled:opacity-50"
                >
                  {t.doneAt ? <CheckCircle2 className="h-5 w-5 text-cp-success" /> : <Circle className="h-5 w-5" />}
                </button>
                <div className="min-w-0 flex-1">
                  <p className={cn("text-[14px] text-cp-ink", t.doneAt && "text-cp-subtle line-through")}>{t.title}</p>
                  <p className={cn("inline-flex items-center gap-1 text-[12px]", late ? "font-medium text-cp-danger" : "text-cp-muted")}>
                    <CalendarClock className="h-3.5 w-3.5" />
                    {late ? "Atrasado · " : ""}
                    {formatDateTime(t.dueAt)}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
