import { useState, type ReactNode } from "react";
import { Lock } from "lucide-react";
import { BrandLogo } from "@/components/brand/brand-logo";
import { professionalTitleLabel } from "@shared/professional-title";

/** Clinic mark: its logo, or a circle with the initial when there is none (or the image fails to load). */
function ClinicMark({ name, logoUrl }: { name: string; logoUrl?: string | null }) {
  const [broken, setBroken] = useState(false);
  if (logoUrl && !broken) {
    return <img src={logoUrl} alt={name} onError={() => setBroken(true)} className="h-12 w-auto max-w-[200px] object-contain sm:h-14" />;
  }
  return (
    <div aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-cp-action text-lg font-semibold text-white sm:h-14 sm:w-14">
      {name.trim().charAt(0).toUpperCase()}
    </div>
  );
}

/**
 * Frame for the pages patients open from a link (no sidebar, no login): the clinic's brand on top
 * (ConsultaPsi when the clinic is unknown), centered card, privacy footer.
 */
export function PublicShell({
  children,
  clinicName,
  clinicLogoUrl,
  psychologistName,
  professionalTitle,
  loading = false,
}: {
  children: ReactNode;
  clinicName?: string;
  clinicLogoUrl?: string | null;
  psychologistName?: string;
  /** psicologa | psicanalista (psychologists.professionalTitle) */
  professionalTitle?: string | null;
  /** clinic data still loading: empty header, so the ConsultaPsi logo does not flash before the clinic's */
  loading?: boolean;
}) {
  const clinic = clinicName && clinicName !== "ConsultaPsi" ? clinicName : null;
  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-cp-bg">
      <div aria-hidden="true" className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-cp-sage-soft" />
      <div aria-hidden="true" className="pointer-events-none absolute -bottom-28 -left-20 h-72 w-80 rounded-full bg-cp-lavender-soft" />

      <header className="relative px-4 pt-6">
        <div className="mx-auto flex min-h-12 max-w-xl flex-wrap items-center gap-3 sm:min-h-14">
          {loading ? null : clinic ? (
            <>
              <ClinicMark name={clinic} logoUrl={clinicLogoUrl} />
              <div className="min-w-0">
                {/* with a logo the name is secondary; without one it is the brand */}
                <p className={clinicLogoUrl ? "text-sm font-semibold text-cp-ink" : "text-lg font-semibold text-cp-ink"}>{clinic}</p>
                {psychologistName && (
                  <p className="text-xs text-cp-muted">
                    {professionalTitleLabel(professionalTitle)}: {psychologistName}
                  </p>
                )}
              </div>
            </>
          ) : (
            <div className="flex w-full flex-wrap items-center justify-between gap-3">
              <BrandLogo size="sm" />
              {psychologistName && (
                <p className="text-right text-xs text-cp-muted">
                  {professionalTitleLabel(professionalTitle)}: {psychologistName}
                </p>
              )}
            </div>
          )}
        </div>
      </header>

      <main className="relative flex-1 px-4 py-6 sm:py-8">
        <div className="mx-auto max-w-xl rounded-2xl border border-cp-divider bg-white p-6 shadow-[0_10px_40px_-20px_rgba(36,54,71,0.18)] md:p-8">
          {children}
        </div>
      </main>

      <footer className="relative space-y-1 px-4 pb-6 text-center text-xs text-cp-muted">
        <p className="flex items-center justify-center gap-1.5">
          <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Suas informações são confidenciais e usadas apenas para acompanhamento clínico.
        </p>
        {clinic && !loading && <p className="text-[11px] opacity-80">Página segura via ConsultaPsi</p>}
      </footer>
    </div>
  );
}

/** Centered icon + title + text, used for the success / error / expired states. */
export function PublicState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="space-y-3 py-10 text-center">
      <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-cp-sage-soft">{icon}</div>
      <h2 className="text-xl font-semibold text-cp-ink">{title}</h2>
      {children && <div className="mx-auto max-w-sm text-sm text-cp-muted">{children}</div>}
    </div>
  );
}
