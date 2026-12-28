import { pgTable, text, serial, integer, boolean, date, time, decimal, timestamp, primaryKey, jsonb, varchar, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { relations } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { users, psychologists, companies } from "./schema";
import { bytea } from "./pg-types";

// ========== PATIENT RECORD SYSTEM ==========

// Patients (Pacientes)
export const patients = pgTable("patients", {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    fullName: text("full_name").notNull(),
    cpf: text("cpf"), // unique per company (patients_company_cpf)
    birthDate: date("birth_date"),
    gender: text("gender"), // masculino, feminino, outro, prefiro não informar
    maritalStatus: text("marital_status"), // solteiro, casado, divorciado, viúvo, união estável
    profession: text("profession"),
    address: text("address"),
    phone: text("phone").notNull(),
    email: text("email"),
    emergencyContactName: text("emergency_contact_name"),
    emergencyContactPhone: text("emergency_contact_phone"),
    insuranceProvider: text("insurance_provider"),
    legalGuardianName: text("legal_guardian_name"),
    legalGuardianCpf: text("legal_guardian_cpf"),
    status: text("status").notNull().default("active"), // active, inactive, discharged
    photoUrl: text("photo_url"),
    // psychologist_id: psícólogo responsável pela carteira do paciente
    psychologistId: integer("psychologist_id").references(() => psychologists.id),
    // Price of one session for this patient (Fechamento do mês); empty = psychologist's default rate
    sessionPrice: decimal("session_price", { precision: 10, scale: 2 }),
    createdBy: integer("created_by").references(() => users.id),
    // Autocadastro por link: where the record came from and the proof of the patient's own submission
    source: text("source").notNull().default("staff"), // staff | intake_link | crm
    intakeLinkId: integer("intake_link_id"),
    intakeReviewedAt: timestamp("intake_reviewed_at"),
    intakeReviewedBy: integer("intake_reviewed_by"),
    privacyAcceptedAt: timestamp("privacy_accepted_at"),
    intakeIp: text("intake_ip"),
    intakeUserAgent: text("intake_user_agent"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [unique("patients_company_cpf").on(t.companyId, t.cpf)]);

export const insertPatientSchema = createInsertSchema(patients).pick({
    fullName: true,
    cpf: true,
    birthDate: true,
    gender: true,
    maritalStatus: true,
    profession: true,
    address: true,
    phone: true,
    email: true,
    emergencyContactName: true,
    emergencyContactPhone: true,
    insuranceProvider: true,
    legalGuardianName: true,
    legalGuardianCpf: true,
    status: true,
    photoUrl: true,
    psychologistId: true,
}).extend({
    // "250,00", "250.00" or 250 → "250.00"; empty → null (uses the psychologist's default rate)
    sessionPrice: z
        .union([z.string(), z.number(), z.null()])
        .optional()
        .transform((v, ctx) => {
            if (v === undefined) return undefined;
            if (v === null || (typeof v === "string" && !v.trim())) return null;
            const n = typeof v === "number" ? v : Number(v.replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
            if (!Number.isFinite(n) || n < 0 || n > 100000) {
                ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Valor da sessão inválido" });
                return z.NEVER;
            }
            return n.toFixed(2);
        }),
});

// Medical Records (Anamnese/Prontuário Inicial)
export const medicalRecords = pgTable("medical_records", {
    id: serial("id").primaryKey(),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    chiefComplaint: text("chief_complaint"), // Queixa principal
    personalHistory: text("personal_history"), // Histórico pessoal
    familyHistory: text("family_history"), // Histórico familiar
    currentMedications: boolean("current_medications").default(false),
    medicationDetails: text("medication_details"),
    diagnosis: text("diagnosis"),
    icd10Code: text("icd10_code"),
    therapeuticObjectives: text("therapeutic_objectives"),
    psychologistId: integer("psychologist_id").references(() => psychologists.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertMedicalRecordSchema = createInsertSchema(medicalRecords).pick({
    patientId: true,
    chiefComplaint: true,
    personalHistory: true,
    familyHistory: true,
    currentMedications: true,
    medicationDetails: true,
    diagnosis: true,
    icd10Code: true,
    therapeuticObjectives: true,
    psychologistId: true,
});

// Clinical Sessions (Evoluções/Sessões)
export const clinicalSessions = pgTable("clinical_sessions", {
    id: serial("id").primaryKey(),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    psychologistId: integer("psychologist_id").notNull().references(() => psychologists.id),
    sessionDate: date("session_date").notNull(),
    sessionTime: time("session_time").notNull(),
    durationMinutes: integer("duration_minutes").default(50),
    sessionType: text("session_type").notNull().default("in-person"), // in-person, online
    status: text("status").notNull().default("completed"), // completed, cancelled, no-show

    // SOAP Format (optional structured fields)
    subjective: text("subjective"), // S: What patient reports
    objective: text("objective"), // O: Observations
    assessment: text("assessment"), // A: Clinical assessment
    plan: text("plan"), // P: Treatment plan

    // Free-form evolution
    evolutionNotes: text("evolution_notes").notNull(),
    clinicalObservations: text("clinical_observations"),
    nextSteps: text("next_steps"),

    // IA no atendimento: the psychologist started from an AI draft; links to the online session / transcript
    aiDraft: boolean("ai_draft").default(false),
    meetingId: integer("meeting_id"),
    transcriptId: integer("transcript_id"),

    // Version control
    version: integer("version").default(1),
    isActive: boolean("is_active").default(true),
    editedBy: integer("edited_by").references(() => users.id),

    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertClinicalSessionSchema = createInsertSchema(clinicalSessions).pick({
    patientId: true,
    psychologistId: true,
    sessionDate: true,
    sessionTime: true,
    durationMinutes: true,
    sessionType: true,
    status: true,
    subjective: true,
    objective: true,
    assessment: true,
    plan: true,
    evolutionNotes: true,
    clinicalObservations: true,
    nextSteps: true,
    aiDraft: true,
    meetingId: true,
    transcriptId: true,
});

// Patient Documents (Documentos)
export const patientDocuments = pgTable("patient_documents", {
    id: serial("id").primaryKey(),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    documentType: text("document_type").notNull(), // consent, contract, report, exam, other
    documentName: text("document_name").notNull(),
    filePath: text("file_path"), // legado (caminho em disco); novos uploads usam fileData
    fileData: bytea("file_data"),
    fileSize: integer("file_size").notNull(),
    mimeType: text("mime_type").notNull(),
    uploadedBy: integer("uploaded_by").notNull().references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    // AI summary cached once per document (the file never changes), so later views cost no tokens
    aiSummary: text("ai_summary"),
    aiSummaryAt: timestamp("ai_summary_at"),
    aiSummaryModel: text("ai_summary_model"),
});

export const insertPatientDocumentSchema = createInsertSchema(patientDocuments).pick({
    patientId: true,
    documentType: true,
    documentName: true,
    fileSize: true,
    mimeType: true,
});

// Psychological Assessments (Avaliações/Testes)
// Documents written from a template in the patient's record (Declaração, Contrato…). The body is
// the editor's JSON, encrypted (server/lib/clinical-crypto.ts); never deleted, only archived.
export const patientGeneratedDocuments = pgTable("patient_generated_documents", {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    psychologistId: integer("psychologist_id"),
    templateKey: text("template_key"),
    title: text("title").notNull(),
    contentEnc: text("content_enc").notNull(),
    createdBy: integer("created_by").notNull(),
    updatedBy: integer("updated_by"),
    archivedAt: timestamp("archived_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type PatientGeneratedDocument = typeof patientGeneratedDocuments.$inferSelect;

export const psychologicalAssessments = pgTable("psychological_assessments", {
    id: serial("id").primaryKey(),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    psychologistId: integer("psychologist_id").notNull().references(() => psychologists.id),
    assessmentName: text("assessment_name").notNull(),
    assessmentDate: date("assessment_date").notNull(),
    results: text("results"),
    filePath: text("file_path"),
    observations: text("observations"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertPsychologicalAssessmentSchema = createInsertSchema(psychologicalAssessments).pick({
    patientId: true,
    psychologistId: true,
    assessmentName: true,
    assessmentDate: true,
    results: true,
    filePath: true,
    observations: true,
});

// Audit Logs (Logs de Auditoria - LGPD)
export const auditLogs = pgTable("audit_logs", {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    userId: integer("user_id").notNull().references(() => users.id),
    action: text("action").notNull(), // view, create, update, delete, export, print
    resourceType: text("resource_type").notNull(), // patient, medical_record, clinical_session, document
    resourceId: integer("resource_id").notNull(),
    patientId: integer("patient_id").references(() => patients.id),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    details: jsonb("details"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Session History (Histórico de Versões)
export const sessionHistory = pgTable("session_history", {
    id: serial("id").primaryKey(),
    sessionId: integer("session_id").notNull().references(() => clinicalSessions.id),
    version: integer("version").notNull(),
    evolutionNotes: text("evolution_notes"),
    clinicalObservations: text("clinical_observations"),
    editedBy: integer("edited_by").notNull().references(() => users.id),
    editedAt: timestamp("edited_at").notNull().defaultNow(),
});

// Relations
export const patientsRelations = relations(patients, ({ one, many }) => ({
    creator: one(users, {
        fields: [patients.createdBy],
        references: [users.id],
    }),
    medicalRecord: one(medicalRecords),
    clinicalSessions: many(clinicalSessions),
    documents: many(patientDocuments),
    assessments: many(psychologicalAssessments),
    auditLogs: many(auditLogs),
}));

export const medicalRecordsRelations = relations(medicalRecords, ({ one }) => ({
    patient: one(patients, {
        fields: [medicalRecords.patientId],
        references: [patients.id],
    }),
    psychologist: one(psychologists, {
        fields: [medicalRecords.psychologistId],
        references: [psychologists.id],
    }),
}));

export const clinicalSessionsRelations = relations(clinicalSessions, ({ one, many }) => ({
    patient: one(patients, {
        fields: [clinicalSessions.patientId],
        references: [patients.id],
    }),
    psychologist: one(psychologists, {
        fields: [clinicalSessions.psychologistId],
        references: [psychologists.id],
    }),
    editor: one(users, {
        fields: [clinicalSessions.editedBy],
        references: [users.id],
    }),
    history: many(sessionHistory),
}));

export const patientDocumentsRelations = relations(patientDocuments, ({ one }) => ({
    patient: one(patients, {
        fields: [patientDocuments.patientId],
        references: [patients.id],
    }),
    uploader: one(users, {
        fields: [patientDocuments.uploadedBy],
        references: [users.id],
    }),
}));

export const psychologicalAssessmentsRelations = relations(psychologicalAssessments, ({ one }) => ({
    patient: one(patients, {
        fields: [psychologicalAssessments.patientId],
        references: [patients.id],
    }),
    psychologist: one(psychologists, {
        fields: [psychologicalAssessments.psychologistId],
        references: [psychologists.id],
    }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
    user: one(users, {
        fields: [auditLogs.userId],
        references: [users.id],
    }),
    patient: one(patients, {
        fields: [auditLogs.patientId],
        references: [patients.id],
    }),
}));

export const sessionHistoryRelations = relations(sessionHistory, ({ one }) => ({
    session: one(clinicalSessions, {
        fields: [sessionHistory.sessionId],
        references: [clinicalSessions.id],
    }),
    editor: one(users, {
        fields: [sessionHistory.editedBy],
        references: [users.id],
    }),
}));

// Export types
export type Patient = typeof patients.$inferSelect;
export type InsertPatient = z.infer<typeof insertPatientSchema>;

export type MedicalRecord = typeof medicalRecords.$inferSelect;
export type InsertMedicalRecord = z.infer<typeof insertMedicalRecordSchema>;

export type ClinicalSession = typeof clinicalSessions.$inferSelect;
export type InsertClinicalSession = z.infer<typeof insertClinicalSessionSchema>;

export type PatientDocument = typeof patientDocuments.$inferSelect;
export type InsertPatientDocument = z.infer<typeof insertPatientDocumentSchema>;

export type PsychologicalAssessment = typeof psychologicalAssessments.$inferSelect;
export type InsertPsychologicalAssessment = z.infer<typeof insertPsychologicalAssessmentSchema>;

export type AuditLog = typeof auditLogs.$inferSelect;
export type SessionHistory = typeof sessionHistory.$inferSelect;

// ========== PATIENT CARE MODULE ==========

// Care Templates (Formulários de Cuidado)
export const careTemplates = pgTable("care_templates", {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").references(() => companies.id), // null = template global do sistema
    psychologistId: integer("psychologist_id").references(() => users.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 255 }).notNull(),
    description: text("description"),
    isDefault: boolean("is_default").default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const insertCareTemplateSchema = createInsertSchema(careTemplates).pick({
    psychologistId: true,
    title: true,
    description: true,
    isDefault: true,
});
export type CareTemplate = typeof careTemplates.$inferSelect;
export type InsertCareTemplate = z.infer<typeof insertCareTemplateSchema>;

// Care Template Questions (Perguntas de Formulário)
export const careTemplateQuestions = pgTable("care_template_questions", {
    id: serial("id").primaryKey(),
    templateId: integer("template_id").notNull().references(() => careTemplates.id, { onDelete: "cascade" }),
    questionText: text("question_text").notNull(),
    questionType: varchar("question_type", { length: 50 }).notNull().default("text"), // text | textarea | scale | multiple_choice
    options: jsonb("options"), // for multiple_choice: string[]
    isRequired: boolean("is_required").notNull().default(true),
    orderIndex: integer("order_index").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertCareTemplateQuestionSchema = createInsertSchema(careTemplateQuestions).pick({
    templateId: true,
    questionText: true,
    questionType: true,
    options: true,
    isRequired: true,
    orderIndex: true,
});
export type CareTemplateQuestion = typeof careTemplateQuestions.$inferSelect;
export type InsertCareTemplateQuestion = z.infer<typeof insertCareTemplateQuestionSchema>;

// Care Dispatches (Envios de Formulário)
export const careDispatches = pgTable("care_dispatches", {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    psychologistId: integer("psychologist_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    patientId: integer("patient_id").notNull().references(() => patients.id, { onDelete: "cascade" }),
    templateId: integer("template_id").references(() => careTemplates.id, { onDelete: "set null" }),
    subject: varchar("subject", { length: 255 }).notNull(),
    customMessage: text("custom_message"),
    responseToken: varchar("response_token", { length: 255 }).notNull().unique(),
    tokenExpiresAt: timestamp("token_expires_at").notNull(),
    status: varchar("status", { length: 50 }).notNull().default("sent"), // sent | opened | answered | expired
    sentToEmail: varchar("sent_to_email", { length: 255 }).notNull(),
    sentAt: timestamp("sent_at").notNull().defaultNow(),
    openedAt: timestamp("opened_at"),
    answeredAt: timestamp("answered_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertCareDispatchSchema = createInsertSchema(careDispatches).pick({
    psychologistId: true,
    patientId: true,
    templateId: true,
    subject: true,
    customMessage: true,
    responseToken: true,
    tokenExpiresAt: true,
    status: true,
    sentToEmail: true,
});
export type CareDispatch = typeof careDispatches.$inferSelect;
export type InsertCareDispatch = z.infer<typeof insertCareDispatchSchema>;

// Care Dispatch Questions (Snapshot das Perguntas no Momento do Envio)
export const careDispatchQuestions = pgTable("care_dispatch_questions", {
    id: serial("id").primaryKey(),
    dispatchId: integer("dispatch_id").notNull().references(() => careDispatches.id, { onDelete: "cascade" }),
    questionText: text("question_text").notNull(),
    questionType: varchar("question_type", { length: 50 }).notNull().default("text"),
    options: jsonb("options"),
    isRequired: boolean("is_required").notNull().default(true),
    orderIndex: integer("order_index").notNull().default(0),
});

export const insertCareDispatchQuestionSchema = createInsertSchema(careDispatchQuestions).pick({
    dispatchId: true,
    questionText: true,
    questionType: true,
    options: true,
    isRequired: true,
    orderIndex: true,
});
export type CareDispatchQuestion = typeof careDispatchQuestions.$inferSelect;
export type InsertCareDispatchQuestion = z.infer<typeof insertCareDispatchQuestionSchema>;

// Care Responses (Respostas do Paciente)
export const careResponses = pgTable("care_responses", {
    id: serial("id").primaryKey(),
    dispatchId: integer("dispatch_id").notNull().references(() => careDispatches.id, { onDelete: "cascade" }),
    dispatchQuestionId: integer("dispatch_question_id").notNull().references(() => careDispatchQuestions.id, { onDelete: "cascade" }),
    answerText: text("answer_text"),
    answerChoice: varchar("answer_choice", { length: 255 }),
    answerScale: integer("answer_scale"),
    submittedAt: timestamp("submitted_at").notNull().defaultNow(),
});

export const insertCareResponseSchema = createInsertSchema(careResponses).pick({
    dispatchId: true,
    dispatchQuestionId: true,
    answerText: true,
    answerChoice: true,
    answerScale: true,
});
export type CareResponse = typeof careResponses.$inferSelect;
export type InsertCareResponse = z.infer<typeof insertCareResponseSchema>;

// Care Relations
export const careTemplatesRelations = relations(careTemplates, ({ one, many }) => ({
    psychologist: one(users, {
        fields: [careTemplates.psychologistId],
        references: [users.id],
    }),
    questions: many(careTemplateQuestions),
    dispatches: many(careDispatches),
}));

export const careTemplateQuestionsRelations = relations(careTemplateQuestions, ({ one }) => ({
    template: one(careTemplates, {
        fields: [careTemplateQuestions.templateId],
        references: [careTemplates.id],
    }),
}));

export const careDispatchesRelations = relations(careDispatches, ({ one, many }) => ({
    psychologist: one(users, {
        fields: [careDispatches.psychologistId],
        references: [users.id],
    }),
    patient: one(patients, {
        fields: [careDispatches.patientId],
        references: [patients.id],
    }),
    template: one(careTemplates, {
        fields: [careDispatches.templateId],
        references: [careTemplates.id],
    }),
    questions: many(careDispatchQuestions),
    responses: many(careResponses),
}));

export const careDispatchQuestionsRelations = relations(careDispatchQuestions, ({ one, many }) => ({
    dispatch: one(careDispatches, {
        fields: [careDispatchQuestions.dispatchId],
        references: [careDispatches.id],
    }),
    responses: many(careResponses),
}));

export const careResponsesRelations = relations(careResponses, ({ one }) => ({
    dispatch: one(careDispatches, {
        fields: [careResponses.dispatchId],
        references: [careDispatches.id],
    }),
    question: one(careDispatchQuestions, {
        fields: [careResponses.dispatchQuestionId],
        references: [careDispatchQuestions.id],
    }),
}));

// ========== PATIENT TRANSFERS ==========
// Histórico imutável de transferências de responsabilidade

export const patientTransfers = pgTable("patient_transfers", {
    id: serial("id").primaryKey(),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    fromPsychologistId: integer("from_psychologist_id").references(() => psychologists.id),
    toPsychologistId: integer("to_psychologist_id").notNull().references(() => psychologists.id),
    transferredByAdminId: integer("transferred_by_admin_id").notNull().references(() => users.id),
    reason: text("reason"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type PatientTransfer = typeof patientTransfers.$inferSelect;


// ========== IA NO ATENDIMENTO: CONSENTIMENTO E TRANSCRIÇÃO ==========
// psychologistId here is psychologists.id (as in clinical_sessions). Clinical text is stored
// encrypted (server/lib/clinical-crypto.ts, "v1:…"); these tables never hold plain text.

export const sessionConsents = pgTable("session_consents", {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    psychologistId: integer("psychologist_id").notNull().references(() => psychologists.id),
    termVersion: text("term_version").notNull(),
    termText: text("term_text").notNull(), // the exact text the signer saw
    termHash: text("term_hash").notNull(), // SHA-256 of termText
    status: text("status").notNull().default("pending"), // pending | accepted | declined | revoked | expired
    tokenHash: text("token_hash").notNull().unique(), // SHA-256 of the link token; the token itself is never stored
    expiresAt: timestamp("expires_at").notNull(), // answer deadline (pending only)
    sentBy: integer("sent_by").notNull().references(() => users.id),
    sentAt: timestamp("sent_at").notNull().defaultNow(),
    respondedAt: timestamp("responded_at"),
    signerName: text("signer_name"),
    signerCpf: text("signer_cpf"),
    signerRole: text("signer_role"), // patient | guardian
    ip: text("ip"),
    userAgent: text("user_agent"),
    revokedAt: timestamp("revoked_at"),
    revokedBy: text("revoked_by"), // patient | psychologist
    revokeReason: text("revoke_reason"),
    revokeChoice: text("revoke_choice"), // kept | deleted (decided by the psychologist)
    createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type SessionConsent = typeof sessionConsents.$inferSelect;

export const sessionTranscripts = pgTable("session_transcripts", {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    psychologistId: integer("psychologist_id").notNull().references(() => psychologists.id),
    meetingId: integer("meeting_id"),
    clinicalSessionId: integer("clinical_session_id"),
    consentId: integer("consent_id").notNull().references(() => sessionConsents.id),
    status: text("status").notNull().default("recording"), // recording | processing | ready | failed | deleted
    verbalConfirmedAt: timestamp("verbal_confirmed_at").notNull(),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    endedAt: timestamp("ended_at"),
    durationSec: integer("duration_sec"),
    summaryEnc: text("summary_enc"),
    summaryBlocksEnc: text("summary_blocks_enc"), // partial summaries while the summary is built step by step
    summaryModel: text("summary_model"),
    summaryAt: timestamp("summary_at"),
    deletedAt: timestamp("deleted_at"),
    deletedReason: text("deleted_reason"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type SessionTranscript = typeof sessionTranscripts.$inferSelect;

export const sessionTranscriptParts = pgTable("session_transcript_parts", {
    id: serial("id").primaryKey(),
    transcriptId: integer("transcript_id").notNull().references(() => sessionTranscripts.id),
    seq: integer("seq").notNull(),
    speaker: text("speaker").notNull(), // psychologist | patient
    startSec: integer("start_sec").notNull(),
    textEnc: text("text_enc").notNull(), // encrypted JSON [{s: seconds from start, t: text}]
    createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [unique("session_transcript_parts_seq").on(t.transcriptId, t.seq, t.speaker)]);

// Acompanhamento entre sessões (IA no atendimento, fase 5): cache of the last AI reading of the
// patient's evolutions (+ session summaries), one per patient + psychologist, content encrypted.
export const patientFollowups = pgTable("patient_followups", {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    patientId: integer("patient_id").notNull().references(() => patients.id),
    psychologistId: integer("psychologist_id").notNull().references(() => psychologists.id),
    contentEnc: text("content_enc").notNull(),
    sourceSessionIds: jsonb("source_session_ids").$type<number[]>().notNull(),
    sourceTranscriptIds: jsonb("source_transcript_ids").$type<number[]>().notNull(),
    model: text("model").notNull(),
    generatedAt: timestamp("generated_at").notNull().defaultNow(),
}, (t) => [unique("patient_followups_pair").on(t.patientId, t.psychologistId)]);

export type PatientFollowup = typeof patientFollowups.$inferSelect;

// Autocadastro do paciente por link: one active link per psychologist (psychologists.id).
// Only the SHA-256 of the token is used to find the link; token_enc (encrypted) lets its owner copy it again.
export const patientIntakeLinks = pgTable("patient_intake_links", {
    id: serial("id").primaryKey(),
    companyId: integer("company_id").notNull().references(() => companies.id),
    psychologistId: integer("psychologist_id").notNull().references(() => psychologists.id),
    createdBy: integer("created_by").notNull().references(() => users.id),
    tokenHash: text("token_hash").notNull().unique(),
    tokenEnc: text("token_enc"),
    status: text("status").notNull().default("active"), // active | revoked
    createdAt: timestamp("created_at").notNull().defaultNow(),
    revokedAt: timestamp("revoked_at"),
    revokedBy: integer("revoked_by"),
    usesCount: integer("uses_count").notNull().default(0),
    lastUsedAt: timestamp("last_used_at"),
    duplicateCount: integer("duplicate_count").notNull().default(0),
    lastDuplicateAt: timestamp("last_duplicate_at"),
});

export type PatientIntakeLink = typeof patientIntakeLinks.$inferSelect;
