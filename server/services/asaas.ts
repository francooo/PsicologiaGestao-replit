// Asaas REST API (https://docs.asaas.com) — the platform's own account bills the clinics' subscriptions.
// Auth is the `access_token` header (not Bearer). ASAAS_BASE_URL picks sandbox or production:
//   sandbox    https://api-sandbox.asaas.com/v3   (key starts with $aact_hmlg_)
//   production https://api.asaas.com/v3           (key starts with $aact_prod_)

export const isAsaasConfigured = () => !!process.env.ASAAS_API_KEY && !!process.env.ASAAS_BASE_URL;

export class AsaasError extends Error {
  constructor(
    message: string,
    public status: number,
    public details?: unknown,
  ) {
    super(message);
    this.name = "AsaasError";
  }
}

async function asaas<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!isAsaasConfigured()) throw new AsaasError("Cobrança online não configurada (Asaas).", 503);
  const res = await fetch(`${process.env.ASAAS_BASE_URL!.replace(/\/$/, "")}${path}`, {
    method,
    headers: {
      access_token: process.env.ASAAS_API_KEY!,
      "Content-Type": "application/json",
      "User-Agent": "ConsultaPsi",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    // not JSON
  }
  if (!res.ok) {
    // Asaas answers { errors: [{ code, description }] } with the reason in Portuguese
    const description = json?.errors?.map((e: { description?: string }) => e.description).filter(Boolean).join(" ");
    throw new AsaasError(description || `Asaas respondeu ${res.status}.`, res.status, json);
  }
  return json as T;
}

export type AsaasBillingType = "UNDEFINED" | "PIX" | "BOLETO" | "CREDIT_CARD";

export interface AsaasCustomer {
  id: string;
  name: string;
  email: string | null;
  cpfCnpj: string;
}

export interface AsaasSubscription {
  id: string;
  customer: string;
  value: number;
  nextDueDate: string;
  cycle: string;
  billingType: AsaasBillingType;
  status: "ACTIVE" | "INACTIVE" | "EXPIRED";
  deleted?: boolean;
}

export interface AsaasPayment {
  id: string;
  customer: string;
  subscription?: string | null;
  value: number;
  netValue?: number;
  status: string; // PENDING, RECEIVED, CONFIRMED, OVERDUE, REFUNDED, RECEIVED_IN_CASH, ...
  billingType: AsaasBillingType;
  dueDate: string;
  paymentDate?: string | null;
  clientPaymentDate?: string | null;
  confirmedDate?: string | null;
  invoiceUrl: string;
  externalReference?: string | null;
  description?: string | null;
}

export function createCustomer(input: {
  name: string;
  cpfCnpj: string;
  email: string;
  mobilePhone?: string | null;
  externalReference: string;
}) {
  return asaas<AsaasCustomer>("POST", "/customers", { ...input, notificationDisabled: false });
}

/** Monthly subscription; billingType UNDEFINED lets the clinic choose Pix, boleto or card on the invoice page. */
export function createSubscription(input: {
  customer: string;
  value: number;
  nextDueDate: string; // YYYY-MM-DD, first charge
  description: string;
  externalReference: string;
}) {
  return asaas<AsaasSubscription>("POST", "/subscriptions", { ...input, billingType: "UNDEFINED", cycle: "MONTHLY" });
}

/** New monthly value (plan change); pending charges take the new value too. */
export function updateSubscriptionValue(id: string, value: number, description: string) {
  return asaas<AsaasSubscription>("POST", `/subscriptions/${id}`, { value, description, updatePendingPayments: true });
}

export function getSubscription(id: string) {
  return asaas<AsaasSubscription>("GET", `/subscriptions/${id}`);
}

/** Cancels the subscription: no new charges (paid days stay valid on our side). */
export function deleteSubscription(id: string) {
  return asaas<{ deleted: boolean; id: string }>("DELETE", `/subscriptions/${id}`);
}

export async function listSubscriptionPayments(id: string) {
  const res = await asaas<{ data: AsaasPayment[] }>("GET", `/subscriptions/${id}/payments?limit=24`);
  return res.data;
}

/** Every charge of the customer (all its subscriptions, old ones included), newest first. */
export async function listCustomerPayments(customerId: string) {
  const res = await asaas<{ data: AsaasPayment[] }>("GET", `/payments?customer=${encodeURIComponent(customerId)}&limit=36`);
  return res.data.filter((p) => !(p as { deleted?: boolean }).deleted);
}

export function getPayment(id: string) {
  return asaas<AsaasPayment>("GET", `/payments/${id}`);
}

export interface AsaasWebhookConfig {
  id?: string;
  name?: string;
  url: string;
  enabled: boolean;
  interrupted: boolean;
  apiVersion?: number;
  sendType?: string;
  events?: string[];
}

/** Webhooks registered in the account (newer multi-webhook route, then the legacy single one). Never returns the token. */
export async function listWebhooks(): Promise<AsaasWebhookConfig[]> {
  const pick = (w: any): AsaasWebhookConfig => ({
    id: w.id,
    name: w.name,
    url: w.url,
    enabled: !!w.enabled,
    interrupted: !!w.interrupted,
    apiVersion: w.apiVersion,
    sendType: w.sendType,
    events: w.events,
  });
  try {
    const res = await asaas<{ data?: any[] }>("GET", "/webhooks");
    return (res?.data ?? []).map(pick);
  } catch (error) {
    if (!(error instanceof AsaasError && error.status === 404)) throw error;
    const legacy = await asaas<any>("GET", "/webhook");
    return legacy?.url ? [pick(legacy)] : [];
  }
}

/** Which Asaas the server talks to, from ASAAS_BASE_URL (never the key). */
export function asaasEnvironment(): "production" | "sandbox" | "unknown" | null {
  const url = process.env.ASAAS_BASE_URL;
  if (!url) return null;
  try {
    const host = new URL(url).host;
    if (host.includes("sandbox")) return "sandbox";
    if (host === "api.asaas.com" || host === "www.asaas.com") return "production";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Live check that the key works: the account's registration situation (statuses only, no
 * balance or personal data). Falls back to a one-row customer list when that route isn't there.
 */
export async function pingAccount(): Promise<{ general: string | null }> {
  try {
    const res = await asaas<{ general?: string }>("GET", "/myAccount/status");
    return { general: res?.general ?? null };
  } catch (error) {
    if (error instanceof AsaasError && error.status === 404) {
      await asaas("GET", "/customers?limit=1");
      return { general: null };
    }
    throw error;
  }
}

/** Our payment method name for an Asaas billing type (subscription_payments.method). */
export const methodFromBillingType = (t: string | null | undefined) =>
  t === "PIX" ? "pix" : t === "BOLETO" ? "boleto" : t === "CREDIT_CARD" ? "cartao" : "outro";
