import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Loader2, UserPlus, UserCheck, XCircle } from "lucide-react";
import type { CrmLeadDto, CrmSettingsDto, CrmStageDto } from "@shared/crm";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ModalHeader, InfoBanner } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { ApiError, errorMessage } from "@/lib/api-error";
import { cn } from "@/lib/utils";
import { crmRefresh, crmSend, crmUrl, toLocalInput } from "./api";
import { FieldShell, LeadFields, emptyLead, formToBody } from "./LeadFields";

const fieldErrors = (e: unknown): Record<string, string> => (e instanceof ApiError && e.field ? { [e.field]: e.message } : {});

// ---------------- Novo lead ----------------

export function NewLeadDialog({
  open,
  onOpenChange,
  settings,
  pipelineId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  settings: CrmSettingsDto;
  pipelineId: number;
  onCreated?: (lead: CrmLeadDto) => void;
}) {
  const { toast } = useToast();
  const stages = settings.stages.filter((s) => s.pipelineId === pipelineId && !s.archivedAt && s.kind !== "lost").sort((a, b) => a.position - b.position);
  const [values, setValues] = useState(emptyLead);
  const [stageId, setStageId] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDue, setTaskDue] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setValues(emptyLead());
    setStageId(null);
    setNote("");
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(10, 0, 0, 0);
    setTaskTitle("Retornar contato");
    setTaskDue(toLocalInput(tomorrow));
    setErrors({});
  }, [open]);

  const create = useMutation({
    mutationFn: () =>
      crmSend<CrmLeadDto>("POST", "/leads", {
        ...formToBody(values),
        pipelineId,
        stageId: stageId ?? stages[0]?.id,
        note: note.trim() || null,
        task: taskTitle.trim() && taskDue ? { title: taskTitle.trim(), dueAt: new Date(taskDue).toISOString() } : undefined,
      }),
    onSuccess: (lead) => {
      crmRefresh();
      toast({ title: "Lead criado", description: lead.name });
      onOpenChange(false);
      onCreated?.(lead);
    },
    onError: (e) => {
      setErrors(fieldErrors(e));
      toast({ title: "Não foi possível criar o lead", description: errorMessage(e), variant: "destructive" });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <ModalHeader icon={UserPlus} title="Novo lead" description="Uma pessoa interessada em atendimento." tone="action" />
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!values.name.trim()) return setErrors({ name: "Informe o nome." });
            create.mutate();
          }}
        >
          <LeadFields value={values} onChange={setValues} settings={settings} pipelineId={pipelineId} errors={errors} />
          <div className="grid gap-4 sm:grid-cols-2">
            <FieldShell label="Raia" error={errors.stageId}>
              <Select value={String(stageId ?? stages[0]?.id ?? "")} onValueChange={(v) => setStageId(Number(v))}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {stages.map((s) => (
                    <SelectItem key={s.id} value={String(s.id)}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FieldShell>
            <div />
            <FieldShell label="Próximo follow-up" error={errors["task.title"]}>
              <Input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} maxLength={80} placeholder="Deixe vazio para não criar" />
            </FieldShell>
            <FieldShell label="Quando" error={errors["task.dueAt"]}>
              <Input type="datetime-local" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} disabled={!taskTitle.trim()} />
            </FieldShell>
            <FieldShell label="Anotação inicial" className="sm:col-span-2" error={errors.note}>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} placeholder="Como chegou, o que conversaram…" />
            </FieldShell>
          </div>
          <InfoBanner variant="privacy">Não registre informações clínicas no CRM: ele serve para organizar o contato, não o atendimento.</InfoBanner>
          <DialogFooter className="gap-2">
            <button type="button" className={cpButton.secondary} onClick={() => onOpenChange(false)}>
              Cancelar
            </button>
            <button type="submit" className={cpButton.primary} disabled={create.isPending}>
              {create.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Criar lead
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- Perdido (motivo) ----------------

export function LostDialog({
  pending,
  onClose,
  settings,
  onConfirm,
}: {
  pending: { lead: CrmLeadDto; stage: CrmStageDto } | null;
  onClose: () => void;
  settings: CrmSettingsDto;
  onConfirm: (reasonId: number, note: string) => void;
}) {
  const reasons = settings.options.filter((o) => o.type === "lost_reason" && !o.archivedAt);
  const [reasonId, setReasonId] = useState<number | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    setReasonId(null);
    setNote("");
  }, [pending]);

  return (
    <Dialog open={!!pending} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <ModalHeader icon={XCircle} title="Marcar como perdido" description={pending ? `${pending.lead.name} → ${pending.stage.name}` : undefined} tone="lavender" />
        <div className="space-y-4">
          <FieldShell label="Motivo *">
            <div className="flex flex-wrap gap-1.5">
              {reasons.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={reasonId === r.id}
                  onClick={() => setReasonId(r.id)}
                  className={cn(
                    "rounded-full border px-3 py-1 text-[13px]",
                    reasonId === r.id ? "border-transparent bg-cp-action-soft font-medium text-cp-action" : "border-cp-border bg-white text-cp-muted hover:bg-cp-hover",
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>
            {reasons.length === 0 && <p className="text-[13px] text-cp-muted">Crie os motivos de perda em Configurações do CRM.</p>}
          </FieldShell>
          <FieldShell label="Observação">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} />
          </FieldShell>
        </div>
        <DialogFooter className="gap-2">
          <button type="button" className={cpButton.secondary} onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className={cpButton.primary} disabled={!reasonId} onClick={() => reasonId && onConfirm(reasonId, note.trim())}>
            Confirmar
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------- Converter em paciente ----------------

type PsychologistWithUser = { id: number; user?: { fullName: string; status: string } | null };
type Match = { id: number; fullName: string; phone: string };

export function ConvertDialog({ lead, onClose }: { lead: CrmLeadDto | null; onClose: () => void }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const isPsychologist = user?.role === "psychologist";
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [cpf, setCpf] = useState("");
  const [psychologistId, setPsychologistId] = useState<number | null>(null);
  const [linkTo, setLinkTo] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState<{ patientId: number; patientName: string } | null>(null);

  useEffect(() => {
    if (!lead) return;
    setFullName(lead.name);
    setPhone(lead.phone ?? "");
    setEmail(lead.email ?? "");
    setCpf("");
    setPsychologistId(null);
    setLinkTo(null);
    setErrors({});
    setDone(null);
  }, [lead]);

  const matches = useQuery<Match[]>({ queryKey: [crmUrl(`/leads/${lead?.id}/patient-matches`)], enabled: !!lead, staleTime: 0 });
  const psychologists = useQuery<PsychologistWithUser[]>({ queryKey: ["/api/psychologists"], enabled: !!lead && !isPsychologist });

  const convert = useMutation({
    mutationFn: () =>
      crmSend<{ patientId: number; patientName: string }>(
        "POST",
        `/leads/${lead!.id}/convert`,
        linkTo ? { existingPatientId: linkTo } : { fullName, phone, email: email || null, cpf: cpf || null, psychologistId },
      ),
    onSuccess: (r) => {
      crmRefresh();
      setDone(r);
      toast({ title: linkTo ? "Lead vinculado ao paciente" : "Paciente cadastrado", description: r.patientName });
    },
    onError: (e) => {
      setErrors(fieldErrors(e));
      toast({ title: "Não foi possível converter", description: errorMessage(e), variant: "destructive" });
    },
  });

  const active = (psychologists.data ?? []).filter((p) => p.user?.status === "active");

  return (
    <Dialog open={!!lead} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <ModalHeader icon={UserCheck} title={done ? "Pronto!" : "Converter em paciente"} description={lead?.name} />
        {done ? (
          <div className="space-y-4">
            <p className="text-[15px] text-cp-ink">
              <strong>{done.patientName}</strong> agora está em Pacientes, e o lead foi para a raia de ganho.
            </p>
            <DialogFooter className="gap-2">
              <button type="button" className={cpButton.secondary} onClick={() => setLocation(`/patients/${done.patientId}/record`)}>
                Abrir paciente
              </button>
              <button type="button" className={cpButton.primary} onClick={() => setLocation("/appointments")}>
                Agendar primeira sessão
              </button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              convert.mutate();
            }}
          >
            {(matches.data?.length ?? 0) > 0 && (
              <InfoBanner variant="warning" title="Parece que já é paciente">
                <div className="mt-2 space-y-1.5">
                  {matches.data!.map((m) => (
                    <label key={m.id} className="flex cursor-pointer items-center gap-2 text-cp-ink">
                      <input type="radio" name="link" checked={linkTo === m.id} onChange={() => setLinkTo(m.id)} />
                      Vincular a <strong>{m.fullName}</strong> <span className="text-cp-muted">({m.phone})</span>
                    </label>
                  ))}
                  <label className="flex cursor-pointer items-center gap-2 text-cp-ink">
                    <input type="radio" name="link" checked={linkTo === null} onChange={() => setLinkTo(null)} />
                    Cadastrar como paciente novo
                  </label>
                </div>
              </InfoBanner>
            )}
            {!linkTo && (
              <div className="grid gap-4 sm:grid-cols-2">
                <FieldShell label="Nome completo *" error={errors.fullName} className="sm:col-span-2">
                  <Input value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={80} />
                </FieldShell>
                <FieldShell label="Telefone com DDD *" error={errors.phone}>
                  <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" />
                </FieldShell>
                <FieldShell label="CPF" error={errors.cpf}>
                  <Input value={cpf} onChange={(e) => setCpf(e.target.value)} inputMode="numeric" maxLength={14} placeholder="Opcional" />
                </FieldShell>
                <FieldShell label="E-mail" error={errors.email} className="sm:col-span-2">
                  <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </FieldShell>
                {!isPsychologist && (
                  <FieldShell label="Psicóloga responsável *" error={errors.psychologistId} className="sm:col-span-2">
                    <Select value={psychologistId ? String(psychologistId) : ""} onValueChange={(v) => setPsychologistId(Number(v))}>
                      <SelectTrigger>
                        <SelectValue placeholder="Escolha" />
                      </SelectTrigger>
                      <SelectContent>
                        {active.map((p) => (
                          <SelectItem key={p.id} value={String(p.id)}>
                            {p.user?.fullName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FieldShell>
                )}
              </div>
            )}
            <p className="text-[13px] text-cp-muted">Os demais dados do paciente você completa depois, na ficha dele.</p>
            <DialogFooter className="gap-2">
              <button type="button" className={cpButton.secondary} onClick={onClose}>
                Cancelar
              </button>
              <button type="submit" className={cpButton.primary} disabled={convert.isPending}>
                {convert.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                {linkTo ? "Vincular" : "Cadastrar paciente"}
              </button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
