import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { InfoBanner, ModalHeader } from "@/components/cp/fields";
import { cpButton } from "@/components/cp/PageHeader";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { formatBRL } from "@/lib/money";
import { monthOnly, PAY_METHODS, refreshClosingKeys, type ClosingRow } from "@/lib/monthly-closing";

const labelCls = "mb-1.5 block text-[13px] font-medium text-cp-ink";
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** "Recebi": date and payment method; books the income in the Financeiro. */
export function PaidDialog({ month, row, onClose }: { month: string; row: ClosingRow | null; onClose: () => void }) {
  return (
    <Dialog open={!!row} onOpenChange={(o) => !o && onClose()}>
      {row && <PaidContent key={row.key} month={month} row={row} onClose={onClose} />}
    </Dialog>
  );
}

function PaidContent({ month, row, onClose }: { month: string; row: ClosingRow; onClose: () => void }) {
  const { toast } = useToast();
  const [paidAt, setPaidAt] = useState(todayIso);
  const [method, setMethod] = useState("pix");

  const save = useMutation({
    mutationFn: async () =>
      (
        await apiRequest("POST", "/api/monthly-closing/paid", {
          month,
          psychologistId: row.psychologistId,
          patientId: row.patientId,
          paidAt,
          method,
        })
      ).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ predicate: refreshClosingKeys });
      queryClient.invalidateQueries({ queryKey: ["/api/transactions"] });
      toast({ title: "Recebimento registrado", description: `${formatBRL(row.amount)} lançado no Financeiro.` });
      onClose();
    },
    onError: (e) => toast({ title: "Não foi possível registrar", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <DialogContent className="max-w-md rounded-2xl p-0">
      <div className="border-b border-cp-divider px-6 py-4">
        <ModalHeader icon={CheckCircle2} tone="sage" title="Registrar recebimento" description={`${row.patientName} · ${monthOnly(month)}`} />
      </div>
      <div className="space-y-4 px-6 py-5">
        <p className="text-[15px] text-cp-ink">
          Valor: <strong className="font-semibold">{formatBRL(row.amount)}</strong>
        </p>
        {row.toConfirmCount > 0 && (
          <InfoBanner variant="warning" title="Há sessões a confirmar">
            {row.toConfirmCount === 1 ? "Uma sessão passada ainda não foi marcada" : `${row.toConfirmCount} sessões passadas ainda não foram marcadas`} como
            realizada ou falta e não entram neste valor.
          </InfoBanner>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="paid-at" className={labelCls}>Recebido em</label>
            <Input id="paid-at" type="date" value={paidAt} max={todayIso()} onChange={(e) => setPaidAt(e.target.value)} />
          </div>
          <div>
            <span className={labelCls}>Forma</span>
            <Select value={method} onValueChange={setMethod}>
              <SelectTrigger aria-label="Forma de pagamento"><SelectValue /></SelectTrigger>
              <SelectContent>
                {PAY_METHODS.map((m) => (
                  <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <p className="text-[13px] text-cp-muted">O valor entra como receita no Financeiro. Se precisar, dá para desfazer depois.</p>
      </div>
      <DialogFooter className="flex-row justify-between gap-3 border-t border-cp-divider px-6 py-4 sm:justify-between">
        <button type="button" onClick={onClose} className={cpButton.subtle}>Cancelar</button>
        <button type="button" onClick={() => save.mutate()} disabled={!paidAt || save.isPending} className={cpButton.primary} data-testid="button-confirm-paid">
          {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
          Recebi
        </button>
      </DialogFooter>
    </DialogContent>
  );
}
