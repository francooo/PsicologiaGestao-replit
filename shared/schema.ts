import { pgTable, text, serial, integer, boolean, date, time, decimal, timestamp, primaryKey, jsonb, unique, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { relations } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { bytea } from "./pg-types";

// User & Auth related schemas
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  password: text("password"),
  email: text("email").notNull().unique(),
  fullName: text("full_name").notNull(),
  role: text("role").notNull().default("psychologist"), // admin, psychologist, receptionist
  status: text("status").notNull().default("active"), // active, inactive, pending
  profileImage: text("profile_image"),
  profileImageData: bytea("profile_image_data"),
  profileImageMimeType: text("profile_image_mime_type"),
  googleId: text("google_id").unique(),
  avatarUrl: text("avatar_url"),
  birthDate: date("birth_date"),
  // Null for accounts created before the column existed
  createdAt: timestamp("created_at").defaultNow(),
  // Last access (owner panel); null until the first access after the columns existed
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  // Created the account on their own (Google or public sign-up) after automatic clinics existed:
  // may start a free-trial clinic once (server/lib/self-onboarding.ts). Older accounts stay false.
  selfSignup: boolean("self_signup").notNull().default(false),
  // Terms of Use + Privacy Policy accepted (LGPD record)
  termsAcceptedAt: timestamp("terms_accepted_at"),
  termsAcceptedIp: text("terms_accepted_ip"),
});

export const insertUserSchema = createInsertSchema(users).pick({
  username: true,
  password: true,
  email: true,
  fullName: true,
  role: true,
  status: true,
  profileImage: true,
  googleId: true,
  avatarUrl: true,
});

// Companies (clínicas) — each one is an isolated tenant. Created by the platform admin.
export const companies = pgTable("companies", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  cnpj: text("cnpj"),
  logoUrl: text("logo_url"), // /api/companies/:id/logo?v=... while there is a logo
  logoData: bytea("logo_data"),
  logoMimeType: text("logo_mime_type"),
  status: text("status").notNull().default("active"), // active, suspended
  // Set by the platform admin: the clinic is blocked after this day (null = no expiry)
  accessValidUntil: date("access_valid_until"),
  // Groq features (assistant, invoice reading, document summaries) for this clinic
  aiEnabled: boolean("ai_enabled").notNull().default(true),
  // Automatic WhatsApp reminders sent through Twilio (Configurações), and how early
  whatsappAutoReminders: boolean("whatsapp_auto_reminders").notNull().default(false),
  reminderLeadHours: integer("reminder_lead_hours").notNull().default(24), // 24, 12 or 2
  // Subscription (owner panel): plan, agreed monthly price and when it started
  plan: text("plan"), // solo, intermediario, expert (null = not set)
  monthlyPrice: decimal("monthly_price", { precision: 10, scale: 2 }),
  subscriptionStartedAt: date("subscription_started_at"),
  // Who bills the clinic: null = recorded by hand in the owner panel (clinics from before
  // self-service; the plan is informative only), "asaas" = self-service subscription (plan enforced)
  billingProvider: text("billing_provider"),
  // Self-service subscription in Asaas (billingProvider = "asaas")
  asaasCustomerId: text("asaas_customer_id"),
  asaasSubscriptionId: text("asaas_subscription_id"),
  billingStatus: text("billing_status"), // trialing, active, overdue, canceled
  trialEndsAt: date("trial_ends_at"),
  // Who Asaas bills (CPF or CNPJ digits) and their mobile, from the self-service sign-up
  billingDocument: text("billing_document"),
  billingPhone: text("billing_phone"),
  // Session lengths the clinic added with "+ Outra" (minutes), on top of 50/60/90
  appointmentDurations: jsonb("appointment_durations").$type<number[]>(),
  // How the clinic was created: "auto" (welcome screen on first access), "site" (/assinar), null (owner)
  signupSource: text("signup_source"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// AI calls per clinic and day (São Paulo date): the daily cap of clinics on a free trial
export const aiUsageDaily = pgTable(
  "ai_usage_daily",
  {
    companyId: integer("company_id").notNull().references(() => companies.id),
    day: date("day").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.day] })]
);

