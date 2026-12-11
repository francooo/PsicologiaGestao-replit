// The confirmation card the web and the app draw for any assistant action: the server builds it,
// so a new operation needs no new screen. Stored with the proposal (agent_actions.payload.card).

export type CardRow = { label: string; value: string };

export type Card = {
  title: string;
  /** warning = undoes or cancels something (red confirm button) */
  tone: "default" | "warning";
  /** lucide icon name hint: calendar | calendar-x | calendar-clock | door | user | form | video | money | whatsapp | package */
  icon?: string;
  rows: CardRow[];
  confirmLabel: string;
  cancelLabel: string;
  /** Opened in the same click as Confirmar (e.g. the WhatsApp chat with the message ready). */
  openOnConfirm?: string;
};

const WEEKDAY = new Intl.DateTimeFormat("pt-BR", { weekday: "long", timeZone: "UTC" });
const DAY = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

/** "terça-feira, 22/12/2026" */
export function cardDate(iso: string) {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  return `${WEEKDAY.format(d)}, ${DAY.format(d)}`;
}

export const cardTime = (start: string, end?: string) => (end ? `${start.slice(0, 5)}–${end.slice(0, 5)}` : start.slice(0, 5));

/** Drops rows without a value. */
export const rows = (...list: [string, string | null | undefined | false][]): CardRow[] =>
  list.filter(([, v]) => !!v).map(([label, value]) => ({ label, value: String(value) }));
