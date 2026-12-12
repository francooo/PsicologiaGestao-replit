import { useQuery, type QueryClient } from '@tanstack/react-query';

import { api, ApiError } from './client';
import { toast } from '@/utils/toast';
import type { CrmLead, CrmLeadDetail, CrmSettings, CrmSummary } from '@/utils/crm';

// CRM de leads (the app shows the user's own CRM; settings are edited on the web).

export const crmKeys = {
  settings: ['/api/crm/settings'] as const,
  leads: (pipelineId: number | null, q: string) => ['/api/crm/leads', pipelineId, q] as const,
  summary: (pipelineId: number | null) => ['/api/crm/summary', pipelineId] as const,
  lead: (id: number) => ['/api/crm/leads', 'detail', id] as const,
};

export const useCrmSettings = () => useQuery({ queryKey: crmKeys.settings, queryFn: () => api<CrmSettings>('/api/crm/settings') });

export const useCrmLeads = (pipelineId: number | null, q: string) =>
  useQuery({
    queryKey: crmKeys.leads(pipelineId, q),
    queryFn: () => api<CrmLead[]>('/api/crm/leads', { query: { pipelineId, q: q.trim() || undefined } }),
    enabled: pipelineId !== null,
  });

export const useCrmSummary = (pipelineId: number | null) =>
  useQuery({
    queryKey: crmKeys.summary(pipelineId),
    queryFn: () => api<CrmSummary>('/api/crm/summary', { query: { pipelineId } }),
    enabled: pipelineId !== null,
  });

export const useCrmLead = (id: number) => useQuery({ queryKey: crmKeys.lead(id), queryFn: () => api<CrmLeadDetail>(`/api/crm/leads/${id}`) });

/** Reload everything from the CRM after a change. */
export const crmRefresh = (qc: QueryClient) =>
  qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === 'string' && (q.queryKey[0] as string).startsWith('/api/crm') });

export const crmSend = <T = unknown>(method: 'POST' | 'PATCH', path: string, body?: unknown) => api<T>(`/api/crm${path}`, { method, body: body ?? {} });

/** {message, field} from the server → field error map + toast. */
export function crmError(e: unknown, title = 'Não foi possível salvar'): Record<string, string> {
  const body = e instanceof ApiError ? (e.body as { message?: string; field?: string } | undefined) : undefined;
  toast.error(title, body?.message ?? (e as Error)?.message);
  return body?.field && body.message ? { [body.field]: body.message } : {};
}