// Every e-mail the system tried to send (painel → E-mails). Only the kind and the result:
// no body, and the recipient is stored masked (and***@gmail.com).
export const EMAIL_KINDS = [
  "password_reset",
  "admin_invite",
  "welcome_trial",
  "welcome_signup",
  "renewal_reminder",
  "payment_overdue",
  "care_form",
  "consent_request",
  "owner_new_clinic",
  "owner_asaas_notice",
  "other",
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

export const emailLog = pgTable(
  "email_log",
  {
    id: serial("id").primaryKey(),
    kind: text("kind").notNull(),
    companyId: integer("company_id").references(() => companies.id, { onDelete: "set null" }),
    recipient: text("recipient").notNull(),
    provider: text("provider").notNull(), // gmail | resend
    status: text("status").notNull(), // sent | failed
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("email_log_created_idx").on(t.createdAt)]
);

export type Company = typeof companies.$inferSelect;

export const SUBSCRIPTION_PLANS = ["solo", "intermediario", "expert"] as const;
export const SUBSCRIPTION_PAYMENT_METHODS = ["pix", "cartao", "boleto", "transferencia", "dinheiro", "outro"] as const;

// Payments of a clinic's subscription, recorded by the platform admin
export const subscriptionPayments = pgTable(
  "subscription_payments",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
    paidAt: date("paid_at").notNull(),
    referenceMonth: text("reference_month").notNull(), // YYYY-MM
    monthsCovered: integer("months_covered").notNull().default(1),
    method: text("method").notNull(), // SUBSCRIPTION_PAYMENT_METHODS
    notes: text("notes"),
    // companies.access_valid_until right after this payment
    validUntilAfter: date("valid_until_after"),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    // Payment id in Asaas (automatic payments): a repeated webhook never records it twice
    externalId: text("external_id").unique(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("subscription_payments_company_idx").on(t.companyId), index("subscription_payments_paid_at_idx").on(t.paidAt)]
);

export type SubscriptionPayment = typeof subscriptionPayments.$inferSelect;

// History of a clinic's subscription: plan/price/validity changes, payments, suspensions...
export const subscriptionEvents = pgTable(
  "subscription_events",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    // created, plan_changed, price_changed, start_changed, validity_changed, payment_added,
    // payment_removed, ai_toggled, suspended, reactivated, renamed
    type: text("type").notNull(),
    details: jsonb("details"),
    userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("subscription_events_company_created_idx").on(t.companyId, t.createdAt)]
);

export type SubscriptionEvent = typeof subscriptionEvents.$inferSelect;

