import { Router } from 'express';
import { storage } from '../storage';
import { insertPatientSchema, insertMedicalRecordSchema, insertClinicalSessionSchema, insertPatientDocumentSchema, insertPsychologicalAssessmentSchema } from '@shared/schema';
import { z } from 'zod';
import multer from 'multer';
import path from 'path';
import { summarizeDocument, UnsupportedFormatError, AIServiceError, AIQuotaError } from '../services/ai';
import { db } from '../db';
import { psychologists, users } from '@shared/schema';
import { and, eq } from 'drizzle-orm';
import { requireAi } from '../middleware/auth-guards';
import { aiTrialQuota } from '../lib/trial-limits';
import { createPatientForCompany, isPatientOwned, PatientCreateError } from '../lib/patients';
import { draftEvolution } from '../lib/clinical-ai';
import { sessionTranscripts, type SessionTranscript } from '@shared/patient-schema';

const router = Router();

// Documentos são armazenados como bytea no Postgres (não em disco — o
// filesystem do Vercel é efêmero). Limite reduzido para caber no teto de
// corpo de requisição das funções serverless do Vercel (~4.5MB).
const MAX_FILE_SIZE_MB = 4;
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_FILE_SIZE_BYTES,
    },
    fileFilter: function (req, file, cb) {
        // Check forbidden extensions (executables, scripts)
        const forbidden = /exe|sh|bat|js|php|pl|py/;
        const ext = path.extname(file.originalname).toLowerCase().replace('.', '');
        if (forbidden.test(ext)) {
            return cb(new Error("Tipo de arquivo não permitido por segurança."));
        }
        cb(null, true);
    },
});

// Wrapper that catches MulterError before it reaches the generic handler
function uploadSingle(fieldName: string) {
    return (req: any, res: any, next: any) => {
        upload.single(fieldName)(req, res, (err: any) => {
            if (err) {
                if (err.code === 'LIMIT_FILE_SIZE') {
                    return res.status(413).json({
                        message: `O arquivo excede o tamanho máximo permitido de ${MAX_FILE_SIZE_MB}MB.`
                    });
                }
                if (err.message) {
                    return res.status(400).json({ message: err.message });
                }
                return res.status(500).json({ message: 'Erro no upload do arquivo.' });
            }
            next();
        });
    };
}

// Middleware to check authentication
export const checkAuth = (req: any, res: any, next: any) => {
    if (!req.isAuthenticated()) {
        return res.status(401).json({ message: "Não autenticado" });
    }
    next();
};

router.use(checkAuth);

// ========== AUTHORIZATION MIDDLEWARE ==========

/**
 * checkPatientAccess — verifica se o usuário tem permissão para acessar o prontuário.
 *
 * Regra:
 *   admin           → sempre liberado
 *   psychologist    → liberado somente se patient.psychologist_id === seu psychologists.id
 *   outros perfis   → 403 em qualquer caso
 */
export async function checkPatientAccess(req: any, res: any, next: any) {
    try {
        const user = req.user as any;
        const patientId = parseInt(req.params.id);

        if (!patientId || isNaN(patientId)) {
            return res.status(400).json({ message: "ID de paciente inválido" });
        }

        const patient = await storage.getPatient(req.companyId!, patientId);
        if (!patient) {
            return res.status(404).json({ message: "Paciente não encontrado" });
        }

        // Admin tem acesso total
        if (user.role === 'admin') {
            req.patient = patient;
            return next();
        }

        // Psicólogo: só pode acessar pacientes da sua carteira
        if (user.role === 'psychologist') {
            const psychologist = await storage.getPsychologistByUserId(req.companyId!, user.id);
            const psychologistId = psychologist?.id ?? -1;
            if (isPatientOwned(patient, psychologistId, user.id)) {
                req.patient = patient;
                return next();
            }
        }

        // Acesso negado — registrar no audit log
        await storage.createAuditLog(req.companyId!, {
            userId: user.id,
            action: "access_denied",
            resourceType: "patient_record",
            resourceId: patientId,
            patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: {
                reason: "unauthorized",
                role: user.role,
                psychologistIdOnPatient: patient.psychologistId,
            },
        }).catch(() => { /* não interromper a resposta por falha no log */ });

        return res.status(403).json({
            message: "Acesso negado. Você não possui permissão para visualizar este prontuário.",
            code: "FORBIDDEN",
        });
    } catch (error) {
        console.error("checkPatientAccess error:", error);
        return res.status(500).json({ message: "Erro ao verificar permissão de acesso" });
    }
}

