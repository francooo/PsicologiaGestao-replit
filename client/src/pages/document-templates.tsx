import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { EyeOff, Eye, FilePlus2, FileSignature, Loader2, PencilLine, RotateCcw, Save } from "lucide-react";
import Sidebar from "@/components/sidebar";
import MobileNav from "@/components/mobile-nav";
import { PageHeader, cpButton } from "@/components/cp/PageHeader";
import { InfoBanner, ModalHeader } from "@/components/cp/fields";
import { cpCard } from "@/components/invoices/invoice-ui";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { DocumentEditor } from "@/components/documents/DocumentEditor";
import { EMPTY_DOC } from "@/components/documents/editor-extensions";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { cn } from "@/lib/utils";
import type { DocNode } from "@shared/document-content";
import { systemTemplate } from "@shared/document-templates";
import { SOURCE_LABEL, TEMPLATES_KEY, useDocumentTemplates, type EffectiveTemplate } from "@/lib/document-templates";
import { htmlToDoc } from "@/components/documents/editor-extensions";

/** What is being edited: the clinic's text, the user's own version, or a new clinic template. */
type Editing = { scope: "clinic" | "mine" | "new"; key: string | null; title: string; content: DocNode };
type Confirm = { kind: "reset-clinic" | "reset-mine"; t: EffectiveTemplate };

