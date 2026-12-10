import type { QueryClient } from "@tanstack/react-query";

/**
 * The active clinic lives in the server session, shared by every tab of the browser. A tab
 * that still shows clinic A after another tab entered clinic B would read and SAVE in B.
 *
 * Every /api request says which clinic this screen shows (X-Company-Id). The server answers
 * 409 COMPANY_CHANGED, before running the route, when it differs from the session's clinic;
 * then this tab reloads on the right clinic and CompanyChangedNotice explains what happened.
 * A BroadcastChannel also tells the other tabs right away when one of them switches.
 */

export const COMPANY_HEADER = "X-Company-Id";
export const COMPANY_CHANGED_KEY = "cp:company-changed";
const CHANNEL_NAME = "cp-company";

export type CompanyChangedNote = {
  now: string | null;
  previousId: number | null;
  previousName: string | null;
};

type ActiveCompany = { id: number; name: string } | null | undefined;

let client: QueryClient | null = null;
let channel: BroadcastChannel | null = null;
let reloading = false;

function shownCompany(): ActiveCompany {
  const user = client?.getQueryData<{ activeCompany?: ActiveCompany } | null>(["/api/user"]);
  return user?.activeCompany ?? null;
}

/** Same-origin /api/... request (absolute URLs to other hosts are left alone). */
function isOwnApi(input: RequestInfo | URL) {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    const url = new URL(raw, window.location.origin);
    return url.origin === window.location.origin && url.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

/** Saves the notice for after the reload and reloads once, however many requests failed. */
function reloadOnActiveCompany(note: CompanyChangedNote) {
  if (reloading) return;
  reloading = true;
  try {
    sessionStorage.setItem(COMPANY_CHANGED_KEY, JSON.stringify(note));
  } catch {
    // private mode without storage: reload anyway, just without the notice
  }
  window.location.reload();
}

export function installCompanyGuard(queryClient: QueryClient) {
  if (client) return;
  client = queryClient;

  const originalFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const company = shownCompany();
    if (!company || !isOwnApi(input)) return originalFetch(input, init);

    // Keep the caller's headers (object, array, Headers or the Request's own) and add ours
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has(COMPANY_HEADER)) headers.set(COMPANY_HEADER, String(company.id));

    const res = await originalFetch(input, { ...init, headers });

    if (res.status === 409) {
      const body = await res.clone().json().catch(() => null);
      if (body?.code === "COMPANY_CHANGED") {
        reloadOnActiveCompany({
          now: body.activeCompanyName ?? null,
          previousId: company.id,
          previousName: company.name,
        });
      }
    }
    return res;
  };

  if (typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent<{ companyId?: number; companyName?: string }>) => {
      const company = shownCompany();
      const { companyId, companyName } = event.data ?? {};
      if (!company || !companyId || companyId === company.id) return;
      reloadOnActiveCompany({ now: companyName ?? null, previousId: company.id, previousName: company.name });
    };
  }
}

/** Called by the tab that switched clinic, so the other tabs reload right away. */
export function announceCompanySwitch(companyId: number, companyName?: string | null) {
  channel?.postMessage({ companyId, companyName: companyName ?? undefined });
}

/** Reads and clears the notice saved before the reload. */
export function takeCompanyChangedNote(): CompanyChangedNote | null {
  try {
    const raw = sessionStorage.getItem(COMPANY_CHANGED_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(COMPANY_CHANGED_KEY);
    return JSON.parse(raw) as CompanyChangedNote;
  } catch {
    return null;
  }
}