// isPatientOwned (server/lib/patients.ts): o psicólogo acessa o paciente pelo qual é responsável
// (psychologistId) ou que criou (createdBy, pacientes legados).

/**
 * Applies checkPatientAccess to routes addressed by a child resource
 * (document/session) instead of the patient id: loads the resource, then
 * checks access to the patient it belongs to.
 */
function checkAccessVia(paramName: string, load: (id: number) => Promise<{ patientId: number } | undefined>) {
    return async (req: any, res: any, next: any) => {
        try {
            const resource = await load(parseInt(req.params[paramName]));
            if (!resource) return res.status(404).json({ message: "Registro não encontrado" });
            req.params.id = String(resource.patientId);
            return checkPatientAccess(req, res, next);
        } catch (error) {
            console.error("checkAccessVia error:", error);
            return res.status(500).json({ message: "Erro ao verificar permissão de acesso" });
        }
    };
}

/**
 * After checkPatientAccess: the AI features over clinical content are only for the patient's own
 * psychologist (an admin who also attends passes for her own patients). Sets req.ownPsychologist.
 */
export async function requireClinicalOwner(req: any, res: any, next: any) {
    try {
        const user = req.user as any;
        const psychologist = await storage.getPsychologistByUserId(req.companyId!, user.id);
        if (psychologist && req.patient && isPatientOwned(req.patient, psychologist.id, user.id)) {
            req.ownPsychologist = psychologist;
            return next();
        }
        return res.status(403).json({ message: "Só a psicóloga responsável pelo paciente pode usar este recurso.", code: "NOT_OWNER" });
    } catch (error) {
        console.error("requireClinicalOwner error:", error);
        return res.status(500).json({ message: "Erro ao verificar permissão de acesso" });
    }
}

const checkSessionAccess = checkAccessVia('sessionId', (id) => storage.getSession(id));
const checkDocumentAccess = checkAccessVia('docId', (id) => storage.getDocument(id));

// ========== PATIENTS ROUTES ==========

// List all patients — psicólogos só vêem sua carteira
router.get('/', async (req, res) => {
    try {
        const user = req.user as any;
        const activeOnly = req.query.active !== 'false';
        let patientsList = await storage.listPatients(req.companyId!, activeOnly);

        // Filtrar carteira para psicólogos
        if (user.role === 'psychologist') {
            const psychologist = await storage.getPsychologistByUserId(req.companyId!, user.id);
            const psychologistId = psychologist?.id ?? -1;
            patientsList = patientsList.filter(p => isPatientOwned(p, psychologistId, user.id));
        }

        // For admins, enrich each patient with the linked psychologist's name
        if (user.role === 'admin') {
            const allPsychologists = await db
                .select({ id: psychologists.id, fullName: users.fullName, professionalTitle: psychologists.professionalTitle })
                .from(psychologists)
                .innerJoin(users, eq(psychologists.userId, users.id))
                .where(eq(psychologists.companyId, req.companyId!));
            const byId = new Map(allPsychologists.map((row) => [row.id, row]));
            const enriched = patientsList.map(p => {
                const psych = p.psychologistId ? byId.get(p.psychologistId) : undefined;
                return {
                    ...p,
                    psychologistName: psych?.fullName ?? null,
                    psychologistTitle: psych?.professionalTitle ?? null,
                };
            });
            return res.json(enriched);
        }

        res.json(patientsList);
    } catch (error) {
        console.error("Error listing patients:", error);
        res.status(500).json({ message: "Erro ao listar pacientes" });
    }
});

// Get patient details
router.get('/:id', checkPatientAccess, async (req, res) => {
    try {
        // patient already fetched and authorized by checkPatientAccess
        res.json((req as any).patient);
    } catch (error) {
        res.status(500).json({ message: "Erro ao buscar paciente" });
    }
});

