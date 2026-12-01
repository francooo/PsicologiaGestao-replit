import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { Building2, Check, CheckCircle2, ExternalLink, IdCard, Loader2, Lock, Mail, Phone, User } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { BrandLogo } from "@/components/brand/brand-logo";
import { AuthBackground } from "@/components/auth/auth-background";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ApiError } from "@/lib/api-error";
import { cn } from "@/lib/utils";
import { PLANS, PLAN_KEYS, isPlanKey, type PlanKey } from "@shared/plans";
import { formatCpfCnpj, formatPhone, isValidCpfCnpj, onlyDigits } from "@shared/documents";

const TRIAL_DAYS = 7;
const BRAND_BLUE = "#2E729B";
const inputClass =
  "h-12 w-full rounded-lg border border-[#E3E1DE] bg-white pl-11 pr-4 text-[15px] text-[#1F3347] placeholder:text-[#8A8F96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2E729B]";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });

/** After sign-up: the trial is on; the first invoice can already be paid in Asaas. */
type Done = { trialEndsAt: string | null; invoiceUrl: string | null; invoiceValue: number | null };

const day = (iso: string) => iso.split("-").reverse().join("/");

type Field = "fullName" | "email" | "password" | "clinicName" | "document" | "phone" | "acceptTerms";

function TextField({
  id,
  label,
  icon: Icon,
  error,
  hint,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { id: string; label: string; icon: typeof User; error?: string; hint?: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-[#1F3347]">
        {label}
      </label>
      <div className="relative">
        <Icon className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-[#5D6670]" aria-hidden="true" />
        <input id={id} className={cn(inputClass, error && "border-red-400")} aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined} {...props} />
      </div>
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-sm text-red-600">
          {error}
        </p>
      ) : (
        hint && <p className="mt-1.5 text-xs text-[#6B7178]">{hint}</p>
      )}
    </div>
  );
}

