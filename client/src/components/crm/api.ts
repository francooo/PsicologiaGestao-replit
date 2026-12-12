import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { CrmLeadDetailDto, CrmLeadDto, CrmMemberDto, CrmSettingsDto, CrmSummaryDto } from "@shared/crm";

// CRM de leads — data hooks. The query key's first item is the full URL (the default fetcher
// uses it as is), so every CRM key starts with "/api/crm" and crmRefresh() reloads them all.

export function crmUrl(path: string, params: Record<string, string | number | null | undefined | false> = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== false && v !== "") qs.set(k, String(v));
  const s = qs.toString();
  return `/api/crm${path}${s ? `?${s}` : ""}`;
}

/** Reloads everything the CRM shows (after any change). */
export const crmRefresh = () => queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/crm") });

export async function crmSend<T = unknown>(method: "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
  const res = await apiRequest(method, `/api/crm${path}`, body ?? {});
  return res.json();
}

/** owner: null = my own CRM; a user id = that person's CRM (clinic admin, read-only). */
export type Owner = number | null;

export const useCrmSettings = (owner: Owner) => useQuery<CrmSettingsDto>({ queryKey: [crmUrl("/settings", { owner })] });

export type LeadFilters = { q?: string; tagIds?: number[]; sourceId?: number | null; status?: string | null; overdue?: boolean; archived?: boolean };

export const useCrmLeads = (owner: Owner, pipelineId: number | null, f: LeadFilters = {}) =>
  useQuery<CrmLeadDto[]>({
    queryKey: [
      crmUrl("/leads", {
        owner,
        pipelineId,
        q: f.q?.trim(),
        tagIds: f.tagIds?.length ? f.tagIds.join(",") : null,
        sourceId: f.sourceId,
        status: f.status,
        overdue: f.overdue ? "1" : null,
        archived: f.archived ? "1" : null,
      }),
    ],
    enabled: pipelineId !== null,
  });

export const useCrmSummary = (owner: Owner, pipelineId: number | null) =>
  useQuery<CrmSummaryDto>({ queryKey: [crmUrl("/summary", { owner, pipelineId })], enabled: pipelineId !== null });

export const useCrmLead = (id: number | null) => useQuery<CrmLeadDetailDto>({ queryKey: [crmUrl(`/leads/${id}`)], enabled: id !== null });

export const useCrmMembers = (enabled: boolean) => useQuery<CrmMemberDto[]>({ queryKey: [crmUrl("/members")], enabled });

export const brl = (n: number | string | null | undefined) =>
  n === null || n === undefined || n === "" ? "" : Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** "há 3 dias", "há 5 h", "agora". */
export function since(isoDate: string, now = Date.now()) {
  const ms = now - new Date(isoDate).getTime();
  const min = Math.floor(ms / 60000);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "há 1 dia" : `há ${days} dias`;
}

export const daysSince = (isoDate: string) => Math.floor((Date.now() - new Date(isoDate).getTime()) / 86_400_000);

export function formatDateTime(isoDate: string) {
  return new Date(isoDate).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** Local "YYYY-MM-DDTHH:mm" for <input type="datetime-local">. */
export function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
