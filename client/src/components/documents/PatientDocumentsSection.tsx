import { useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Archive, CalendarCheck2, FilePenLine, FileSignature, Loader2, Settings2, ShieldAlert } from "lucide-react";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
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
import { InfoBanner, ModalHeader } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { cn } from "@/lib/utils";
import { fillFields, usesFields } from "@shared/document-content";
import { SESSION_FIELDS } from "@shared/document-templates";
import {
  useDocumentTemplates,
  type EffectiveTemplate,
  type FieldsResponse,
  type GeneratedDocSummary,
} from "@/lib/document-templates";
import { GeneratedDocumentDialog, type DocDraft } from "./GeneratedDocumentDialog";

const fmtDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Aba Documentos: templates that come out filled with the record's data + the documents created. */
export function PatientDocumentsSection({ patientId }: { patientId: number }) {
  const { toast } = useToast();
  const { templates, isLoading: loadingTemplates, isError: templatesError } = useDocumentTemplates();
  const fieldsKey = `/api/patients/${patientId}/document-fields`;
  const fields = useQuery<FieldsResponse>({ queryKey: [fieldsKey] });
  const docsKey = `/api/patients/${patientId}/generated-documents`;
  const docs = useQuery<GeneratedDocSummary[]>({ queryKey: [docsKey] });

  const [draft, setDraft] = useState<DocDraft | null>(null);
  const [pickSession, setPickSession] = useState<EffectiveTemplate | null>(null);
  const [sessionId, setSessionId] = useState<string>("");
  const [opening, setOpening] = useState<string | null>(null);
  const [archiveId, setArchiveId] = useState<number | null>(null);

  const open = async (t: EffectiveTemplate, appointmentId?: number) => {
    setOpening(t.key);
    try {
      const url = appointmentId ? `${fieldsKey}?appointmentId=${appointmentId}` : fieldsKey;
      const res = await apiRequest("GET", url);
      const data = (await res.json()) as FieldsResponse;
      const patientName = data.values["paciente.nome"] ?? "";
      const when = data.values["sessao.data"];
      setDraft({
        mode: "new",
        templateKey: t.key,
        title: `${t.title}${when ? ` (${when})` : ""} — ${patientName}`.slice(0, 160),
        content: fillFields(t.content, data.values),
      });
    } catch (e) {
      toast({ title: "Não foi possível abrir o modelo", description: errorMessage(e), variant: "destructive" });
    } finally {
      setOpening(null);
    }
  };

  const choose = (t: EffectiveTemplate) => {
    if (usesFields(t.content, SESSION_FIELDS)) {
      setSessionId(fields.data?.sessions[0] ? String(fields.data.sessions[0].id) : "");
      setPickSession(t);
    } else open(t);
  };

  const archive = useMutation({
    mutationFn: (id: number) => apiRequest("PATCH", `/api/patients/generated-documents/${id}/archive`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [docsKey] });
      toast({ title: "Documento arquivado", description: "Ele continua guardado no histórico do prontuário." });
    },
    onError: (e) => toast({ title: "Não foi possível arquivar", description: errorMessage(e), variant: "destructive" }),
  });

  const guarded = !!fields.data?.isMinorOrGuarded;
  const visible = templates
    .filter((t) => t.active)
    .sort((a, b) => Number(b.forGuardians && guarded) - Number(a.forGuardians && guarded));
  const ready = fields.data?.ready !== false;

  return (
    <section className="space-y-4" aria-labelledby="generated-docs-title">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 id="generated-docs-title" className="text-[17px] font-semibold text-cp-ink">Saem na hora, com os dados da ficha</h3>
          <p className="text-[14px] text-cp-muted">Escolha um modelo, ajuste o texto e baixe em PDF.</p>
        </div>
        <Link href="/modelos-documentos" className="inline-flex items-center gap-1.5 text-[14px] font-medium text-cp-action hover:underline">
          <Settings2 className="h-4 w-4" /> Editar modelos
        </Link>
      </div>

      {!ready && (
        <InfoBanner variant="warning" title="Documentos desligados">
          A proteção de dados clínicos não está configurada no servidor. Os documentos só podem ser criados depois que ela for ativada.
        </InfoBanner>
      )}

      {templatesError ? (
        <p className="text-[14px] text-cp-muted">Não foi possível carregar os modelos.</p>
      ) : loadingTemplates ? (
        <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-cp-muted" /></div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {visible.map((t) => {
            const highlight = t.forGuardians && guarded;
            return (
              <button
                key={t.key}
                type="button"
                disabled={!ready || opening !== null}
                onClick={() => choose(t)}
                className={cn(
                  "flex flex-col items-start gap-2 rounded-2xl border bg-white p-4 text-left transition-colors hover:border-cp-action hover:bg-cp-hover disabled:opacity-60",
                  highlight ? "border-cp-action ring-1 ring-cp-action/30" : "border-cp-divider",
                )}
                data-testid={`card-template-${t.key}`}
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-cp-sage-soft text-cp-sage-ink">
                  {opening === t.key ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSignature className="h-4 w-4" />}
                </span>
                <span className="text-[15px] font-semibold text-cp-ink">{t.title}</span>
                <span className="text-[13px] leading-snug text-cp-muted">{t.description}</span>
                {t.source === "mine" && <span className="rounded-full bg-cp-lavender-soft px-2 py-0.5 text-[11px] font-medium text-cp-lavender-ink">Minha versão</span>}
                {highlight && <span className="rounded-full bg-cp-action-soft px-2 py-0.5 text-[11px] font-medium text-cp-action">Paciente com responsável</span>}
              </button>
            );
          })}
        </div>
      )}

      <div className="space-y-2">
        <h4 className="text-[15px] font-semibold text-cp-ink">Documentos criados</h4>
        {docs.isLoading ? (
          <Loader2 className="h-5 w-5 animate-spin text-cp-muted" />
        ) : !docs.data?.length ? (
          <p className="text-[14px] text-cp-muted">Nenhum documento criado ainda.</p>
        ) : (
          <ul className="divide-y divide-cp-divider rounded-2xl border border-cp-divider bg-white">
            {docs.data.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <FilePenLine className="h-5 w-5 shrink-0 text-cp-sage-ink" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium text-cp-ink">{d.title}</p>
                  <p className="text-[12px] text-cp-muted">
                    Atualizado em {format(new Date(d.updatedAt), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
                    {d.createdByName ? ` · criado por ${d.createdByName}` : ""}
                  </p>
                </div>
                <button type="button" className="rounded-lg px-3 py-1.5 text-[13px] font-medium text-cp-action hover:bg-cp-hover" onClick={() => setDraft({ mode: "edit", id: d.id })} disabled={!ready}>
                  Abrir
                </button>
                <button
                  type="button"
                  className="rounded-lg p-1.5 text-cp-muted hover:bg-cp-hover hover:text-cp-ink"
                  aria-label={`Arquivar ${d.title}`}
                  title="Arquivar"
                  onClick={() => setArchiveId(d.id)}
                >
                  <Archive className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Which session (Declaração de comparecimento) */}
      <Dialog open={pickSession !== null} onOpenChange={(o) => !o && setPickSession(null)}>
        <DialogContent className="max-w-md">
          <ModalHeader icon={CalendarCheck2} title="Qual sessão?" description="A data e o horário entram no documento." />
          {fields.data?.sessions.length ? (
            <Select value={sessionId} onValueChange={setSessionId}>
              <SelectTrigger aria-label="Sessão"><SelectValue placeholder="Escolha a sessão" /></SelectTrigger>
              <SelectContent className="max-h-72">
                {fields.data.sessions.map((s) => (
                  <SelectItem key={s.id} value={String(s.id)}>
                    {fmtDay(s.date)} · {s.startTime} às {s.endTime}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <InfoBanner variant="warning" title="Nenhuma sessão realizada">
              Só sessões marcadas como realizadas aparecem aqui. Você pode abrir o modelo assim mesmo e preencher a data à mão.
            </InfoBanner>
          )}
          <DialogFooter className="gap-2 sm:gap-2">
            <button type="button" className={cpButton.secondary} onClick={() => setPickSession(null)}>Cancelar</button>
            <button
              type="button"
              className={cpButton.primary}
              onClick={() => {
                const t = pickSession!;
                setPickSession(null);
                open(t, sessionId ? Number(sessionId) : undefined);
              }}
            >
              Abrir documento
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={archiveId !== null} onOpenChange={(o) => !o && setArchiveId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2"><ShieldAlert className="h-5 w-5 text-cp-muted" /> Arquivar documento?</AlertDialogTitle>
            <AlertDialogDescription>Ele sai da lista, mas continua guardado no histórico do prontuário, como exigem as normas do CFP.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => archiveId !== null && archive.mutate(archiveId)}>Arquivar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <GeneratedDocumentDialog patientId={patientId} draft={draft} onClose={() => setDraft(null)} />
    </section>
  );
}