// Create new patient
router.post('/', async (req, res) => {
    try {
        const data = insertPatientSchema.parse(req.body);
        const user = req.user as any;
        const patient = await createPatientForCompany(req.companyId!, { id: user.id, role: user.role }, data, {
            ip: req.ip,
            userAgent: req.get('user-agent'),
        });
        res.status(201).json(patient);
    } catch (error) {
        if (error instanceof z.ZodError) {
            return res.status(400).json({ message: error.errors[0].message });
        }
        if (error instanceof PatientCreateError) {
            return res.status(error.status).json({ message: error.message, field: error.field });
        }
        res.status(500).json({ message: "Erro ao criar paciente" });
    }
});

// Update patient
router.put('/:id', checkPatientAccess, async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        const userId = (req.user as any).id;
        const data = insertPatientSchema.partial().parse(req.body);
        const patient = await storage.updatePatient(req.companyId!, id, data);

        if (!patient) {
            return res.status(404).json({ message: "Paciente não encontrado" });
        }

        // Audit log
        await storage.createAuditLog(req.companyId!, {
            userId: userId,
            action: "update",
            resourceType: "patient",
            resourceId: patient.id,
            patientId: patient.id,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { changes: Object.keys(data) }
        });

        res.json(patient);
    } catch (error) {
        if (error instanceof z.ZodError) {
            return res.status(400).json({ message: error.errors[0].message });
        }
        res.status(500).json({ message: "Erro ao atualizar paciente" });
    }
});

// ========== MEDICAL RECORD (ANAMNESE) ROUTES ==========

router.get('/:id/medical-record', checkPatientAccess, async (req, res) => {
    try {
        const patientId = parseInt(req.params.id);
        const userId = (req.user as any).id;
        const record = await storage.getMedicalRecordByPatientId(patientId);

        // Audit log (view)
        await storage.createAuditLog(req.companyId!, {
            userId: userId,
            action: "view",
            resourceType: "medical_record",
            resourceId: record?.id || 0,
            patientId: patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { found: !!record }
        });

        res.json(record || null);
    } catch (error) {
        res.status(500).json({ message: "Erro ao buscar prontuário" });
    }
});

router.post('/:id/medical-record', checkPatientAccess, async (req, res) => {
    try {
        const patientId = parseInt(req.params.id);
        const userId = (req.user as any).id;

        // Check if exists
        const existing = await storage.getMedicalRecordByPatientId(patientId);

        const data = insertMedicalRecordSchema.parse({ ...req.body, patientId });

        let record;
        if (existing) {
            record = await storage.updateMedicalRecord(existing.id, data);
        } else {
            record = await storage.createMedicalRecord(data);
        }

        // Audit log
        await storage.createAuditLog(req.companyId!, {
            userId: userId,
            action: existing ? "update" : "create",
            resourceType: "medical_record",
            resourceId: record!.id,
            patientId: patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { method: existing ? "update" : "create" }
        });

        res.json(record);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: "Erro ao salvar prontuário" });
    }
});

// ========== CLINICAL SESSIONS ROUTES ==========

// Counts for tab badges
router.get('/:id/counts', checkPatientAccess, async (req, res) => {
    try {
        const patientId = parseInt(req.params.id);
        const [sessions, documents, assessments] = await Promise.all([
            storage.listSessionsByPatientId(patientId),
            storage.listDocumentsByPatientId(patientId),
            storage.listAssessmentsByPatientId(patientId),
        ]);
        res.json({
            sessions: sessions.filter(s => s.isActive !== false).length,
            documents: documents.length,
            assessments: assessments.length,
        });
    } catch (error) {
        res.status(500).json({ message: "Erro ao buscar contagens" });
    }
});

router.get('/:id/sessions', checkPatientAccess, async (req, res) => {
    try {
        const patientId = parseInt(req.params.id);
        const sessions = await storage.listSessionsByPatientId(patientId);
        res.json(sessions);
    } catch (error) {
        res.status(500).json({ message: "Erro ao listar sessões" });
    }
});

