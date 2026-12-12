import { pgTable, text, serial, integer, boolean, decimal, timestamp, jsonb, doublePrecision, primaryKey, index } from "drizzle-orm/pg-core";
import { users, companies } from "./schema";
import { patients } from "./patient-schema";

// ========== CRM DE LEADS ==========
// Each user has their own CRM inside a clinic (owner_user_id): pipelines, stages, tags, options and
// custom fields are personal; the clinic admin may read everyone's, nobody else may. Tables are
// created by server/migrations.ts (migrateCrm) — this file only types them for Drizzle.

export const crmPipelines = pgTable("crm_pipelines", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  ownerUserId: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  position: integer("position").notNull().default(0),
  isDefault: boolean("is_default").notNull().default(false),
  cardFields: jsonb("card_fields").$type<string[]>(),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("crm_pipelines_owner_idx").on(t.companyId, t.ownerUserId)]);

export const crmStages = pgTable("crm_stages", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  pipelineId: integer("pipeline_id").notNull().references(() => crmPipelines.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  tone: text("tone").notNull().default("info"),
  kind: text("kind").notNull().default("open"), // open | won | lost
  position: integer("position").notNull().default(0),
  staleDays: integer("stale_days"),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("crm_stages_pipeline_idx").on(t.pipelineId)]);

export const crmTags = pgTable("crm_tags", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  ownerUserId: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  tone: text("tone").notNull().default("info"),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("crm_tags_owner_idx").on(t.companyId, t.ownerUserId)]);

/** Origens (source) and motivos de perda (lost_reason). */
export const crmOptions = pgTable("crm_options", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  ownerUserId: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  label: text("label").notNull(),
  position: integer("position").notNull().default(0),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("crm_options_owner_idx").on(t.companyId, t.ownerUserId, t.type)]);

export const crmCustomFields = pgTable("crm_custom_fields", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  ownerUserId: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  pipelineId: integer("pipeline_id").references(() => crmPipelines.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  type: text("type").notNull(),
  options: jsonb("options").$type<string[]>(),
  required: boolean("required").notNull().default(false),
  showOnCard: boolean("show_on_card").notNull().default(false),
  position: integer("position").notNull().default(0),
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("crm_fields_owner_idx").on(t.companyId, t.ownerUserId)]);

export const crmLeads = pgTable("crm_leads", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  ownerUserId: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  pipelineId: integer("pipeline_id").notNull().references(() => crmPipelines.id),
  stageId: integer("stage_id").notNull().references(() => crmStages.id),
  position: doublePrecision("position").notNull().default(0),
  name: text("name").notNull(),
  phone: text("phone"),
  email: text("email"),
  sourceId: integer("source_id").references(() => crmOptions.id),
  interest: text("interest"),
  modality: text("modality"),
  estimatedValue: decimal("estimated_value", { precision: 10, scale: 2 }),
  status: text("status").notNull().default("open"), // open | won | lost (follows the stage kind)
  lostReasonId: integer("lost_reason_id").references(() => crmOptions.id),
  lostNote: text("lost_note"),
  nextActionAt: timestamp("next_action_at"),
  stageEnteredAt: timestamp("stage_entered_at").notNull().defaultNow(),
  closedAt: timestamp("closed_at"),
  customValues: jsonb("custom_values").$type<Record<string, unknown>>(),
  patientId: integer("patient_id").references(() => patients.id, { onDelete: "set null" }),
  archivedAt: timestamp("archived_at"),
  anonymizedAt: timestamp("anonymized_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [
  index("crm_leads_owner_idx").on(t.companyId, t.ownerUserId),
  index("crm_leads_stage_idx").on(t.stageId, t.position),
]);

export const crmLeadTags = pgTable("crm_lead_tags", {
  leadId: integer("lead_id").notNull().references(() => crmLeads.id, { onDelete: "cascade" }),
  tagId: integer("tag_id").notNull().references(() => crmTags.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.leadId, t.tagId] })]);

export const crmLeadEvents = pgTable("crm_lead_events", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  leadId: integer("lead_id").notNull().references(() => crmLeads.id, { onDelete: "cascade" }),
  userId: integer("user_id").references(() => users.id, { onDelete: "set null" }),
  type: text("type").notNull(),
  details: jsonb("details").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("crm_lead_events_lead_idx").on(t.leadId, t.createdAt)]);

export const crmTasks = pgTable("crm_tasks", {
  id: serial("id").primaryKey(),
  companyId: integer("company_id").notNull().references(() => companies.id),
  ownerUserId: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  leadId: integer("lead_id").notNull().references(() => crmLeads.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  dueAt: timestamp("due_at").notNull(),
  doneAt: timestamp("done_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("crm_tasks_owner_idx").on(t.companyId, t.ownerUserId, t.doneAt)]);

export type CrmPipeline = typeof crmPipelines.$inferSelect;
export type CrmStage = typeof crmStages.$inferSelect;
export type CrmTag = typeof crmTags.$inferSelect;
export type CrmOption = typeof crmOptions.$inferSelect;
export type CrmCustomField = typeof crmCustomFields.$inferSelect;
export type CrmLead = typeof crmLeads.$inferSelect;
export type CrmLeadEvent = typeof crmLeadEvents.$inferSelect;
export type CrmTask = typeof crmTasks.$inferSelect;
