import { useEffect, useState } from "react";
import { useRoute } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, ClockAlert, FileSignature, Loader2, SearchX, ShieldOff, XCircle } from "lucide-react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { cpButton } from "@/components/cp/PageHeader";
import { InfoBanner } from "@/components/cp/fields";
import { PublicShell, PublicState } from "@/components/cp/PublicShell";
import { ApiError, apiErrorFrom } from "@/lib/api-error";
import { formatCpfCnpj } from "@shared/documents";
import { cn } from "@/lib/utils";

type ConsentPage = {
  status: "pending" | "accepted" | "declined" | "revoked" | "expired";
  clinicName: string;
  clinicLogoUrl: string | null;
  psychologistName: string;
  professionalTitle: string;
  patientFirstName: string;
  minor: boolean;
  guardianName: string | null;
  termVersion: string;
  termHash: string;
  term: { header: string; sections: { title: string; body: string }[]; declaration: string };
  respondedAt: string | null;
  signerName: string | null;
  revokedAt: string | null;
};

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw apiErrorFrom(res.status, text, res.statusText);
  return JSON.parse(text) as T;
}

const when = (d: string | null) => (d ? format(new Date(d), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR }) : "");

/** Public page of the transcription consent (IA no atendimento, fase 2): read, accept/decline, revoke. */
export default function ConsentPage() {
  const [, params] = useRoute("/consentimento/:token");
  const token = params?.token ?? "";
  const url = `/api/consent/${token}`;

  const [name, setName] = useState("");
  const [cpf, setCpf] = useState("");
  const [agree, setAgree] = useState(false);
  const [fieldError, setFieldError] = useState<{ field?: string; message: string } | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [wantsDeletion, setWantsDeletion] = useState(false);

  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, []);

  const { data, isLoading, error, refetch } = useQuery<ConsentPage, ApiError>({
    queryKey: [url],
    queryFn: () => call<ConsentPage>("GET", url),
    retry: false,
    enabled: !!token,
  });

  const answer = useMutation({
    mutationFn: (decision: "accept" | "decline") =>
      call("POST", url, decision === "accept" ? { decision, signerName: name, signerCpf: cpf, agree } : { decision }),
    onSuccess: () => {
      setFieldError(null);
      refetch();
    },
    onError: (e: ApiError) => setFieldError({ field: e.field, message: e.message }),
  });

  const revoke = useMutation({
    mutationFn: () => call("POST", `${url}/revoke`, { wantsDeletion }),
    onSuccess: () => {
      setRevoking(false);
      refetch();
    },
  });

  const shell = (children: React.ReactNode) => (
    <PublicShell loading={isLoading} clinicName={data?.clinicName} clinicLogoUrl={data?.clinicLogoUrl} psychologistName={data?.psychologistName} professionalTitle={data?.professionalTitle}>
      {children}
    </PublicShell>
  );

  if (isLoading) {
    return shell(
      <div className="flex justify-center py-16">
        <Loader2 className="h-8 w-8 animate-spin text-cp-action" />
      </div>,
    );
  }
  if (error?.status === 410) {
    return shell(
      <PublicState icon={<ClockAlert className="h-8 w-8 text-cp-warning" />} title="Este link expirou">
        Peça um novo link à profissional que te atende.
      </PublicState>,
    );
  }
  if (error || !data) {
    return shell(
      <PublicState icon={<SearchX className="h-8 w-8 text-cp-sage-ink" />} title="Termo não encontrado">
        O link pode estar incompleto. Confira se copiou o endereço inteiro.
      </PublicState>,
    );
  }

  const signer = data.minor ? "responsável legal" : "paciente";

  if (data.status === "declined") {
    return shell(
      <PublicState icon={<XCircle className="h-8 w-8 text-cp-muted" />} title="Você não autorizou a transcrição">
        Sua resposta foi registrada em {when(data.respondedAt)}. As sessões seguem normalmente, sem transcrição. Se mudar de ideia, peça um novo link à profissional.
      </PublicState>,
    );
  }

  if (data.status === "revoked") {
    return shell(
      <PublicState icon={<ShieldOff className="h-8 w-8 text-cp-muted" />} title="Autorização revogada">
        A autorização foi revogada em {when(data.revokedAt)}. Nenhuma nova sessão será transcrita.
      </PublicState>,
    );
  }

  if (data.status === "accepted") {
    return shell(
      <div className="space-y-5">
        <PublicState icon={<CheckCircle2 className="h-8 w-8 text-cp-success" />} title="Autorização registrada">
          Obrigada, {data.signerName?.split(" ")[0]}. A transcrição das sessões online foi autorizada.
        </PublicState>
        <div className="rounded-xl border border-cp-divider bg-cp-bg p-4 text-sm text-cp-ink">
          <p className="font-semibold">Comprovante</p>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
            <dt className="text-cp-muted">Assinado por</dt>
            <dd>{data.signerName} ({signer})</dd>
            <dt className="text-cp-muted">Data e hora</dt>
            <dd>{when(data.respondedAt)}</dd>
            <dt className="text-cp-muted">Versão do termo</dt>
            <dd>{data.termVersion}</dd>
            <dt className="text-cp-muted">Código</dt>
            <dd className="break-all font-mono text-[11px]">{data.termHash.slice(0, 16)}</dd>
          </dl>
          <p className="mt-3 text-xs text-cp-muted">Guarde este link: por ele você pode revogar a autorização quando quiser.</p>
        </div>
        {!revoking ? (
          <button type="button" className={cn(cpButton.secondary, "w-full")} onClick={() => setRevoking(true)}>
            Revogar autorização
          </button>
        ) : (
          <div className="space-y-3 rounded-xl border border-cp-danger/30 bg-cp-danger-soft p-4">
            <p className="text-sm font-semibold text-cp-ink">Revogar a autorização?</p>
            <p className="text-sm text-cp-muted">Nenhuma nova sessão será transcrita. O atendimento continua normalmente.</p>
            <label className="flex items-start gap-2 text-sm text-cp-ink">
              <Checkbox checked={wantsDeletion} onCheckedChange={(v) => setWantsDeletion(v === true)} className="mt-0.5" />
              Quero também que as transcrições já feitas sejam apagadas.
            </label>
            {revoke.isError && <p className="text-sm text-cp-danger">{(revoke.error as Error).message}</p>}
            <div className="flex gap-2">
              <button type="button" className={cn(cpButton.secondary, "flex-1")} onClick={() => setRevoking(false)}>
                Voltar
              </button>
              <button type="button" className={cn(cpButton.primary, "flex-1 bg-cp-danger hover:bg-cp-danger/90")} disabled={revoke.isPending} onClick={() => revoke.mutate()}>
                {revoke.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
                Revogar
              </button>
            </div>
          </div>
        )}
      </div>,
    );
  }

  // pending: the term itself
  const err = (f: string) => (fieldError?.field === f ? fieldError.message : null);
  return shell(
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2 text-cp-action">
          <FileSignature className="h-5 w-5" />
          <span className="text-xs font-semibold uppercase tracking-wide">Termo de consentimento</span>
        </div>
        <h1 className="mt-2 text-[22px] font-bold text-cp-ink">Transcrição das sessões online</h1>
        <p className="mt-1 text-sm text-cp-muted">
          {data.minor ? (
            <>Este termo é sobre as sessões de <strong>{data.patientFirstName}</strong> e deve ser respondido pelo(a) responsável legal.</>
          ) : (
            <>Olá, <strong>{data.patientFirstName}</strong>! Leia com calma. A autorização é opcional.</>
          )}
        </p>
      </div>

      <div className="space-y-4">
        {data.term.sections.map((s) => (
          <section key={s.title}>
            <h2 className="text-[15px] font-semibold text-cp-ink">{s.title}</h2>
            <p className="mt-1 text-sm leading-relaxed text-cp-muted">{s.body}</p>
          </section>
        ))}
      </div>

      <div className="space-y-4 rounded-xl border border-cp-divider bg-cp-bg p-4">
        <div>
          <label className="mb-1 block text-sm font-medium text-cp-ink" htmlFor="signer-name">
            Nome completo do(a) {signer}
          </label>
          <Input id="signer-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" aria-invalid={!!err("signerName")} />
          {err("signerName") && <p className="mt-1 text-xs text-cp-danger">{err("signerName")}</p>}
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-cp-ink" htmlFor="signer-cpf">
            CPF do(a) {signer}
          </label>
          <Input
            id="signer-cpf"
            inputMode="numeric"
            value={cpf}
            onChange={(e) => setCpf(formatCpfCnpj(e.target.value.replace(/\D/g, "").slice(0, 11)))}
            aria-invalid={!!err("signerCpf")}
          />
          {err("signerCpf") && <p className="mt-1 text-xs text-cp-danger">{err("signerCpf")}</p>}
        </div>
        <label className="flex items-start gap-2 text-sm text-cp-ink">
          <Checkbox checked={agree} onCheckedChange={(v) => setAgree(v === true)} className="mt-0.5" />
          {data.term.declaration}
        </label>
        {err("agree") && <p className="text-xs text-cp-danger">{err("agree")}</p>}
        {fieldError && !fieldError.field && (
          <InfoBanner variant="danger">{fieldError.message}</InfoBanner>
        )}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <button type="button" className={cn(cpButton.secondary, "sm:flex-1")} disabled={answer.isPending} onClick={() => answer.mutate("decline")}>
          Não autorizo
        </button>
        <button
          type="button"
          className={cn(cpButton.primary, "sm:flex-1")}
          disabled={answer.isPending || !agree}
          onClick={() => answer.mutate("accept")}
        >
          {answer.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          Autorizo
        </button>
      </div>
      <p className="text-center text-xs text-cp-muted">Versão {data.termVersion}. Ao responder, registramos data, hora e o endereço de rede para comprovação.</p>
    </div>,
  );
}