// Every Asaas webhook received: the event id makes redeliveries harmless, and the payload stays
// for diagnosis (processedAt null + error = it failed and Asaas will retry)
export const asaasWebhookEvents = pgTable("asaas_webhook_events", {
  id: text("id").primaryKey(), // event id from Asaas
  event: text("event").notNull(),
  companyId: integer("company_id"),
  payload: jsonb("payload").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  error: text("error"),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Slug of the company that received all data from before multi-company. */
export const DEFAULT_COMPANY_SLUG = "empresa-1";

/** A company as the logged-in user sees it, with their role there. */
export type CompanySummary = Pick<Company, "id" | "name" | "slug" | "logoUrl" | "accessValidUntil" | "aiEnabled" | "plan" | "billingProvider" | "billingStatus" | "trialEndsAt"> & {
  role: string;
  /** Asaas clinic past its paid period but still inside the grace days */
  paymentPending: boolean;
  /** Features of the clinic's plan (shared/plans.ts); every feature when it has no plan */
  features: string[];
  /** Psychologist profiles allowed by the plan; null = unlimited */
  maxProfessionals: number | null;
  /** accessValidUntil already passed (São Paulo date): the clinic is blocked */
  accessExpired: boolean;
};

/** What /api/user, login and /api/companies/switch return; `role` is the role in the active company. */
export type AuthUser = Omit<User, "password" | "termsAcceptedIp"> & {
  isPlatformAdmin: boolean;
  /** No clinic yet and may create one on a free trial (welcome screen) */
  canStartTrial: boolean;
  activeCompany: CompanySummary | null;
  companies: CompanySummary[];
};

// A user belongs to one or more companies, with a role per company.
export const companyMemberships = pgTable(
  "company_memberships",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    companyId: integer("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("psychologist"), // admin, psychologist, receptionist
    status: text("status").notNull().default("active"), // active, inactive
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [unique("company_memberships_user_company").on(t.userId, t.companyId)]
);

export type CompanyMembership = typeof companyMemberships.$inferSelect;

// Psychologist specific info
export const psychologists = pgTable("psychologists", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  userId: integer("user_id").notNull(),
  specialization: text("specialization"),
  bio: text("bio"),
  hourlyRate: decimal("hourly_rate", { precision: 10, scale: 2 }).notNull(),
  phone: text("phone"),
  crpNumber: text("crp_number"),
  cpf: text("cpf"), // digits only; needed on the Receita Saúde receipt
  pixKey: text("pix_key"), // shown in the Fechamento do mês charge message
  startedAtClinic: date("started_at_clinic"),
  // How this person is called in the system: psicologa (default) or psicanalista (shared/professional-title.ts)
  professionalTitle: text("professional_title").notNull().default("psicologa"),
});

export const insertPsychologistSchema = createInsertSchema(psychologists).pick({
  userId: true,
  specialization: true,
  bio: true,
  hourlyRate: true,
  phone: true,
  crpNumber: true,
  startedAtClinic: true,
  professionalTitle: true,
}).extend({
  hourlyRate: z.union([
    z.string().transform((val) => parseFloat(val)),
    z.number()
  ]),
  professionalTitle: z.enum(["psicologa", "psicanalista"]).optional(),
});

// Specialization Areas (Áreas de Atuação)
export const specializationAreas = pgTable("specialization_areas", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  category: text("category"),
  isCustom: boolean("is_custom").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertSpecializationAreaSchema = createInsertSchema(specializationAreas).pick({
  name: true,
  category: true,
  isCustom: true,
});

export type SpecializationArea = typeof specializationAreas.$inferSelect;
export type InsertSpecializationArea = z.infer<typeof insertSpecializationAreaSchema>;

// Psychologist Specializations (N:N)
export const psychologistSpecializations = pgTable("psychologist_specializations", {
  id: serial("id").primaryKey(),
  psychologistId: integer("psychologist_id").notNull().references(() => psychologists.id, { onDelete: "cascade" }),
  specializationAreaId: integer("specialization_area_id").notNull().references(() => specializationAreas.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("psych_spec_unique").on(t.psychologistId, t.specializationAreaId),
]);

export type PsychologistSpecialization = typeof psychologistSpecializations.$inferSelect;

export const psychologistSpecializationsRelations = relations(psychologistSpecializations, ({ one }) => ({
  psychologist: one(psychologists, {
    fields: [psychologistSpecializations.psychologistId],
    references: [psychologists.id],
  }),
  area: one(specializationAreas, {
    fields: [psychologistSpecializations.specializationAreaId],
    references: [specializationAreas.id],
  }),
}));

// Rooms
export const rooms = pgTable("rooms", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  name: text("name").notNull(),
  capacity: integer("capacity").notNull(),
  hasWifi: boolean("has_wifi").notNull().default(true),
  hasAirConditioning: boolean("has_air_conditioning").notNull().default(true),
  squareMeters: integer("square_meters"),
  imageUrl: text("image_url"),
  hourlyRate: decimal("hourly_rate", { precision: 10, scale: 2 }),
});

export const insertRoomSchema = createInsertSchema(rooms).pick({
  name: true,
  capacity: true,
  hasWifi: true,
  hasAirConditioning: true,
  squareMeters: true,
  imageUrl: true,
  hourlyRate: true,
});

// Appointments
export const appointments = pgTable("appointments", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  patientName: text("patient_name").notNull(),
  psychologistId: integer("psychologist_id").notNull(),
  roomId: integer("room_id").notNull(),
  date: date("date").notNull(),
  startTime: time("start_time").notNull(),
  endTime: time("end_time").notNull(),
  // scheduled, confirmed, canceled, completed, pending-confirmation (agendamentos rápidos via WhatsApp),
  // missed (faltou sem aviso: cobrada no Fechamento) and missed-notice (faltou com aviso: não cobrada)
  status: text("status").notNull().default("scheduled"),
  notes: text("notes"),
  // Terapia Individual, Retorno, Avaliação Inicial, Acompanhamento, Orientação Familiar, Outro (optional)
  sessionType: text("session_type"),
  // Session of a monthly package (Agendar pacote) and its share of the package price
  packageId: integer("package_id").references(() => appointmentPackages.id, { onDelete: "set null" }),
  sessionPrice: decimal("session_price", { precision: 10, scale: 2 }),
});

// A patient's package (e.g. every Tuesday in December): its sessions are appointments with packageId
export const appointmentPackages = pgTable(
  "appointment_packages",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    patientName: text("patient_name").notNull(),
    psychologistId: integer("psychologist_id").notNull(),
    label: text("label").notNull(), // "Dezembro/2026"
    sessionsCount: integer("sessions_count").notNull(),
    // Optional agreed price; sessionPrice = total / sessions (the last session takes the leftover cents)
    totalPrice: decimal("total_price", { precision: 10, scale: 2 }),
    sessionPrice: decimal("session_price", { precision: 10, scale: 2 }),
    notes: text("notes"),
    status: text("status").notNull().default("active"), // active, canceled
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("appointment_packages_company_idx").on(t.companyId)]
);

export type AppointmentPackage = typeof appointmentPackages.$inferSelect;

// "Remarcar": every time a session moved to another date/time at the patient's or the
// psychologist's request (plain "Editar" corrections leave no row). Newest first on screen.
export const appointmentReschedules = pgTable(
  "appointment_reschedules",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    appointmentId: integer("appointment_id").notNull().references(() => appointments.id, { onDelete: "cascade" }),
    fromDate: date("from_date").notNull(),
    fromStartTime: time("from_start_time").notNull(),
    fromEndTime: time("from_end_time").notNull(),
    fromRoomId: integer("from_room_id").notNull(),
    toDate: date("to_date").notNull(),
    toStartTime: time("to_start_time").notNull(),
    toEndTime: time("to_end_time").notNull(),
    toRoomId: integer("to_room_id").notNull(),
    requestedBy: text("requested_by").notNull(), // patient, psychologist
    reason: text("reason"),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("appointment_reschedules_appointment_idx").on(t.appointmentId)]
);

