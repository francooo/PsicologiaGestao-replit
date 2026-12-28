import { storage } from "../../storage";
import { professionalTitleLower } from "@shared/professional-title";
import { callRoute, routeError } from "../dispatch";
import type { AgentContext } from "../context";
import { OperationError, type ReadOperation } from "./types";
import { day, hhmm, hours, isoDate, LIST_LIMIT, matches, psychologistNames, range, scopePsychologist } from "./helpers";

// Questions about the clinic. They read through storage with ctx.companyId (only the active
// clinic) or through the screens' routes, apply the same role rules, and never return clinical
// records.

const STATUS_PT: Record<string, string> = {
  scheduled: "aguardando",
  "pending-confirmation": "aguardando confirmação",
  confirmed: "confirmada",
  completed: "concluída",
  canceled: "cancelada",
  cancelled: "cancelada",
  "first-session": "primeira sessão",
};

export const readOperations: ReadOperation[] = [
  {
    key: "buscar_psicologas",
    kind: "read",
    area: "agenda",
    hint: "psicólogas da clínica (id, nome, título) [nome]",
    params: { nome: { type: "string", description: "Nome ou parte do nome" } },
    run: async (ctx, a) => {
      const [names, psychs] = await Promise.all([psychologistNames(ctx.companyId), storage.getAllPsychologists(ctx.companyId)]);
      const titles = new Map(psychs.map((p) => [p.id, professionalTitleLower(p.professionalTitle)]));
      const list = Array.from(names, ([id, nome]) => ({ id, nome, titulo: titles.get(id) ?? "psicóloga" })).filter((p) => matches(p.nome, a.nome));
      return { total: list.length, psicologas: list.slice(0, LIST_LIMIT) };
    },
  },
  {
    key: "buscar_salas",
    kind: "read",
    area: "salas",
    hint: "salas (id, nome, capacidade, valor/hora) [nome]",
    params: { nome: { type: "string", description: "Nome ou parte do nome da sala" } },
    run: async (ctx, a) => {
      const rooms = (await storage.getAllRooms(ctx.companyId)).filter((r) => matches(r.name, a.nome));
      return rooms.map((r) => ({ id: r.id, nome: r.name, capacidade: r.capacity, valorHora: Number(r.hourlyRate) }));
    },
  },
  {
    key: "disponibilidade_salas",
    kind: "read",
    area: "salas",
    hint: "horários ocupados de cada sala num dia (o resto das 06:00–22:00 está livre): data [sala_id]",
    params: {
      data: { type: "string", description: "Dia no formato AAAA-MM-DD", required: true },
      sala_id: { type: "integer", description: "Só esta sala" },
    },
    run: async (ctx, a) => {
      const { from } = range({ de: a.data, ate: a.data });
      const [rooms, bookings, names] = await Promise.all([
        storage.getAllRooms(ctx.companyId),
        storage.getRoomBookingsByDate(ctx.companyId, day(from)),
        psychologistNames(ctx.companyId),
      ]);
      const salas = rooms
        .filter((r) => !a.sala_id || r.id === Number(a.sala_id))
        .map((r) => ({
          sala_id: r.id,
          sala: r.name,
          ocupado: bookings
            .filter((b) => b.roomId === r.id)
            .sort((x, y) => x.startTime.localeCompare(y.startTime))
            .map((b) => ({ inicio: hhmm(b.startTime), fim: hhmm(b.endTime), psicologa: names.get(b.psychologistId) ?? "—" })),
        }));
      return { dia: from, funcionamento: "06:00-22:00", salas };
    },
  },
  {
    key: "reservas_de_sala",
    kind: "read",
    area: "salas",
    hint: "reservas de sala num período, com totais e psicologasDistintas: de, ate [psicologa_id, sala_id]",
    params: {
      de: { type: "string", description: "Início do período, AAAA-MM-DD", required: true },
      ate: { type: "string", description: "Fim do período, AAAA-MM-DD", required: true },
      psicologa_id: { type: "integer", description: "Só desta psicóloga" },
      sala_id: { type: "integer", description: "Só desta sala" },
    },
    run: async (ctx, a) => {
      const { from, to } = range(a);
      const only = scopePsychologist(ctx, a.psicologa_id);
      const [all, rooms, names] = await Promise.all([
        storage.getRoomBookingsByDateRange(ctx.companyId, day(from), day(to)),
        storage.getAllRooms(ctx.companyId),
        psychologistNames(ctx.companyId),
      ]);
      const roomName = new Map(rooms.map((r) => [r.id, r.name]));
      const list = all
        .filter((b) => (only === undefined || b.psychologistId === only) && (!a.sala_id || b.roomId === Number(a.sala_id)))
        .sort((x, y) => `${x.date}${x.startTime}`.localeCompare(`${y.date}${y.startTime}`));
      const group = (key: (b: (typeof list)[number]) => string) => {
        const acc = new Map<string, { reservas: number; horas: number }>();
        for (const b of list) {
          const g = acc.get(key(b)) ?? { reservas: 0, horas: 0 };
          g.reservas += 1;
          g.horas += hours(b.startTime, b.endTime);
          acc.set(key(b), g);
        }
        return Array.from(acc, ([nome, v]) => ({ nome, ...v })).sort((x, y) => y.reservas - x.reservas);
      };
      return {
        periodo: { de: from, ate: to },
        totalReservas: list.length,
        totalHoras: list.reduce((acc, b) => acc + hours(b.startTime, b.endTime), 0),
        psicologasDistintas: new Set(list.map((b) => b.psychologistId)).size,
        porPsicologa: group((b) => names.get(b.psychologistId) ?? "—"),
        porSala: group((b) => roomName.get(b.roomId) ?? "—"),
        reservas: list.slice(0, LIST_LIMIT).map((b) => ({
          id: b.id,
          data: isoDate(b.date),
          inicio: hhmm(b.startTime),
          fim: hhmm(b.endTime),
          sala: roomName.get(b.roomId) ?? "—",
          psicologa: names.get(b.psychologistId) ?? "—",
          finalidade: b.purpose ?? undefined,
        })),
        listaCortada: list.length > LIST_LIMIT,
      };
    },
  },
  {
    key: "agenda",
    kind: "read",
    area: "agenda",
    hint: "consultas num período, com id de cada uma (use antes de editar/remarcar/mudar status): de, ate [psicologa_id, status, paciente]",
    params: {
      de: { type: "string", description: "Início do período, AAAA-MM-DD", required: true },
      ate: { type: "string", description: "Fim do período, AAAA-MM-DD", required: true },
      psicologa_id: { type: "integer", description: "Só desta psicóloga" },
      status: { type: "string", description: "Filtrar por status", enum: ["scheduled", "confirmed", "completed", "canceled", "first-session", "pending-confirmation", "missed", "missed-notice"] },
      paciente: { type: "string", description: "Nome ou parte do nome do paciente" },
    },
    run: async (ctx, a) => {
      const { from, to } = range(a);
      const only = scopePsychologist(ctx, a.psicologa_id);
      const [all, rooms, names] = await Promise.all([
        storage.getAppointmentsByDateRange(ctx.companyId, day(from), day(to)),
        storage.getAllRooms(ctx.companyId),
        psychologistNames(ctx.companyId),
      ]);
      const roomName = new Map(rooms.map((r) => [r.id, r.name]));
      const list = all
        .filter(
          (x) =>
            (only === undefined || x.psychologistId === only) &&
            (!a.status || x.status === a.status) &&
            matches(x.patientName, a.paciente),
        )
        .sort((x, y) => `${x.date}${x.startTime}`.localeCompare(`${y.date}${y.startTime}`));
      const porStatus: Record<string, number> = {};
      for (const x of list) porStatus[x.status] = (porStatus[x.status] ?? 0) + 1;
      return {
        periodo: { de: from, ate: to },
        total: list.length,
        porStatus,
        consultas: list.slice(0, LIST_LIMIT).map((x) => ({
          id: x.id,
          data: isoDate(x.date),
          inicio: hhmm(x.startTime),
          fim: hhmm(x.endTime),
          paciente: x.patientName,
          psicologa: names.get(x.psychologistId) ?? "—",
          sala: x.roomId === 0 ? "Online" : roomName.get(x.roomId) ?? "—",
          status: x.status,
          ...(x.packageId ? { pacote_id: x.packageId } : {}),
        })),
        listaCortada: list.length > LIST_LIMIT,
      };
    },
  },
  {
    key: "ver_consulta",
    kind: "read",
    area: "agenda",
    hint: "detalhes de uma consulta e suas remarcações: consulta_id",
    params: { consulta_id: { type: "integer", description: "Id da consulta (vem de agenda)", required: true } },
    run: async (ctx, a) => {
      const id = Number(a.consulta_id);
      const res = await callRoute(ctx.auth, { method: "GET", path: `/api/appointments/${id}` });
      if (!res.ok) throw new OperationError(routeError(res));
      const x = res.body;
      if (ctx.role === "psychologist" && x.psychologistId !== ctx.ownPsychologistId) throw new OperationError("Não encontrei essa consulta entre as suas.");
      const hist = await callRoute(ctx.auth, { method: "GET", path: `/api/appointments/${id}/reschedules` });
      return {
        id: x.id,
        paciente: x.patientName,
        data: isoDate(x.date),
        inicio: hhmm(x.startTime),
        fim: hhmm(x.endTime),
        psicologa: x.psychologist?.user?.fullName ?? undefined,
        sala: x.roomId === 0 ? "Online" : x.room?.name ?? undefined,
        status: STATUS_PT[x.status] ?? x.status,
        tipo: x.sessionType ?? undefined,
        ...(x.packageId ? { pacote_id: x.packageId } : {}),
        remarcacoes: hist.ok
          ? (hist.body as any[]).map((r) => ({
              de: `${isoDate(r.fromDate)} ${hhmm(r.fromStartTime)}`,
              para: `${isoDate(r.toDate)} ${hhmm(r.toStartTime)}`,
              pedido: r.requestedBy === "patient" ? "paciente" : "psicóloga",
              motivo: r.reason ?? undefined,
            }))
          : [],
      };
    },
  },
  {
    key: "ver_pacote",
    kind: "read",
    area: "agenda",
    hint: "sessões e valores de um pacote: pacote_id",
    params: { pacote_id: { type: "integer", description: "Id do pacote (vem de agenda/ver_consulta)", required: true } },
    run: async (ctx, a) => {
      const res = await callRoute(ctx.auth, { method: "GET", path: `/api/appointment-packages/${Number(a.pacote_id)}` });
      if (!res.ok) throw new OperationError(routeError(res));
      const p = res.body;
      return {
        id: p.id,
        paciente: p.patientName,
        rotulo: p.label,
        status: p.status === "canceled" ? "cancelado" : "ativo",
        valorTotal: p.totalPrice ? Number(p.totalPrice) : undefined,
        sessoes: (p.appointments ?? []).map((s: any) => ({
          consulta_id: s.id,
          data: isoDate(s.date),
          inicio: hhmm(s.startTime),
          status: STATUS_PT[s.status] ?? s.status,
          valor: s.sessionPrice ? Number(s.sessionPrice) : undefined,
        })),
      };
    },
  },
  {
    key: "pacientes",
    kind: "read",
    area: "pacientes",
    hint: "pacientes ativos (id, nome e psicóloga; sem prontuário) [busca]",
    params: { busca: { type: "string", description: "Nome ou parte do nome" } },
    run: async (ctx, a) => {
      const [all, names] = await Promise.all([storage.listPatients(ctx.companyId, true), psychologistNames(ctx.companyId)]);
      const mine = ctx.role === "psychologist"
        ? all.filter((p) => p.psychologistId === (ctx.ownPsychologistId ?? -1) || p.createdBy === ctx.userId)
        : all;
      const list = mine.filter((p) => matches(p.fullName, a.busca));
      return {
        totalAtivos: mine.length,
        encontrados: list.length,
        pacientes: list.slice(0, LIST_LIMIT).map((p) => ({ id: p.id, nome: p.fullName, psicologa: p.psychologistId ? names.get(p.psychologistId) ?? "—" : "—" })),
      };
    },
  },
  {
    key: "lembretes_pendentes",
    kind: "read",
    area: "agenda",
    hint: "consultas de amanhã e se o lembrete de WhatsApp já foi enviado",
    params: {},
    run: async (ctx) => {
      const res = await callRoute(ctx.auth, { method: "GET", path: "/api/whatsapp/reminders" });
      if (!res.ok) throw new OperationError(routeError(res));
      const list = (res.body?.items ?? []) as any[];
      return {
        dia: res.body?.date,
        consultas: list.slice(0, LIST_LIMIT).map((r) => ({
          consulta_id: r.appointmentId,
          paciente: r.patientName,
          data: isoDate(r.date),
          inicio: hhmm(r.startTime),
          lembreteEnviado: !!(r.reminderSentAt || ["sent", "delivered", "read"].includes(r.autoStatus)),
          semTelefone: !r.phone || undefined,
        })),
      };
    },
  },
  {
    key: "resumo_financeiro",
    kind: "read",
    area: "financeiro",
    hint: "receitas, despesas e saldo por categoria: de, ate",
    roles: ["admin"],
    params: {
      de: { type: "string", description: "Início do período, AAAA-MM-DD", required: true },
      ate: { type: "string", description: "Fim do período, AAAA-MM-DD", required: true },
    },
    run: async (ctx, a) => {
      const { from, to } = range(a);
      const list = await storage.getTransactionsByDateRange(ctx.companyId, day(from), day(to));
      const sum = (type: string) => list.filter((t) => t.type === type).reduce((acc, t) => acc + Number(t.amount), 0);
      const porCategoria: Record<string, { receitas: number; despesas: number }> = {};
      for (const t of list) {
        const c = (porCategoria[t.category] ??= { receitas: 0, despesas: 0 });
        if (t.type === "income") c.receitas += Number(t.amount);
        else c.despesas += Number(t.amount);
      }
      const receitas = sum("income");
      const despesas = sum("expense");
      return { periodo: { de: from, ate: to }, receitas, despesas, saldo: receitas - despesas, lancamentos: list.length, porCategoria };
    },
  },
  {
    key: "resumo_comissoes",
    kind: "read",
    area: "financeiro",
    hint: "repasses das psicólogas no mês (pendente, pago): mes AAAA-MM",
    roles: ["admin"],
    feature: "commissions",
    params: { mes: { type: "string", description: "Mês no formato AAAA-MM", required: true } },
    run: async (ctx: AgentContext, a) => {
      if (!/^\d{4}-\d{2}$/.test(String(a.mes))) throw new OperationError("Mês deve estar no formato AAAA-MM.");
      return storage.getCommissionDashboard(ctx.companyId, String(a.mes));
    },
  },
];
