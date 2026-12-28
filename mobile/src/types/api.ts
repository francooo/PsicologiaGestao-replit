// Shapes returned by the ConsultaPsi API (JSON — dates arrive as strings).
// Mirrors shared/schema.ts and shared/patient-schema.ts on the server.

// 'none': logged in but with no active company (no screen is available)
export type Role = 'admin' | 'psychologist' | 'receptionist' | 'manager' | 'none';

/** A company (clínica) the user belongs to, with their role there. */
export interface CompanySummary {
  id: number;
  name: string;
  slug: string;
  logoUrl: string | null;
  role: Role;
  /** Last day of access (inclusive, "yyyy-MM-dd"); null = no expiry. Set by the platform admin. */
  accessValidUntil: string | null;
  aiEnabled: boolean;
  /** Computed by the server (São Paulo date): every company-scoped call returns 403 ACCESS_EXPIRED. */
  accessExpired: boolean;
  /** Subscription plan (solo, intermediario, expert); null = clinic from before self-service */
  plan?: string | null;
  /** Features of the plan (server: shared/plans.ts); every feature when there is no plan */
  features?: string[];
  /** Psychologist profiles allowed by the plan; null = unlimited */
  maxProfessionals?: number | null;
  /** Self-service clinics: "asaas"; null = billed by hand */
  billingProvider?: string | null;
  billingStatus?: 'trialing' | 'active' | 'overdue' | 'canceled' | null;
  /** Monthly charge late but still inside the grace days */
  paymentPending?: boolean;
}

export interface User {
  id: number;
  username: string;
  email: string;
  fullName: string;
  role: Role;
  status: 'active' | 'inactive' | 'pending' | string;
  profileImage: string | null;
  avatarUrl: string | null;
  googleId: string | null;
  birthDate: string | null;
  /** Role above is the one in activeCompany. */
  isPlatformAdmin: boolean;
  /** No clinic yet and may create one on a free trial (welcome screen) */
  canStartTrial?: boolean;
  activeCompany: CompanySummary | null;
  companies: CompanySummary[];
}

export interface PsychologistUser {
  id: number;
  username: string;
  fullName: string;
  email: string;
  role: Role;
  status: string;
  profileImage: string | null;
}

export interface Psychologist {
  id: number;
  userId: number;
  specialization: string | null;
  bio: string | null;
  hourlyRate: string;
  phone: string | null;
  crpNumber: string | null;
  startedAtClinic: string | null;
  /** psicologa | psicanalista (see utils/professional-title) */
  professionalTitle?: string | null;
  user: PsychologistUser | null;
}

export interface Room {
  id: number;
  name: string;
  capacity: number;
  hasWifi: boolean;
  hasAirConditioning: boolean;
  squareMeters: number | null;
  imageUrl: string | null;
  hourlyRate: string | null;
}

export type AppointmentStatus =
  | 'scheduled'
  | 'confirmed'
  | 'canceled'
  | 'completed'
  | 'pending-confirmation'
  | 'first-session'
  | 'missed'
  | 'missed-notice';

export interface Appointment {
  id: number;
  patientName: string;
  psychologistId: number;
  roomId: number;
  date: string; // yyyy-MM-dd
  startTime: string; // HH:mm[:ss]
  endTime: string;
  status: AppointmentStatus | string;
  notes: string | null;
  sessionType?: string | null;
  /** Session of a package (Agendar pacote) and its share of the package price */
  packageId?: number | null;
  sessionPrice?: string | null;
  psychologist?: Psychologist | null;
  room?: Room | null;
}

/** "Remarcar" history of a session (GET /api/appointments/:id/reschedules), newest first. */
export interface AppointmentReschedule {
  id: number;
  fromDate: string;
  fromStartTime: string;
  fromEndTime: string;
  fromRoomId: number;
  toDate: string;
  toStartTime: string;
  toEndTime: string;
  toRoomId: number;
  requestedBy: 'patient' | 'psychologist';
  reason: string | null;
  createdAt: string;
  createdByName: string | null;
}

export interface RoomBooking {
  id: number;
  roomId: number;
  psychologistId: number;
  date: string;
  startTime: string;
  endTime: string;
  purpose: string | null;
  room?: Room | null;
  psychologist?: Psychologist | null;
}

export interface Transaction {
  id: number;
  description: string;
  amount: string;
  type: 'income' | 'expense';
  category: string;
  date: string;
  responsibleId: number;
  relatedAppointmentId: number | null;
}

export interface Patient {
  id: number;
  fullName: string;
  email: string | null;
  phone: string | null;
  status?: string | null;
  isActive?: boolean | null;
  psychologistId?: number | null;
  createdAt?: string | null;
  [key: string]: unknown;
}
