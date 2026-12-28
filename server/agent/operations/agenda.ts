import type { Request } from "express";
import { packageLabel } from "@shared/packages";
import { toWhatsAppNumber, whatsappLink } from "@shared/whatsapp-message";
import { findPackageConflicts, normalizeItems } from "../../lib/appointment-packages";
import { checkScheduleChange, loadAppointmentFor } from "../../lib/appointment-schedule";
import { callRoute, routeError } from "../dispatch";
import { cardDate, cardTime, rows } from "../card";
import type { AgentContext } from "../context";
import { OperationError, type WriteOperation } from "./types";
import {
  addMinutes,
  clock,
  hhmm,
  isoDate,
  isoDay,
  ONLINE_ROOM_ID,
  psychologistNames,
  resolvePatientName,
  resolvePsychologist,
  resolveRoom,
  roomLabel,
} from "./helpers";

// Agenda writes: each one checks what the screen would refuse (permission, busy room, the
// psychologist's other sessions, package limit) before the card, and runs the screen's route
// on Confirmar.

const APPOINTMENT_KEYS = ["/api/appointments", "/api/room-bookings", "/api/appointment-packages"];
const STATUS_LABEL: Record<string, string> = {
  scheduled: "Aguardando",
  confirmed: "Confirmada",
  completed: "Concluída",
  canceled: "Cancelada",
  "first-session": "Primeira sessão",
  missed: "Faltou sem aviso",
  "missed-notice": "Faltou com aviso",
};

/** The request shape the schedule helpers expect (company, user id and role). */
const asRequest = (ctx: AgentContext) => ({ companyId: ctx.companyId, user: { id: ctx.userId, role: ctx.role } }) as unknown as Request;
const isStaff = (ctx: AgentContext) => ctx.role === "admin" || ctx.role === "receptionist";

async function ownAppointment(ctx: AgentContext, id: unknown) {
  const appt = await loadAppointmentFor(asRequest(ctx), Number(id));
  if (!appt) throw new OperationError("Consulta não encontrada (ou não é sua). Use agenda para achar o consulta_id.");
  return appt;
}

/** End time from fim or duracao (minutes); default keeps `fallbackMinutes`. */
function endFrom(start: string, args: Record<string, any>, fallbackMinutes: number) {
  if (args.fim) return clock(args.fim, "fim");
  const minutes = args.duracao ? Number(args.duracao) : fallbackMinutes;
  if (!Number.isInteger(minutes) || minutes < 10 || minutes > 240) throw new OperationError("A duração deve ser entre 10 e 240 minutos.");
  const end = addMinutes(start, minutes);
  if (end <= start || end > "23:59") throw new OperationError("A sessão precisa terminar no mesmo dia.");
  return end;
}

const minutesOf = (start: string, end: string) =>
  Number(end.slice(0, 2)) * 60 + Number(end.slice(3, 5)) - (Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5)));

const whereText = async (ctx: AgentContext, roomId: number) => roomLabel(ctx.companyId, roomId);

const scheduleParams = {
  data: { type: "string" as const, description: "Dia, AAAA-MM-DD" },
  inicio: { type: "string" as const, description: "Hora de início, HH:MM" },
  fim: { type: "string" as const, description: "Hora de término, HH:MM (ou use duracao)" },
  duracao: { type: "integer" as const, description: "Duração em minutos (padrão: a da consulta)" },
  sala_id: { type: "integer" as const, description: "Id da sala (padrão: a mesma)" },
  sala: { type: "string" as const, description: "Nome da sala, se não tiver o id" },
  online: { type: "boolean" as const, description: "true para consulta online" },
};

