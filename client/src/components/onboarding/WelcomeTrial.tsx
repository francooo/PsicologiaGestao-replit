import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Loader2, Sparkles } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorMessage } from "@/lib/api-error";
import { cpButton } from "@/components/cp/PageHeader";
import type { AuthUser } from "@shared/schema";

const inputClass =
  "h-11 w-full rounded-xl border border-cp-border bg-white px-4 text-[15px] text-cp-ink placeholder:text-cp-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cp-action";

const defaultName = (fullName: string) => {
  const first = fullName.trim().split(/\s+/)[0];
  return first ? `Consultório de ${first}` : "";
};

/** First access of an own account: one click creates the clinic on a 7-day free trial. */
export function WelcomeTrial({ user }: { user: AuthUser }) {
  const [, navigate] = useLocation();
  const [clinicName, setClinicName] = useState(defaultName(user.fullName));
  const [attends, setAttends] = useState(true);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/onboarding/start", { clinicName: clinicName.trim(), attends, acceptTerms })).json(),
    onSuccess: (data: { user: AuthUser }) => {
      queryClient.setQueryData(["/api/user"], data.user);
      queryClient.invalidateQueries();
      navigate("/");
    },
    onError: (e) => setError(errorMessage(e) || "Não foi possível criar a clínica agora. Tente de novo."),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (clinicName.trim().length < 2) return setError("Informe o nome da clínica ou consultório.");
    if (!acceptTerms) return setError("Aceite os Termos de Uso e a Política de Privacidade para continuar.");
    start.mutate();
  };

  return (
    <form onSubmit={submit} className="text-left">
      <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-cp-sage-soft">
        <Sparkles className="h-7 w-7 text-cp-ink" aria-hidden="true" />
      </span>
      <h1 className="text-2xl font-semibold text-cp-ink">Bem-vindo(a) ao ConsultaPsi</h1>
      <p className="mt-2 text-sm text-cp-muted">
        Sua clínica fica pronta em um clique, com <strong className="text-cp-ink">7 dias grátis</strong> e todos os recursos liberados. Sem cartão
        agora: você escolhe o plano até o fim do teste.
      </p>

      <label htmlFor="welcome-clinic" className="mt-6 block text-sm font-medium text-cp-ink">
        Nome da clínica ou consultório
      </label>
      <input
        id="welcome-clinic"
        className={`${inputClass} mt-1.5`}
        value={clinicName}
        onChange={(e) => setClinicName(e.target.value)}
        maxLength={120}
        autoComplete="organization"
      />
      <p className="mt-1 text-xs text-cp-muted">Aparece para os pacientes. Você pode mudar depois.</p>

      <label className="mt-5 flex items-start gap-3 text-sm text-cp-ink">
        <input type="checkbox" checked={attends} onChange={(e) => setAttends(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#2E729B]" />
        <span>Eu também atendo pacientes (cria a sua agenda de profissional)</span>
      </label>
      <label className="mt-3 flex items-start gap-3 text-sm text-cp-ink">
        <input type="checkbox" checked={acceptTerms} onChange={(e) => setAcceptTerms(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#2E729B]" />
        <span>
          Li e aceito os{" "}
          <a href="/termos" target="_blank" rel="noreferrer" className="underline">
            Termos de Uso
          </a>{" "}
          e a{" "}
          <a href="/privacidade" target="_blank" rel="noreferrer" className="underline">
            Política de Privacidade
          </a>
          .
        </span>
      </label>

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}

      <button type="submit" className={`${cpButton.primary} mt-6 w-full justify-center`} disabled={start.isPending}>
        {start.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
        Começar meu teste grátis de 7 dias
      </button>
    </form>
  );
}