// Draft of an evolution from the psychologist's quick notes (IA no atendimento, fase 1). Nothing is saved.
router.post('/:id/sessions/ai-draft', requireAi, checkPatientAccess, requireClinicalOwner, aiTrialQuota, async (req: any, res) => {
    try {
        if (!process.env.GROQ_API_KEY) return res.status(503).json({ message: "A IA não está configurada." });
        const body = z.object({
            notes: z.string().trim().min(10, "Escreva um pouco mais nas anotações (pelo menos uma frase).").max(6000, "Use até 6.000 caracteres."),
            includePrevious: z.boolean().optional(),
        }).parse(req.body);

        let previous: { date: string; evolutionNotes: string; nextSteps?: string | null } | null = null;
        if (body.includePrevious) {
            const sessions = await storage.listSessionsByPatientId(req.patient.id);
            const last = sessions
                .filter((s) => s.isActive !== false && s.evolutionNotes?.trim())
                .sort((a, b) => `${b.sessionDate} ${b.sessionTime}`.localeCompare(`${a.sessionDate} ${a.sessionTime}`))[0];
            if (last) {
                const [y, m, d] = String(last.sessionDate).slice(0, 10).split('-');
                previous = { date: `${d}/${m}/${y}`, evolutionNotes: last.evolutionNotes, nextSteps: last.nextSteps };
            }
        }

        const draft = await draftEvolution({ notes: body.notes, previous, patient: req.patient });

        await storage.createAuditLog(req.companyId!, {
            userId: req.user.id,
            action: "ai_draft_generated",
            resourceType: "patient_record",
            resourceId: req.patient.id,
            patientId: req.patient.id,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { usedPrevious: !!previous, notesLength: body.notes.length },
        }).catch(() => { /* never block the response on audit logging */ });

        res.json({ ...draft, usedPrevious: !!previous });
    } catch (error: any) {
        if (error instanceof z.ZodError || error?.name === "ZodError") {
            const issue = error.issues?.[0];
            return res.status(400).json({ field: issue?.path?.[0], message: issue?.message ?? "Dados inválidos" });
        }
        if (error instanceof AIQuotaError) return res.status(503).json({ message: error.message });
        if (error instanceof AIServiceError) return res.status(502).json({ message: error.message });
        console.error("ai-draft error:", error);
        res.status(500).json({ message: "Não foi possível gerar o rascunho." });
    }
});

router.post('/:id/sessions', checkPatientAccess, async (req, res) => {
    try {
        const patientId = parseInt(req.params.id);
        const userId = (req.user as any).id;
        // Ensure patientId matches URL
        const data = insertClinicalSessionSchema.parse({ ...req.body, patientId });

        // The session's psychologist must be of this clinic; a psychologist only records her own
        const psychologist = await storage.getPsychologist(req.companyId!, data.psychologistId);
        if (!psychologist) return res.status(400).json({ field: "psychologistId", message: "Psicóloga não encontrada nesta clínica." });
        if ((req.user as any).role === 'psychologist' && psychologist.userId !== userId) {
            return res.status(403).json({ message: "Você só pode registrar evoluções em seu próprio nome." });
        }

        // Evolution written from a session transcript (IA no atendimento, fase 4): the transcript must be
        // this patient's and this psychologist's; the meeting comes from it, never from the client
        let transcript: SessionTranscript | undefined;
        if (data.transcriptId) {
            [transcript] = await db.select().from(sessionTranscripts).where(eq(sessionTranscripts.id, data.transcriptId));
            if (!transcript || transcript.companyId !== req.companyId || transcript.patientId !== patientId
                || transcript.psychologistId !== psychologist.id || transcript.deletedAt) {
                return res.status(400).json({ message: "Transcrição inválida para esta evolução." });
            }
            data.meetingId = transcript.meetingId;
        } else {
            data.meetingId = null;
        }

        const session = await storage.createSession(data);
        if (transcript) {
            await db.update(sessionTranscripts).set({ clinicalSessionId: session.id }).where(eq(sessionTranscripts.id, transcript.id));
        }

        // Audit log
        await storage.createAuditLog(req.companyId!, {
            userId: userId,
            action: "create",
            resourceType: "clinical_session",
            resourceId: session.id,
            patientId: patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { date: session.sessionDate, aiDraft: !!session.aiDraft, transcriptId: transcript?.id ?? null }
        });

        res.status(201).json(session);
    } catch (error: any) {
        // drizzle-zod may bring its own zod copy, so instanceof is not enough
        if (error instanceof z.ZodError || error?.name === "ZodError") {
            const issue = error.issues?.[0];
            return res.status(400).json({ field: issue?.path?.[0], message: issue?.message ?? "Dados inválidos" });
        }
        console.error(error);
        res.status(500).json({ message: "Erro ao criar sessão" });
    }
});

