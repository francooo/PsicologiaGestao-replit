import { useEffect, useMemo, useState } from "react";
import { useRoute } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Loader2, SearchX, UserPlus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { cpButton } from "@/components/cp/PageHeader";
import { InfoBanner } from "@/components/cp/fields";
import { PublicShell, PublicState } from "@/components/cp/PublicShell";
import { ApiError, apiErrorFrom } from "@/lib/api-error";
import { formatCpfCnpj, formatPhone, onlyDigits } from "@shared/documents";
import { GENDER_OPTIONS, MARITAL_OPTIONS, UF_LIST, isMinorIntake, patientIntakeSchema } from "@shared/patient-intake";
import { professionalTitleLower } from "@shared/professional-title";
import { cn } from "@/lib/utils";

type PageInfo = { clinicName: string; clinicLogoUrl: string | null; psychologistName: string; professionalTitle: string };

const empty = {
  fullName: "",
  cpf: "",
  birthDate: "",
  gender: "",
  maritalStatus: "",
  profession: "",
  phone: "",
  email: "",
  emailConfirm: "",
  cep: "",
  street: "",
  number: "",
  complement: "",
  district: "",
  city: "",
  state: "",
  emergencyContactName: "",
  emergencyContactPhone: "",
  insuranceType: "",
  insuranceName: "",
  legalGuardianName: "",
  legalGuardianCpf: "",
};
type Form = typeof empty;
type Key = keyof Form | "privacyAccepted";

// order of the fields on screen: focus goes to the first one with an error
const ORDER: Key[] = [
  "fullName", "cpf", "birthDate", "gender", "maritalStatus", "profession", "phone", "email", "emailConfirm",
  "cep", "street", "number", "complement", "district", "city", "state", "emergencyContactName", "emergencyContactPhone",
  "legalGuardianName", "legalGuardianCpf", "insuranceType", "insuranceName", "privacyAccepted",
];

const cepMask = (v: string) => onlyDigits(v).slice(0, 8).replace(/(\d{5})(\d)/, "$1-$2");
const cpfMask = (v: string) => formatCpfCnpj(onlyDigits(v).slice(0, 11));

const label = "mb-1 block text-sm font-medium text-cp-ink";
const selectCls =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cp-action";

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

