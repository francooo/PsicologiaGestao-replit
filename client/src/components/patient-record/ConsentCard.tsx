import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Check, Copy, FileSignature, Loader2, Mail, MessageCircle, ShieldOff } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { cpButton } from "@/components/cp/PageHeader";
import { InfoBanner } from "@/components/cp/fields";
import { StatusBadge } from "@/components/cp/StatusBadge";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ApiError, errorMessage } from "@/lib/api-error";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

export type ConsentInfo = {
  id: number;
  status: "pending" | "accepted" | "declined" | "revoked" | "expired";
  termVersion: string;
  sentAt: string;
  expiresAt: string;
  respondedAt: string | null;
  signerName: string | null;
  signerRole: "patient" | "guardian" | null;
  signerCpfMasked: string | null;
  revokedAt: string | null;
  revokedBy: "patient" | "psychologist" | null;
  revokeChoice: "kept" | "deleted" | null;
};

type ConsentState = {
  current: ConsentInfo | null;
  active: boolean;
  awaitingChoice: boolean;
  minor: boolean;
  guardianName: string | null;
  hasEmail: boolean;
  hasPhone: boolean;
  history: ConsentInfo[];
};

type SendResult = { link: string; message: string; whatsappUrl: string | null; emailSent: boolean };

const day = (d: string | null) => (d ? format(new Date(d), "dd/MM/yyyy", { locale: ptBR }) : "");
const dayTime = (d: string | null) => (d ? format(new Date(d), "dd/MM/yyyy HH:mm", { locale: ptBR }) : "");

const STATUS: Record<ConsentInfo["status"], { label: string; tone: "success" | "warning" | "neutral" | "danger" }> = {
  pending: { label: "Aguardando resposta", tone: "warning" },
  accepted: { label: "Autorizada", tone: "success" },
  declined: { label: "Não autorizada", tone: "neutral" },
  revoked: { label: "Revogada", tone: "danger" },
  expired: { label: "Link expirado", tone: "neutral" },
};

/**
 * "Transcrição de sessões" (IA no atendimento, fase 2): send the consent term, see the proof,
 * revoke. Shown only to the psychologist responsible for the patient, in plans with AI.
 */
