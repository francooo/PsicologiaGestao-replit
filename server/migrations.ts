import { pool } from "./db";
import { log } from "./log";
import { DEFAULT_COMPANY_SLUG } from "@shared/schema";

/**
 * Small, additive, idempotent schema changes applied on startup (like the seeds),
 * so every database the server points at gets them without a manual db:push.
 * Only ADD COLUMN IF NOT EXISTS — never drops or rewrites data.
 */
export async function runStartupMigrations() {
  try {
    await pool.query(`
      ALTER TABLE patient_documents
        ADD COLUMN IF NOT EXISTS ai_summary text,
        ADD COLUMN IF NOT EXISTS ai_summary_at timestamp,
        ADD COLUMN IF NOT EXISTS ai_summary_model text
    `);
    await pool.query(`
      ALTER TABLE appointments
        ADD COLUMN IF NOT EXISTS session_type text
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS access_invites (
        id serial PRIMARY KEY,
        email text NOT NULL,
        role text NOT NULL DEFAULT 'admin',
        company_id integer,
        invited_by_user_id integer REFERENCES users(id),
        created_at timestamp NOT NULL DEFAULT now(),
        accepted_at timestamp,
        accepted_user_id integer REFERENCES users(id)
      )
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS access_invites_company_email_idx
        ON access_invites (COALESCE(company_id, 0), lower(email))
    `);
    // Sign-up date (Contas sem clínica); accounts that already exist stay without one
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at timestamp`);
    await pool.query(`ALTER TABLE users ALTER COLUMN created_at SET DEFAULT now()`);
    await migrateCompanies();
    await migrateAgent();
    await migrateCrm();
    await migrateClinicalAi();
    await migratePatientIntake();
    await migrateSelfOnboarding();
    await migrateEmailLog();
    await migrateMonthlyClosing();
    await migrateDocumentTemplates();
    // Appointment → Google Calendar event (schema's calendarEvents; may predate these migrations)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS calendar_events (
        id serial PRIMARY KEY,
        appointment_id integer NOT NULL REFERENCES appointments(id),
        google_event_id text NOT NULL,
        user_id integer NOT NULL REFERENCES users(id),
        last_synced timestamp NOT NULL DEFAULT now()
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS calendar_events_appointment_idx ON calendar_events (appointment_id)`);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS room_booking_events (
        id serial PRIMARY KEY,
        booking_id integer NOT NULL UNIQUE REFERENCES room_bookings(id) ON DELETE CASCADE,
        google_event_id text NOT NULL,
        user_id integer NOT NULL REFERENCES users(id),
        last_synced timestamp NOT NULL DEFAULT now()
      )
    `);
    // WhatsApp (wa.me) message texts per clinic, and reminders already sent
    await pool.query(`
      CREATE TABLE IF NOT EXISTS message_templates (
        id serial PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id),
        key text NOT NULL,
        body text NOT NULL,
        updated_by integer REFERENCES users(id) ON DELETE SET NULL,
        updated_at timestamp NOT NULL DEFAULT now(),
        CONSTRAINT message_templates_company_key UNIQUE (company_id, key)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS appointment_reminders (
        appointment_id integer PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE,
        company_id integer NOT NULL REFERENCES companies(id),
        sent_by integer REFERENCES users(id) ON DELETE SET NULL,
        sent_at timestamp NOT NULL DEFAULT now()
      )
    `);
    // Automatic WhatsApp reminders through Twilio: per-clinic switch/lead time and the send log
    await pool.query(`
      ALTER TABLE companies
        ADD COLUMN IF NOT EXISTS whatsapp_auto_reminders boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS reminder_lead_hours integer NOT NULL DEFAULT 24
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS whatsapp_messages (
        id serial PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id),
        appointment_id integer REFERENCES appointments(id) ON DELETE CASCADE,
        kind text NOT NULL,
        to_phone text,
        status text NOT NULL,
        twilio_sid text,
        error text,
        created_at timestamp NOT NULL DEFAULT now(),
        updated_at timestamp NOT NULL DEFAULT now(),
        CONSTRAINT whatsapp_messages_appointment_kind UNIQUE (appointment_id, kind)
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS whatsapp_messages_twilio_sid_idx ON whatsapp_messages (twilio_sid)`);
    // Session confirmation by WhatsApp buttons: which button the patient tapped, and when
    await pool.query(`
      ALTER TABLE whatsapp_messages
        ADD COLUMN IF NOT EXISTS reply text,
        ADD COLUMN IF NOT EXISTS replied_at timestamp
    `);
    // Receita Saúde assistant: psychologist's CPF + which sessions already had the receipt issued
    await pool.query(`ALTER TABLE psychologists ADD COLUMN IF NOT EXISTS cpf text`);
    // Each professional's own title (Perfil): psicologa (default) or psicanalista
    await pool.query(`ALTER TABLE psychologists ADD COLUMN IF NOT EXISTS professional_title text NOT NULL DEFAULT 'psicologa'`);
    // Self-service subscriptions (Asaas): only these clinics have their plan enforced
    await pool.query(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS billing_provider text`);
    await pool.query(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS asaas_customer_id text`);
    await pool.query(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS asaas_subscription_id text`);
    await pool.query(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS billing_status text`);
    await pool.query(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS trial_ends_at date`);
    await pool.query(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS billing_document text`);
    await pool.query(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS billing_phone text`);
    await pool.query(`ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS external_id text`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS subscription_payments_external_id_key ON subscription_payments (external_id)`);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS asaas_webhook_events (
        id text PRIMARY KEY,
        event text NOT NULL,
        company_id integer,
        payload jsonb NOT NULL,
        processed_at timestamptz,
        error text,
        received_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS health_receipts (
        id serial PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id),
        appointment_id integer NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
        psychologist_id integer NOT NULL,
        patient_id integer,
        amount numeric(10,2) NOT NULL,
        payer_cpf text NOT NULL,
        beneficiary_cpf text,
        issued_at timestamptz NOT NULL DEFAULT now(),
        issued_by integer NOT NULL,
        CONSTRAINT health_receipts_appointment UNIQUE (appointment_id)
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS health_receipts_company_idx ON health_receipts (company_id)`);
    // "Remarcar": history of a session's moves (shared/schema.ts appointmentReschedules)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS appointment_reschedules (
        id serial PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id),
        appointment_id integer NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
        from_date date NOT NULL,
        from_start_time time NOT NULL,
        from_end_time time NOT NULL,
        from_room_id integer NOT NULL,
        to_date date NOT NULL,
        to_start_time time NOT NULL,
        to_end_time time NOT NULL,
        to_room_id integer NOT NULL,
        requested_by text NOT NULL,
        reason text,
        created_by integer REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamp NOT NULL DEFAULT now()
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS appointment_reschedules_appointment_idx ON appointment_reschedules (appointment_id)`);
  } catch (error) {
    log(`startup migration failed: ${(error as Error).message}`);
    throw error;
  }
}

// Tables that hold clinic data directly; their children inherit the company via the parent.
const COMPANY_TABLES = [
  "psychologists",
  "rooms",
  "appointments",
  "transactions",
  "room_bookings",
  "patients",
  "invoices",
  "meetings",
  "commission_payout_configs",
  "commissions",
  "care_templates",
  "care_dispatches",
  "audit_logs",
];

/**
 * Multi-company base (fase 0): companies + memberships, company_id on the clinic tables,
 * and a one-time move of all existing data into "Empresa 1". Until every route writes
 * company_id itself, the column defaults to Empresa 1 so new rows keep landing there.
 */
async function migrateCompanies() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_migrations (
      name text PRIMARY KEY,
      applied_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS companies (
      id serial PRIMARY KEY,
      name text NOT NULL,
      slug text NOT NULL UNIQUE,
      cnpj text,
      logo_url text,
      status text NOT NULL DEFAULT 'active',
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS company_memberships (
      id serial PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'psychologist',
      status text NOT NULL DEFAULT 'active',
      created_at timestamp NOT NULL DEFAULT now(),
      CONSTRAINT company_memberships_user_company UNIQUE (user_id, company_id)
    )
  `);
  // Clinic logo (fase 4), stored like profile photos: Vercel's filesystem is ephemeral
  await pool.query(`
    ALTER TABLE companies
      ADD COLUMN IF NOT EXISTS logo_data bytea,
      ADD COLUMN IF NOT EXISTS logo_mime_type text
  `);
  // Access expiry and AI switch per clinic, set by the platform admin
  await pool.query(`
    ALTER TABLE companies
      ADD COLUMN IF NOT EXISTS access_valid_until date,
      ADD COLUMN IF NOT EXISTS ai_enabled boolean NOT NULL DEFAULT true
  `);
  // Last login / last use per user, shown in the owner panel
  await pool.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
      ADD COLUMN IF NOT EXISTS last_seen_at timestamptz
  `);
  // Subscriptions (owner panel): plan/price per clinic, payments and change history
  await pool.query(`
    ALTER TABLE companies
      ADD COLUMN IF NOT EXISTS plan text,
      ADD COLUMN IF NOT EXISTS monthly_price numeric(10,2),
      ADD COLUMN IF NOT EXISTS subscription_started_at date
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS subscription_payments (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      amount numeric(10,2) NOT NULL,
      paid_at date NOT NULL,
      reference_month text NOT NULL,
      months_covered integer NOT NULL DEFAULT 1,
      method text NOT NULL,
      notes text,
      valid_until_after date,
      created_by integer REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS subscription_payments_company_idx ON subscription_payments (company_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS subscription_payments_paid_at_idx ON subscription_payments (paid_at)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS subscription_events (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      type text NOT NULL,
      details jsonb,
      user_id integer REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS subscription_events_company_created_idx ON subscription_events (company_id, created_at)`);
  // A fresh database may not have every table yet (they come from db:push).
  const { rows: present } = await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename = ANY($1)`,
    [COMPANY_TABLES]
  );
  const tables = COMPANY_TABLES.filter((t) => present.some((r: { tablename: string }) => r.tablename === t));
  for (const table of tables) {
    await pool.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS company_id integer REFERENCES companies(id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS ${table}_company_id_idx ON ${table} (company_id)`);
  }

  await runOnce("companies_backfill", async (client) => {
    await client.query(
      `INSERT INTO companies (name, slug) VALUES ('Empresa 1', $1) ON CONFLICT (slug) DO NOTHING`,
      [DEFAULT_COMPANY_SLUG]
    );
    const { rows } = await client.query(`SELECT id FROM companies WHERE slug = $1`, [DEFAULT_COMPANY_SLUG]);
    const companyId = Number(rows[0].id);

    for (const table of tables) {
      if (table === "care_templates") {
        // Only templates owned by a psychologist belong to the clinic; the rest stay global.
        await client.query(
          `UPDATE care_templates SET company_id = $1 WHERE company_id IS NULL AND psychologist_id IS NOT NULL`,
          [companyId]
        );
        continue;
      }
      await client.query(`UPDATE ${table} SET company_id = $1 WHERE company_id IS NULL`, [companyId]);
      await client.query(`ALTER TABLE ${table} ALTER COLUMN company_id SET DEFAULT ${companyId}`);
    }

    await client.query(
      `INSERT INTO company_memberships (user_id, company_id, role, status)
         SELECT id, $1, role, status FROM users
       ON CONFLICT (user_id, company_id) DO NOTHING`,
      [companyId]
    );
    log(`companies backfill: existing data moved to Empresa 1 (id ${companyId})`);
  });

  // Invites created before they were company-scoped belong to Empresa 1 (fase 1).
  await runOnce("access_invites_company", async (client) => {
    await client.query(
      `UPDATE access_invites SET company_id = (SELECT id FROM companies WHERE slug = $1) WHERE company_id IS NULL`,
      [DEFAULT_COMPANY_SLUG]
    );
  });

  // Fase 2: every insert now stores company_id, so the Empresa 1 default goes away and the
  // column becomes required — a missed insert path fails instead of landing in Empresa 1.
  await runOnce("company_id_required", async (client) => {
    const { rows } = await client.query(`SELECT id FROM companies WHERE slug = $1`, [DEFAULT_COMPANY_SLUG]);
    const companyId = Number(rows[0].id);
    // Templates a psychologist created while there was no default for this table
    if (tables.includes("care_templates")) {
      await client.query(
        `UPDATE care_templates SET company_id = $1 WHERE company_id IS NULL AND psychologist_id IS NOT NULL`,
        [companyId]
      );
    }
    for (const table of tables.filter((t) => t !== "care_templates")) {
      await client.query(`UPDATE ${table} SET company_id = $1 WHERE company_id IS NULL`, [companyId]);
      await client.query(`ALTER TABLE ${table} ALTER COLUMN company_id DROP DEFAULT`);
      await client.query(`ALTER TABLE ${table} ALTER COLUMN company_id SET NOT NULL`);
    }
  });

  // A patient's CPF is unique within a company, no longer across the whole system.
  if (tables.includes("patients")) {
    await runOnce("patients_cpf_per_company", async (client) => {
      const { rows } = await client.query(
        `SELECT c.conname FROM pg_constraint c
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
         WHERE c.conrelid = 'patients'::regclass AND c.contype = 'u'
           AND array_length(c.conkey, 1) = 1 AND a.attname = 'cpf'`
      );
      for (const { conname } of rows) {
        await client.query(`ALTER TABLE patients DROP CONSTRAINT "${conname}"`);
      }
      const { rows: existing } = await client.query(
        `SELECT 1 FROM pg_constraint WHERE conrelid = 'patients'::regclass AND conname = 'patients_company_cpf'`
      );
      if (existing.length === 0) {
        await client.query(`ALTER TABLE patients ADD CONSTRAINT patients_company_cpf UNIQUE (company_id, cpf)`);
      }
    });
  }
}

/** Assistente (agente de IA): conversations, the model transcript and pending actions. */
async function migrateAgent() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_conversations (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS agent_conversations_user_idx ON agent_conversations (user_id, company_id)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_messages (
      id serial PRIMARY KEY,
      conversation_id integer NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
      role text NOT NULL,
      content text NOT NULL DEFAULT '',
      tool_calls jsonb,
      tool_call_id text,
      action_id integer,
      via_audio boolean NOT NULL DEFAULT false,
      created_at timestamp NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS agent_messages_conversation_idx ON agent_messages (conversation_id, id)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_actions (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id integer NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
      type text NOT NULL,
      payload jsonb NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      result jsonb,
      created_at timestamp NOT NULL DEFAULT now(),
      resolved_at timestamp
    )
  `);
}

/**
 * IA no atendimento (clinical_sessions columns; later phases add their tables here).
 * Additive and idempotent, runs on each cold start.
 */
/** Autocadastro do paciente por link: links per psychologist + where each patient came from. */
async function migrateEmailLog() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS email_log (
      id serial PRIMARY KEY,
      kind text NOT NULL,
      company_id integer REFERENCES companies(id) ON DELETE SET NULL,
      recipient text NOT NULL,
      provider text NOT NULL,
      status text NOT NULL,
      error text,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS email_log_created_idx ON email_log (created_at);
  `);
}

async function migrateMonthlyClosing() {
  await pool.query(`
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS session_price decimal(10,2);
    ALTER TABLE psychologists ADD COLUMN IF NOT EXISTS pix_key text;
    CREATE TABLE IF NOT EXISTS monthly_charges (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      psychologist_id integer NOT NULL,
      patient_id integer NOT NULL REFERENCES patients(id),
      month text NOT NULL,
      sessions_count integer NOT NULL DEFAULT 0,
      charged_missed_count integer NOT NULL DEFAULT 0,
      amount decimal(10,2) NOT NULL DEFAULT 0,
      dates jsonb,
      status text NOT NULL DEFAULT 'open',
      charged_at timestamp,
      charged_by integer,
      paid_at date,
      paid_method text,
      paid_by integer,
      transaction_id integer,
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now(),
      CONSTRAINT monthly_charges_unique UNIQUE (company_id, psychologist_id, patient_id, month)
    );
    CREATE INDEX IF NOT EXISTS monthly_charges_company_month_idx ON monthly_charges (company_id, month);
  `);
}

async function migrateDocumentTemplates() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS document_templates (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      psychologist_id integer NOT NULL DEFAULT 0,
      key text NOT NULL,
      title text NOT NULL,
      content jsonb NOT NULL,
      active boolean NOT NULL DEFAULT true,
      updated_by integer,
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now(),
      CONSTRAINT document_templates_unique UNIQUE (company_id, psychologist_id, key)
    );
    CREATE TABLE IF NOT EXISTS patient_generated_documents (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      patient_id integer NOT NULL REFERENCES patients(id),
      psychologist_id integer,
      template_key text,
      title text NOT NULL,
      content_enc text NOT NULL,
      created_by integer NOT NULL,
      updated_by integer,
      archived_at timestamp,
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS patient_generated_documents_patient_idx ON patient_generated_documents (company_id, patient_id);
  `);
}

async function migrateSelfOnboarding() {
  await pool.query(`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS self_signup boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS terms_accepted_at timestamp,
      ADD COLUMN IF NOT EXISTS terms_accepted_ip text;
    ALTER TABLE companies ADD COLUMN IF NOT EXISTS signup_source text;
    CREATE TABLE IF NOT EXISTS ai_usage_daily (
      company_id integer NOT NULL REFERENCES companies(id),
      day date NOT NULL,
      count integer NOT NULL DEFAULT 0,
      PRIMARY KEY (company_id, day)
    );
  `);
}

async function migratePatientIntake() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS patient_intake_links (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      psychologist_id integer NOT NULL REFERENCES psychologists(id),
      created_by integer NOT NULL REFERENCES users(id),
      token_hash text NOT NULL UNIQUE,
      token_enc text,
      status text NOT NULL DEFAULT 'active',
      created_at timestamp NOT NULL DEFAULT now(),
      revoked_at timestamp,
      revoked_by integer,
      uses_count integer NOT NULL DEFAULT 0,
      last_used_at timestamp,
      duplicate_count integer NOT NULL DEFAULT 0,
      last_duplicate_at timestamp
    );
    CREATE INDEX IF NOT EXISTS patient_intake_links_psych_idx ON patient_intake_links (psychologist_id, status);
    ALTER TABLE patients
      ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'staff',
      ADD COLUMN IF NOT EXISTS intake_link_id integer,
      ADD COLUMN IF NOT EXISTS intake_reviewed_at timestamp,
      ADD COLUMN IF NOT EXISTS intake_reviewed_by integer,
      ADD COLUMN IF NOT EXISTS privacy_accepted_at timestamp,
      ADD COLUMN IF NOT EXISTS intake_ip text,
      ADD COLUMN IF NOT EXISTS intake_user_agent text;
    CREATE INDEX IF NOT EXISTS patients_intake_link_idx ON patients (intake_link_id, created_at);
  `);
}

async function migrateClinicalAi() {
  await pool.query(`
    ALTER TABLE clinical_sessions
      ADD COLUMN IF NOT EXISTS ai_draft boolean DEFAULT false,
      ADD COLUMN IF NOT EXISTS meeting_id integer,
      ADD COLUMN IF NOT EXISTS transcript_id integer
  `);
  // Fase 2–3: consent by link and session transcripts (clinical text only encrypted)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS session_consents (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      patient_id integer NOT NULL REFERENCES patients(id),
      psychologist_id integer NOT NULL REFERENCES psychologists(id),
      term_version text NOT NULL,
      term_text text NOT NULL,
      term_hash text NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      token_hash text NOT NULL UNIQUE,
      expires_at timestamp NOT NULL,
      sent_by integer NOT NULL REFERENCES users(id),
      sent_at timestamp NOT NULL DEFAULT now(),
      responded_at timestamp,
      signer_name text,
      signer_cpf text,
      signer_role text,
      ip text,
      user_agent text,
      revoked_at timestamp,
      revoked_by text,
      revoke_reason text,
      revoke_choice text,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS session_consents_patient_idx ON session_consents (patient_id, psychologist_id);
    CREATE TABLE IF NOT EXISTS session_transcripts (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      patient_id integer NOT NULL REFERENCES patients(id),
      psychologist_id integer NOT NULL REFERENCES psychologists(id),
      meeting_id integer,
      clinical_session_id integer,
      consent_id integer NOT NULL REFERENCES session_consents(id),
      status text NOT NULL DEFAULT 'recording',
      verbal_confirmed_at timestamp NOT NULL,
      started_at timestamp NOT NULL DEFAULT now(),
      ended_at timestamp,
      duration_sec integer,
      summary_enc text,
      summary_model text,
      summary_at timestamp,
      deleted_at timestamp,
      deleted_reason text,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS session_transcripts_patient_idx ON session_transcripts (patient_id, psychologist_id);
    CREATE INDEX IF NOT EXISTS session_transcripts_meeting_idx ON session_transcripts (meeting_id);
    CREATE TABLE IF NOT EXISTS session_transcript_parts (
      id serial PRIMARY KEY,
      transcript_id integer NOT NULL REFERENCES session_transcripts(id),
      seq integer NOT NULL,
      speaker text NOT NULL,
      start_sec integer NOT NULL,
      text_enc text NOT NULL,
      created_at timestamp NOT NULL DEFAULT now(),
      CONSTRAINT session_transcript_parts_seq UNIQUE (transcript_id, seq, speaker)
    );
    ALTER TABLE session_transcripts ADD COLUMN IF NOT EXISTS summary_blocks_enc text;
    CREATE TABLE IF NOT EXISTS patient_followups (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      patient_id integer NOT NULL REFERENCES patients(id),
      psychologist_id integer NOT NULL REFERENCES psychologists(id),
      content_enc text NOT NULL,
      source_session_ids jsonb NOT NULL,
      source_transcript_ids jsonb NOT NULL,
      model text NOT NULL,
      generated_at timestamp NOT NULL DEFAULT now(),
      CONSTRAINT patient_followups_pair UNIQUE (patient_id, psychologist_id)
    );
  `);
}