export type AppointmentReschedule = typeof appointmentReschedules.$inferSelect;

export const insertAppointmentSchema = createInsertSchema(appointments).pick({
  patientName: true,
  psychologistId: true,
  roomId: true,
  date: true,
  startTime: true,
  endTime: true,
  status: true,
  notes: true,
  sessionType: true,
});

// Finances
export const transactions = pgTable("transactions", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  description: text("description").notNull(),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  type: text("type").notNull(), // income, expense
  category: text("category").notNull(),
  date: date("date").notNull(),
  responsibleId: integer("responsible_id").notNull(),
  relatedAppointmentId: integer("related_appointment_id"),
});

export const insertTransactionSchema = createInsertSchema(transactions).pick({
  description: true,
  amount: true,
  type: true,
  category: true,
  date: true,
  responsibleId: true,
  relatedAppointmentId: true,
}).extend({
  amount: z.union([
    z.string().transform((val) => parseFloat(val)),
    z.number()
  ]).refine((n) => Number.isFinite(n), "Valor inválido")
});

// Room bookings
export const roomBookings = pgTable("room_bookings", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  roomId: integer("room_id").notNull(),
  psychologistId: integer("psychologist_id").notNull(),
  date: date("date").notNull(),
  startTime: time("start_time").notNull(),
  endTime: time("end_time").notNull(),
  purpose: text("purpose"),
});

export const insertRoomBookingSchema = createInsertSchema(roomBookings).pick({
  roomId: true,
  psychologistId: true,
  date: true,
  startTime: true,
  endTime: true,
  purpose: true,
});

// Permissions
export const permissions = pgTable("permissions", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description"),
});

export const rolePermissions = pgTable("role_permissions", {
  id: serial("id").primaryKey(),
  role: text("role").notNull(),
  permissionId: integer("permission_id").notNull(),
});

export const insertPermissionSchema = createInsertSchema(permissions).pick({
  name: true,
  description: true,
});

export const insertRolePermissionSchema = createInsertSchema(rolePermissions).pick({
  role: true,
  permissionId: true,
});

// Define relations
export const usersRelations = relations(users, ({ one, many }) => ({
  psychologist: one(psychologists, {
    fields: [users.id],
    references: [psychologists.userId],
  }),
  transactions: many(transactions, {
    relationName: "userTransactions",
  }),
  invoices: many(invoices, {
    relationName: "userInvoices",
  }),
}));

export const psychologistsRelations = relations(psychologists, ({ one, many }) => ({
  user: one(users, {
    fields: [psychologists.userId],
    references: [users.id],
  }),
  appointments: many(appointments, {
    relationName: "psychologistAppointments",
  }),
  roomBookings: many(roomBookings, {
    relationName: "psychologistRoomBookings",
  }),
}));

export const roomsRelations = relations(rooms, ({ many }) => ({
  appointments: many(appointments, {
    relationName: "roomAppointments",
  }),
  bookings: many(roomBookings, {
    relationName: "roomBookings",
  }),
}));

export const appointmentsRelations = relations(appointments, ({ one, many }) => ({
  psychologist: one(psychologists, {
    fields: [appointments.psychologistId],
    references: [psychologists.id],
  }),
  room: one(rooms, {
    fields: [appointments.roomId],
    references: [rooms.id],
  }),
  transactions: many(transactions, {
    relationName: "appointmentTransactions",
  }),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  responsibleUser: one(users, {
    fields: [transactions.responsibleId],
    references: [users.id],
    relationName: "userTransactions",
  }),
  appointment: one(appointments, {
    fields: [transactions.relatedAppointmentId],
    references: [appointments.id],
    relationName: "appointmentTransactions",
  }),
}));

export const roomBookingsRelations = relations(roomBookings, ({ one }) => ({
  room: one(rooms, {
    fields: [roomBookings.roomId],
    references: [rooms.id],
    relationName: "roomBookings",
  }),
  psychologist: one(psychologists, {
    fields: [roomBookings.psychologistId],
    references: [psychologists.id],
    relationName: "psychologistRoomBookings",
  }),
}));

export const permissionsRelations = relations(permissions, ({ many }) => ({
  rolePermissions: many(rolePermissions, {
    relationName: "permissionRoles",
  }),
}));

export const rolePermissionsRelations = relations(rolePermissions, ({ one }) => ({
  permission: one(permissions, {
    fields: [rolePermissions.permissionId],
    references: [permissions.id],
    relationName: "permissionRoles",
  }),
}));

// Export types
export type User = typeof users.$inferSelect;
export type InsertUser = z.infer<typeof insertUserSchema> &
  Partial<Pick<typeof users.$inferInsert, "selfSignup" | "termsAcceptedAt" | "termsAcceptedIp">>;