// /modelos-documentos — the admin edits the clinic's templates and creates new ones; each
// professional can keep her own version of a template (used only in her patients).
export default function DocumentTemplatesPage() {
  const { toast } = useToast();
  const { templates, canEditClinic, canHaveOwn, isLoading, isError, error } = useDocumentTemplates();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [editorKey, setEditorKey] = useState(0);

  const done = (title: string) => {
    queryClient.invalidateQueries({ queryKey: TEMPLATES_KEY });
    toast({ title });
  };
  const fail = (e: unknown) => toast({ title: "Não foi possível salvar", description: errorMessage(e), variant: "destructive" });

  const save = useMutation({
    mutationFn: async (e: Editing) => {
      const body = { title: e.title, content: e.content };
      if (e.scope === "new") return apiRequest("POST", "/api/document-templates/clinic", body);
      return apiRequest("PUT", `/api/document-templates/${e.scope}/${e.key}`, body);
    },
    onSuccess: (_r, e) => {
      setEditing(null);
      done(e.scope === "mine" ? "Sua versão foi salva" : e.scope === "new" ? "Modelo criado" : "Modelo da clínica salvo");
    },
    onError: fail,
  });

  const reset = useMutation({
    mutationFn: (c: Confirm) => apiRequest("DELETE", `/api/document-templates/${c.kind === "reset-clinic" ? "clinic" : "mine"}/${c.t.key}`),
    onSuccess: (_r, c) => done(c.kind === "reset-clinic" ? "O modelo voltou ao texto padrão" : "Você voltou a usar o modelo da clínica"),
    onError: fail,
  });

  const toggle = useMutation({
    mutationFn: (t: EffectiveTemplate) => apiRequest("PATCH", `/api/document-templates/clinic/${t.key}/active`, { active: !t.active }),
    onSuccess: (_r, t) => done(t.active ? "Modelo desativado" : "Modelo reativado"),
    onError: fail,
  });

  const edit = (e: Editing) => {
    setEditorKey((k) => k + 1);
    setEditing(e);
  };

  const list = templates.filter((t) => t.active || canEditClinic);

  return (
    <div className="flex h-screen bg-cp-bg">
      <Sidebar />
      <div className="ml-0 flex-1 overflow-x-hidden pt-16 md:ml-64 md:pt-0">
        <MobileNav />
        <main className="p-4 pb-20 sm:px-7 sm:py-6">
          <PageHeader
            className="mb-6"
            icon={FileSignature}
            title="Modelos de documentos"
            subtitle={
              canEditClinic
                ? "Os modelos da clínica valem para todas as profissionais. Cada uma pode ter a sua versão."
                : "Use o modelo da clínica ou crie a sua versão, usada só nos seus pacientes."
            }
            actions={
              canEditClinic && (
                <button type="button" className={cpButton.primary} onClick={() => edit({ scope: "new", key: null, title: "", content: EMPTY_DOC })} data-testid="button-new-template">
                  <FilePlus2 className="h-4 w-4" /> Novo modelo
                </button>
              )
            }
          />

          <InfoBanner className="mb-6" title="Revise os textos antes de usar">
            Os textos padrão são um ponto de partida. Confira valores, prazos e regras de faltas com a sua prática e com as resoluções do CFP. Os campos em verde são preenchidos
            com os dados da ficha do paciente quando o documento é criado.
          </InfoBanner>

          {isError ? (
            <p className="text-[15px] text-cp-muted">{errorMessage(error)}</p>
          ) : isLoading ? (
            <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-cp-muted" /></div>
          ) : (
            <ul className="grid gap-4 lg:grid-cols-2">
              {list.map((t) => (
                <li key={t.key} className={cn(cpCard, "flex flex-col gap-3 p-5", !t.active && "opacity-60")}>
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cp-sage-soft text-cp-sage-ink">
                      <FileSignature className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[16px] font-semibold text-cp-ink">{t.title}</p>
                      <p className="text-[13px] text-cp-muted">{t.description}</p>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium",
                        t.source === "mine" ? "bg-cp-lavender-soft text-cp-lavender-ink" : t.source === "clinic" ? "bg-cp-action-soft text-cp-action" : "bg-cp-sand-soft text-cp-ink",
                      )}
                    >
                      {t.active ? SOURCE_LABEL[t.source] : "Desativado"}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {canEditClinic && (
                      <button
                        type="button"
                        className={cn(cpButton.secondary, "h-9 px-3 text-[14px]")}
                        onClick={() => edit({ scope: "clinic", key: t.key, title: t.clinicTitle, content: t.clinicContent })}
                      >
                        <PencilLine className="h-4 w-4" /> Editar modelo da clínica
                      </button>
                    )}
                    {canEditClinic && t.isSystem && t.clinic && (
                      <button type="button" className={cn(cpButton.secondary, "h-9 px-3 text-[14px]")} onClick={() => setConfirm({ kind: "reset-clinic", t })}>
                        <RotateCcw className="h-4 w-4" /> Voltar ao texto padrão
                      </button>
                    )}
                    {canEditClinic && !t.isSystem && (
                      <button type="button" className={cn(cpButton.secondary, "h-9 px-3 text-[14px]")} onClick={() => toggle.mutate(t)} disabled={toggle.isPending}>
                        {t.active ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />} {t.active ? "Desativar" : "Reativar"}
                      </button>
                    )}
                    {canHaveOwn && t.active && (
                      <button
                        type="button"
                        className={cn(cpButton.subtle, "h-9 px-3 text-[14px]")}
                        onClick={() => edit({ scope: "mine", key: t.key, title: t.mine?.title ?? t.clinicTitle, content: t.mine?.content ?? t.clinicContent })}
                      >
                        <PencilLine className="h-4 w-4" /> {t.mine ? "Editar minha versão" : "Criar minha versão"}
                      </button>
                    )}
                    {canHaveOwn && t.mine && (
                      <button type="button" className={cn(cpButton.secondary, "h-9 px-3 text-[14px]")} onClick={() => setConfirm({ kind: "reset-mine", t })}>
                        <RotateCcw className="h-4 w-4" /> Voltar ao modelo da clínica
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </main>
      </div>

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="flex h-[92vh] max-w-5xl flex-col gap-4 p-4 sm:p-6">
          <ModalHeader
            icon={FileSignature}
            title={editing?.scope === "new" ? "Novo modelo da clínica" : editing?.scope === "mine" ? "Minha versão do modelo" : "Modelo da clínica"}
            description={
              editing?.scope === "mine"
                ? "Vale só para os seus pacientes. O modelo da clínica continua igual para as outras profissionais."
                : "Vale para todas as profissionais que não têm uma versão própria."
            }
          />
          {editing && (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[240px] flex-1 space-y-1.5">
                  <Label htmlFor="template-title">Nome do modelo</Label>
                  <Input id="template-title" value={editing.title} maxLength={120} onChange={(e) => setEditing({ ...editing, title: e.target.value })} data-testid="input-template-title" />
                </div>
                {editing.key && systemTemplate(editing.key) && (
                  <button
                    type="button"
                    className={cn(cpButton.secondary, "h-10 px-3 text-[14px]")}
                    onClick={() => {
                      const sys = systemTemplate(editing.key!)!;
                      edit({ ...editing, title: sys.title, content: htmlToDoc(sys.html) });
                    }}
                    title="Substitui o texto do editor pelo texto padrão do sistema (só vale depois de salvar)"
                  >
                    <RotateCcw className="h-4 w-4" /> Carregar texto padrão
                  </button>
                )}
              </div>
              <DocumentEditor
                className="min-h-0 flex-1"
                docKey={`tpl-${editorKey}`}
                content={editing.content}
                allowFields
                onChange={(content) => setEditing((e) => (e ? { ...e, content } : e))}
              />
            </>
          )}
          <DialogFooter className="gap-2 sm:gap-2">
            <button type="button" className={cpButton.secondary} onClick={() => setEditing(null)}>Cancelar</button>
            <button
              type="button"
              className={cpButton.primary}
              disabled={!editing || editing.title.trim().length < 2 || save.isPending}
              onClick={() => editing && save.mutate(editing)}
              data-testid="button-save-template"
            >
              {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Salvar
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.kind === "reset-clinic" ? "Voltar ao texto padrão?" : "Voltar ao modelo da clínica?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "reset-clinic"
                ? "O texto que a clínica escreveu para este modelo é descartado e todas passam a usar o texto padrão do sistema (menos quem tem versão própria). Documentos já criados não mudam."
                : "A sua versão é descartada e você passa a usar o modelo da clínica. Documentos já criados não mudam."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirm && reset.mutate(confirm)}>Confirmar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