/**
 * CRM de leads (shared/crm-schema.ts). One round trip: every statement is IF NOT EXISTS, and this
 * runs on each cold start.
 */
async function migrateCrm() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS crm_pipelines (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      owner_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name text NOT NULL,
      position integer NOT NULL DEFAULT 0,
      is_default boolean NOT NULL DEFAULT false,
      card_fields jsonb,
      archived_at timestamp,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS crm_pipelines_owner_idx ON crm_pipelines (company_id, owner_user_id);
    CREATE TABLE IF NOT EXISTS crm_stages (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      pipeline_id integer NOT NULL REFERENCES crm_pipelines(id) ON DELETE CASCADE,
      name text NOT NULL,
      tone text NOT NULL DEFAULT 'info',
      kind text NOT NULL DEFAULT 'open',
      position integer NOT NULL DEFAULT 0,
      stale_days integer,
      archived_at timestamp,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS crm_stages_pipeline_idx ON crm_stages (pipeline_id);
    CREATE TABLE IF NOT EXISTS crm_tags (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      owner_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name text NOT NULL,
      tone text NOT NULL DEFAULT 'info',
      archived_at timestamp,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS crm_tags_owner_idx ON crm_tags (company_id, owner_user_id);
    CREATE TABLE IF NOT EXISTS crm_options (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      owner_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type text NOT NULL,
      label text NOT NULL,
      position integer NOT NULL DEFAULT 0,
      archived_at timestamp,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS crm_options_owner_idx ON crm_options (company_id, owner_user_id, type);
    CREATE TABLE IF NOT EXISTS crm_custom_fields (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      owner_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pipeline_id integer REFERENCES crm_pipelines(id) ON DELETE CASCADE,
      label text NOT NULL,
      type text NOT NULL,
      options jsonb,
      required boolean NOT NULL DEFAULT false,
      show_on_card boolean NOT NULL DEFAULT false,
      position integer NOT NULL DEFAULT 0,
      archived_at timestamp,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS crm_fields_owner_idx ON crm_custom_fields (company_id, owner_user_id);
    CREATE TABLE IF NOT EXISTS crm_leads (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      owner_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pipeline_id integer NOT NULL REFERENCES crm_pipelines(id),
      stage_id integer NOT NULL REFERENCES crm_stages(id),
      position double precision NOT NULL DEFAULT 0,
      name text NOT NULL,
      phone text,
      email text,
      source_id integer REFERENCES crm_options(id),
      interest text,
      modality text,
      estimated_value numeric(10,2),
      status text NOT NULL DEFAULT 'open',
      lost_reason_id integer REFERENCES crm_options(id),
      lost_note text,
      next_action_at timestamp,
      stage_entered_at timestamp NOT NULL DEFAULT now(),
      closed_at timestamp,
      custom_values jsonb,
      patient_id integer REFERENCES patients(id) ON DELETE SET NULL,
      archived_at timestamp,
      anonymized_at timestamp,
      created_at timestamp NOT NULL DEFAULT now(),
      updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS crm_leads_owner_idx ON crm_leads (company_id, owner_user_id);
    CREATE INDEX IF NOT EXISTS crm_leads_stage_idx ON crm_leads (stage_id, position);
    CREATE TABLE IF NOT EXISTS crm_lead_tags (
      lead_id integer NOT NULL REFERENCES crm_leads(id) ON DELETE CASCADE,
      tag_id integer NOT NULL REFERENCES crm_tags(id) ON DELETE CASCADE,
      PRIMARY KEY (lead_id, tag_id)
    );
    CREATE TABLE IF NOT EXISTS crm_lead_events (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      lead_id integer NOT NULL REFERENCES crm_leads(id) ON DELETE CASCADE,
      user_id integer REFERENCES users(id) ON DELETE SET NULL,
      type text NOT NULL,
      details jsonb,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS crm_lead_events_lead_idx ON crm_lead_events (lead_id, created_at);
    CREATE TABLE IF NOT EXISTS crm_tasks (
      id serial PRIMARY KEY,
      company_id integer NOT NULL REFERENCES companies(id),
      owner_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      lead_id integer NOT NULL REFERENCES crm_leads(id) ON DELETE CASCADE,
      title text NOT NULL,
      due_at timestamp NOT NULL,
      done_at timestamp,
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS crm_tasks_owner_idx ON crm_tasks (company_id, owner_user_id, done_at);
  `);
}

type Client = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/**
 * Runs a data migration once per database, recorded in app_migrations. Serverless cold
 * starts can get here concurrently: lock, then re-check inside the transaction.
 */
async function runOnce(name: string, migrate: (client: Client) => Promise<void>) {
  const { rows: done } = await pool.query(`SELECT 1 FROM app_migrations WHERE name = $1`, [name]);
  if (done.length > 0) return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [name]);
    const { rows: again } = await client.query(`SELECT 1 FROM app_migrations WHERE name = $1`, [name]);
    if (again.length === 0) {
      await migrate(client);
      await client.query(`INSERT INTO app_migrations (name) VALUES ($1)`, [name]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
