import type { ReactNode } from "react";
import { MODALITIES, MODALITY_LABEL, type CrmFieldDto, type CrmLeadDto, type CrmSettingsDto } from "@shared/crm";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TagSelector } from "./bits";
import { cn } from "@/lib/utils";

// The lead's editable data (fixed fields + the user's custom fields), shared by "Novo lead"
// and the "Dados" tab of the lead sheet.

export type LeadFormValues = {
  name: string;
  phone: string;
  email: string;
  sourceId: number | null;
  interest: string;
  modality: string | null;
  estimatedValue: string;
  tagIds: number[];
  customValues: Record<string, unknown>;
};

export const emptyLead = (): LeadFormValues => ({
  name: "",
  phone: "",
  email: "",
  sourceId: null,
  interest: "",
  modality: null,
  estimatedValue: "",
  tagIds: [],
  customValues: {},
});

export const leadToForm = (l: CrmLeadDto): LeadFormValues => ({
  name: l.name,
  phone: l.phone ?? "",
  email: l.email ?? "",
  sourceId: l.sourceId,
  interest: l.interest ?? "",
  modality: l.modality,
  estimatedValue: l.estimatedValue ? String(Number(l.estimatedValue)).replace(".", ",") : "",
  tagIds: l.tagIds,
  customValues: l.customValues ?? {},
});

/** Body for POST/PATCH /api/crm/leads. */
export function formToBody(v: LeadFormValues) {
  const value = v.estimatedValue.trim() ? Number(v.estimatedValue.replace(/\./g, "").replace(",", ".")) : null;
  return {
    name: v.name,
    phone: v.phone || null,
    email: v.email || null,
    sourceId: v.sourceId,
    interest: v.interest || null,
    modality: v.modality,
    estimatedValue: value !== null && Number.isFinite(value) ? value : null,
    tagIds: v.tagIds,
    customValues: v.customValues,
  };
}

export function FieldShell({ label, error, children, className, htmlFor }: { label: string; error?: string; children: ReactNode; className?: string; htmlFor?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor} className="text-[13px] font-medium text-cp-ink">
        {label}
      </Label>
      {children}
      {error && <p className="text-[13px] text-cp-danger">{error}</p>}
    </div>
  );
}

const NONE = "__none__";

