import { Check, ChevronDown, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CRM_TONES, type CrmTagDto, type CrmTone } from "@shared/crm";
import { toneClasses } from "@/components/cp/status";
import { cn } from "@/lib/utils";

// Small CRM pieces: colour dots, the colour picker and tag chips.

export const TONE_LABEL: Record<CrmTone, string> = {
  info: "Azul",
  lavender: "Lilás",
  sage: "Verde-sálvia",
  sand: "Areia",
  success: "Verde",
  warning: "Laranja",
  danger: "Vermelho",
  neutral: "Cinza",
};

export function ToneDot({ tone, className }: { tone: CrmTone; className?: string }) {
  return <span aria-hidden className={cn("inline-block h-2.5 w-2.5 shrink-0 rounded-full", toneClasses[tone]?.dot ?? "bg-cp-subtle", className)} />;
}

/** Colour picker from the app palette (Tone) — no free hex, so everything stays readable. */
export function ToneSwatchPicker({ value, onChange, disabled }: { value: CrmTone; onChange: (t: CrmTone) => void; disabled?: boolean }) {
  return (
    <div role="radiogroup" aria-label="Cor" className="flex flex-wrap gap-1.5">
      {CRM_TONES.map((t) => (
        <button
          key={t}
          type="button"
          role="radio"
          aria-checked={value === t}
          aria-label={TONE_LABEL[t]}
          title={TONE_LABEL[t]}
          disabled={disabled}
          onClick={() => onChange(t)}
          className={cn(
            "flex h-7 w-7 items-center justify-center rounded-full border-2 transition",
            toneClasses[t].badge,
            value === t ? "border-cp-ink" : "border-transparent hover:border-cp-border",
          )}
        >
          {value === t ? <Check className="h-3.5 w-3.5" /> : <ToneDot tone={t} />}
        </button>
      ))}
    </div>
  );
}

/** Compact colour choice for list rows: a small button that opens the palette. */
export function ToneMenu({ value, onChange, disabled, label = "Cor" }: { value: CrmTone; onChange: (t: CrmTone) => void; disabled?: boolean; label?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${label}: ${TONE_LABEL[value]}`}
          title={`${label}: ${TONE_LABEL[value]}`}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-cp-border bg-white px-2.5 text-[13px] text-cp-ink hover:bg-cp-hover disabled:opacity-50"
        >
          <ToneDot tone={value} className="h-3 w-3" />
          <span className="hidden sm:inline">{TONE_LABEL[value]}</span>
          <ChevronDown className="h-3.5 w-3.5 text-cp-muted" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-3" align="start">
        <ToneSwatchPicker value={value} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

export function TagChip({ tag, onRemove, className }: { tag: Pick<CrmTagDto, "name" | "tone">; onRemove?: () => void; className?: string }) {
  return (
    <span className={cn("inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium", toneClasses[tag.tone]?.badge, className)}>
      <span className="truncate">{tag.name}</span>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Tirar a tag ${tag.name}`} className="rounded-full hover:opacity-70">
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

/** Toggle chips for choosing tags (active ones only; archived ones still show if already chosen). */
export function TagSelector({ tags, value, onChange, disabled }: { tags: CrmTagDto[]; value: number[]; onChange: (ids: number[]) => void; disabled?: boolean }) {
  const visible = tags.filter((t) => !t.archivedAt || value.includes(t.id));
  if (visible.length === 0) return <p className="text-[13px] text-cp-muted">Nenhuma tag criada. Crie em Configurações do CRM.</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {visible.map((t) => {
        const on = value.includes(t.id);
        return (
          <button
            key={t.id}
            type="button"
            disabled={disabled}
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== t.id) : [...value, t.id])}
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[13px] transition",
              on ? cn(toneClasses[t.tone].badge, "border-transparent font-medium") : "border-cp-border bg-white text-cp-muted hover:bg-cp-hover",
            )}
          >
            {on ? <Check className="h-3 w-3" /> : <ToneDot tone={t.tone} />}
            {t.name}
          </button>
        );
      })}
    </div>
  );
}
