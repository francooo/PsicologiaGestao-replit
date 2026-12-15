import { z } from "zod";
import { formatCpfCnpj, formatPhone, isValidCpf, onlyDigits } from "./documents";
import { toWhatsAppNumber } from "./whatsapp-message";

// Autocadastro do paciente por link: one schema for the public form (web) and the server.
// Every field is required (the guardian only for minors); the clinic and the psychologist come
// from the link, never from the form. Values are normalized to the format the staff screens use.

export const GENDER_OPTIONS = [
  { value: "feminino", label: "Feminino" },
  { value: "masculino", label: "Masculino" },
  { value: "outro", label: "Outro" },
  { value: "prefiro não informar", label: "Prefiro não informar" },
] as const;

export const MARITAL_OPTIONS = [
  { value: "solteiro", label: "Solteiro(a)" },
  { value: "casado", label: "Casado(a)" },
  { value: "união estável", label: "União estável" },
  { value: "divorciado", label: "Divorciado(a)" },
  { value: "viúvo", label: "Viúvo(a)" },
] as const;

export const UF_LIST = [
  "AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR",
  "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO",
] as const;

// letters of any language, spaces, apostrophe, dot and hyphen (RegExp: the "u" flag literal needs ES6 target)
const NAME_CHARS = new RegExp("^[\\p{L}' .-]+$", "u");
const collapse = (s: string) => s.replace(/\s+/g, " ").trim();
const text = (label: string, min: number, max: number) =>
  z
    .string({ required_error: `Informe ${label}.` })
    .transform(collapse)
    .refine((v) => v.length >= min, `Informe ${label}.`)
    .refine((v) => v.length <= max, `Use até ${max} caracteres.`);

const fullName = (label: string) =>
  text(label, 5, 120)
    .refine((v) => v.split(" ").length >= 2, "Informe nome e sobrenome.")
    .refine((v) => NAME_CHARS.test(v), "Use só letras no nome.");

const cpf = z
  .string({ required_error: "Informe o CPF." })
  .refine(isValidCpf, "CPF inválido.")
  .transform((v) => formatCpfCnpj(onlyDigits(v)));

/** mobile: 11 digits with the 9 (the WhatsApp reminders go to it); otherwise a landline is fine too. */
const phone = (label: string, mobile = false) =>
  z
    .string({ required_error: `Informe ${label}.` })
    .refine((v) => {
      const d = onlyDigits(v);
      if (mobile) return d.length === 11 && d[2] === "9" && !!toWhatsAppNumber(d);
      return (d.length === 10 || d.length === 11) && !!toWhatsAppNumber(d);
    }, mobile ? `Informe ${label} com DDD e o 9 na frente.` : `Informe ${label} com DDD.`)
    .transform((v) => formatPhone(onlyDigits(v)));

/** Age in full years on `today` for a "YYYY-MM-DD" date. */
export function ageOn(birthDate: string, today = new Date()) {
  const [y, m, d] = birthDate.split("-").map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age--;
  return age;
}

const birthDate = z
  .string({ required_error: "Informe a data de nascimento." })
  .refine((v) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const [y, m, d] = v.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return false;
    const age = ageOn(v);
    return dt.getTime() <= Date.now() && age >= 0 && age <= 120;
  }, "Data de nascimento inválida.");

