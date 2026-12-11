import { CalendarCheck, CalendarClock, CalendarX, ClipboardList, DoorOpen, Loader2, Package, Sparkles, UserRound, Video, Wallet } from "lucide-react";
import { cpButton } from "@/components/cp/PageHeader";
import { StatusBadge } from "@/components/cp/StatusBadge";
import { WhatsAppIcon } from "@/components/cp/WhatsAppIcon";
import type { Tone } from "@/components/cp/status";
import { cn } from "@/lib/utils";
import type { AgentAction } from "./types";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  confirmed: { label: "Feito", tone: "success" },
  cancelled: { label: "Cancelado", tone: "neutral" },
  expired: { label: "Expirado", tone: "neutral" },
  failed: { label: "Não concluído", tone: "danger" },
  processing: { label: "Processando", tone: "info" },
};

const ICONS: Record<string, typeof CalendarCheck> = {
  calendar: CalendarCheck,
  "calendar-x": CalendarX,
  "calendar-clock": CalendarClock,
  door: DoorOpen,
  package: Package,
  user: UserRound,
  form: ClipboardList,
  video: Video,
  money: Wallet,
  whatsapp: WhatsAppIcon as unknown as typeof CalendarCheck,
};

/** The assistant's proposal, as the server built it (server/agent/card.ts): nothing is written until Confirmar. */
export function ActionCard({
  action,
  busy,
  onConfirm,
  onCancel,
}: {
  action: AgentAction;
  busy: "confirm" | "cancel" | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const card = action.card;
  const warning = card.tone === "warning";
  const Icon = ICONS[card.icon ?? ""] ?? Sparkles;
  const status = STATUS[action.status];

  return (
    <div className="mt-2 rounded-2xl border border-cp-divider bg-white p-3.5 shadow-sm" data-testid={`agent-action-${action.id}`}>
      <div className="flex items-center gap-2.5">
        <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-full", warning ? "bg-cp-danger-soft text-cp-danger" : "bg-cp-sage-soft text-cp-sage-ink")}>
          <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
        </span>
        <p className="flex-1 text-sm font-semibold text-cp-ink">{card.title}</p>
        {status && <StatusBadge label={status.label} tone={status.tone} />}
      </div>

      <dl className="mt-3 space-y-1.5 text-[13px]">
        {card.rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[96px_1fr] gap-2">
            <dt className="text-cp-muted">{r.label}</dt>
            <dd className="break-words text-cp-ink">{r.value}</dd>
          </div>
        ))}
      </dl>

      {action.status === "failed" && action.result?.error && <p className="mt-2 text-xs text-cp-danger">{action.result.error}</p>}

      {action.status === "pending" && (
        <div className="mt-3 flex gap-2">
          <button type="button" className={cn(cpButton.secondary, "h-9 flex-1 px-3 text-[13px]")} onClick={onCancel} disabled={!!busy}>
            {busy === "cancel" && <Loader2 className="h-4 w-4 animate-spin" />}
            {card.cancelLabel}
          </button>
          <button
            type="button"
            className={cn(cpButton.primary, "h-9 flex-1 px-3 text-[13px]", warning && "bg-cp-danger hover:bg-cp-danger/90")}
            onClick={onConfirm}
            disabled={!!busy}
          >
            {busy === "confirm" && <Loader2 className="h-4 w-4 animate-spin" />}
            {card.confirmLabel}
          </button>
        </div>
      )}
    </div>
  );
}
