import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Check, Copy, Link2, Loader2, Mail, MessageCircle, RefreshCw, ShieldOff } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cpButton } from "@/components/cp/PageHeader";
import { InfoBanner, ModalHeader } from "@/components/cp/fields";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ApiError, errorMessage } from "@/lib/api-error";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { whatsappLink } from "@shared/whatsapp-message";
import { cn } from "@/lib/utils";

type LinkInfo = {
  url: string | null;
  createdAt: string;
  usesCount: number;
  lastUsedAt: string | null;
  duplicateCount: number;
  lastDuplicateAt: string | null;
};
type LinkState = { psychologistId: number; link: LinkInfo | null; message: string | null };
type Psych = { id: number; user?: { fullName: string; status: string } | null };

const day = (d: string | null) => (d ? format(new Date(d), "dd/MM/yyyy", { locale: ptBR }) : "");

/** "Link de cadastro": the psychologist's reusable link for patients to register themselves. */
export function IntakeLinkDialog({ open, onOpenChange, isAdmin }: { open: boolean; onOpenChange: (o: boolean) => void; isAdmin: boolean }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const noLogo = isAdmin && !user?.activeCompany?.logoUrl;
  const [psychologistId, setPsychologistId] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);

  useEffect(() => {
    if (!open) {
      setConfirmNew(false);
      setCopied(false);
    }
  }, [open]);

  const psychologists = useQuery<Psych[]>({ queryKey: ["/api/psychologists"], enabled: open && isAdmin });
  const activePsychs = (psychologists.data ?? []).filter((p) => p.user?.status !== "inactive");

  const qs = isAdmin && psychologistId ? `?psychologistId=${psychologistId}` : "";
  const url = `/api/patient-intake/link${qs}`;
  const { data, error, isLoading } = useQuery<LinkState, ApiError>({ queryKey: [url], enabled: open, retry: false });

  const body = isAdmin && psychologistId ? { psychologistId } : {};
  const refresh = () => queryClient.invalidateQueries({ queryKey: [url] });

  const create = useMutation({
    mutationFn: async () => (await (await apiRequest("POST", "/api/patient-intake/link", body)).json()) as LinkState,
    onSuccess: (r) => {
      queryClient.setQueryData([url], r);
      setConfirmNew(false);
      toast({ title: "Link pronto", description: "Copie e envie ao paciente." });
    },
    onError: (e) => toast({ variant: "destructive", title: "Não foi possível gerar o link", description: errorMessage(e) }),
  });

  const revoke = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/patient-intake/link/revoke", body)).json(),
    onSuccess: () => {
      refresh();
      toast({ title: "Link desativado", description: "Quem abrir o link verá que ele não é mais válido." });
    },
    onError: (e) => toast({ variant: "destructive", title: "Erro", description: errorMessage(e) }),
  });

  const link = data?.link ?? null;
  const copy = async () => {
    if (!link?.url) return;
    await navigator.clipboard.writeText(link.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  const busy = create.isPending || revoke.isPending;
  // an admin without her own psychologist profile must choose one first
  const needsChoice = isAdmin && !psychologistId && error?.status === 400;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg rounded-2xl">
        <ModalHeader
          icon={Link2}
          title="Link de cadastro"
          description="O paciente preenche os próprios dados e entra direto na sua lista, marcado para você conferir."
        />

        {isAdmin && (
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-cp-ink">Psicóloga do link</span>
            <select
              className="h-10 w-full rounded-xl border border-cp-divider bg-white px-3 text-sm text-cp-ink"
              value={psychologistId ?? ""}
              onChange={(e) => setPsychologistId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">{needsChoice ? "Escolha a psicóloga" : "O meu link"}</option>
              {activePsychs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.user?.fullName ?? `Psicóloga ${p.id}`}
                </option>
              ))}
            </select>
          </label>
        )}

        {noLogo && (
          <InfoBanner variant="info">
            Adicione o logo da clínica em Configurações → Dados da empresa para ele aparecer no topo do link. Sem logo, o paciente vê o nome da clínica.
          </InfoBanner>
        )}

        {isLoading && (
          <div className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-cp-muted" />
          </div>
        )}

        {error && !needsChoice && <InfoBanner variant="warning">{errorMessage(error)}</InfoBanner>}

        {data && !link && (
          <div className="space-y-3">
            <p className="text-sm text-cp-muted">
              Você ainda não tem um link ativo. O mesmo link serve para vários pacientes e pode ser desativado quando quiser.
            </p>
            <button type="button" className={cpButton.primary} disabled={busy} onClick={() => create.mutate()}>
              {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} Gerar link
            </button>
          </div>
        )}

        {link && (
          <div className="space-y-4">
            {link.url ? (
              <>
                <div className="break-all rounded-xl border border-cp-divider bg-cp-bg p-3 text-sm text-cp-ink">{link.url}</div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <button type="button" className={cn(cpButton.primary, "sm:flex-1")} onClick={copy}>
                    {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? "Copiado" : "Copiar link"}
                  </button>
                  {data?.message && (
                    <a
                      href={whatsappLink(null, data.message)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={cn(cpButton.secondary, "sm:flex-1")}
                    >
                      <MessageCircle className="h-4 w-4" /> WhatsApp
                    </a>
                  )}
                  {data?.message && (
                    <a
                      href={`mailto:?subject=${encodeURIComponent("Seu cadastro de paciente")}&body=${encodeURIComponent(data.message)}`}
                      className={cn(cpButton.secondary, "sm:flex-1")}
                    >
                      <Mail className="h-4 w-4" /> E-mail
                    </a>
                  )}
                </div>
              </>
            ) : (
              <InfoBanner variant="info">Este link não pode ser exibido de novo. Gere um novo para copiar e enviar.</InfoBanner>
            )}

            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl border border-cp-divider p-3">
                <p className="text-2xl font-semibold text-cp-ink">{link.usesCount}</p>
                <p className="text-cp-muted">
                  cadastro(s) recebido(s){link.lastUsedAt ? `, o último em ${day(link.lastUsedAt)}` : ""}
                </p>
              </div>
              <div className="rounded-xl border border-cp-divider p-3">
                <p className="text-2xl font-semibold text-cp-ink">{link.duplicateCount}</p>
                <p className="text-cp-muted">
                  tentativa(s) com CPF já cadastrado{link.lastDuplicateAt ? `, a última em ${day(link.lastDuplicateAt)}` : ""}
                </p>
              </div>
            </div>
            <p className="text-xs text-cp-muted">
              Criado em {day(link.createdAt)}. Quem já é paciente e preenche de novo não gera cadastro duplicado.
            </p>

            {confirmNew ? (
              <InfoBanner variant="warning" title="Gerar um novo link?">
                O link atual deixa de funcionar. Quem ainda não preencheu precisará receber o novo.
                <div className="mt-3 flex gap-2">
                  <button type="button" className={cpButton.primary} disabled={busy} onClick={() => create.mutate()}>
                    {create.isPending && <Loader2 className="h-4 w-4 animate-spin" />} Gerar novo
                  </button>
                  <button type="button" className={cpButton.secondary} onClick={() => setConfirmNew(false)}>
                    Voltar
                  </button>
                </div>
              </InfoBanner>
            ) : (
              <div className="flex flex-wrap gap-2 border-t border-cp-divider pt-4">
                <button type="button" className={cpButton.secondary} disabled={busy} onClick={() => setConfirmNew(true)}>
                  <RefreshCw className="h-4 w-4" /> Gerar novo link
                </button>
                <button type="button" className={cpButton.secondary} disabled={busy} onClick={() => revoke.mutate()}>
                  {revoke.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldOff className="h-4 w-4" />} Desativar
                </button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