router.put('/sessions/:sessionId', checkSessionAccess, async (req, res) => {
    try {
        const sessionId = parseInt(req.params.sessionId);
        const userId = (req.user as any).id;
        // A session never moves to another patient (that one may not even be of this company)
        const { patientId: _patientId, meetingId: _meetingId, transcriptId: _transcriptId, ...data } = insertClinicalSessionSchema.partial().parse(req.body); // links to a transcript are set only on creation

        const oldSession = await storage.getSession(sessionId);
        if (!oldSession) return res.status(404).json({ message: "Sessão não encontrada" });

        // A psychologist edits only the evolutions recorded in her own name (admins may correct any)
        if ((req.user as any).role === 'psychologist') {
            const own = await storage.getPsychologistByUserId(req.companyId!, userId);
            if (!own || own.id !== oldSession.psychologistId) {
                return res.status(403).json({ message: "Você só pode editar evoluções registradas em seu nome." });
            }
        }

        // Add current user as editedBy
        const updateData = { ...data, editedBy: userId, version: (oldSession.version || 1) + 1 };

        const session = await storage.updateSession(sessionId, updateData);

        // Audit log
        await storage.createAuditLog(req.companyId!, {
            userId: userId,
            action: "update",
            resourceType: "clinical_session",
            resourceId: session!.id,
            patientId: session!.patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { version: session!.version }
        });

        res.json(session);
    } catch (error) {
        res.status(500).json({ message: "Erro ao atualizar sessão" });
    }
});

// Archive session (instead of delete)
router.patch('/sessions/:sessionId/archive', checkSessionAccess, async (req, res) => {
    try {
        const sessionId = parseInt(req.params.sessionId);
        const userId = (req.user as any).id;
        const session = await storage.getSession(sessionId);
        if (!session) return res.status(404).json({ message: "Sessão não encontrada" });

        const updated = await storage.updateSession(sessionId, { isActive: false, editedBy: userId });

        await storage.createAuditLog(req.companyId!, {
            userId,
            action: "archive",
            resourceType: "clinical_session",
            resourceId: sessionId,
            patientId: session.patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { archived: true }
        });

        res.json(updated);
    } catch (error) {
        res.status(500).json({ message: "Erro ao arquivar sessão" });
    }
});

// ========== DOCUMENTS ROUTES ==========

router.get('/:id/documents', checkPatientAccess, async (req, res) => {
    try {
        const patientId = parseInt(req.params.id);
        const docs = await storage.listDocumentsByPatientId(patientId);
        res.json(docs);
    } catch (error) {
        res.status(500).json({ message: "Erro ao listar documentos" });
    }
});

router.post('/:id/documents', checkPatientAccess, uploadSingle('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: "Nenhum arquivo enviado" });
        }

        const patientId = parseInt(req.params.id);
        const userId = (req.user as any).id;
        const { documentType, documentName } = req.body;

        const docData = {
            patientId,
            documentType: documentType || 'other',
            documentName: documentName || req.file.originalname,
            fileData: req.file.buffer,
            fileSize: req.file.size,
            mimeType: req.file.mimetype,
            uploadedBy: userId
        };

        const doc = await storage.createDocument(docData);

        // Audit log
        await storage.createAuditLog(req.companyId!, {
            userId: userId,
            action: "upload",
            resourceType: "document",
            resourceId: doc.id,
            patientId: patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { filename: doc.documentName }
        });

        const { fileData, ...docResponse } = doc;
        res.status(201).json(docResponse);
    } catch (error) {
        console.error("Document upload error:", error);
        res.status(500).json({ message: "Erro ao fazer upload do documento" });
    }
});

