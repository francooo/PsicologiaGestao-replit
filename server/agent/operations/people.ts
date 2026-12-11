import { storage } from "../../storage";
import { isValidEmail } from "../../lib/validate-email";
import { callRoute, routeError } from "../dispatch";
import { cardDate, rows } from "../card";
import type { AgentContext } from "../context";
import { OperationError, type Param, type ReadOperation, type WriteOperation } from "./types";
import { clock, isoDay, LIST_LIMIT, matches, plain, psychologistNames, range, resolvePsychologist } from "./helpers";

// Fase 3: patients (registration only), care forms (sending and send status) and video meetings.
// Never clinical content: no medical record, evolutions, documents, assessments, form answers
// or meeting notes reach the model. Only the clinic's admin and psychologists (a psychologist
// only her own patients and meetings), always inside the active clinic.

const PEOPLE_ROLES = ["admin", "psychologist"];
const PATIENT_KEYS = ["/api/patients"];
const CARE_KEYS = ["/api/care/templates", "/api/patients"];
const MEETING_KEYS = ["/api/meetings"];
const TZ = "America/Sao_Paulo";

const STATUS_PT: Record<string, string> = { active: "ativo", inactive: "inativo", discharged: "alta" };
const STATUS_EN: Record<string, string> = { ativo: "active", inativo: "inactive", alta: "discharged" };
const MEETING_STATUS: Record<string, string> = { scheduled: "agendada", active: "em andamento", ended: "encerrada", cancelled: "cancelada" };
const DISPATCH_STATUS: Record<string, string> = { sent: "enviado", opened: "aberto", answered: "respondido", expired: "expirado" };

const digits = (v: unknown) => String(v ?? "").replace(/\D/g, "");
/** "***.***.**9-01": enough to tell two people apart, never the whole number. */
const maskCpf = (v: unknown) => {
  const d = digits(v);
  return d.length === 11 ? `***.***.**${d[8]}-${d.slice(9)}` : undefined;
};

const ownsPatient = (ctx: AgentContext, p: { psychologistId: number | null; createdBy: number | null }) =>
  ctx.role === "admin" || p.psychologistId === (ctx.ownPsychologistId ?? -1) || p.createdBy === ctx.userId;

/** A registered patient this user may see: paciente_id or the name (asks which when several). */
export async function resolvePatient(ctx: AgentContext, a: Record<string, any>) {
  const all = (await storage.listPatients(ctx.companyId, false)).filter((p) => ownsPatient(ctx, p));
  if (a.paciente_id !== undefined) {
    const found = all.find((p) => p.id === Number(a.paciente_id));
    if (!found) throw new OperationError("Paciente não encontrado (ou não é seu). Use pacientes para achar o paciente_id.");
    return found;
  }
  const name = String(a.paciente ?? "").trim();
  if (!name) throw new OperationError("Falta o paciente (paciente_id ou paciente).");
  const exact = all.filter((p) => plain(p.fullName) === plain(name));
  const list = exact.length ? exact : all.filter((p) => matches(p.fullName, name));
  if (list.length === 1) return list[0];
  if (list.length > 1) {
    throw new OperationError("Mais de um paciente com esse nome: pergunte qual.", { opcoes: list.slice(0, 10).map((p) => ({ id: p.id, nome: p.fullName })) });
  }
  throw new OperationError("Paciente não cadastrado. Use cadastrar_paciente, se for o caso.");
}

// ── registration fields: the model's names → the patient columns ──