export const patientIntakeSchema = z
  .object({
    fullName: fullName("o nome completo"),
    cpf,
    birthDate,
    gender: z.enum(GENDER_OPTIONS.map((o) => o.value) as [string, ...string[]], { errorMap: () => ({ message: "Escolha uma opção." }) }),
    maritalStatus: z.enum(MARITAL_OPTIONS.map((o) => o.value) as [string, ...string[]], { errorMap: () => ({ message: "Escolha uma opção." }) }),
    profession: text("a profissão (ou estudante, aposentado...)", 2, 80),
    phone: phone("o celular", true),
    email: z
      .string({ required_error: "Informe o e-mail." })
      .transform((v) => v.trim().toLowerCase())
      .pipe(z.string().email("E-mail inválido.").max(120, "E-mail muito longo.")),
    emailConfirm: z.string({ required_error: "Repita o e-mail." }).transform((v) => v.trim().toLowerCase()),
    cep: z
      .string({ required_error: "Informe o CEP." })
      .refine((v) => onlyDigits(v).length === 8, "CEP inválido.")
      .transform((v) => onlyDigits(v).replace(/(\d{5})(\d{3})/, "$1-$2")),
    street: text("a rua", 3, 120),
    number: text("o número (ou s/n)", 1, 10),
    complement: z.string().max(60, "Use até 60 caracteres.").optional().transform((v) => collapse(v ?? "")),
    district: text("o bairro", 2, 60),
    city: text("a cidade", 2, 60),
    state: z.enum(UF_LIST, { errorMap: () => ({ message: "Escolha o estado." }) }),
    emergencyContactName: fullName("o nome do contato de emergência"),
    emergencyContactPhone: phone("o telefone do contato de emergência"),
    insuranceType: z.enum(["particular", "convenio"], { errorMap: () => ({ message: "Escolha uma opção." }) }),
    insuranceName: z.string().max(80, "Use até 80 caracteres.").optional().transform((v) => collapse(v ?? "")),
    legalGuardianName: z.string().max(120).optional().transform((v) => collapse(v ?? "")),
    legalGuardianCpf: z.string().max(20).optional().transform((v) => onlyDigits(v)),
    privacyAccepted: z.literal(true, { errorMap: () => ({ message: "É preciso aceitar a política de privacidade." }) }),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.email !== v.emailConfirm) ctx.addIssue({ code: "custom", path: ["emailConfirm"], message: "Os e-mails não são iguais." });
    if (onlyDigits(v.emergencyContactPhone) === onlyDigits(v.phone)) {
      ctx.addIssue({ code: "custom", path: ["emergencyContactPhone"], message: "Use o telefone de outra pessoa." });
    }
    if (v.insuranceType === "convenio" && v.insuranceName.length < 2) {
      ctx.addIssue({ code: "custom", path: ["insuranceName"], message: "Informe o nome do convênio." });
    }
    const minor = /^\d{4}-\d{2}-\d{2}$/.test(v.birthDate) && ageOn(v.birthDate) < 18;
    if (minor) {
      const name = v.legalGuardianName;
      if (name.length < 5 || name.split(" ").length < 2) {
        ctx.addIssue({ code: "custom", path: ["legalGuardianName"], message: "Informe o nome completo do responsável." });
      }
      if (!isValidCpf(v.legalGuardianCpf)) ctx.addIssue({ code: "custom", path: ["legalGuardianCpf"], message: "CPF do responsável inválido." });
      else if (v.legalGuardianCpf === onlyDigits(v.cpf)) {
        ctx.addIssue({ code: "custom", path: ["legalGuardianCpf"], message: "O CPF do responsável deve ser diferente do paciente." });
      }
    }
  });

export type PatientIntakeInput = z.input<typeof patientIntakeSchema>;
export type PatientIntake = z.output<typeof patientIntakeSchema>;

export const isMinorIntake = (birthDate: string) => /^\d{4}-\d{2}-\d{2}$/.test(birthDate) && ageOn(birthDate) < 18;

/** The patient row fields (same shape the staff form saves). */
export function intakeToPatient(v: PatientIntake) {
  const minor = isMinorIntake(v.birthDate);
  const address = [
    `${v.street}, ${v.number}${v.complement ? ` - ${v.complement}` : ""}`,
    v.district,
    `${v.city}/${v.state}`,
    `CEP ${v.cep}`,
  ].join(", ");
  return {
    fullName: v.fullName,
    cpf: v.cpf,
    birthDate: v.birthDate,
    gender: v.gender,
    maritalStatus: v.maritalStatus,
    profession: v.profession,
    address,
    phone: v.phone,
    email: v.email,
    emergencyContactName: v.emergencyContactName,
    emergencyContactPhone: v.emergencyContactPhone,
    insuranceProvider: v.insuranceType === "particular" ? "Particular" : v.insuranceName,
    legalGuardianName: minor ? v.legalGuardianName : null,
    legalGuardianCpf: minor ? formatCpfCnpj(v.legalGuardianCpf) : null,
    status: "active",
  };
}
