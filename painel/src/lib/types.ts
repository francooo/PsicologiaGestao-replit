export type Plan = "solo" | "intermediario" | "expert";
export type PaymentMethod = "pix" | "cartao" | "boleto" | "transferencia" | "dinheiro" | "outro";
export type CompanyStatus = "active" | "suspended";
/** null = billed by hand in this panel; "asaas" = self-service sign-up with automatic charges */
export type BillingProvider = "asaas" | null;
export type BillingStatus = "trialing" | "active" | "overdue" | "canceled" | null;

export interface User {
  id: number;
  fullName: string;
  email: string;
  username?: string;
  isPlatformAdmin?: boolean;
}

export interface Overview {
  companies: {
    total: number;
    active: number;
    expired: number;
    expiringSoon: number;
    suspended: number;
    trialing?: number;
    selfService?: number;
    paymentPending?: number;
  };
  revenue: { period: number; total: number; mrr: number };
  revenueByMonth: { month: string; amount: number }[];
  plans: { plan: Plan | null; count: number }[];
  upcoming: { id: number; name: string; accessValidUntil: string | null; accessExpired: boolean; daysLeft: number | null }[];
}

export interface AdminRef {
  id: number;
  fullName: string;
  email: string;
  since?: string;
  lastLoginAt?: string | null;
  lastSeenAt?: string | null;
}

export interface Member extends AdminRef {
  role: string;
}

export interface Subscriber {
  id: number;
  name: string;
  slug: string;
  cnpj: string | null;
  status: CompanyStatus;
  plan: Plan | null;
  monthlyPrice: number | null;
  subscriptionStartedAt: string | null;
  monthsSubscribed: number | null;
  accessValidUntil: string | null;
  accessExpired: boolean;
  paymentPending?: boolean;
  aiEnabled: boolean;
  billingProvider?: BillingProvider;
  billingStatus?: BillingStatus;
  trialEndsAt?: string | null;
  /** auto = welcome screen on first access, site = /assinar, null = created by the owner */
  signupSource?: "auto" | "site" | null;
  asaasCustomerId?: string | null;
  asaasSubscriptionId?: string | null;
  totalPaid: number;
  paymentsCount: number;
  lastPaymentAt: string | null;
  membersCount: number;
  lastAccessAt: string | null;
  lastAccessBy: { id: number; fullName: string } | null;
  admins: AdminRef[];
  createdAt?: string;
}

export interface AsaasStatus {
  environment: "production" | "sandbox" | "unknown" | null;
  configured: boolean;
  webhookTokenSet: boolean;
  connected: boolean;
  accountStatus: string | null;
  error: string | null;
  lastWebhook: { event: string; receivedAt: string } | null;
}

export interface Payment {
  id: number;
  amount: number;
  paidAt: string;
  referenceMonth: string;
  monthsCovered: number;
  method: PaymentMethod;
  notes: string | null;
  validUntilAfter: string | null;
  createdAt: string;
  createdBy: { id: number; fullName: string } | null;
}

export interface PaymentWithCompany extends Payment {
  company: { id: number; name: string };
}

export interface SubscriptionEvent {
  id: number;
  type: string;
  details: Record<string, unknown> | null;
  createdAt: string;
  user: { id: number; fullName: string } | null;
}

export interface SubscriptionDetail {
  company: Subscriber;
  admins: AdminRef[];
  members: Member[];
  accessTrackingSince: string | null;
  payments: Payment[];
  events: SubscriptionEvent[];
}

export interface PlatformAdmin {
  id: number;
  fullName: string;
  email: string;
  createdAt: string;
  lastLoginAt: string | null;
  lastSeenAt: string | null;
  clinics: {
    id: number;
    name: string;
    status: CompanyStatus;
    since: string | null;
    accessValidUntil: string | null;
    accessExpired: boolean;
  }[];
}

export type EmailKind =
  | "password_reset"
  | "admin_invite"
  | "welcome_trial"
  | "welcome_signup"
  | "renewal_reminder"
  | "payment_overdue"
  | "care_form"
  | "consent_request"
  | "owner_new_clinic"
  | "owner_asaas_notice"
  | "other";

export type EmailLogRow = {
  id: number;
  kind: EmailKind | string;
  /** Masked by the API (and***@gmail.com) */
  recipient: string;
  provider: "gmail" | "resend" | string;
  status: "sent" | "failed";
  error: string | null;
  createdAt: string;
  company: { id: number; name: string } | null;
};

export type EmailHistory = { days: number; totals: { sent: number; failed: number }; rows: EmailLogRow[] };