/** Public self-registration form (autocadastro por link). The clinic and the psychologist come from the link. */
export default function PatientIntakePage() {
  const [, params] = useRoute("/cadastro/:token");
  const token = params?.token ?? "";
  const url = `/api/intake/${token}`;

  const [form, setForm] = useState<Form>(empty);
  const [privacy, setPrivacy] = useState(false);
  const [website, setWebsite] = useState(""); // honeypot, hidden from people
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => {
      document.head.removeChild(meta);
    };
  }, []);

  const info = useQuery<PageInfo, ApiError>({ queryKey: [url], queryFn: () => call<PageInfo>("GET", url), retry: false, enabled: !!token });
  const minor = useMemo(() => isMinorIntake(form.birthDate), [form.birthDate]);

  const clinicName = info.data?.clinicName;
  useEffect(() => {
    const previous = document.title;
    document.title = clinicName && clinicName !== "ConsultaPsi" ? `Cadastro de paciente · ${clinicName}` : "Cadastro de paciente";
    return () => {
      document.title = previous;
    };
  }, [clinicName]);

  const send = useMutation({
    mutationFn: (payload: Record<string, unknown>) => call<{ ok: boolean; firstName: string }>("POST", url, payload),
    onSuccess: (r) => setDone(r.firstName || form.fullName.split(" ")[0]),
    onError: (e: ApiError) => {
      // a field error is shown at the field; any other error in the banner above the button
      if (e.field) {
        setErrors({ [e.field as Key]: e.message });
        document.getElementById(`in-${e.field}`)?.focus();
      }
    },
  });

  const set = (k: keyof Form, mask?: (v: string) => string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const v = mask ? mask(e.target.value) : e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((er) => ({ ...er, [k]: undefined }));
  };

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const payload = { ...form, privacyAccepted: privacy };
    const parsed = patientIntakeSchema.safeParse(payload);
    if (!parsed.success) {
      const next: Partial<Record<Key, string>> = {};
      for (const issue of parsed.error.issues) {
        const k = issue.path[0] as Key;
        if (k && !next[k]) next[k] = issue.message;
      }
      setErrors(next);
      const first = ORDER.find((k) => next[k]);
      if (first) document.getElementById(`in-${first}`)?.focus();
      return;
    }
    send.mutate({ ...payload, website });
  };

  const shell = (children: React.ReactNode) => (
    <PublicShell
      loading={info.isLoading}
      clinicName={info.data?.clinicName}
      clinicLogoUrl={info.data?.clinicLogoUrl}
      psychologistName={info.data?.psychologistName}
      professionalTitle={info.data?.professionalTitle}
    >
      {children}
    </PublicShell>
  );

  if (info.isLoading) {
    return shell(
      <div className="flex justify-center py-16">
        <Loader2 className="h-8 w-8 animate-spin text-cp-action" />
      </div>,
    );
  }
  if (info.error || !info.data) {
    return shell(
      <PublicState icon={<SearchX className="h-8 w-8 text-cp-sage-ink" />} title="Link de cadastro inválido">
        Este link não está mais ativo. Peça um novo link à sua psicóloga.
      </PublicState>,
    );
  }
  if (done !== null) {
    return shell(
      <PublicState icon={<CheckCircle2 className="h-8 w-8 text-cp-success" />} title={`Cadastro enviado${done ? `, ${done}` : ""}!`}>
        Seus dados foram recebidos. Sua {professionalTitleLower(info.data.professionalTitle)} vai entrar em contato. Você já pode fechar esta página.
      </PublicState>,
    );
  }

  const err = (k: Key) => (errors[k] ? <p className="mt-1 text-xs text-cp-danger">{errors[k]}</p> : null);
  const field = (k: keyof Form, text: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, mask?: (v: string) => string) => (
    <div>
      <label className={label} htmlFor={`in-${k}`}>
        {text}
      </label>
      <Input id={`in-${k}`} value={form[k]} onChange={set(k, mask)} aria-invalid={!!errors[k]} {...props} />
      {err(k)}
    </div>
  );
  const select = (k: keyof Form, text: string, options: readonly { value: string; label: string }[]) => (
    <div>
      <label className={label} htmlFor={`in-${k}`}>
        {text}
      </label>
      <select id={`in-${k}`} className={selectCls} value={form[k]} onChange={set(k)} aria-invalid={!!errors[k]}>
        <option value="">Escolha…</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {err(k)}
    </div>
  );
  const section = (title: string, children: React.ReactNode, hint?: string) => (
    <fieldset className="space-y-3">
      <legend className="text-[15px] font-semibold text-cp-ink">{title}</legend>
      {hint && <p className="-mt-1 text-xs text-cp-muted">{hint}</p>}
      {children}
    </fieldset>
  );

  return shell(
    <form noValidate onSubmit={submit} className="space-y-6">
      <div>
        <div className="flex items-center gap-2 text-cp-action">
          <UserPlus className="h-5 w-5" />
          <span className="text-xs font-semibold uppercase tracking-wide">Cadastro de paciente</span>
        </div>
        <h1 className="mt-2 text-[22px] font-bold text-cp-ink">Seus dados</h1>
        <p className="mt-1 text-sm text-cp-muted">
          Preencha para iniciar o atendimento com {info.data.psychologistName}. Todos os campos são obrigatórios, exceto o complemento.
        </p>
      </div>

      {/* honeypot: hidden from people and screen readers */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label htmlFor="in-website">Site</label>
        <input id="in-website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>

      {section(
        "Identificação",
        <>
          {field("fullName", "Nome completo", { autoComplete: "name" })}
          <div className="grid gap-3 sm:grid-cols-2">
            {field("cpf", "CPF", { inputMode: "numeric", placeholder: "000.000.000-00" }, cpfMask)}
            {field("birthDate", "Data de nascimento", { type: "date", max: new Date().toISOString().slice(0, 10) })}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {select("gender", "Gênero", GENDER_OPTIONS)}
            {select("maritalStatus", "Estado civil", MARITAL_OPTIONS)}
          </div>
          {field("profession", "Profissão", { placeholder: "Ex.: professora, estudante, aposentado" })}
        </>,
      )}

      {section(
        "Contato",
        <>
          {field("phone", "Celular com WhatsApp", { inputMode: "tel", autoComplete: "tel", placeholder: "(51) 99999-9999" }, (v) => formatPhone(v))}
          <div className="grid gap-3 sm:grid-cols-2">
            {field("email", "E-mail", { type: "email", autoComplete: "email" })}
            {field("emailConfirm", "Repita o e-mail", { type: "email", autoComplete: "off", onPaste: (e) => e.preventDefault() })}
          </div>
        </>,
        "Os lembretes das sessões chegam por WhatsApp neste número.",
      )}

      {section(
        "Endereço",
        <>
          <div className="grid gap-3 sm:grid-cols-[160px_1fr]">
            {field("cep", "CEP", { inputMode: "numeric", autoComplete: "postal-code", placeholder: "00000-000" }, cepMask)}
            {field("street", "Rua", { autoComplete: "address-line1" })}
          </div>
          <div className="grid gap-3 sm:grid-cols-[120px_1fr]">
            {field("number", "Número")}
            {field("complement", "Complemento (opcional)", { autoComplete: "address-line2" })}
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_100px]">
            {field("district", "Bairro")}
            {field("city", "Cidade", { autoComplete: "address-level2" })}
            {select("state", "UF", UF_LIST.map((u) => ({ value: u, label: u })))}
          </div>
        </>,
      )}

      {section(
        "Contato de emergência",
        <div className="grid gap-3 sm:grid-cols-2">
          {field("emergencyContactName", "Nome completo")}
          {field("emergencyContactPhone", "Telefone", { inputMode: "tel", placeholder: "(51) 99999-9999" }, (v) => formatPhone(v))}
        </div>,
        "Uma pessoa próxima, para contato em caso de necessidade.",
      )}

      {minor &&
        section(
          "Responsável legal",
          <div className="grid gap-3 sm:grid-cols-2">
            {field("legalGuardianName", "Nome completo do responsável")}
            {field("legalGuardianCpf", "CPF do responsável", { inputMode: "numeric", placeholder: "000.000.000-00" }, cpfMask)}
          </div>,
          "Obrigatório para pacientes com menos de 18 anos.",
        )}

      {section(
        "Atendimento",
        <>
          {select("insuranceType", "Forma de atendimento", [
            { value: "particular", label: "Particular" },
            { value: "convenio", label: "Convênio" },
          ])}
          {form.insuranceType === "convenio" && field("insuranceName", "Nome do convênio")}
        </>,
      )}

      <div className="space-y-2 rounded-xl border border-cp-divider bg-cp-bg p-4">
        <label className="flex items-start gap-2 text-sm text-cp-ink" htmlFor="in-privacyAccepted">
          <Checkbox
            id="in-privacyAccepted"
            checked={privacy}
            onCheckedChange={(v) => {
              setPrivacy(v === true);
              setErrors((er) => ({ ...er, privacyAccepted: undefined }));
            }}
            className="mt-0.5"
          />
          <span>
            Li a{" "}
            <a href="/privacidade" target="_blank" rel="noopener noreferrer" className="font-medium text-cp-action underline">
              política de privacidade
            </a>{" "}
            e concordo com o uso dos meus dados para o meu atendimento.
          </span>
        </label>
        {err("privacyAccepted")}
        <p className="text-xs text-cp-muted">
          Seus dados ficam com a clínica e são usados só para o atendimento, como lembretes de sessão por WhatsApp e e-mail e emissão de recibos.
        </p>
      </div>

      {send.isError && !(send.error as ApiError).field && <InfoBanner variant="danger">{(send.error as Error).message}</InfoBanner>}

      <button type="submit" className={cn(cpButton.primary, "w-full")} disabled={send.isPending}>
        {send.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
        Enviar cadastro
      </button>
    </form>,
  );
}