export function LeadFields({
  value,
  onChange,
  settings,
  pipelineId,
  errors = {},
  disabled,
}: {
  value: LeadFormValues;
  onChange: (v: LeadFormValues) => void;
  settings: CrmSettingsDto;
  pipelineId: number;
  errors?: Record<string, string>;
  disabled?: boolean;
}) {
  const set = <K extends keyof LeadFormValues>(k: K, v: LeadFormValues[K]) => onChange({ ...value, [k]: v });
  const sources = settings.options.filter((o) => o.type === "source" && (!o.archivedAt || o.id === value.sourceId));
  const fields = settings.fields.filter((f) => !f.archivedAt && (f.pipelineId === null || f.pipelineId === pipelineId));

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <FieldShell label="Nome *" error={errors.name} className="sm:col-span-2" htmlFor="crm-name">
        <Input id="crm-name" value={value.name} onChange={(e) => set("name", e.target.value)} disabled={disabled} maxLength={80} autoComplete="off" />
      </FieldShell>
      <FieldShell label="WhatsApp / telefone" error={errors.phone} htmlFor="crm-phone">
        <Input id="crm-phone" value={value.phone} onChange={(e) => set("phone", e.target.value)} disabled={disabled} inputMode="tel" placeholder="(51) 99999-9999" maxLength={30} />
      </FieldShell>
      <FieldShell label="E-mail" error={errors.email} htmlFor="crm-email">
        <Input id="crm-email" type="email" value={value.email} onChange={(e) => set("email", e.target.value)} disabled={disabled} maxLength={120} />
      </FieldShell>
      <FieldShell label="Origem" error={errors.sourceId}>
        <Select value={value.sourceId ? String(value.sourceId) : NONE} onValueChange={(v) => set("sourceId", v === NONE ? null : Number(v))} disabled={disabled}>
          <SelectTrigger>
            <SelectValue placeholder="De onde veio" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Não informada</SelectItem>
            {sources.map((o) => (
              <SelectItem key={o.id} value={String(o.id)}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldShell>
      <FieldShell label="Modalidade" error={errors.modality}>
        <Select value={value.modality ?? NONE} onValueChange={(v) => set("modality", v === NONE ? null : v)} disabled={disabled}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Não informada</SelectItem>
            {MODALITIES.map((m) => (
              <SelectItem key={m} value={m}>
                {MODALITY_LABEL[m]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldShell>
      <FieldShell label="O que procura" error={errors.interest} className="sm:col-span-2" htmlFor="crm-interest">
        <Input
          id="crm-interest"
          value={value.interest}
          onChange={(e) => set("interest", e.target.value)}
          disabled={disabled}
          maxLength={500}
          placeholder="Ex.: terapia individual, horário à noite"
        />
      </FieldShell>
      <FieldShell label="Valor estimado (R$)" error={errors.estimatedValue} htmlFor="crm-value">
        <Input
          id="crm-value"
          value={value.estimatedValue}
          onChange={(e) => set("estimatedValue", e.target.value.replace(/[^\d,.]/g, ""))}
          disabled={disabled}
          inputMode="decimal"
          placeholder="Ex.: 200,00"
        />
      </FieldShell>
      <div className="sm:col-span-2">
        <FieldShell label="Tags" error={errors.tagIds}>
          <TagSelector tags={settings.tags} value={value.tagIds} onChange={(ids) => set("tagIds", ids)} disabled={disabled} />
        </FieldShell>
      </div>
      {fields.map((f) => (
        <CustomFieldInput
          key={f.id}
          field={f}
          value={value.customValues[String(f.id)]}
          onChange={(v) => set("customValues", { ...value.customValues, [String(f.id)]: v })}
          error={errors[`custom.${f.id}`]}
          disabled={disabled}
        />
      ))}
    </div>
  );
}

export function CustomFieldInput({
  field,
  value,
  onChange,
  error,
  disabled,
}: {
  field: CrmFieldDto;
  value: unknown;
  onChange: (v: unknown) => void;
  error?: string;
  disabled?: boolean;
}) {
  const label = `${field.label}${field.required ? " *" : ""}`;
  const idAttr = `crm-field-${field.id}`;
  const wide = field.type === "textarea" || field.type === "multiselect";
  const str = value === undefined || value === null ? "" : String(value);

  let input: ReactNode;
  switch (field.type) {
    case "textarea":
      input = <Textarea id={idAttr} value={str} onChange={(e) => onChange(e.target.value)} disabled={disabled} rows={3} maxLength={2000} />;
      break;
    case "number":
    case "money":
      input = (
        <Input
          id={idAttr}
          value={str}
          onChange={(e) => onChange(e.target.value.replace(field.type === "money" ? /[^\d,.]/g : /[^\d,.-]/g, ""))}
          disabled={disabled}
          inputMode="decimal"
          placeholder={field.type === "money" ? "0,00" : undefined}
        />
      );
      break;
    case "date":
      input = <Input id={idAttr} type="date" value={str} onChange={(e) => onChange(e.target.value)} disabled={disabled} />;
      break;
    case "select":
      input = (
        <Select value={str || NONE} onValueChange={(v) => onChange(v === NONE ? null : v)} disabled={disabled}>
          <SelectTrigger id={idAttr}>
            <SelectValue placeholder="Escolha" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>—</SelectItem>
            {field.options.map((o) => (
              <SelectItem key={o} value={o}>
                {o}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
      break;
    case "multiselect": {
      const list = Array.isArray(value) ? (value as string[]) : [];
      input = (
        <div className="flex flex-wrap gap-1.5">
          {field.options.map((o) => {
            const on = list.includes(o);
            return (
              <button
                key={o}
                type="button"
                disabled={disabled}
                aria-pressed={on}
                onClick={() => onChange(on ? list.filter((x) => x !== o) : [...list, o])}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[13px]",
                  on ? "border-transparent bg-cp-action-soft font-medium text-cp-action" : "border-cp-border bg-white text-cp-muted hover:bg-cp-hover",
                )}
              >
                {o}
              </button>
            );
          })}
        </div>
      );
      break;
    }
    case "boolean":
      input = (
        <div className="flex h-10 items-center gap-2">
          <Switch id={idAttr} checked={value === true} onCheckedChange={(c) => onChange(c)} disabled={disabled} />
          <span className="text-[14px] text-cp-muted">{value === true ? "Sim" : "Não"}</span>
        </div>
      );
      break;
    default:
      input = <Input id={idAttr} value={str} onChange={(e) => onChange(e.target.value)} disabled={disabled} maxLength={2000} />;
  }

  return (
    <FieldShell label={label} error={error} className={wide ? "sm:col-span-2" : undefined} htmlFor={idAttr}>
      {input}
    </FieldShell>
  );
}

/** Custom value as text for the card / list. */
export function customValueText(field: CrmFieldDto, value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  if (field.type === "boolean") return value === true ? "Sim" : "Não";
  if (field.type === "money") return Number(value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  if (field.type === "date") return new Date(`${value}T12:00:00`).toLocaleDateString("pt-BR");
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}
