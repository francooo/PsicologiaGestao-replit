import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FileText, Loader2, Printer, Save, Sparkles } from "lucide-react";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InfoBanner, ModalHeader } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import type { DocNode } from "@shared/document-content";
import type { GeneratedDoc } from "@/lib/document-templates";
import { DocumentEditor } from "./DocumentEditor";

/**
 * A new document (already filled with the patient's data) or an existing one to edit.
 * `ai`: a draft written by the AI (routes/ai-documents.ts) — shown with a review notice and what
 * the AI didn't find in the record, and treated as unsaved until the psychologist saves it.
 */
export type DocDraft =
  | { mode: "new"; title: string; templateKey: string; content: DocNode; ai?: { missing: string[] } }
  | { mode: "edit"; id: number };

export function GeneratedDocumentDialog({
  patientId,
  draft,
  onClose,
}: {
  patientId: number;
  draft: DocDraft | null;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const editId = draft?.mode === "edit" ? draft.id : null;
  const existing = useQuery<GeneratedDoc>({ queryKey: [`/api/patients/generated-documents/${editId}`], enabled: editId !== null, gcTime: 0 });

  const [savedId, setSavedId] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState<DocNode | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setSavedId(editId);
    setDirty(draft?.mode === "new" && !!draft.ai);
    if (draft?.mode === "new") {
      setTitle(draft.title);
      setContent(draft.content);
    } else {
      setTitle("");
      setContent(null);
    }
  }, [draft, editId]);

  useEffect(() => {
    if (existing.data && draft?.mode === "edit") {
      setTitle(existing.data.title);
      setContent(existing.data.content);
    }
  }, [existing.data, draft]);

  const save = useMutation({
    mutationFn: async () => {
      if (!content) return null;
      if (savedId === null) {
        const res = await apiRequest("POST", `/api/patients/${patientId}/generated-documents`, {
          title,
          templateKey: draft?.mode === "new" ? draft.templateKey : null,
          content,
        });
        return (await res.json()).id as number;
      }
      await apiRequest("PUT", `/api/patients/generated-documents/${savedId}`, { title, content });
      return savedId;
    },
    onSuccess: (id) => {
      if (id !== null) setSavedId(id);
      setDirty(false);
      queryClient.invalidateQueries({ queryKey: [`/api/patients/${patientId}/generated-documents`] });
      queryClient.removeQueries({ queryKey: [`/api/patients/generated-documents/${id}`] });
      toast({ title: "Documento salvo" });
    },
    onError: (e) => toast({ title: "Não foi possível salvar", description: errorMessage(e), variant: "destructive" }),
  });

  const print = async () => {
    // Opened right away (inside the click) so the browser doesn't block it; filled after saving
    const tab = window.open("about:blank", "_blank");
    let id = savedId;
    if (id === null || dirty) id = (await save.mutateAsync().catch(() => null)) ?? null;
    if (id === null) return tab?.close();
    const url = `/documentos/${id}/imprimir`;
    if (tab) tab.location.href = url;
    else window.location.href = url;
  };

  const close = () => {
    if (dirty && !window.confirm("Há alterações não salvas. Fechar mesmo assim?")) return;
    onClose();
  };

  const loading = editId !== null && (existing.isLoading || !content);
  const aiDraft = draft?.mode === "new" && draft.ai && savedId === null ? draft.ai : null;
  return (
    <Dialog open={draft !== null} onOpenChange={(o) => !o && close()}>
      <DialogContent className="flex h-[92vh] max-w-5xl flex-col gap-4 p-4 sm:p-6">
        <ModalHeader icon={FileText} title={savedId === null ? "Novo documento" : "Documento"} description="Ajuste o texto e salve. O PDF sai com o cabeçalho da clínica e a sua assinatura." />
        <div className="space-y-1.5">
          <Label htmlFor="doc-title">Nome do documento</Label>
          <Input
            id="doc-title"
            value={title}
            maxLength={160}
            onChange={(e) => {
              setTitle(e.target.value);
              setDirty(true);
            }}
            data-testid="input-document-title"
          />
        </div>
        {aiDraft && (
          <InfoBanner variant="warning" title="Rascunho gerado por IA: revise antes de assinar">
            <span className="inline-flex items-start gap-1.5">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Confira cada frase com o prontuário, corrija o que for preciso e complete os campos em branco. Nada foi salvo ainda.
                {aiDraft.missing.length > 0 && (
                  <>
                    {" "}A IA não encontrou nos registros: {aiDraft.missing.join("; ")}.
                  </>
                )}
              </span>
            </span>
          </InfoBanner>
        )}
        {existing.isError ? (
          <p className="text-[14px] text-cp-danger">{errorMessage(existing.error)}</p>
        ) : loading ? (
          <div className="flex flex-1 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-cp-muted" /></div>
        ) : (
          content && (
            <DocumentEditor
              className="min-h-0 flex-1"
              docKey={`${draft?.mode}-${editId ?? (draft?.mode === "new" ? draft.templateKey : "")}-${existing.dataUpdatedAt}`}
              content={content}
              onChange={(d) => {
                setContent(d);
                setDirty(true);
              }}
            />
          )
        )}
        <DialogFooter className="gap-2 sm:gap-2">
          <button type="button" className={cpButton.secondary} onClick={close}>Fechar</button>
          <button type="button" className={cpButton.secondary} onClick={print} disabled={!content || save.isPending || title.trim().length < 2} data-testid="button-document-print">
            <Printer className="h-4 w-4" /> Baixar PDF
          </button>
          <button type="button" className={cpButton.primary} onClick={() => save.mutate()} disabled={!content || save.isPending || title.trim().length < 2} data-testid="button-document-save">
            {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Salvar
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