export type Psychologist = typeof psychologists.$inferSelect;
export type InsertPsychologist = z.infer<typeof insertPsychologistSchema>;

export type Room = typeof rooms.$inferSelect;
export type InsertRoom = z.infer<typeof insertRoomSchema>;

export type Appointment = typeof appointments.$inferSelect;
export type InsertAppointment = z.infer<typeof insertAppointmentSchema>;

export type Transaction = typeof transactions.$inferSelect;
export type InsertTransaction = z.infer<typeof insertTransactionSchema>;

export type RoomBooking = typeof roomBookings.$inferSelect;
export type InsertRoomBooking = z.infer<typeof insertRoomBookingSchema>;

export type Permission = typeof permissions.$inferSelect;
export type InsertPermission = z.infer<typeof insertPermissionSchema>;

export type RolePermission = typeof rolePermissions.$inferSelect;
export type InsertRolePermission = z.infer<typeof insertRolePermissionSchema>;

// Google Calendar Tokens
export const googleTokens = pgTable("google_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token"),
  expiryDate: timestamp("expiry_date").notNull(),
  calendarId: text("calendar_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertGoogleTokenSchema = createInsertSchema(googleTokens).pick({
  userId: true,
  accessToken: true,
  refreshToken: true,
  expiryDate: true,
  calendarId: true,
});

export const googleTokensRelations = relations(googleTokens, ({ one }) => ({
  user: one(users, {
    fields: [googleTokens.userId],
    references: [users.id],
  }),
}));

export type GoogleToken = typeof googleTokens.$inferSelect;
export type InsertGoogleToken = z.infer<typeof insertGoogleTokenSchema>;

// Appointments to Google Calendar mapping
export const calendarEvents = pgTable("calendar_events", {
  id: serial("id").primaryKey(),
  appointmentId: integer("appointment_id").notNull().references(() => appointments.id),
  googleEventId: text("google_event_id").notNull(),
  userId: integer("user_id").notNull().references(() => users.id),
  lastSynced: timestamp("last_synced").notNull().defaultNow(),
});

// Room bookings to Google Calendar mapping (same idea as calendarEvents)
export const roomBookingEvents = pgTable("room_booking_events", {
  id: serial("id").primaryKey(),
  bookingId: integer("booking_id").notNull().unique().references(() => roomBookings.id, { onDelete: "cascade" }),
  googleEventId: text("google_event_id").notNull(),
  userId: integer("user_id").notNull().references(() => users.id),
  lastSynced: timestamp("last_synced").notNull().defaultNow(),
});

export const insertCalendarEventSchema = createInsertSchema(calendarEvents).pick({
  appointmentId: true,
  googleEventId: true,
  userId: true,
});

// WhatsApp (wa.me) messages: the clinic's text for each kind of message (key), edited in Configurações
export const messageTemplates = pgTable("message_templates", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  key: text("key").notNull(), // appointment_reminder
  body: text("body").notNull(),
  updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [unique("message_templates_company_key").on(t.companyId, t.key)]);

// Last time someone opened WhatsApp to remind the patient of the appointment ("Lembretes de amanhã")
export const appointmentReminders = pgTable("appointment_reminders", {
  appointmentId: integer("appointment_id").primaryKey().references(() => appointments.id, { onDelete: "cascade" }),
  companyId: integer("company_id").notNull().references(() => companies.id),
  sentBy: integer("sent_by").references(() => users.id, { onDelete: "set null" }),
  sentAt: timestamp("sent_at").notNull().defaultNow(),
});

