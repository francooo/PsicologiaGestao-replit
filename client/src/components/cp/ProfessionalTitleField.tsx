import { PROFESSIONAL_TITLE_OPTIONS, type ProfessionalTitle } from "@shared/professional-title";
import { cn } from "@/lib/utils";

/** Psicóloga(o) / Psicanalista choice: how this person is called for everyone in the clinic. */
export function ProfessionalTitleField({
  value,
  onChange,
  disabled,
  hint = "É assim que a equipe e os pacientes verão o seu título.",
  labelClassName = "mb-1.5 block text-[13px] font-semibold text-cp-ink",
}: {
  value: string | null | undefined;
  onChange: (v: ProfessionalTitle) => void;
  disabled?: boolean;
  hint?: string;
  labelClassName?: string;
}) {
  const current = value === "psicanalista" ? "psicanalista" : "psicologa";
  return (
    <div>
      <span className={labelClassName} id="professional-title-label">Título profissional</span>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby="professional-title-label">
        {PROFESSIONAL_TITLE_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={current === o.value}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              "h-11 rounded-xl border px-4 text-sm font-medium transition-colors disabled:opacity-60",
              current === o.value
                ? "border-cp-action bg-cp-action-soft text-cp-action"
                : "border-cp-border bg-white text-cp-ink hover:bg-cp-hover",
            )}
            data-testid={`title-${o.value}`}
          >
            {o.label}
          </button>
        ))}
      </div>
      {hint && <p className="mt-1 text-xs text-cp-muted">{hint}</p>}
    </div>
  );
}
