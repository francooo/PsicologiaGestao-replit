import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, Sparkles } from "lucide-react";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CharCountTextarea, ModalHeader } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import type { FieldsResponse } from "@/lib/document-templates";
import { fillFields, type DocNode } from "@shared/document-content";
import {
  AI_DOCUMENT_INFO,
  MATERIAL_FORMATS,
  REFERRAL_PROFESSIONALS,
  REPORT_RECIPIENTS,
  type AiDocumentInput,
  type AiDocumentKind,
  type MaterialFormat,
} from "@shared/ai-document";
import type { DocDraft } from "./GeneratedDocumentDialog";

type DraftResponse = { title: string; templateKey: string; content: DocNode; missing: string[]; sessionsRead: number };

/** What the psychologist tells the AI before it writes (server: routes/ai-documents.ts). */
export function AiDocumentDialog({
  patientId,
  kind,
  sessionsRead,
  onClose,
  onDraft,
}: {
  patientId: number;
  kind: AiDocumentKind | null;
  sessionsRead: number;
  onClose: () => void;
  onDraft: (draft: DocDraft) => void;
}) {
  const { toast } = useToast();
  const [choice, setChoice] = useState("");
  const [other, setOther] = useState("");
  const [details, setDetails] = useState("");
  const [format, setFormat] = useState<MaterialFormat>("ambos");

  useEffect(() => {
    setChoice("");
    setOther("");
    setDetails("");
    setFormat("ambos");
  }, [kind]);

  const target = choice === "Outro" ? other.trim() : choice;
  const input: AiDocumentInput | null =
    kind === "relatorio"
      ? { kind, recipient: target, question: details.trim() }
      : kind === "encaminhamento"
        ? { kind, professional: target, reason: details.trim() }
        : kind === "material"
          ? { kind, topic: details.trim(), format }
          : null;
  const valid =
    !!input && (input.kind === "material" ? input.topic.length >= 3 : target.length >= 2 && details.trim().length >= 10);

  const generate = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/patients/${patientId}/ai-documents/draft`, input);
      const draft = (await res.json()) as DraftResponse;
      const fields = (await (await apiRequest("GET", `/api/patients/${patientId}/document-fields`)).json()) as FieldsResponse;
      const patientName = fields.values["paciente.nome"] ?? "";
      return {
        mode: "new",
        templateKey: draft.templateKey,
        title: `${draft.title} — ${patientName}`.slice(0, 160),
        content: fillFields(draft.content, fields.values),
        ai: { missing: draft.missing },
      } satisfies DocDraft;
    },
    onSuccess: (draft) => onDraft(draft),
    onError: (e) => toast({ title: "Não foi possível gerar o rascunho", description: errorMessage(e), variant: "destructive" }),
  });

  if (!kind) return null;
  const info = AI_DOCUMENT_INFO[kind];
  const options = kind === "relatorio" ? REPORT_RECIPIENTS : kind === "encaminhamento" ? REFERRAL_PROFESSIONALS : [];

  return (
    <Dialog open onOpenChange={(o) => !o && !generate.isPending && onClose()}>
      <DialogContent className="max-w-lg">
        <ModalHeader icon={Sparkles} tone="action" title={info.title} description="A IA escreve um rascunho; você revisa, ajusta e só então salva." />

        <div className="space-y-4">
          {kind !== "material" && (
            <div className="space-y-1.5">
              <Label>{kind === "relatorio" ? "Para quem é o relatório?" : "Para qual profissional?"}</Label>
              <Select value={choice} onValueChange={setChoice}>
                <SelectTrigger aria-label={kind === "relatorio" ? "Para quem é o relatório" : "Profissional"}>
                  <SelectValue placeholder="Escolha" />
                </SelectTrigger>
                <SelectContent>
                  {options.map((o) => (
                    <SelectItem key={o} value={o}>{o}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {choice === "Outro" && (
                <Input value={other} onChange={(e) => setOther(e.target.value)} maxLength={120} placeholder={kind === "relatorio" ? "Ex.: empresa, plano de saúde" : "Ex.: terapeuta ocupacional"} aria-label="Qual" />
              )}
            </div>
          )}

          {kind === "material" && (
            <div className="space-y-1.5">
              <Label>Formato</Label>
              <Select value={format} onValueChange={(v) => setFormat(v as MaterialFormat)}>
                <SelectTrigger aria-label="Formato"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {MATERIAL_FORMATS.map((f) => (
                    <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="ai-doc-details">
              {kind === "relatorio" ? "O que o relatório precisa responder?" : kind === "encaminhamento" ? "Motivo do encaminhamento" : "Sobre qual tema?"}
            </Label>
            <CharCountTextarea
              id="ai-doc-details"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              max={kind === "material" ? 300 : 1200}
              rows={kind === "material" ? 2 : 4}
              placeholder={
                kind === "relatorio"
                  ? "Ex.: a escola pediu informações sobre a frequência e a adesão ao acompanhamento."
                  : kind === "encaminhamento"
                    ? "Ex.: queixas persistentes de insônia e cansaço; avaliar necessidade de acompanhamento médico."
                    : "Ex.: ansiedade antes de provas"
              }
            />
          </div>

          <p className="text-[13px] text-cp-muted">
            {kind === "material"
              ? "O material é genérico sobre o tema: a IA não lê o prontuário e não usa dados do paciente."
              : `A IA vai ler ${sessionsRead === 1 ? "a última evolução registrada" : `as últimas ${sessionsRead} evoluções registradas`}. O nome e o CPF do paciente são retirados antes do envio.`}
          </p>
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <button type="button" className={cpButton.secondary} onClick={onClose} disabled={generate.isPending}>Cancelar</button>
          <button type="button" className={cpButton.primary} onClick={() => generate.mutate()} disabled={!valid || generate.isPending} data-testid="button-ai-document-generate">
            {generate.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {generate.isPending ? "Escrevendo… (até 40 s)" : "Gerar rascunho"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