/** New date/time/room of an existing appointment, keeping what was not said. */
async function newSchedule(ctx: AgentContext, appt: { date: string; startTime: string; endTime: string; roomId: number }, a: Record<string, any>) {
  const date = a.data ? isoDay(a.data) : appt.date;
  const startTime = a.inicio ? clock(a.inicio, "inicio") : hhmm(appt.startTime);
  const endTime = endFrom(startTime, a, minutesOf(hhmm(appt.startTime), hhmm(appt.endTime)));
  const said = a.online !== undefined || (a.sala_id !== undefined && a.sala_id !== null && a.sala_id !== "") || !!a.sala;
  const roomId = said ? await resolveRoom(ctx, a) : appt.roomId;
  return { date, startTime, endTime, roomId };
}

async function scheduleCard(ctx: AgentContext, appt: { patientName: string; date: string; startTime: string; endTime: string; roomId: number }, to: { date: string; startTime: string; endTime: string; roomId: number }) {
  const [fromWhere, toWhere] = await Promise.all([whereText(ctx, appt.roomId), whereText(ctx, to.roomId)]);
  return rows(
    ["Paciente", appt.patientName],
    ["De", `${cardDate(appt.date)}, ${cardTime(appt.startTime, appt.endTime)} · ${fromWhere}`],
    ["Para", `${cardDate(to.date)}, ${cardTime(to.startTime, to.endTime)} · ${toWhere}`],
  );
}

