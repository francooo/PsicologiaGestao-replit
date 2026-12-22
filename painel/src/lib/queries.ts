import { useQuery } from "@tanstack/react-query";
import { api, qs } from "./api";
import type { AsaasStatus, EmailHistory, Overview, PaymentWithCompany, PlatformAdmin, Subscriber, SubscriptionDetail } from "./types";

export const keys = {
  overview: (from: string, to: string) => ["overview", from, to] as const,
  subscribers: ["subscribers"] as const,
  subscription: (id: number) => ["subscription", id] as const,
  payments: (from: string, to: string) => ["payments", from, to] as const,
  admins: ["admins"] as const,
};

export function useOverview(from: string, to: string) {
  return useQuery({
    queryKey: keys.overview(from, to),
    queryFn: () => api<Overview>(`/api/platform/overview${qs({ from, to })}`),
    placeholderData: (prev) => prev,
  });
}

/** Which Asaas the API is using and whether its key works (checked live). */
export function useAsaasStatus() {
  return useQuery({ queryKey: ["asaas-status"], queryFn: () => api<AsaasStatus>("/api/platform/asaas/status"), staleTime: 60_000 });
}

export function useSubscribers() {
  return useQuery({ queryKey: keys.subscribers, queryFn: () => api<Subscriber[]>("/api/platform/subscribers") });
}

export function useSubscription(id: number) {
  return useQuery({
    queryKey: keys.subscription(id),
    queryFn: () => api<SubscriptionDetail>(`/api/platform/companies/${id}/subscription`),
    enabled: Number.isFinite(id) && id > 0,
  });
}

export function usePayments(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: keys.payments(from, to),
    queryFn: () => api<PaymentWithCompany[]>(`/api/platform/payments${qs({ from, to })}`),
    enabled,
  });
}

/** E-mail history (kind, masked recipient, result) of the last `days` days. */
export function useEmails(f: { days: number; status?: string; kind?: string }) {
  return useQuery({
    queryKey: ["emails", f.days, f.status ?? "", f.kind ?? ""],
    queryFn: () => api<EmailHistory>(`/api/platform/emails${qs({ days: String(f.days), status: f.status || undefined, kind: f.kind || undefined })}`),
    placeholderData: (prev) => prev,
  });
}

export function useAdmins() {
  return useQuery({ queryKey: keys.admins, queryFn: () => api<PlatformAdmin[]>("/api/platform/admins") });
}