export function ConsentCard({ patientId }: { patientId: number }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const company = user?.activeCompany;
  const aiOn = company?.aiEnabled !== false && company?.features?.includes("ai") !== false;
  const url = `/api/patients/${patientId}/consent`;

  const { data, error } = useQuery<ConsentState, ApiError>({
    queryKey: [url],
    enabled: aiOn && user?.role !== "receptionist",
    retry: false,
  });

  const [sent, setSent] = useState<SendResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [choice, setChoice] = useState<"kept" | "deleted" | null>(null);
  const [reason, setReason] = useState("");

  const send = useMutation({
    mutationFn: async (sendEmail: boolean) => (await (await apiRequest("POST", url, { sendEmail })).json()) as SendResult,
    onSuccess: (r) => {
      setSent(r);
      queryClient.invalidateQueries({ queryKey: [url] });
    },
    onError: (e) => toast({ variant: "destructive", title: "Não foi possível gerar o termo", description: errorMessage(e) }),
  });

  const revoke = useMutation({
    mutationFn: async () => (await (await apiRequest("POST", `${url}/revoke`, { choice, reason: reason || undefined })).json()) as { transcriptsDeleted: number },
    onSuccess: (r) => {
      setRevokeOpen(false);
      setChoice(null);
      setReason("");
      queryClient.invalidateQueries({ queryKey: [url] });
      queryClient.invalidateQueries({ queryKey: ["/api/transcripts/mine"] });
      toast({ title: "Registrado", description: r.transcriptsDeleted ? `${r.transcriptsDeleted} transcrição(ões) apagada(s).` : "As transcrições foram mantidas." });
    },
    onError: (e) => toast({ variant: "destructive", title: "Erro", description: errorMessage(e) }),
  });

  // not the responsible psychologist, or outside the plan: no card
  if (!aiOn || error || !data) return null;

  const c = data.current;
  const status = c ? STATUS[c.status] : null;
  const canSend = !data.active && c?.status !== "pending";

  const copy = async () => {
    if (!sent) return;
    await navigator.clipboard.writeText(sent.link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="mb-5 rounded-2xl border border-cp-divider bg-white p-5 shadow-[0_10px_40px_-20px_rgba(36,54,71,0.18)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cp-action-soft text-cp-action">
            <FileSignature className="h-5 w-5" />
          </div>
          <div>
            <p className="text-[15px] font-semibold text-cp-ink">Transcrição das sessões online</p>
            <p className="text-sm text-cp-muted">
              {!c && "O paciente ainda não recebeu o termo de consentimento."}
              {c?.status === "pending" && `Termo enviado em ${day(c.sentAt)}. O link vale até ${day(c.expiresAt)}.`}
              {c?.status === "accepted" &&
                `Autorizada em ${dayTime(c.respondedAt)} por ${c.signerName}${c.signerRole === "guardian" ? " (responsável)" : ""}, termo ${c.termVersion}.`}
              {c?.status === "declined" && `O paciente não autorizou em ${day(c.respondedAt)}.`}
              {c?.status === "revoked" &&
                `Revogada em ${day(c.revokedAt)} ${c.revokedBy === "patient" ? "pelo paciente" : "por você"}${c.revokeChoice ? `; transcrições ${c.revokeChoice === "deleted" ? "apagadas" : "mantidas"}.` : "."}`}
              {c?.status === "expired" && "O último link expirou sem resposta."}
            </p>
          </div>
        </div>
        {status && <StatusBadge label={status.label} tone={status.tone} />}
      </div>

      {data.minor && !c && (
        <InfoBanner variant="info" className="mt-4">
          Paciente menor de idade: o termo é respondido pelo responsável legal{data.guardianName ? ` (${data.guardianName})` : ""}. Na sessão, confirme também a concordância do próprio paciente.
        </InfoBanner>
      )}

      {data.awaitingChoice && (
        <InfoBanner variant="warning" title="O paciente revogou a autorização" className="mt-4">
          Decida o que fazer com as transcrições já feitas.
          <button type="button" className="ml-1 font-semibold text-cp-action underline" onClick={() => setRevokeOpen(true)}>
            Decidir agora
          </button>
        </InfoBanner>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {canSend && (
          <>
            <button type="button" className={cpButton.primary} disabled={send.isPending} onClick={() => send.mutate(false)}>
              {send.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSignature className="h-4 w-4" />}
              {c ? "Enviar novo termo" : "Pedir consentimento"}
            </button>
            {data.hasEmail && (
              <button type="button" className={cpButton.secondary} disabled={send.isPending} onClick={() => send.mutate(true)}>
                <Mail className="h-4 w-4" /> Enviar por e-mail
              </button>
            )}
          </>
        )}
        {c?.status === "pending" && (
          <button type="button" className={cpButton.secondary} disabled={send.isPending} onClick={() => send.mutate(false)}>
            Gerar novo link
          </button>
        )}
        {data.active && (
          <button type="button" className={cpButton.secondary} onClick={() => setRevokeOpen(true)}>
            <ShieldOff className="h-4 w-4" /> Revogar
          </button>
        )}
      </div>

      {/* link ready to send */}
      <Dialog open={!!sent} onOpenChange={(o) => !o && setSent(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Termo pronto para enviar</DialogTitle>
          </DialogHeader>
          {sent && (
            <div className="space-y-3">
              {sent.emailSent && <InfoBanner variant="success">E-mail enviado ao paciente.</InfoBanner>}
              <p className="text-sm text-cp-muted">Envie a mensagem abaixo. O paciente lê o termo e responde pelo link, sem precisar de login.</p>
              <div className="whitespace-pre-wrap rounded-xl border border-cp-divider bg-cp-bg p-3 text-sm text-cp-ink">{sent.message}</div>
              <div className="flex flex-col gap-2 sm:flex-row">
                {sent.whatsappUrl && (
                  <a href={sent.whatsappUrl} target="_blank" rel="noopener noreferrer" className={cn(cpButton.primary, "sm:flex-1")}>
                    <MessageCircle className="h-4 w-4" /> WhatsApp
                  </a>
                )}
                <button type="button" className={cn(cpButton.secondary, "sm:flex-1")} onClick={copy}>
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? "Copiado" : "Copiar link"}
                </button>
              </div>
              <p className="text-xs text-cp-muted">Por segurança o link aparece só agora. Se perder, gere um novo: o anterior deixa de valer.</p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* revoke / decide */}
      <Dialog open={revokeOpen} onOpenChange={(o) => !o && setRevokeOpen(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{data.awaitingChoice ? "Transcrições já feitas" : "Revogar a autorização"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {!data.awaitingChoice && <p className="text-sm text-cp-muted">Nenhuma nova sessão será transcrita. Uma transcrição em andamento para no próximo trecho.</p>}
            {data.awaitingChoice && c?.revokeChoice === null && (
              <p className="text-sm text-cp-muted">O paciente revogou em {day(c.revokedAt)}. O que fazer com as transcrições já feitas?</p>
            )}
            {(["kept", "deleted"] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setChoice(opt)}
                className={cn(
                  "w-full rounded-xl border p-3 text-left transition-colors",
                  choice === opt ? "border-cp-action bg-cp-action-soft" : "border-cp-divider hover:bg-cp-hover",
                )}
              >
                <p className="text-sm font-semibold text-cp-ink">{opt === "kept" ? "Manter no prontuário" : "Apagar as transcrições"}</p>
                <p className="text-xs text-cp-muted">
                  {opt === "kept"
                    ? "O texto e os resumos já feitos continuam guardados, como parte do prontuário."
                    : "O texto e os resumos são apagados. Fica só o registro de que existiram e de quando foram apagados."}
                </p>
              </button>
            ))}
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo (opcional)" rows={2} maxLength={500} />
          </div>
          <DialogFooter className="gap-2">
            <button type="button" className={cpButton.secondary} onClick={() => setRevokeOpen(false)}>
              Voltar
            </button>
            <button type="button" className={cpButton.primary} disabled={!choice || revoke.isPending} onClick={() => revoke.mutate()}>
              {revoke.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Confirmar
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
