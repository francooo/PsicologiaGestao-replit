import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { CheckCircle2, Loader2 } from "lucide-react";
import type { Patient } from "@shared/schema";
import { cpButton } from "@/components/cp/PageHeader";
import { InfoBanner } from "@/components/cp/fields";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { useToast } from "@/hooks/use-toast";

type IntakeInfo = { source: string; reviewedAt: string | null; privacyAcceptedAt: string | null; homonym: boolean };

/** Banner of a patient who registered through the link: "confira os dados" until marked as checked, and the homonym warning. */
export function IntakeReviewBanner({ patient }: { patient: Patient }) {
  const { toast } = useToast();
  const fromLink = patient.source === "intake_link";
  const url = `/api/patient-intake/patients/${patient.id}`;
  const { data } = useQuery<IntakeInfo>({ queryKey: [url], enabled: fromLink, retry: false });

  const review = useMutation({
    mutationFn: async () => (await apiRequest("POST", `${url}/reviewed`, {})).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [url] });
      queryClient.invalidateQueries({ queryKey: [`/api/patients/${patient.id}`] });
      queryClient.invalidateQueries({ queryKey: ["/api/patients"] });
      toast({ title: "Cadastro conferido" });
    },
    onError: (e) => toast({ variant: "destructive", title: "Erro", description: errorMessage(e) }),
  });

  if (!fromLink || !data) return null;
  const reviewed = !!data.reviewedAt;
  if (reviewed && !data.homonym) return null;

  return (
    <div className="mb-5 space-y-3">
      {!reviewed && (
        <InfoBanner variant="info" title="Cadastrado pelo próprio paciente">
          Cadastro feito pelo link em {format(new Date(patient.createdAt ?? Date.now()), "dd/MM/yyyy")}. Confira os dados na aba Dados.
          <div className="mt-3">
            <button type="button" className={cpButton.primary} disabled={review.isPending} onClick={() => review.mutate()}>
              {review.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Marcar como conferido
            </button>
          </div>
        </InfoBanner>
      )}
      {data.homonym && (
        <InfoBanner variant="warning" title="Já existe outro paciente com este nome">
          Os lembretes por WhatsApp podem não ser enviados até os nomes ficarem diferentes (por exemplo, com o sobrenome completo).
        </InfoBanner>
      )}
    </div>
  );
}