router.get('/documents/:docId/download', checkDocumentAccess, async (req, res) => {
    try {
        const docId = parseInt(req.params.docId);
        const userId = (req.user as any).id;
        const doc = await storage.getDocument(docId);

        if (!doc) return res.status(404).json({ message: "Documento não encontrado" });

        // Validate permission (check if user has access to patient)

        if (!doc.fileData) {
            return res.status(404).json({ message: "Arquivo não encontrado" });
        }

        // Audit log
        await storage.createAuditLog(req.companyId!, {
            userId: userId,
            action: "download",
            resourceType: "document",
            resourceId: docId,
            patientId: doc.patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { filename: doc.documentName }
        });

        res.set('Content-Type', doc.mimeType);
        res.set('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.documentName)}"`);
        res.send(doc.fileData);

    } catch (error) {
        console.error("Download error:", error);
        res.status(500).json({ message: "Erro ao baixar documento" });
    }
});

router.post('/documents/:docId/summarize', requireAi, checkDocumentAccess, aiTrialQuota, async (req, res) => {
    try {
        const docId = parseInt(req.params.docId);
        const doc = await storage.getDocument(docId);

        if (!doc) return res.status(404).json({ message: "Documento não encontrado" });

        // The summary is generated once and reused (no new AI tokens). Only an admin may
        // force a new one with ?refresh=1; for anyone else the saved summary is returned.
        const user = req.user as any;
        const wantsRefresh = req.query.refresh === '1';
        if (wantsRefresh && user.role !== 'admin') {
            return res.status(403).json({ message: "Apenas administradores podem gerar o resumo novamente." });
        }
        if (doc.aiSummary && !wantsRefresh) {
            return res.json({
                summary: doc.aiSummary,
                generatedAt: doc.aiSummaryAt,
                model: doc.aiSummaryModel,
                cached: true,
            });
        }

        if (!doc.fileData) {
            return res.status(404).json({ message: "Arquivo não encontrado" });
        }

        const { summary, model } = await summarizeDocument(doc.fileData, doc.mimeType, doc.documentName);
        const saved = await storage.saveDocumentSummary(docId, summary, model);

        await storage.createAuditLog(req.companyId!, {
            userId: user.id,
            action: wantsRefresh ? "ai_summary_refresh" : "ai_summary",
            resourceType: "document",
            resourceId: docId,
            patientId: doc.patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { model },
        }).catch(() => { /* never block the response on audit logging */ });

        res.json({ summary, generatedAt: saved?.aiSummaryAt ?? new Date(), model, cached: false });

    } catch (error) {
        if (error instanceof UnsupportedFormatError) {
            return res.status(400).json({ message: (error as UnsupportedFormatError).message });
        }
        if (error instanceof AIQuotaError) {
            return res.status(429).json({ message: (error as AIQuotaError).message });
        }
        if (error instanceof AIServiceError) {
            return res.status(502).json({ message: (error as AIServiceError).message });
        }
        console.error("AI summarize error:", error);
        res.status(500).json({ message: "Erro ao processar documento." });
    }
});

router.delete('/documents/:docId', checkDocumentAccess, async (req, res) => {
    try {
        const docId = parseInt(req.params.docId);
        const userId = (req.user as any).id;
        const doc = await storage.getDocument(docId);

        if (!doc) return res.status(404).json({ message: "Documento não encontrado" });

        await storage.deleteDocument(docId);

        // Audit log
        await storage.createAuditLog(req.companyId!, {
            userId: userId,
            action: "delete",
            resourceType: "document",
            resourceId: docId,
            patientId: doc.patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { filename: doc.documentName }
        });

        res.sendStatus(204);
    } catch (error) {
        res.status(500).json({ message: "Erro ao excluir documento" });
    }
});

// ========== ASSESSMENTS ROUTES ==========

router.get('/:id/assessments', checkPatientAccess, async (req, res) => {
    try {
        const patientId = parseInt(req.params.id);
        const assessments = await storage.listAssessmentsByPatientId(patientId);
        res.json(assessments);
    } catch (error) {
        res.status(500).json({ message: "Erro ao listar avaliações" });
    }
});

router.post('/:id/assessments', checkPatientAccess, async (req, res) => {
    try {
        const patientId = parseInt(req.params.id);
        const userId = (req.user as any).id;
        const data = insertPsychologicalAssessmentSchema.parse({ ...req.body, patientId });
        const assessment = await storage.createAssessment(data);

        await storage.createAuditLog(req.companyId!, {
            userId,
            action: "create",
            resourceType: "assessment",
            resourceId: assessment.id,
            patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: { name: assessment.assessmentName }
        });

        res.status(201).json(assessment);
    } catch (error) {
        if (error instanceof z.ZodError) {
            return res.status(400).json({ message: error.errors[0].message });
        }
        res.status(500).json({ message: "Erro ao criar avaliação" });
    }
});

// ========== AUDIT LOGS ==========

router.get('/:id/audit-logs', checkPatientAccess, async (req, res) => {
    try {
        const patientId = parseInt(req.params.id);
        // Only admin or responsible psychologist should see this?
        const logs = await storage.listAuditLogsByPatientId(patientId);
        res.json(logs);
    } catch (error) {
        res.status(500).json({ message: "Erro ao buscar logs de auditoria" });
    }
});

// ========== PATIENT TRANSFER (Admin only) ==========

router.patch('/:id/transfer', async (req, res) => {
    try {
        const user = req.user as any;

        // Somente admin pode transferir
        if (user.role !== 'admin') {
            await storage.createAuditLog(req.companyId!, {
                userId: user.id,
                action: "transfer_denied",
                resourceType: "patient_record",
                resourceId: parseInt(req.params.id),
                patientId: parseInt(req.params.id),
                ipAddress: req.ip || null,
                userAgent: req.get('user-agent') || null,
                details: { reason: "not_admin", role: user.role },
            }).catch(() => { });
            return res.status(403).json({ message: "Apenas administradores podem transferir pacientes.", code: "FORBIDDEN" });
        }

        const patientId = parseInt(req.params.id);
        const { toPsychologistId, reason } = req.body;

        if (!toPsychologistId) {
            return res.status(400).json({ message: "toPsychologistId é obrigatório." });
        }

        // Buscar paciente atual
        const patient = await storage.getPatient(req.companyId!, patientId);
        if (!patient) return res.status(404).json({ message: "Paciente não encontrado." });

        // Validar novo psicólogo
        const targetPsychologist = await storage.getPsychologist(req.companyId!, toPsychologistId);
        if (!targetPsychologist) {
            return res.status(400).json({ message: "Psicólogo de destino não encontrado." });
        }

        // Não transferir para o mesmo psicólogo
        if (patient.psychologistId === toPsychologistId) {
            return res.status(400).json({ message: "O paciente já está vinculado a este psicólogo." });
        }

        // Executar transferência atômica (UPDATE patients + INSERT patient_transfers)
        const result = await storage.transferPatient(req.companyId!, {
            patientId,
            fromPsychologistId: patient.psychologistId ?? null,
            toPsychologistId,
            transferredByAdminId: user.id,
            reason: reason || null,
        });

        // Audit log
        await storage.createAuditLog(req.companyId!, {
            userId: user.id,
            action: "patient_transfer",
            resourceType: "patient",
            resourceId: patientId,
            patientId,
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
            details: {
                fromPsychologistId: patient.psychologistId,
                toPsychologistId,
                reason: reason || null,
            },
        }).catch(() => { });

        res.json({ message: "Paciente transferido com sucesso.", transfer: result });
    } catch (error) {
        console.error("Transfer error:", error);
        res.status(500).json({ message: "Erro ao transferir paciente." });
    }
});

// ========== TRANSFER HISTORY (Admin only) ==========

router.get('/:id/transfers', async (req, res) => {
    try {
        const user = req.user as any;
        if (user.role !== 'admin') {
            return res.status(403).json({ message: "Acesso negado.", code: "FORBIDDEN" });
        }
        const patientId = parseInt(req.params.id);
        if (!(await storage.getPatient(req.companyId!, patientId))) {
            return res.status(404).json({ message: "Paciente não encontrado." });
        }
        const transfers = await storage.listTransfersByPatientId(patientId);
        res.json(transfers);
    } catch (error) {
        res.status(500).json({ message: "Erro ao buscar histórico de transferências." });
    }
});

export default router;