const PATIENT_PARAMS: Record<string, Param> = {
  nome: { type: "string", description: "Nome completo" },
  telefone: { type: "string", description: "Telefone com DDD" },
  email: { type: "string", description: "E-mail" },
  nascimento: { type: "string", description: "Data de nascimento, AAAA-MM-DD" },
  cpf: { type: "string", description: "CPF (11 dígitos)" },
  genero: { type: "string", description: "Gênero", enum: ["masculino", "feminino", "outro", "prefiro não informar"] },
  estado_civil: { type: "string", description: "Estado civil", enum: ["solteiro", "casado", "divorciado", "viúvo", "união estável"] },
  profissao: { type: "string", description: "Profissão" },
  endereco: { type: "string", description: "Endereço" },
  contato_emergencia: { type: "string", description: "Nome do contato de emergência" },
  telefone_emergencia: { type: "string", description: "Telefone do contato de emergência" },
  convenio: { type: "string", description: "Convênio" },
  responsavel: { type: "string", description: "Nome do responsável legal (menor de idade)" },
  cpf_responsavel: { type: "string", description: "CPF do responsável legal" },
};

function cpfOf(v: unknown, field: string) {
  const d = digits(v);
  if (d.length !== 11) throw new OperationError(`${field} precisa ter 11 dígitos.`);
  return d;
}

function phoneOf(v: unknown, field: string) {
  const d = digits(v);
  if (d.length < 10 || d.length > 13) throw new OperationError(`${field} precisa ter DDD e número.`);
  return String(v).trim();
}

/** The patient columns set by these args (only what was said). */
function patientBody(ctx: AgentContext, a: Record<string, any>) {
  const b: Record<string, any> = {};
  const text = (v: unknown, max = 200) => String(v).trim().slice(0, max) || null;
  if (a.nome !== undefined) {
    const n = String(a.nome).trim();
    if (n.length < 3) throw new OperationError("Informe o nome completo.");
    b.fullName = n.slice(0, 150);
  }
  if (a.telefone !== undefined) b.phone = phoneOf(a.telefone, "telefone");
  if (a.email !== undefined) {
    if (!isValidEmail(a.email)) throw new OperationError("E-mail inválido.");
    b.email = String(a.email).trim().toLowerCase();
  }
  if (a.nascimento !== undefined) {
    const d = isoDay(a.nascimento, "nascimento");
    if (d > ctx.today || d < "1900-01-01") throw new OperationError("Data de nascimento inválida.");
    b.birthDate = d;
  }
  if (a.cpf !== undefined) b.cpf = cpfOf(a.cpf, "cpf");
  if (a.genero !== undefined) b.gender = a.genero;
  if (a.estado_civil !== undefined) b.maritalStatus = a.estado_civil;
  if (a.profissao !== undefined) b.profession = text(a.profissao, 100);
  if (a.endereco !== undefined) b.address = text(a.endereco, 300);
  if (a.contato_emergencia !== undefined) b.emergencyContactName = text(a.contato_emergencia, 150);
  if (a.telefone_emergencia !== undefined) b.emergencyContactPhone = phoneOf(a.telefone_emergencia, "telefone_emergencia");
  if (a.convenio !== undefined) b.insuranceProvider = text(a.convenio, 100);
  if (a.responsavel !== undefined) b.legalGuardianName = text(a.responsavel, 150);
  if (a.cpf_responsavel !== undefined) b.legalGuardianCpf = cpfOf(a.cpf_responsavel, "cpf_responsavel");
  return b;
}

const patientRows = (b: Record<string, any>) =>
  rows(
    ["Nome", b.fullName],
    ["Telefone", b.phone],
    ["E-mail", b.email],
    ["Nascimento", b.birthDate ? b.birthDate.split("-").reverse().join("/") : undefined],
    ["CPF", b.cpf ? maskCpf(b.cpf) : undefined],
    ["Gênero", b.gender],
    ["Estado civil", b.maritalStatus],
    ["Profissão", b.profession],
    ["Endereço", b.address],
    ["Contato de emergência", [b.emergencyContactName, b.emergencyContactPhone].filter(Boolean).join(" · ") || undefined],
    ["Convênio", b.insuranceProvider],
    ["Responsável", [b.legalGuardianName, b.legalGuardianCpf ? `CPF ${maskCpf(b.legalGuardianCpf)}` : ""].filter(Boolean).join(" · ") || undefined],
    ["Situação", b.status ? STATUS_PT[b.status] : undefined],
  );

