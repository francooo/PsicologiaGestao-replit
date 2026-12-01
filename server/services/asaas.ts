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

/** Our payment method name for an Asaas billing type (subscription_payments.method). */
export const methodFromBillingType = (t: string | null | undefined) =>
  t === "PIX" ? "pix" : t === "BOLETO" ? "boleto" : t === "CREDIT_CARD" ? "cartao" : "outro";
