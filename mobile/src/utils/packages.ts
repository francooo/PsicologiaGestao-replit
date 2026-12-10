// Copy of shared/packages.ts (the app does not import the server's shared folder): keep both in step.
// Monthly package of appointments ("Agendar pacote"): the dates of a month that fall on the chosen
// weekdays, and how the package price is split among the sessions. Shared by web, app and server.

/** Sessions in one package at most. */
export const MAX_PACKAGE_SESSIONS = 31;

export type PackageWeekday = { weekday: number; startTime: string }; // 0 = Sunday … 6 = Saturday, "HH:MM"
export type PackageItem = { date: string; startTime: string; endTime: string };

export const WEEKDAY_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] as const;
export const WEEKDAY_LETTER = ["D", "S", "T", "Q", "Q", "S", "S"] as const;
export const WEEKDAY_PLURAL = ["domingos", "segundas", "terças", "quartas", "quintas", "sextas", "sábados"] as const;
export const MONTH_NAMES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
] as const;

const pad = (n: number) => String(n).padStart(2, "0");

/** "HH:MM" + minutes -> "HH:MM" (same day; caps at 23:59). */
export function addMinutesToTime(time: string, minutes: number) {
  const [h, m] = time.split(":").map(Number);
  const total = Math.min(h * 60 + m + minutes, 23 * 60 + 59);
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

export const minutesBetween = (start: string, end: string) => {
  const [h1, m1] = start.split(":").map(Number);
  const [h2, m2] = end.split(":").map(Number);
  return h2 * 60 + m2 - (h1 * 60 + m1);
};

/** "2026-12" -> "Dezembro/2026". */
export const monthLabel = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return `${MONTH_NAMES[m - 1]}/${y}`;
};

/** Month string "YYYY-MM" shifted by `delta` months. */
export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

/** How many months after the package's month a session may still be (December -> until March). */
export const MAX_PACKAGE_MONTHS_AHEAD = 3;

/** Last date a package of `month` (YYYY-MM) may have a session on: "2026-12" -> "2027-03-31". */
export function packageLastDate(month: string) {
  const [y, m] = shiftMonth(month, MAX_PACKAGE_MONTHS_AHEAD).split("-").map(Number);
  return `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

/** "Dezembro/2026", or "Dezembro/2026 – Janeiro/2027" when the dates cross months. */
export function packageLabel(dates: string[]) {
  const months = dates.map((d) => d.slice(0, 7)).sort();
  if (!months.length) return "";
  const [first, last] = [months[0], months[months.length - 1]];
  return first === last ? monthLabel(first) : `${monthLabel(first)} – ${monthLabel(last)}`;
}

/** Weekday (0 = Sunday) of a YYYY-MM-DD date. */
export const weekdayOf = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/**
 * Every date of `month` (YYYY-MM) on the chosen weekdays, from `fromDate` on (dates already past
 * are left out). every = 2: every other week, counting from the first date of each weekday.
 */
export function expandPackageDates(opts: {
  month: string;
  weekdays: PackageWeekday[];
  durationMinutes: number;
  fromDate: string;
  every?: 1 | 2;
}): PackageItem[] {
  const [y, m] = opts.month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const seen = new Map<number, number>(); // weekday -> occurrences kept so far
  const items: PackageItem[] = [];
  for (let d = 1; d <= days; d++) {
    const date = `${y}-${pad(m)}-${pad(d)}`;
    if (date < opts.fromDate) continue;
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const rule = opts.weekdays.find((w) => w.weekday === wd);
    if (!rule) continue;
    const n = seen.get(wd) ?? 0;
    seen.set(wd, n + 1);
    if ((opts.every ?? 1) === 2 && n % 2 === 1) continue;
    items.push({ date, startTime: rule.startTime, endTime: addMinutesToTime(rule.startTime, opts.durationMinutes) });
  }
  return items;
}

/**
 * Splits the package price among the sessions in cents: each gets total / n rounded down to the
 * cent and the last one takes the leftover, so the sum is exactly the total (1000 / 3 =
 * 333.33 + 333.33 + 333.34).
 */
export function splitPackagePrice(total: number, sessions: number): number[] {
  if (!sessions || !(total > 0)) return [];
  const cents = Math.round(total * 100);
  const each = Math.floor(cents / sessions);
  return Array.from({ length: sessions }, (_, i) => (i === sessions - 1 ? cents - each * (sessions - 1) : each) / 100);
}

/** Session lengths every clinic has (minutes); clinics add their own with "+ Outra". */
export const DEFAULT_DURATIONS = [50, 60, 90] as const;
/** Extra lengths a clinic may keep. */
export const MAX_CUSTOM_DURATIONS = 8;

/** A session length the clinic may save: whole minutes from 10 to 240, in steps of 5. */
export const validDuration = (n: number) => Number.isInteger(n) && n >= 10 && n <= 240 && n % 5 === 0;

/** Default + clinic lengths (+ any other one in use), sorted, no repeats. */
export function mergeDurations(...lists: (readonly number[] | null | undefined)[]) {
  return Array.from(new Set(lists.flatMap((l) => l ?? []).filter((n) => Number.isFinite(n) && n > 0))).sort((a, b) => a - b);
}