// WhatsApp messages sent automatically through Twilio. One row per appointment and kind, so a
// reminder is never sent twice; Twilio's status callback moves it to delivered/read/failed.
export const whatsappMessages = pgTable("whatsapp_messages", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  appointmentId: integer("appointment_id").references(() => appointments.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(), // appointment_reminder
  toPhone: text("to_phone"),
  // sending, sent (accepted by Twilio), delivered, read, failed, undelivered, skipped (no phone)
  status: text("status").notNull(),
  twilioSid: text("twilio_sid"),
  error: text("error"),
  // Session confirmation (kind appointment_confirmation): the button the patient tapped
  reply: text("reply"), // confirm, decline
  repliedAt: timestamp("replied_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [unique("whatsapp_messages_appointment_kind").on(t.appointmentId, t.kind)]);

export type WhatsappMessage = typeof whatsappMessages.$inferSelect;

// Receita Saúde: the receipt itself is issued in the Receita's app (no public API). A row here only
// records that the psychologist marked the session's receipt as issued, with the values used then.
export const healthReceipts = pgTable("health_receipts", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  appointmentId: integer("appointment_id").notNull().references(() => appointments.id, { onDelete: "cascade" }),
  psychologistId: integer("psychologist_id").notNull(),
  patientId: integer("patient_id"),
  amount: decimal("amount", { precision: 10, scale: 2 }).notNull(),
  payerCpf: text("payer_cpf").notNull(),
  beneficiaryCpf: text("beneficiary_cpf"),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  issuedBy: integer("issued_by").notNull(),
}, (t) => [unique("health_receipts_appointment").on(t.appointmentId)]);

export type HealthReceipt = typeof healthReceipts.$inferSelect;

// Fechamento do mês: one charge per patient, psychologist and month. While open/charged the amount
// is recomputed from the agenda; "Recebi" freezes it (amount + dates) and books the income.
export const MONTHLY_CHARGE_STATUSES = ["open", "charged", "paid"] as const;
export const monthlyCharges = pgTable(
  "monthly_charges",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    psychologistId: integer("psychologist_id").notNull(),
    patientId: integer("patient_id").notNull(),
    month: text("month").notNull(), // AAAA-MM
    sessionsCount: integer("sessions_count").notNull().default(0),
    chargedMissedCount: integer("charged_missed_count").notNull().default(0),
    amount: decimal("amount", { precision: 10, scale: 2 }).notNull().default("0"),
    dates: jsonb("dates").$type<string[]>(),
    status: text("status").notNull().default("open"),
    chargedAt: timestamp("charged_at"),
    chargedBy: integer("charged_by"),
    paidAt: date("paid_at"),
    paidMethod: text("paid_method"),
    paidBy: integer("paid_by"),
    transactionId: integer("transaction_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("monthly_charges_unique").on(t.companyId, t.psychologistId, t.patientId, t.month),
    index("monthly_charges_company_month_idx").on(t.companyId, t.month),
  ]
);

export type MonthlyCharge = typeof monthlyCharges.$inferSelect;

// Documentos com modelos: the clinic's text of a template (psychologist_id = 0, edited by the admin)
// or a professional's own version of it (psychologist_id = her id). Keys of the system templates
// (shared/document-templates.ts) or "custom_<n>" for templates the admin created. The content is the
// editor's JSON, cleaned by shared/document-content.ts. No row = the system default text.
export const CLINIC_TEMPLATE = 0;
export const documentTemplates = pgTable(
  "document_templates",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    psychologistId: integer("psychologist_id").notNull().default(0),
    key: text("key").notNull(),
    title: text("title").notNull(),
    content: jsonb("content").notNull(),
    active: boolean("active").notNull().default(true),
    updatedBy: integer("updated_by"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [unique("document_templates_unique").on(t.companyId, t.psychologistId, t.key)]
);

export type DocumentTemplate = typeof documentTemplates.$inferSelect;

export const calendarEventsRelations = relations(calendarEvents, ({ one }) => ({
  appointment: one(appointments, {
    fields: [calendarEvents.appointmentId],
    references: [appointments.id],
  }),
  user: one(users, {
    fields: [calendarEvents.userId],
    references: [users.id],
  }),
}));

export type CalendarEvent = typeof calendarEvents.$inferSelect;
export type InsertCalendarEvent = z.infer<typeof insertCalendarEventSchema>;

// Password Reset Tokens
export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  used: boolean("used").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertPasswordResetTokenSchema = createInsertSchema(passwordResetTokens).pick({
  userId: true,
  token: true,
  expiresAt: true,
  used: true,
});

export const passwordResetTokensRelations = relations(passwordResetTokens, ({ one }) => ({
  user: one(users, {
    fields: [passwordResetTokens.userId],
    references: [users.id],
  }),
}));

export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;
export type InsertPasswordResetToken = z.infer<typeof insertPasswordResetTokenSchema>;

// Access invites: e-mails pre-authorized by an admin to get a role on their first access.
// company_id is still null for every invite until invites become company-scoped. Uniqueness of
// (company, email) is a functional index created in server/migrations.ts.
export const accessInvites = pgTable("access_invites", {
  id: serial("id").primaryKey(),
  email: text("email").notNull(), // always stored lowercase
  role: text("role").notNull().default("admin"),
  companyId: integer("company_id"),
  invitedByUserId: integer("invited_by_user_id").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  acceptedAt: timestamp("accepted_at"),
  acceptedUserId: integer("accepted_user_id").references(() => users.id),
});

export type AccessInvite = typeof accessInvites.$inferSelect;

// Invoices (Notas Fiscais NFS-e — Leitura Inteligente por IA)
export const invoices = pgTable(
  "invoices",
  {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    psychologistId: integer("psychologist_id").notNull().references(() => users.id),
    clinicId: integer("clinic_id"),
    // Identificação da nota
    chaveNfe: text("chave_nfe"),
    numeroNota: text("numero_nota"),
    serie: text("serie"),
    dataEmissao: date("data_emissao"),
    dataUpload: timestamp("data_upload", { withTimezone: true }).defaultNow(),
    codigoVerificacao: text("codigo_verificacao"),
    protocoloAutorizacao: text("protocolo_autorizacao"),
    codigoMunicipioIbge: text("codigo_municipio_ibge"),
    // Emitente (prestador)
    emitenteNome: text("emitente_nome"),
    emitenteCnpjCpf: text("emitente_cnpj_cpf"),
    emitenteCrp: text("emitente_crp"),
    emitenteIe: text("emitente_ie"),
    emitenteIm: text("emitente_im"),
    emitenteEndereco: text("emitente_endereco"),
    emitenteBairro: text("emitente_bairro"),
    emitenteMunicipio: text("emitente_municipio"),
    emitenteUf: text("emitente_uf"),
    emitenteCep: text("emitente_cep"),
    emitenteTelefone: text("emitente_telefone"),
    emitenteEmail: text("emitente_email"),
    emitenteComplemento: text("emitente_complemento"),
    // Tomador (cliente/paciente)
    tomadorNome: text("tomador_nome"),
    tomadorCpfCnpj: text("tomador_cpf_cnpj"),
    tomadorEndereco: text("tomador_endereco"),
    tomadorBairro: text("tomador_bairro"),
    tomadorMunicipio: text("tomador_municipio"),
    tomadorUf: text("tomador_uf"),
    tomadorCep: text("tomador_cep"),
    tomadorEmail: text("tomador_email"),
    tomadorTelefone: text("tomador_telefone"),
    tomadorIe: text("tomador_ie"),
    tomadorIm: text("tomador_im"),
    tomadorComplemento: text("tomador_complemento"),
    patientId: integer("patient_id"),
    // Serviço
    descricaoServico: text("descricao_servico"),
    codigoServico: text("codigo_servico"),
    codigoCnae: text("codigo_cnae"),
    nbs: text("nbs"),
    codigoMunicipioServico: text("codigo_municipio_servico"),
    issRetido: boolean("iss_retido").default(false),
    aliquotaIss: decimal("aliquota_iss", { precision: 5, scale: 4 }),
    // Valores
    valorServicos: decimal("valor_servicos", { precision: 12, scale: 2 }),
    valorDeducoes: decimal("valor_deducoes", { precision: 12, scale: 2 }).default("0"),
    baseCalculo: decimal("base_calculo", { precision: 12, scale: 2 }),
    valorIss: decimal("valor_iss", { precision: 12, scale: 2 }),
    valorPis: decimal("valor_pis", { precision: 12, scale: 2 }),
    valorCofins: decimal("valor_cofins", { precision: 12, scale: 2 }),
    valorInss: decimal("valor_inss", { precision: 12, scale: 2 }),
    valorIr: decimal("valor_ir", { precision: 12, scale: 2 }),
    valorCsll: decimal("valor_csll", { precision: 12, scale: 2 }),
    valorLiquido: decimal("valor_liquido", { precision: 12, scale: 2 }),
    valorIbs: decimal("valor_ibs", { precision: 12, scale: 2 }),
    valorCbs: decimal("valor_cbs", { precision: 12, scale: 2 }),
    cst: text("cst"),
    codigoClassificacaoTributaria: text("codigo_classificacao_tributaria"),
    // Controle e IA
    imageUrl: text("image_url"),
    imagePath: text("image_path"),
    imageData: bytea("image_data"),
    imageMimeType: text("image_mime_type"),
    aiRawResponse: jsonb("ai_raw_response"),
    aiConfidenceScore: decimal("ai_confidence_score", { precision: 4, scale: 3 }),
    aiExtractedAt: timestamp("ai_extracted_at", { withTimezone: true }),
    revisadoPelaPsicologa: boolean("revisado_pela_psicologa").default(false),
    observacoes: text("observacoes"),
    status: text("status").notNull().default("ativa"), // ativa, cancelada, pendente
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow(),
  },
  (t) => [unique("invoices_psychologist_chave_nfe").on(t.psychologistId, t.chaveNfe)]
);

export const insertInvoiceSchema = createInsertSchema(invoices);

export const invoicesRelations = relations(invoices, ({ one }) => ({
  user: one(users, {
    fields: [invoices.psychologistId],
    references: [users.id],
    relationName: "userInvoices",
  }),
}));

export type Invoice = typeof invoices.$inferSelect;
export type InsertInvoice = z.infer<typeof insertInvoiceSchema>;

// ─── Meetings (Reuniões via Google Meet) ─────────────────────────────────────
export const meetings = pgTable("meetings", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  psychologistId: integer("psychologist_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  patientId: integer("patient_id").notNull(), // references patients.id (defined in patient-schema.ts)
  appointmentId: integer("appointment_id"), // optional link to appointments
  title: text("title").notNull(),
  description: text("description"),
  googleEventId: text("google_event_id").unique(),
  googleCalendarId: text("google_calendar_id").default("primary"),
  meetLink: text("meet_link"),
  status: text("status").notNull().default("scheduled"), // scheduled | active | ended | cancelled
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  durationMinutes: integer("duration_minutes").notNull().default(50),
  startedAt: timestamp("started_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  actualDuration: integer("actual_duration"),
  patientEmail: text("patient_email"),
  patientName: text("patient_name"),
  linkSentAt: timestamp("link_sent_at", { withTimezone: true }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertMeetingSchema = createInsertSchema(meetings).pick({
  psychologistId: true,
  patientId: true,
  appointmentId: true,
  title: true,
  description: true,
  scheduledAt: true,
  durationMinutes: true,
  patientEmail: true,
  patientName: true,
  notes: true,
});

export const meetingsRelations = relations(meetings, ({ one }) => ({
  psychologist: one(users, {
    fields: [meetings.psychologistId],
    references: [users.id],
  }),
}));

export type Meeting = typeof meetings.$inferSelect;
export type InsertMeeting = z.infer<typeof insertMeetingSchema>;

// ─── Commission Payout Configs ───────────────────────────────────────────────
export const commissionPayoutConfigs = pgTable("commission_payout_configs", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  psychologistId: integer("psychologist_id").notNull().references(() => psychologists.id, { onDelete: "cascade" }),
  payoutType: text("payout_type").notNull().default("percentual"), // "percentual" | "fixed"
  payoutValue: decimal("payout_value", { precision: 10, scale: 2 }).notNull(),
  validFrom: date("valid_from").notNull(),
  validUntil: date("valid_until"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertCommissionPayoutConfigSchema = createInsertSchema(commissionPayoutConfigs).pick({
  psychologistId: true,
  payoutType: true,
  payoutValue: true,
  validFrom: true,
  validUntil: true,
}).extend({
  payoutValue: z.union([z.string().transform((v) => parseFloat(v)), z.number()]),
});

export type CommissionPayoutConfig = typeof commissionPayoutConfigs.$inferSelect;
export type InsertCommissionPayoutConfig = z.infer<typeof insertCommissionPayoutConfigSchema>;

// ─── Commissions ─────────────────────────────────────────────────────────────
export const commissions = pgTable("commissions", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  psychologistId: integer("psychologist_id").notNull().references(() => psychologists.id, { onDelete: "cascade" }),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  totalBookings: integer("total_bookings").notNull().default(0),
  totalRoomsValue: decimal("total_rooms_value", { precision: 10, scale: 2 }).notNull().default("0"),
  totalRepasse: decimal("total_repasse", { precision: 10, scale: 2 }).notNull().default("0"),
  status: text("status").notNull().default("pending"), // "pending" | "paid" | "cancelled"
  paymentDate: date("payment_date"),
  paymentMethod: text("payment_method"),
  paymentNotes: text("payment_notes"),
  createdByAdminId: integer("created_by_admin_id").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type Commission = typeof commissions.$inferSelect;

// ─── Commission Items ─────────────────────────────────────────────────────────
export const commissionItems = pgTable("commission_items", {
  id: serial("id").primaryKey(),
  commissionId: integer("commission_id").notNull().references(() => commissions.id, { onDelete: "cascade" }),
  bookingId: integer("booking_id").notNull().references(() => roomBookings.id),
  bookingDate: date("booking_date").notNull(),
  roomName: text("room_name"),
  startTime: time("start_time"),
  endTime: time("end_time"),
  bookingValue: decimal("booking_value", { precision: 10, scale: 2 }).notNull(),
  repasseValue: decimal("repasse_value", { precision: 10, scale: 2 }).notNull(),
});

export type CommissionItem = typeof commissionItems.$inferSelect;

// ─── Assistente (agente de IA) ────────────────────────────────────────────────
// One conversation per user per company is "current"; older ones are kept.
export const agentConversations = pgTable("agent_conversations", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// The model's transcript: user/assistant text plus tool calls and results (role "tool")
export const agentMessages = pgTable("agent_messages", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => agentConversations.id, { onDelete: "cascade" }),
  role: text("role").notNull(), // user | assistant | tool
  content: text("content").notNull().default(""),
  toolCalls: jsonb("tool_calls"),
  toolCallId: text("tool_call_id"),
  actionId: integer("action_id"),
  viaAudio: boolean("via_audio").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Writes the assistant proposes; nothing happens until the user confirms
export const agentActions = pgTable("agent_actions", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  conversationId: integer("conversation_id").notNull().references(() => agentConversations.id, { onDelete: "cascade" }),
  type: text("type").notNull(), // room_booking.create | room_booking.cancel
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("pending"), // pending | confirmed | cancelled | expired | failed
  result: jsonb("result"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  resolvedAt: timestamp("resolved_at"),
});

export type AgentMessage = typeof agentMessages.$inferSelect;
export type AgentAction = typeof agentActions.$inferSelect;

// Export all patient record schemas
export * from "./patient-schema";
// CRM de leads
export * from "./crm-schema";