/** Self-service sign-up: /assinar?plano=solo|intermediario|expert — account + clinic on a free trial. */
export default function SignupPage() {
  const { user, isLoading } = useAuth();
  const search = useSearch();
  const [, navigate] = useLocation();
  const initialPlan = new URLSearchParams(search).get("plano");
  const [plan, setPlan] = useState<PlanKey>(isPlanKey(initialPlan) ? initialPlan : "intermediario");

  const [form, setForm] = useState({
    fullName: "",
    email: "",
    password: "",
    clinicName: "",
    document: "",
    phone: "",
    attends: true,
    acceptTerms: false,
    website: "",
  });
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<ReactNode>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<Done | null>(null);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const here = `/assinar?plano=${plan}`;
  const loginHref = `/auth?next=${encodeURIComponent(here)}`;
  const selected = PLANS[plan];
  const includes = useMemo(() => {
    // Cumulative list: what the plan adds on top of the cheaper ones
    const order = PLAN_KEYS.slice(0, PLAN_KEYS.indexOf(plan) + 1);
    return order.flatMap((k) => PLANS[k].highlights);
  }, [plan]);

  const validate = () => {
    const next: Partial<Record<Field, string>> = {};
    if (!user) {
      if (form.fullName.trim().length < 3) next.fullName = "Informe seu nome completo.";
      if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) next.email = "Informe um e-mail válido.";
      if (form.password.length < 8) next.password = "A senha deve ter pelo menos 8 caracteres.";
    }
    if (form.clinicName.trim().length < 2) next.clinicName = "Informe o nome da clínica ou do consultório.";
    if (!isValidCpfCnpj(form.document)) next.document = "CPF ou CNPJ inválido.";
    const phone = onlyDigits(form.phone);
    if (phone && phone.length !== 10 && phone.length !== 11) next.phone = "Celular inválido. Use DDD + número.";
    if (!form.acceptTerms) next.acceptTerms = "Aceite os Termos de Uso e a Política de Privacidade.";
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!validate()) return;
    setSubmitting(true);
    try {
      const res = await apiRequest("POST", "/api/signup", {
        plan,
        clinicName: form.clinicName.trim(),
        document: form.document,
        phone: form.phone,
        attends: form.attends,
        acceptTerms: form.acceptTerms,
        website: form.website,
        ...(user ? {} : { fullName: form.fullName.trim(), email: form.email.trim(), password: form.password }),
      });
      const data = await res.json();
      queryClient.setQueryData(["/api/user"], data.user);
      // First invoice (due on the last trial day) for those who want to pay right away
      let next: Done = { trialEndsAt: null, invoiceUrl: null, invoiceValue: null };
      try {
        const billing = await (await apiRequest("GET", "/api/billing")).json();
        next = {
          trialEndsAt: billing.accessValidUntil ?? null,
          invoiceUrl: billing.openInvoice?.invoiceUrl ?? null,
          invoiceValue: billing.openInvoice?.value ?? null,
        };
      } catch {
        // The invoice also arrives by e-mail and stays in Configurações → Assinatura
      }
      setDone(next);
    } catch (error) {
      const err = error instanceof ApiError ? error : undefined;
      const message = err?.message ?? "Não foi possível concluir o cadastro. Tente novamente.";
      if (err?.body?.code === "EMAIL_TAKEN") {
        setErrors({ email: message });
        setFormError(
          <>
            Já tem conta?{" "}
            <Link href={loginHref} className="font-medium underline">
              Entre com ela
            </Link>{" "}
            e volte aqui para criar a clínica.
          </>,
        );
      } else if (err?.field && ["fullName", "email", "password", "clinicName", "document", "phone", "acceptTerms"].includes(err.field)) {
        setErrors({ [err.field as Field]: message });
      } else {
        setFormError(message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF6F1]">
        <Loader2 className="h-8 w-8 animate-spin text-[#C9C4BD]" />
      </div>
    );
  }

  if (done) {
    return (
      <main className="relative min-h-screen overflow-hidden bg-[#FAF6F1] font-sans antialiased">
        <AuthBackground />
        <div className="relative z-10 mx-auto w-full max-w-lg px-4 py-12 sm:py-20">
          <BrandLogo size="sm" />
          <section className="mt-8 rounded-2xl bg-white px-6 py-8 shadow-[0_10px_40px_-12px_rgba(31,51,71,0.12)] sm:px-8">
            <CheckCircle2 className="h-10 w-10 text-[#5E7A55]" aria-hidden="true" />
            <h1 className="mt-4 text-[26px] font-semibold leading-tight text-[#1F3347]">Sua clínica está pronta</h1>
            <p className="mt-2 text-base text-[#6B7178]">
              Plano {selected.name}, com teste grátis{done.trialEndsAt ? ` até ${day(done.trialEndsAt)}` : ` de ${TRIAL_DAYS} dias`}. Use à vontade:
              você só paga depois.
            </p>

            {done.invoiceUrl && (
              <div className="mt-6 rounded-xl border border-[#E3E1DE] bg-[#FAF8F5] p-4">
                <p className="text-sm font-medium text-[#1F3347]">Quer deixar a assinatura paga agora?</p>
                <p className="mt-1 text-sm text-[#6B7178]">
                  Pague a primeira mensalidade{done.invoiceValue ? ` de ${brl(done.invoiceValue)}` : ""} por Pix, boleto ou cartão no Asaas.
                  Os dias de teste continuam valendo: o mês pago começa depois deles.
                </p>
                <a
                  href={done.invoiceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-[#2E729B] bg-white text-base font-medium transition-colors hover:bg-[#F3F7FA]"
                  style={{ color: BRAND_BLUE }}
                >
                  Pagar agora no Asaas
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                </a>
              </div>
            )}

            <button
              type="button"
              onClick={() => navigate("/")}
              className="mt-6 flex h-12 w-full items-center justify-center rounded-lg text-base font-medium text-white shadow-sm transition-colors hover:opacity-95"
              style={{ backgroundColor: BRAND_BLUE }}
            >
              Começar a usar
            </button>
            <p className="mt-3 text-center text-xs text-[#6B7178]">
              {done.invoiceUrl ? "Se preferir pagar depois, o link" : "O link de pagamento"} chega por e-mail e fica em Configurações → Assinatura.
            </p>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="relative min-h-screen overflow-hidden bg-[#FAF6F1] font-sans antialiased">
      <AuthBackground />
      <div className="relative z-10 mx-auto w-full max-w-5xl px-4 py-8 sm:py-12">
        <div className="mb-8 flex items-center justify-between gap-4">
          <BrandLogo size="sm" />
          {!user && (
            <p className="text-sm text-[#5D6670]">
              Já tem conta?{" "}
              <Link href={loginHref} className="font-medium hover:underline" style={{ color: BRAND_BLUE }}>
                Entrar
              </Link>
            </p>
          )}
        </div>

        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_440px]">
          {/* Plan */}
          <section>
            <h1 className="text-[28px] font-semibold leading-tight text-[#1F3347] sm:text-[34px]">Comece {TRIAL_DAYS} dias grátis</h1>
            <p className="mt-2 text-base text-[#6B7178]">
              Sem cartão de crédito. Depois do cadastro, você pode pagar a primeira mensalidade no Asaas (Pix, boleto ou cartão) ou
              deixar para o fim do teste. Cancele quando quiser.
            </p>

            <fieldset className="mt-6">
              <legend className="mb-3 text-sm font-medium text-[#1F3347]">Plano</legend>
              <div className="grid gap-3 sm:grid-cols-3">
                {PLAN_KEYS.map((key) => {
                  const p = PLANS[key];
                  const active = key === plan;
                  return (
                    <label
                      key={key}
                      className={cn(
                        "relative cursor-pointer rounded-xl border bg-white p-4 transition-colors focus-within:ring-2 focus-within:ring-[#2E729B]",
                        active ? "border-[#2E729B] shadow-[0_0_0_1px_#2E729B]" : "border-[#E3E1DE] hover:bg-[#FAF8F5]",
                      )}
                    >
                      <input type="radio" name="plan" value={key} checked={active} onChange={() => setPlan(key)} className="sr-only" />
                      <span className="block text-sm font-semibold text-[#1F3347]">{p.name}</span>
                      <span className="mt-1 block text-[22px] font-semibold text-[#1F3347]">
                        {brl(p.price)}
                        <span className="text-sm font-normal text-[#6B7178]">/mês</span>
                      </span>
                      <span className="mt-1 block text-xs text-[#6B7178]">
                        {p.maxProfessionals === null ? "Profissionais ilimitados" : p.maxProfessionals === 1 ? "1 profissional" : `Até ${p.maxProfessionals} profissionais`}
                      </span>
                      {active && <Check className="absolute right-3 top-3 h-4 w-4" style={{ color: BRAND_BLUE }} aria-hidden="true" />}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div className="mt-6 rounded-xl border border-[#E3E1DE] bg-white/70 p-5">
              <p className="text-sm font-medium text-[#1F3347]">O plano {selected.name} inclui</p>
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {includes.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-sm text-[#3E4A56]">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#5E7A55]" aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-xs text-[#6B7178]">Você pode mudar de plano depois, em Configurações → Assinatura.</p>
            </div>
          </section>

          {/* Form */}
          <section className="rounded-2xl bg-white px-6 py-8 shadow-[0_10px_40px_-12px_rgba(31,51,71,0.12)] sm:px-8">
            {user ? (
              <p className="mb-6 rounded-lg bg-[#F3F1EE] px-4 py-3 text-sm text-[#3E4A56]">
                Criando a clínica com a conta <strong>{user.email}</strong>.
              </p>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => (window.location.href = `/auth/google?next=${encodeURIComponent(here)}`)}
                  className="flex h-12 w-full items-center justify-center gap-3 rounded-lg border border-[#E3E1DE] bg-white text-base font-medium text-[#1F3347] transition-colors hover:bg-[#FAF8F5] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2E729B]"
                >
                  <svg className="h-5 w-5" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
                    <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
                    <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                    <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
                    <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
                  </svg>
                  Continuar com Google
                </button>
                <div className="my-6 flex items-center gap-4">
                  <div className="h-px flex-1 bg-[#E6E3DF]" />
                  <span className="text-xs font-medium uppercase text-[#8A8F96]">ou com e-mail</span>
                  <div className="h-px flex-1 bg-[#E6E3DF]" />
                </div>
              </>
            )}

            <form onSubmit={submit} noValidate className="space-y-4">
              {!user && (
                <>
                  <TextField id="fullName" label="Seu nome" icon={User} autoComplete="name" value={form.fullName} onChange={(e) => set("fullName", e.target.value)} error={errors.fullName} />
                  <TextField id="email" label="E-mail" icon={Mail} type="email" autoComplete="email" value={form.email} onChange={(e) => set("email", e.target.value)} error={errors.email} />
                  <TextField
                    id="password"
                    label="Senha"
                    icon={Lock}
                    type="password"
                    autoComplete="new-password"
                    value={form.password}
                    onChange={(e) => set("password", e.target.value)}
                    error={errors.password}
                    hint="Pelo menos 8 caracteres."
                  />
                </>
              )}
              <TextField
                id="clinicName"
                label="Nome da clínica ou consultório"
                icon={Building2}
                autoComplete="organization"
                value={form.clinicName}
                onChange={(e) => set("clinicName", e.target.value)}
                error={errors.clinicName}
              />
              <TextField
                id="document"
                label="CPF ou CNPJ"
                icon={IdCard}
                inputMode="numeric"
                value={form.document}
                onChange={(e) => set("document", formatCpfCnpj(e.target.value))}
                error={errors.document}
                hint="Usado só para emitir a cobrança da mensalidade."
              />
              <TextField
                id="phone"
                label="Celular (opcional)"
                icon={Phone}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={form.phone}
                onChange={(e) => set("phone", formatPhone(e.target.value))}
                error={errors.phone}
              />

              {/* Honeypot: hidden from people, filled by bots */}
              <div aria-hidden="true" className="absolute left-[-9999px] h-0 w-0 overflow-hidden">
                <label htmlFor="website">Site</label>
                <input id="website" tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => set("website", e.target.value)} />
              </div>

              <label className="flex items-start gap-3 text-sm text-[#3E4A56]">
                <input type="checkbox" checked={form.attends} onChange={(e) => set("attends", e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#2E729B]" />
                <span>Eu também atendo pacientes (cria a sua agenda de profissional)</span>
              </label>
              <div>
                <label className="flex items-start gap-3 text-sm text-[#3E4A56]">
                  <input
                    type="checkbox"
                    checked={form.acceptTerms}
                    onChange={(e) => set("acceptTerms", e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#2E729B]"
                    aria-invalid={!!errors.acceptTerms}
                  />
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
                {errors.acceptTerms && <p className="mt-1.5 text-sm text-red-600">{errors.acceptTerms}</p>}
              </div>

              {formError && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{formError}</p>}

              <button
                type="submit"
                disabled={submitting}
                className="flex h-12 w-full items-center justify-center rounded-lg text-base font-medium text-white shadow-sm transition-colors hover:opacity-95 disabled:opacity-60"
                style={{ backgroundColor: BRAND_BLUE }}
              >
                {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Começar {TRIAL_DAYS} dias grátis
              </button>
              <p className="text-center text-xs text-[#6B7178]">
                Depois do teste: {brl(selected.price)}/mês no plano {selected.name}.
              </p>
            </form>
          </section>
        </div>
      </div>
    </main>
  );
}