async function cpfTaken(ctx: AgentContext, cpf: string, exceptId?: number) {
  const all = await storage.listPatients(ctx.companyId, false);
  return all.some((p) => p.id !== exceptId && digits(p.cpf) === cpf);
}

// ── meetings: Brazil time in, Brazil time out ──

const meetingWhen = (v: string | Date) => {
  const d = new Date(v);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const time = new Intl.DateTimeFormat("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(d);
  return { date, time, label: `${cardDate(date)}, ${time}` };
};
/** Brazil has no daylight saving time since 2019: -03:00 all year. */
const brazilInstant = (date: string, time: string) => `${date}T${time}:00-03:00`;

async function ownMeeting(ctx: AgentContext, id: unknown) {
  const res = await callRoute(ctx.auth, { method: "GET", path: `/api/meetings/${Number(id)}` });
  if (res.status === 404 || res.status === 403) throw new OperationError("Reunião não encontrada (ou não é sua). Use reunioes para achar o reuniao_id.");
  if (!res.ok) throw new OperationError(routeError(res));
  return res.body as { id: number; title: string; status: string; scheduledAt: string; durationMinutes: number; meetLink: string | null; patientEmail: string | null; patientName: string | null; patientFullName: string | null; linkSentAt: string | null };
}

function durationOf(v: unknown) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 10 || n > 240) throw new OperationError("A duração deve ser entre 10 e 240 minutos.");
  return n;
}

// ── reads ──

export const peopleReads: ReadOperation[] = [
  {
    key: "ver_paciente",
    kind: "read",
    area: "pacientes",
    roles: PEOPLE_ROLES,
    hint: "cadastro de um paciente (sem prontuário): paciente_id|paciente",
    params: {
      paciente_id: { type: "integer", description: "Id do paciente (vem de pacientes)" },
      paciente: { type: "string", description: "Nome do paciente, se não tiver o id" },
    },
    run: async (ctx, a) => {
      const p = await resolvePatient(ctx, a);
      const names = await psychologistNames(ctx.companyId);
      return {
        id: p.id,
        nome: p.fullName,
        telefone: p.phone,
        email: p.email ?? undefined,
        nascimento: p.birthDate ?? undefined,
        cpf: maskCpf(p.cpf),
        genero: p.gender ?? undefined,
        estadoCivil: p.maritalStatus ?? undefined,
        profissao: p.profession ?? undefined,
        endereco: p.address ?? undefined,
        contatoEmergencia: p.emergencyContactName ? `${p.emergencyContactName} ${p.emergencyContactPhone ?? ""}`.trim() : undefined,
        convenio: p.insuranceProvider ?? undefined,
        responsavel: p.legalGuardianName ?? undefined,
        situacao: STATUS_PT[p.status] ?? p.status,
        psicologa: p.psychologistId ? names.get(p.psychologistId) ?? "—" : "—",
      };
    },
  },
  {
    key: "modelos_formulario",
    kind: "read",
    area: "cuidados",
    roles: PEOPLE_ROLES,
    hint: "modelos de formulário de acompanhamento que dá para enviar (id, título)",
    params: {},
    run: async (ctx) => {
      const res = await callRoute(ctx.auth, { method: "GET", path: "/api/care/templates" });
      if (!res.ok) throw new OperationError(routeError(res));
      return (res.body as any[]).map((t) => ({ id: t.id, titulo: t.title, descricao: t.description ?? undefined, perguntas: t.questionCount, padraoDoSistema: !t.psychologistId }));
    },
  },
  {
    key: "envios_formulario",
    kind: "read",
    area: "cuidados",
    roles: PEOPLE_ROLES,
    hint: "formulários enviados a um paciente e se ele respondeu (sem as respostas): paciente_id|paciente",
    params: {
      paciente_id: { type: "integer", description: "Id do paciente" },
      paciente: { type: "string", description: "Nome do paciente" },
    },
    run: async (ctx, a) => {
      const p = await resolvePatient(ctx, a);
      const res = await callRoute(ctx.auth, { method: "GET", path: `/api/care/patients/${p.id}/dispatches` });
      if (!res.ok) throw new OperationError(routeError(res));
      const list = res.body as any[];
      return {
        paciente: p.fullName,
        envios: list.slice(0, LIST_LIMIT).map((d) => ({
          id: d.id,
          assunto: d.subject,
          situacao: DISPATCH_STATUS[d.status] ?? d.status,
          enviadoEm: meetingWhen(d.sentAt).label,
          respondidoEm: d.answeredAt ? meetingWhen(d.answeredAt).label : undefined,
        })),
        aviso: "As respostas ficam só na tela do paciente (Cuidados).",
      };
    },
  },
  {
    key: "reunioes",
    kind: "read",
    area: "reunioes",
    roles: PEOPLE_ROLES,
    hint: "suas reuniões online (Meet) num período, sem anotações: de, ate [status: agendada|encerrada|cancelada]",
    params: {
      de: { type: "string", description: "Início do período, AAAA-MM-DD", required: true },
      ate: { type: "string", description: "Fim do período, AAAA-MM-DD", required: true },
      status: { type: "string", description: "Filtra a situação", enum: ["agendada", "em andamento", "encerrada", "cancelada"] },
    },
    run: async (ctx, a) => {
      const { from, to } = range(a);
      const status = a.status ? Object.entries(MEETING_STATUS).find(([, pt]) => pt === a.status)?.[0] : undefined;
      const q = new URLSearchParams({ dateFrom: brazilInstant(from, "00:00"), dateTo: brazilInstant(to, "23:59"), ...(status ? { status } : {}) });
      const res = await callRoute(ctx.auth, { method: "GET", path: `/api/meetings?${q}` });
      if (!res.ok) throw new OperationError(routeError(res));
      const list = (res.body as any[]).slice().reverse();
      return {
        periodo: { de: from, ate: to },
        reunioes: list.slice(0, LIST_LIMIT).map((m) => ({
          id: m.id,
          titulo: m.title,
          paciente: m.patientFullName ?? m.patientName ?? undefined,
          quando: meetingWhen(m.scheduledAt).label,
          duracao: m.durationMinutes,
          situacao: MEETING_STATUS[m.status] ?? m.status,
          temLinkMeet: !!m.meetLink,
          linkEnviado: !!m.linkSentAt,
        })),
        listaCortada: list.length > LIST_LIMIT,
      };
    },
  },
];

