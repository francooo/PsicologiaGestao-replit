import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Copy, Loader2, Phone } from "lucide-react";
import { MESSAGE_MAX_LENGTH, toWhatsAppNumber, whatsappLink } from "@shared/whatsapp-message";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { IconField, InfoBanner, ModalHeader } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { WhatsAppIcon } from "@/components/cp/WhatsAppIcon";
import { WhatsAppTextarea } from "@/components/whatsapp/WhatsAppEditor";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { formatBRL } from "@/lib/money";
import { monthOnly, refreshClosingKeys, type ChargeMessage, type ClosingRow } from "@/lib/monthly-closing";

const labelCls = "mb-1.5 block text-[13px] font-medium text-cp-ink";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? `${res.status}`);
  return res.json();
}

/** "Cobrar": the month's charge text (sessions, days, total, Pix key), editable, opened in WhatsApp or copied. */
export function ChargeDialog({ month, row, onClose }: { month: string; row: ClosingRow | null; onClose: () => void }) {
  return (
    <Dialog open={!!row} onOpenChange={(o) => !o && onClose()}>
      {row && <ChargeContent key={row.key} month={month} row={row} onClose={onClose} />}
    </Dialog>
  );
}

function ChargeContent({ month, row, onClose }: { month: string; row: ClosingRow; onClose: () => void }) {
  const { toast } = useToast();
  const params = new URLSearchParams({ month, psychologistId: String(row.psychologistId), patientId: String(row.patientId) });
  const { data, isLoading, error } = useQuery({
    queryKey: ["/api/monthly-closing/message", month, row.key],
    queryFn: () => getJson<ChargeMessage>(`/api/monthly-closing/message?${params}`),
  });
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!data) return;
    setPhone(data.phoneDisplay ?? "");
    setMessage(data.message);
  }, [data]);

  const markCharged = useMutation({
    mutationFn: async () =>
      (await apiRequest("POST", "/api/monthly-closing/charged", { month, psychologistId: row.psychologistId, patientId: row.patientId })).json(),
    onSuccess: () => queryClient.invalidateQueries({ predicate: refreshClosingKeys }),
    onError: (e) => toast({ title: "Mensagem pronta, mas a cobrança não foi marcada", description: errorMessage(e), variant: "destructive" }),
  });

  const number = phone.trim() ? toWhatsAppNumber(phone) : null;
  const phoneInvalid = !!phone.trim() && !number;
  const tooLong = message.length > MESSAGE_MAX_LENGTH;

  const open = () => {
    // Opened synchronously in the click so the browser doesn't block the new tab
    window.open(whatsappLink(number, message), "_blank", "noopener,noreferrer");
    markCharged.mutate(undefined, {
      onSuccess: () => {
        toast({ title: "WhatsApp aberto", description: "Confira a mensagem e toque em enviar. A cobrança ficou marcada como enviada." });
        onClose();
      },
    });
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      markCharged.mutate();
      toast({ title: "Mensagem copiada", description: "Cole no WhatsApp ou onde preferir." });
    } catch {
      toast({ title: "Não foi possível copiar", description: "Selecione o texto e copie manualmente.", variant: "destructive" });
    }
  };

  return (
    <DialogContent className="flex max-h-[92vh] max-w-xl flex-col overflow-hidden rounded-2xl p-0">
      <div className="border-b border-cp-divider px-6 py-4">
        <ModalHeader
          icon={WhatsAppIcon}
          tone="sage"
          title="Mensagem de cobrança"
          description={`${row.patientName} · ${monthOnly(month)} · ${formatBRL(data?.amount ?? row.amount)}`}
        />
      </div>

      {isLoading ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-cp-action" />
        </div>
      ) : error || !data ? (
        <div className="p-6">
          <InfoBanner variant="warning" title="Não foi possível montar a mensagem">
            {error instanceof Error ? error.message : "Tente novamente."}
          </InfoBanner>
        </div>
      ) : (
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {!data.pixKey && (
            <InfoBanner variant="warning" title="Chave Pix não cadastrada">
              A mensagem vai sem a chave Pix. Cadastre em{" "}
              <Link href="/perfil" className="font-semibold text-cp-action underline">Meu perfil</Link>.
            </InfoBanner>
          )}
          <div>
            <label htmlFor="charge-phone" className={labelCls}>
              Para {data.payerName}
              {data.payerIsGuardian ? " (responsável)" : ""}
            </label>
            <IconField icon={Phone}>
              <Input id="charge-phone" inputMode="tel" placeholder="DDD + número" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </IconField>
            {phoneInvalid ? (
              <p className="mt-1.5 text-[13px] text-cp-danger">Digite o número com DDD, por exemplo (51) 99999-8888.</p>
            ) : (
              !phone.trim() && (
                <p className="mt-1.5 text-[13px] text-cp-muted">
                  {data.phoneIssue ? `${data.phoneIssue}. ` : ""}
                  Digite o número com DDD ou deixe em branco para escolher o contato no WhatsApp.
                </p>
              )
            )}
          </div>
          <div>
            <label htmlFor="charge-message" className={labelCls}>Mensagem</label>
            <WhatsAppTextarea id="charge-message" value={message} onChange={setMessage} maxLength={MESSAGE_MAX_LENGTH} rows={7} />
            <p className="mt-1.5 text-[12px] text-cp-subtle">Os ajustes valem só para esta mensagem. O texto padrão fica em Configurações.</p>
          </div>
        </div>
      )}

      <DialogFooter className="flex-row gap-3 border-t border-cp-divider px-6 py-4 sm:justify-between">
        <button
          type="button"
          onClick={open}
          disabled={!data || phoneInvalid || tooLong || !message.trim() || markCharged.isPending}
          className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#25A244] px-5 text-[15px] font-medium text-white shadow-sm transition-colors hover:bg-[#1E8A39] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25A244] focus-visible:ring-offset-2 disabled:opacity-60"
          data-testid="button-charge-whatsapp"
        >
          {markCharged.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <WhatsAppIcon className="h-5 w-5" />}
          Abrir no WhatsApp
        </button>
        <button type="button" onClick={copy} disabled={!data || !message.trim()} className={`${cpButton.secondary} flex-1`}>
          <Copy className="h-4 w-4" />
          Copiar
        </button>
      </DialogFooter>
    </DialogContent>
  );
}