export const agendaOperations: WriteOperation[] = [
  {
    key: "criar_consulta",
    kind: "write",
    area: "agenda",
    hint: "marca consulta: paciente, data, inicio, [fim|duracao=50], sala_id|sala|online, [psicologa_id], [status, tipo, observacoes]",
    params: {
      paciente: { type: "string", description: "Nome do paciente", required: true },
      data: { type: "string", description: "Dia, AAAA-MM-DD", required: true },
      inicio: { type: "string", description: "Hora de início, HH:MM", required: true },
      fim: { type: "string", description: "Hora de término, HH:MM" },
      duracao: { type: "integer", description: "Duração em minutos (padrão 50)" },
      sala_id: { type: "integer", description: "Id da sala" },
      sala: { type: "string", description: "Nome da sala, se não tiver o id" },
      online: { type: "boolean", description: "true para consulta online (sem sala)" },
      psicologa_id: { type: "integer", description: "Id da psicóloga (recepção/admin)" },
      psicologa: { type: "string", description: "Nome da psicóloga, se não tiver o id" },
      status: { type: "string", description: "Status inicial", enum: ["scheduled", "confirmed", "first-session"] },
      tipo: { type: "string", description: "Tipo de sessão (ex.: Terapia Individual, Retorno)" },
      observacoes: { type: "string", description: "Observações administrativas (nada clínico)" },
    },
    prepare: async (ctx, a) => {
      const date = isoDay(a.data);
      if (date < ctx.today) throw new OperationError("Essa data já passou. Para registrar uma sessão passada, use a tela da agenda.");
      const startTime = clock(a.inicio, "inicio");
      const endTime = endFrom(startTime, a, 50);
      const [patient, psychologistId, roomId] = await Promise.all([resolvePatientName(ctx, a.paciente), resolvePsychologist(ctx, a), resolveRoom(ctx, a)]);
      const items = normalizeItems([{ date, startTime, endTime }])!;
      const conflicts = await findPackageConflicts(ctx.companyId, { psychologistId, roomId, items }, { selfBooking: !isStaff(ctx) });
      if (conflicts.length) throw new OperationError(`Conflito de horário: ${conflicts[0].reasons.join("; ")}.`);
      const status = a.status ?? "scheduled";
      const [names, where] = await Promise.all([psychologistNames(ctx.companyId), whereText(ctx, roomId)]);
      return {
        request: {
          method: "POST",
          path: "/api/appointments",
          body: {
            patientName: patient.name,
            psychologistId,
            roomId,
            date,
            startTime,
            endTime,
            status,
            notes: a.observacoes ? String(a.observacoes).slice(0, 500) : null,
            sessionType: a.tipo ? String(a.tipo).slice(0, 80) : null,
          },
        },
        card: {
          title: "Nova consulta",
          tone: "default",
          icon: "calendar",
          rows: rows(
            ["Paciente", patient.registered ? patient.name : `${patient.name} (não está no cadastro de pacientes)`],
            ["Psicóloga", names.get(psychologistId)],
            ["Quando", `${cardDate(date)}, ${cardTime(startTime, endTime)}`],
            ["Onde", where],
            ["Status", STATUS_LABEL[status]],
            ["Tipo", a.tipo],
          ),
          confirmLabel: "Marcar consulta",
          cancelLabel: "Cancelar",
        },
        done: `Consulta marcada: ${patient.name}, ${cardDate(date)} às ${startTime} (${where}).`,
        invalidates: APPOINTMENT_KEYS,
      };
    },
  },
  {
    key: "editar_horario_consulta",
    kind: "write",
    area: "agenda",
    hint: "corrige data/horário/sala digitados errado, sem avisar o paciente: consulta_id, [data, inicio, fim|duracao, sala_id|sala|online]",
    params: { consulta_id: { type: "integer", description: "Id da consulta (vem de agenda)", required: true }, ...scheduleParams },
    prepare: async (ctx, a) => {
      const appt = await ownAppointment(ctx, a.consulta_id);
      const input = await newSchedule(ctx, appt, a);
      const check = await checkScheduleChange(asRequest(ctx), appt, input, "edit");
      if (!check.ok) throw new OperationError(check.body.message);
      const to = check.data;
      return {
        request: { method: "PATCH", path: `/api/appointments/${appt.id}/schedule`, body: { ...to, startTime: hhmm(to.startTime), endTime: hhmm(to.endTime) } },
        card: {
          title: "Corrigir data e horário",
          tone: "default",
          icon: "calendar-clock",
          rows: [...(await scheduleCard(ctx, appt, to)), { label: "Aviso", value: "Não fica no histórico e o paciente não é avisado." }],
          confirmLabel: "Salvar alteração",
          cancelLabel: "Cancelar",
        },
        done: `Consulta de ${appt.patientName} alterada para ${cardDate(to.date)} às ${hhmm(to.startTime)}.`,
        invalidates: APPOINTMENT_KEYS,
      };
    },
  },
  {
    key: "remarcar_consulta",
    kind: "write",
    area: "agenda",
    hint: "remarca a pedido do paciente ou da psicóloga (fica no histórico e avisa o paciente; traz de volta cancelada): consulta_id, quem_pediu, [data, inicio, fim|duracao, sala_id|sala|online, motivo]",
    params: {
      consulta_id: { type: "integer", description: "Id da consulta (vem de agenda)", required: true },
      quem_pediu: { type: "string", description: "Quem pediu a remarcação", required: true, enum: ["paciente", "psicologa"] },
      motivo: { type: "string", description: "Motivo (opcional, sem detalhes clínicos)" },
      ...scheduleParams,
    },
    prepare: async (ctx, a) => {
      const appt = await ownAppointment(ctx, a.consulta_id);
      const input = await newSchedule(ctx, appt, a);
      const check = await checkScheduleChange(asRequest(ctx), appt, input, "reschedule");
      if (!check.ok) throw new OperationError(check.body.message);
      const to = check.data;
      const requestedBy = a.quem_pediu === "psicologa" ? "psychologist" : "patient";
      return {
        request: {
          method: "POST",
          path: `/api/appointments/${appt.id}/reschedule`,
          body: { ...to, startTime: hhmm(to.startTime), endTime: hhmm(to.endTime), requestedBy, reason: a.motivo ? String(a.motivo).slice(0, 300) : null },
        },
        card: {
          title: "Remarcar consulta",
          tone: "default",
          icon: "calendar-clock",
          rows: [
            ...(await scheduleCard(ctx, appt, to)),
            ...rows(
              ["Pedido de", requestedBy === "patient" ? "Paciente" : "Psicóloga"],
              ["Motivo", a.motivo],
              ["Aviso", "Fica no histórico. Com os lembretes automáticos ligados, o paciente recebe a nova data por WhatsApp."],
            ),
          ],
          confirmLabel: "Remarcar",
          cancelLabel: "Cancelar",
        },
        done: `Consulta de ${appt.patientName} remarcada para ${cardDate(to.date)} às ${hhmm(to.startTime)}.`,
        invalidates: APPOINTMENT_KEYS,
      };
    },
    doneFrom: (body, done) => {
      const notice = body?.notice;
      if (notice?.status === "sent") return `${done} O paciente recebeu a nova data por WhatsApp.`;
      if (notice?.reason) return `${done} O paciente não foi avisado: ${notice.reason}.`;
      return done;
    },
  },
  {
    key: "mudar_status_consulta",
    kind: "write",
    area: "agenda",
    hint: "confirma, conclui, cancela, marca falta (missed = sem aviso, cobrada; missed-notice = avisou) ou volta para aguardando: consulta_id, status",
    params: {
      consulta_id: { type: "integer", description: "Id da consulta (vem de agenda)", required: true },
      status: { type: "string", description: "Novo status", required: true, enum: ["scheduled", "confirmed", "completed", "canceled", "first-session", "missed", "missed-notice"] },
    },
    prepare: async (ctx, a) => {
      const appt = await ownAppointment(ctx, a.consulta_id);
      const status = String(a.status);
      if (appt.status === status) throw new OperationError(`A consulta já está como ${STATUS_LABEL[status] ?? status}.`);
      const cancel = status === "canceled";
      return {
        request: { method: "PUT", path: `/api/appointments/${appt.id}`, body: { status } },
        card: {
          title: cancel ? "Cancelar consulta" : "Mudar status da consulta",
          tone: cancel ? "warning" : "default",
          icon: cancel ? "calendar-x" : "calendar",
          rows: rows(
            ["Paciente", appt.patientName],
            ["Quando", `${cardDate(appt.date)}, ${cardTime(appt.startTime, appt.endTime)}`],
            ["Status", `${STATUS_LABEL[appt.status] ?? appt.status} → ${STATUS_LABEL[status]}`],
            ["Aviso", cancel ? "A sala é liberada e o evento sai do Google Agenda." : null],
          ),
          confirmLabel: cancel ? "Cancelar consulta" : "Confirmar",
          cancelLabel: cancel ? "Manter" : "Cancelar",
        },
        done: `Consulta de ${appt.patientName} (${cardDate(appt.date)}) agora está como ${STATUS_LABEL[status]}.`,
        invalidates: APPOINTMENT_KEYS,
      };
    },
  },
  {
    key: "editar_consulta",
    kind: "write",
    area: "agenda",
    hint: "muda observações (administrativas) ou tipo de sessão: consulta_id, [observacoes, tipo]",
    params: {
      consulta_id: { type: "integer", description: "Id da consulta (vem de agenda)", required: true },
      observacoes: { type: "string", description: "Observações administrativas (nada clínico)" },
      tipo: { type: "string", description: "Tipo de sessão" },
    },
    prepare: async (ctx, a) => {
      const appt = await ownAppointment(ctx, a.consulta_id);
      const body: Record<string, string> = {};
      if (a.observacoes !== undefined) body.notes = String(a.observacoes).slice(0, 500);
      if (a.tipo !== undefined) body.sessionType = String(a.tipo).slice(0, 80);
      if (!Object.keys(body).length) throw new OperationError("Diga o que mudar: observacoes ou tipo.");
      return {
        request: { method: "PUT", path: `/api/appointments/${appt.id}`, body },
        card: {
          title: "Editar consulta",
          tone: "default",
          icon: "calendar",
          rows: rows(
            ["Paciente", appt.patientName],
            ["Quando", `${cardDate(appt.date)}, ${cardTime(appt.startTime, appt.endTime)}`],
            ["Tipo", body.sessionType],
            ["Observações", body.notes],
          ),
          confirmLabel: "Salvar",
          cancelLabel: "Cancelar",
        },
        done: `Consulta de ${appt.patientName} atualizada.`,
        invalidates: APPOINTMENT_KEYS,
      };
    },
  },
  {
    key: "criar_pacote",
    kind: "write",
    area: "agenda",
    hint: "várias sessões de uma vez (até 3 meses à frente): paciente, datas (AAAA-MM-DD separadas por vírgula), inicio, [fim|duracao=50], sala_id|sala|online, [psicologa_id, valor_total, status, tipo]",
    params: {
      paciente: { type: "string", description: "Nome do paciente", required: true },
      datas: { type: "string", description: "Dias separados por vírgula, AAAA-MM-DD", required: true },
      inicio: { type: "string", description: "Hora de início, HH:MM", required: true },
      fim: { type: "string", description: "Hora de término, HH:MM" },
      duracao: { type: "integer", description: "Duração em minutos (padrão 50)" },
      sala_id: { type: "integer", description: "Id da sala" },
      sala: { type: "string", description: "Nome da sala" },
      online: { type: "boolean", description: "true para online" },
      psicologa_id: { type: "integer", description: "Id da psicóloga (recepção/admin)" },
      psicologa: { type: "string", description: "Nome da psicóloga" },
      valor_total: { type: "string", description: "Valor combinado do pacote, em reais (opcional)" },
      status: { type: "string", description: "Status das sessões", enum: ["scheduled", "confirmed"] },
      tipo: { type: "string", description: "Tipo de sessão" },
    },
    prepare: async (ctx, a) => {
      const dates = Array.from(new Set(String(a.datas).split(/[,\s;]+/).filter(Boolean).map((d) => isoDay(d, "datas")))).sort();
      if (!dates.length) throw new OperationError("Informe as datas do pacote.");
      const startTime = clock(a.inicio, "inicio");
      const endTime = endFrom(startTime, a, 50);
      const [patient, psychologistId, roomId] = await Promise.all([resolvePatientName(ctx, a.paciente), resolvePsychologist(ctx, a), resolveRoom(ctx, a)]);
      const total = a.valor_total !== undefined && a.valor_total !== "" ? Number(String(a.valor_total).replace(/[^\d,.-]/g, "").replace(",", ".")) : null;
      if (total !== null && (Number.isNaN(total) || total < 0)) throw new OperationError("Valor do pacote inválido.");
      const body = {
        patientName: patient.name,
        psychologistId,
        roomId,
        sessionType: a.tipo ? String(a.tipo).slice(0, 80) : null,
        status: a.status === "confirmed" ? "confirmed" : "scheduled",
        notes: null,
        label: packageLabel(dates),
        totalPrice: total,
        items: dates.map((date) => ({ date, startTime, endTime })),
      };
      const preview = await callRoute(ctx.auth, { method: "POST", path: "/api/appointment-packages/preview", body });
      if (!preview.ok) throw new OperationError(routeError(preview));
      const conflicts = (preview.body?.conflicts ?? []) as { index: number; reasons: string[] }[];
      if (conflicts.length) {
        throw new OperationError("Algumas datas não podem ser marcadas.", {
          conflitos: conflicts.map((c) => ({ data: dates[c.index], motivo: c.reasons.join("; ") })),
        });
      }
      const [names, where] = await Promise.all([psychologistNames(ctx.companyId), whereText(ctx, roomId)]);
      const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
      return {
        request: { method: "POST", path: "/api/appointment-packages", body },
        card: {
          title: `Pacote ${body.label}`,
          tone: "default",
          icon: "package",
          rows: rows(
            ["Paciente", patient.registered ? patient.name : `${patient.name} (não está no cadastro de pacientes)`],
            ["Psicóloga", names.get(psychologistId)],
            ["Sessões", `${dates.length}: ${dates.map((d) => d.split("-").reverse().slice(0, 2).join("/")).join(", ")}`],
            ["Horário", cardTime(startTime, endTime)],
            ["Onde", where],
            ["Valor", total !== null ? brl(total) : null],
          ),
          confirmLabel: "Criar pacote",
          cancelLabel: "Cancelar",
        },
        done: `Pacote ${body.label} criado para ${patient.name}: ${dates.length} sessões.`,
        invalidates: APPOINTMENT_KEYS,
      };
    },
  },
  {
    key: "adicionar_sessao_pacote",
    kind: "write",
    area: "agenda",
    hint: "mais uma sessão num pacote (mesma sala e duração): pacote_id, data, [inicio]",
    params: {
      pacote_id: { type: "integer", description: "Id do pacote", required: true },
      data: { type: "string", description: "Dia, AAAA-MM-DD", required: true },
      inicio: { type: "string", description: "Hora de início, HH:MM (padrão: a da última sessão)" },
    },
    prepare: async (ctx, a) => {
      const pkg = await callRoute(ctx.auth, { method: "GET", path: `/api/appointment-packages/${Number(a.pacote_id)}` });
      if (!pkg.ok) throw new OperationError(routeError(pkg));
      const p = pkg.body;
      if (p.status === "canceled") throw new OperationError("Este pacote foi cancelado; crie um novo pacote.");
      const last = (p.appointments ?? []).filter((s: any) => s.status !== "canceled").pop() ?? (p.appointments ?? []).pop();
      const date = isoDay(a.data);
      const startTime = a.inicio ? clock(a.inicio, "inicio") : hhmm(last?.startTime ?? "09:00");
      return {
        request: { method: "POST", path: `/api/appointment-packages/${p.id}/sessions`, body: { date, startTime } },
        card: {
          title: "Adicionar sessão ao pacote",
          tone: "default",
          icon: "package",
          rows: rows(["Paciente", p.patientName], ["Pacote", p.label], ["Nova sessão", `${cardDate(date)}, ${startTime}`]),
          confirmLabel: "Adicionar",
          cancelLabel: "Cancelar",
        },
        done: `Sessão de ${cardDate(date)} às ${startTime} adicionada ao pacote de ${p.patientName}.`,
        invalidates: APPOINTMENT_KEYS,
      };
    },
  },
  {
    key: "cancelar_restantes_pacote",
    kind: "write",
    area: "agenda",
    hint: "cancela as sessões que ainda vão acontecer de um pacote: pacote_id",
    params: { pacote_id: { type: "integer", description: "Id do pacote", required: true } },
    prepare: async (ctx, a) => {
      const pkg = await callRoute(ctx.auth, { method: "GET", path: `/api/appointment-packages/${Number(a.pacote_id)}` });
      if (!pkg.ok) throw new OperationError(routeError(pkg));
      const p = pkg.body;
      const upcoming = (p.appointments ?? []).filter((s: any) => isoDate(s.date) >= ctx.today && !["canceled", "cancelled", "completed"].includes(s.status));
      if (!upcoming.length) throw new OperationError("Este pacote não tem sessões futuras para cancelar.");
      return {
        request: { method: "POST", path: `/api/appointment-packages/${p.id}/cancel` },
        card: {
          title: "Cancelar sessões restantes",
          tone: "warning",
          icon: "calendar-x",
          rows: rows(
            ["Paciente", p.patientName],
            ["Pacote", p.label],
            ["Sessões canceladas", `${upcoming.length}: ${upcoming.map((s: any) => isoDate(s.date).split("-").reverse().slice(0, 2).join("/")).join(", ")}`],
            ["Aviso", "As salas são liberadas. As sessões que já aconteceram não mudam."],
          ),
          confirmLabel: "Cancelar sessões",
          cancelLabel: "Manter",
        },
        done: `${upcoming.length === 1 ? "1 sessão cancelada" : `${upcoming.length} sessões canceladas`} no pacote de ${p.patientName}.`,
        invalidates: APPOINTMENT_KEYS,
      };
    },
  },
  {
    key: "lembrar_whatsapp",
    kind: "write",
    area: "agenda",
    hint: "abre o WhatsApp com o lembrete da consulta pronto para enviar: consulta_id",
    params: { consulta_id: { type: "integer", description: "Id da consulta", required: true } },
    prepare: async (ctx, a) => {
      const appt = await ownAppointment(ctx, a.consulta_id);
      const res = await callRoute(ctx.auth, { method: "GET", path: `/api/whatsapp/appointments/${appt.id}/reminder` });
      if (!res.ok) throw new OperationError(routeError(res));
      const r = res.body;
      const number = r.phone ? toWhatsAppNumber(r.phone) : null;
      const preview = String(r.message ?? "").replace(/\s+/g, " ").slice(0, 160);
      return {
        request: { method: "POST", path: `/api/whatsapp/appointments/${appt.id}/reminder-sent` },
        card: {
          title: "Lembrete pelo WhatsApp",
          tone: "default",
          icon: "whatsapp",
          rows: rows(
            ["Paciente", appt.patientName],
            ["Consulta", `${cardDate(appt.date)}, ${cardTime(appt.startTime, appt.endTime)}`],
            ["WhatsApp", r.phoneDisplay ?? "sem telefone no cadastro: escolha o contato no WhatsApp"],
            ["Mensagem", preview.length === 160 ? `${preview}…` : preview],
          ),
          confirmLabel: "Abrir no WhatsApp",
          cancelLabel: "Cancelar",
          openOnConfirm: whatsappLink(number, r.message ?? ""),
        },
        done: `WhatsApp aberto com o lembrete de ${appt.patientName}. O lembrete ficou marcado como enviado.`,
        invalidates: ["/api/whatsapp/reminders"],
      };
    },
  },
  {
    key: "compartilhar_horarios",
    kind: "write",
    area: "agenda",
    feature: "booking_link",
    hint: "abre o WhatsApp com os horários livres de uma psicóloga num período: de, ate, [psicologa_id, mensagem]",
    params: {
      de: { type: "string", description: "Início, AAAA-MM-DD", required: true },
      ate: { type: "string", description: "Fim, AAAA-MM-DD", required: true },
      psicologa_id: { type: "integer", description: "Id da psicóloga (recepção/admin)" },
      psicologa: { type: "string", description: "Nome da psicóloga" },
      mensagem: { type: "string", description: "Texto antes dos horários (opcional)" },
    },
    prepare: async (ctx, a) => {
      const from = isoDay(a.de, "de");
      const to = isoDay(a.ate, "ate");
      if (from > to) throw new OperationError("A data inicial é depois da final.");
      const psychologistId = await resolvePsychologist(ctx, a);
      // Builds the text and link only (nothing saved): the card opens it
      const res = await callRoute(ctx.auth, {
        method: "POST",
        path: "/api/share/whatsapp",
        body: { psychologistId, startDate: from, endDate: to, message: a.mensagem ? String(a.mensagem).slice(0, 500) : "" },
      });
      if (!res.ok) throw new OperationError(routeError(res));
      const names = await psychologistNames(ctx.companyId);
      return {
        card: {
          title: "Compartilhar horários livres",
          tone: "default",
          icon: "whatsapp",
          rows: rows(["Psicóloga", names.get(psychologistId)], ["Período", `${cardDate(from)} a ${cardDate(to)}`]),
          confirmLabel: "Abrir no WhatsApp",
          cancelLabel: "Cancelar",
          openOnConfirm: res.body?.link,
        },
        done: "WhatsApp aberto com os horários livres.",
      };
    },
  },
];