// ── writes ──

export const peopleWrites: WriteOperation[] = [
  {
    key: "cadastrar_paciente",
    kind: "write",
    area: "pacientes",
    roles: PEOPLE_ROLES,
    hint: "cadastra paciente (só cadastro): nome, telefone, [email, nascimento, cpf, genero, estado_civil, profissao, endereco, contato_emergencia, telefone_emergencia, convenio, responsavel, cpf_responsavel, psicologa_id|psicologa]",
    params: {
      ...PATIENT_PARAMS,
      nome: { ...PATIENT_PARAMS.nome, required: true },
      telefone: { ...PATIENT_PARAMS.telefone, required: true },
      psicologa_id: { type: "integer", description: "Psicóloga responsável (admin; a psicóloga é sempre ela mesma)" },
      psicologa: { type: "string", description: "Nome da psicóloga responsável" },
    },
    prepare: async (ctx, a) => {
      const body = patientBody(ctx, a);
      if (ctx.role === "psychologist" || a.psicologa_id !== undefined || a.psicologa !== undefined) {
        body.psychologistId = await resolvePsychologist(ctx, a);
      }
      if (body.cpf && (await cpfTaken(ctx, body.cpf))) throw new OperationError("Já existe um paciente com esse CPF na clínica.");
      const same = (await storage.listPatients(ctx.companyId, false)).filter((p) => ownsPatient(ctx, p) && plain(p.fullName) === plain(body.fullName));
      const names = await psychologistNames(ctx.companyId);
      return {
        request: { method: "POST", path: "/api/patients", body },
        card: {
          title: "Cadastrar paciente",
          tone: "default",
          icon: "user",
          rows: [
            ...patientRows(body),
            ...rows(
              ["Psicóloga", body.psychologistId ? names.get(body.psychologistId) : "sem psicóloga definida"],
              ["Atenção", same.length ? `já existe paciente com esse nome (id ${same.map((p) => p.id).join(", ")})` : undefined],
            ),
          ],
          confirmLabel: "Cadastrar",
          cancelLabel: "Cancelar",
        },
        done: `Paciente ${body.fullName} cadastrado.`,
        invalidates: PATIENT_KEYS,
      };
    },
    doneFrom: (body, done) => (body?.id ? `${done} (id ${body.id})` : done),
  },
  {
    key: "editar_paciente",
    kind: "write",
    area: "pacientes",
    roles: PEOPLE_ROLES,
    hint: "muda o cadastro de um paciente: paciente_id|paciente, [nome, telefone, email, nascimento, cpf, ..., situacao: ativo|inativo|alta]",
    params: {
      paciente_id: { type: "integer", description: "Id do paciente" },
      paciente: { type: "string", description: "Nome atual do paciente, se não tiver o id" },
      ...PATIENT_PARAMS,
      nome: { type: "string", description: "Novo nome completo" },
      situacao: { type: "string", description: "Situação do paciente", enum: ["ativo", "inativo", "alta"] },
    },
    prepare: async (ctx, a) => {
      const p = await resolvePatient(ctx, { paciente_id: a.paciente_id, paciente: a.paciente });
      const body = patientBody(ctx, a);
      if (a.situacao !== undefined) body.status = STATUS_EN[a.situacao];
      if (!Object.keys(body).length) throw new OperationError("Diga o que mudar no cadastro.");
      if (body.cpf && (await cpfTaken(ctx, body.cpf, p.id))) throw new OperationError("Já existe outro paciente com esse CPF na clínica.");
      return {
        request: { method: "PUT", path: `/api/patients/${p.id}`, body },
        card: {
          title: `Editar cadastro de ${p.fullName}`,
          tone: body.status && body.status !== "active" ? "warning" : "default",
          icon: "user",
          rows: patientRows(body),
          confirmLabel: "Salvar",
          cancelLabel: "Cancelar",
        },
        done: `Cadastro de ${body.fullName ?? p.fullName} atualizado.`,
        invalidates: PATIENT_KEYS,
      };
    },
  },
  {
    key: "transferir_paciente",
    kind: "write",
    area: "pacientes",
    roles: ["admin"],
    hint: "passa o paciente para outra psicóloga: paciente_id|paciente, psicologa_id|psicologa, [motivo]",
    params: {
      paciente_id: { type: "integer", description: "Id do paciente" },
      paciente: { type: "string", description: "Nome do paciente" },
      psicologa_id: { type: "integer", description: "Id da nova psicóloga" },
      psicologa: { type: "string", description: "Nome da nova psicóloga" },
      motivo: { type: "string", description: "Motivo (opcional)" },
    },
    prepare: async (ctx, a) => {
      const p = await resolvePatient(ctx, { paciente_id: a.paciente_id, paciente: a.paciente });
      const to = await resolvePsychologist(ctx, a);
      if (p.psychologistId === to) throw new OperationError("O paciente já é dessa psicóloga.");
      const names = await psychologistNames(ctx.companyId);
      const motivo = a.motivo ? String(a.motivo).slice(0, 300) : undefined;
      return {
        request: { method: "PATCH", path: `/api/patients/${p.id}/transfer`, body: { toPsychologistId: to, reason: motivo ?? null } },
        card: {
          title: "Transferir paciente",
          tone: "warning",
          icon: "user",
          rows: rows(
            ["Paciente", p.fullName],
            ["De", p.psychologistId ? names.get(p.psychologistId) ?? "—" : "sem psicóloga"],
            ["Para", names.get(to)],
            ["Motivo", motivo],
            ["Depois", "o prontuário passa a ser visto pela nova psicóloga"],
          ),
          confirmLabel: "Transferir",
          cancelLabel: "Cancelar",
        },
        done: `${p.fullName} agora é paciente de ${names.get(to)}.`,
        invalidates: PATIENT_KEYS,
      };
    },
  },
  {
    key: "enviar_formulario",
    kind: "write",
    area: "cuidados",
    roles: PEOPLE_ROLES,
    hint: "envia por e-mail um formulário de acompanhamento ao paciente: paciente_id|paciente, modelo_id|modelo, [assunto, mensagem]",
    params: {
      paciente_id: { type: "integer", description: "Id do paciente" },
      paciente: { type: "string", description: "Nome do paciente" },
      modelo_id: { type: "integer", description: "Id do modelo (vem de modelos_formulario)" },
      modelo: { type: "string", description: "Título do modelo, se não tiver o id" },
      assunto: { type: "string", description: "Assunto do e-mail (opcional)" },
      mensagem: { type: "string", description: "Mensagem curta no e-mail (opcional, nada clínico)" },
    },
    prepare: async (ctx, a) => {
      const p = await resolvePatient(ctx, a);
      if (!p.email || !isValidEmail(p.email)) throw new OperationError("O paciente não tem e-mail válido no cadastro. Atualize com editar_paciente.");
      const res = await callRoute(ctx.auth, { method: "GET", path: "/api/care/templates" });
      if (!res.ok) throw new OperationError(routeError(res));
      const templates = res.body as { id: number; title: string; questionCount: number }[];
      let t = a.modelo_id !== undefined ? templates.find((x) => x.id === Number(a.modelo_id)) : undefined;
      if (a.modelo_id === undefined) {
        if (!a.modelo) throw new OperationError("Falta o modelo (modelo_id ou modelo). Use modelos_formulario.");
        const found = templates.filter((x) => matches(x.title, a.modelo));
        if (found.length > 1) throw new OperationError("Mais de um modelo com esse nome: pergunte qual.", { opcoes: found.map((x) => ({ id: x.id, titulo: x.title })) });
        t = found[0];
      }
      if (!t) throw new OperationError("Modelo não encontrado. Use modelos_formulario.");
      const subject = a.assunto ? String(a.assunto).slice(0, 200) : `Check-in — ${p.fullName.split(" ")[0]}`;
      return {
        request: {
          method: "POST",
          path: `/api/care/patients/${p.id}/dispatch`,
          body: { template_id: t.id, subject, ...(a.mensagem ? { custom_message: String(a.mensagem).slice(0, 1000) } : {}) },
        },
        card: {
          title: "Enviar formulário",
          tone: "default",
          icon: "form",
          rows: rows(
            ["Paciente", p.fullName],
            ["Para o e-mail", p.email],
            ["Formulário", `${t.title} (${t.questionCount} perguntas)`],
            ["Assunto", subject],
            ["Mensagem", a.mensagem ? String(a.mensagem).slice(0, 1000) : undefined],
            ["Prazo para responder", "7 dias"],
          ),
          confirmLabel: "Enviar",
          cancelLabel: "Cancelar",
        },
        done: `Formulário "${t.title}" enviado para ${p.email}.`,
        invalidates: CARE_KEYS,
      };
    },
    doneFrom: (body, done) => (body?.warning ? `${body.warning} Link: ${body.responseUrl}` : done),
  },
  {
    key: "criar_reuniao",
    kind: "write",
    area: "reunioes",
    roles: PEOPLE_ROLES,
    hint: "marca reunião online (Google Meet) sua com um paciente: paciente_id|paciente, data, inicio, [duracao=50, titulo, enviar_link]",
    params: {
      paciente_id: { type: "integer", description: "Id do paciente" },
      paciente: { type: "string", description: "Nome do paciente" },
      data: { type: "string", description: "Dia, AAAA-MM-DD", required: true },
      inicio: { type: "string", description: "Hora, HH:MM", required: true },
      duracao: { type: "integer", description: "Minutos (padrão 50)" },
      titulo: { type: "string", description: "Título (padrão: Sessão com <paciente>)" },
      enviar_link: { type: "boolean", description: "Já convidar o paciente por e-mail (precisa do Google Agenda conectado)" },
    },
    prepare: async (ctx, a) => {
      const p = await resolvePatient(ctx, a);
      const date = isoDay(a.data);
      const time = clock(a.inicio, "inicio");
      const when = brazilInstant(date, time);
      if (new Date(when).getTime() < Date.now()) throw new OperationError("Esse horário já passou.");
      const duration = a.duracao !== undefined ? durationOf(a.duracao) : 50;
      const title = a.titulo ? String(a.titulo).slice(0, 200) : `Sessão com ${p.fullName}`;
      const invite = !!a.enviar_link;
      if (invite && !p.email) throw new OperationError("O paciente não tem e-mail no cadastro para receber o link.");
      return {
        request: { method: "POST", path: "/api/meetings", body: { patientId: p.id, title, scheduledAt: new Date(when).toISOString(), durationMinutes: duration, sendLinkNow: invite } },
        card: {
          title: "Nova reunião online",
          tone: "default",
          icon: "video",
          rows: rows(
            ["Paciente", p.fullName],
            ["Quando", `${cardDate(date)}, ${time} (${duration} min)`],
            ["Título", title],
            ["Convite", invite ? `por e-mail para ${p.email}` : "não enviar agora"],
          ),
          confirmLabel: "Marcar",
          cancelLabel: "Cancelar",
        },
        done: `Reunião com ${p.fullName} marcada para ${cardDate(date)}, ${time}.`,
        invalidates: MEETING_KEYS,
      };
    },
    doneFrom: (body, done) => {
      if (!body?.hasGoogleCalendar) return `${done} Sem Google Agenda conectado, ela ficou sem link do Meet.`;
      return body.emailSent ? `${done} O convite foi enviado ao paciente.` : done;
    },
  },
  {
    key: "editar_reuniao",
    kind: "write",
    area: "reunioes",
    roles: PEOPLE_ROLES,
    hint: "muda dia, horário, duração ou título de uma reunião sua: reuniao_id, [data, inicio, duracao, titulo]",
    params: {
      reuniao_id: { type: "integer", description: "Id da reunião (vem de reunioes)", required: true },
      data: { type: "string", description: "Novo dia, AAAA-MM-DD" },
      inicio: { type: "string", description: "Nova hora, HH:MM" },
      duracao: { type: "integer", description: "Nova duração em minutos" },
      titulo: { type: "string", description: "Novo título" },
    },
    prepare: async (ctx, a) => {
      const m = await ownMeeting(ctx, a.reuniao_id);
      if (m.status === "ended" || m.status === "cancelled") throw new OperationError(`Essa reunião está ${MEETING_STATUS[m.status]}.`);
      const now = meetingWhen(m.scheduledAt);
      const body: Record<string, unknown> = {};
      if (a.data !== undefined || a.inicio !== undefined) {
        const date = a.data !== undefined ? isoDay(a.data) : now.date;
        const time = a.inicio !== undefined ? clock(a.inicio, "inicio") : now.time;
        const when = brazilInstant(date, time);
        if (new Date(when).getTime() < Date.now()) throw new OperationError("Esse horário já passou.");
        body.scheduledAt = new Date(when).toISOString();
      }
      if (a.duracao !== undefined) body.durationMinutes = durationOf(a.duracao);
      if (a.titulo !== undefined) body.title = String(a.titulo).slice(0, 200);
      if (!Object.keys(body).length) throw new OperationError("Diga o que mudar: data, inicio, duracao ou titulo.");
      const next = body.scheduledAt ? meetingWhen(String(body.scheduledAt)).label : now.label;
      return {
        request: { method: "PATCH", path: `/api/meetings/${m.id}`, body },
        card: {
          title: "Alterar reunião",
          tone: "default",
          icon: "video",
          rows: rows(
            ["Paciente", m.patientFullName ?? m.patientName],
            ["Antes", `${now.label} (${m.durationMinutes} min)`],
            ["Depois", `${next} (${body.durationMinutes ?? m.durationMinutes} min)`],
            ["Título", body.title as string | undefined],
            ["Aviso", m.linkSentAt ? "o paciente já convidado recebe o novo horário por e-mail (Google Agenda)" : undefined],
          ),
          confirmLabel: "Alterar",
          cancelLabel: "Manter",
        },
        done: `Reunião alterada para ${next}.`,
        invalidates: MEETING_KEYS,
      };
    },
  },
  {
    key: "enviar_link_reuniao",
    kind: "write",
    area: "reunioes",
    roles: PEOPLE_ROLES,
    hint: "convida o paciente por e-mail com o link do Meet: reuniao_id",
    params: { reuniao_id: { type: "integer", description: "Id da reunião", required: true } },
    prepare: async (ctx, a) => {
      const m = await ownMeeting(ctx, a.reuniao_id);
      if (!m.meetLink) throw new OperationError("Essa reunião não tem link do Meet (Google Agenda não estava conectado quando foi criada).");
      if (!m.patientEmail) throw new OperationError("O paciente não tem e-mail no cadastro.");
      return {
        request: { method: "POST", path: `/api/meetings/${m.id}/send-link` },
        card: {
          title: "Enviar link da reunião",
          tone: "default",
          icon: "video",
          rows: rows(["Paciente", m.patientFullName ?? m.patientName], ["Para o e-mail", m.patientEmail], ["Quando", meetingWhen(m.scheduledAt).label], ["Já enviado antes", m.linkSentAt ? "sim" : undefined]),
          confirmLabel: "Enviar",
          cancelLabel: "Cancelar",
        },
        done: `Link enviado para ${m.patientEmail}.`,
        invalidates: MEETING_KEYS,
      };
    },
    doneFrom: (body, done) => (body?.sent === false ? "O Google não confirmou o envio do convite; tente pela tela de Reuniões." : done),
  },
  ...(["iniciar", "encerrar"] as const).map(
    (verb): WriteOperation => ({
      key: `${verb}_reuniao`,
      kind: "write",
      area: "reunioes",
      roles: PEOPLE_ROLES,
      hint: verb === "iniciar" ? "marca a reunião como em andamento: reuniao_id" : "marca a reunião como encerrada (sem anotações): reuniao_id",
      params: { reuniao_id: { type: "integer", description: "Id da reunião", required: true } },
      prepare: async (ctx, a) => {
        const m = await ownMeeting(ctx, a.reuniao_id);
        const allowed = verb === "iniciar" ? ["scheduled"] : ["scheduled", "active"];
        if (!allowed.includes(m.status)) throw new OperationError(`Essa reunião está ${MEETING_STATUS[m.status] ?? m.status}.`);
        return {
          request: { method: "POST", path: `/api/meetings/${m.id}/${verb === "iniciar" ? "start" : "end"}`, body: {} },
          card: {
            title: verb === "iniciar" ? "Iniciar reunião" : "Encerrar reunião",
            tone: verb === "encerrar" ? "warning" : "default",
            icon: "video",
            rows: rows(["Paciente", m.patientFullName ?? m.patientName], ["Agendada para", meetingWhen(m.scheduledAt).label], ["Link", verb === "iniciar" ? m.meetLink ?? undefined : undefined]),
            confirmLabel: verb === "iniciar" ? "Iniciar" : "Encerrar",
            cancelLabel: "Voltar",
            ...(verb === "iniciar" && m.meetLink ? { openOnConfirm: m.meetLink } : {}),
          },
          done: verb === "iniciar" ? "Reunião em andamento." : "Reunião encerrada. As anotações ficam na tela de Reuniões.",
          invalidates: MEETING_KEYS,
        };
      },
    }),
  ),
];
