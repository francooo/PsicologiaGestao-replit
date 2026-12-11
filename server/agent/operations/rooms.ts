import { storage } from "../../storage";
import { checkRoomBooking, isAppointmentBooking } from "../../lib/room-bookings";
import { proposeBookingCancel, proposeRoomBooking, presentAction } from "../actions";
import { cardDate, cardTime, rows } from "../card";
import type { AgentContext } from "../context";
import { OperationError, type LegacyWriteOperation, type WriteOperation } from "./types";
import { clock, hhmm, isoDate, plain, resolveRoom, roomLabel } from "./helpers";

// Rooms and room bookings. Only the clinic's admin and its psychologists (a psychologist only
// her own bookings); every lookup is scoped to the active clinic (ctx.companyId), and the
// route run on Confirmar is scoped to the same clinic by the user's session.

const ROOM_KEYS = ["/api/rooms", "/api/room-bookings"];
const BOOKING_ROLES = ["admin", "psychologist"];

const hasFeature = (ctx: AgentContext, f: string) => ctx.features.includes("*") || ctx.features.includes(f);
const yesNo = (v: unknown) => (v === undefined ? undefined : v ? "Sim" : "Não");
const money = (v: unknown) => (v === undefined ? undefined : `R$ ${Number(v).toFixed(2).replace(".", ",")}`);

/** A booking of this clinic the user may change: admin any, psychologist only hers. */
async function ownBooking(ctx: AgentContext, id: unknown) {
  const booking = await storage.getRoomBooking(ctx.companyId, Number(id));
  if (!booking) throw new OperationError("Reserva não encontrada. Use reservas_de_sala para achar o reserva_id.");
  if (ctx.role !== "admin" && booking.psychologistId !== ctx.ownPsychologistId) {
    throw new OperationError("Você só pode alterar as suas próprias reservas.");
  }
  if (isAppointmentBooking(booking)) {
    throw new OperationError("Essa reserva é de uma consulta: mude o horário pela consulta (editar_horario_consulta ou remarcar_consulta).");
  }
  if (isoDate(booking.date) < ctx.today) throw new OperationError("Essa reserva já passou.");
  return booking;
}

/** Room of this clinic by sala_id or name (online is not a room). */
async function clinicRoom(ctx: AgentContext, a: Record<string, any>) {
  if (a.online) throw new OperationError("Reserva precisa de uma sala física.");
  const id = await resolveRoom(ctx, a);
  const room = await storage.getRoom(ctx.companyId, id);
  if (!room) throw new OperationError("Sala não encontrada. Use buscar_salas.");
  return room;
}

function capacityOf(v: unknown) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new OperationError("A capacidade deve ser um número entre 1 e 100.");
  return n;
}

function rateOf(v: unknown) {
  const n = Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw new OperationError("valor_hora inválido.");
  return n.toFixed(2);
}

/** Room fields the model may set (no image: uploads stay on the screen). */
function roomBody(a: Record<string, any>) {
  const body: Record<string, unknown> = {};
  if (a.nome !== undefined) {
    const name = String(a.nome).trim().slice(0, 80);
    if (!name) throw new OperationError("O nome da sala não pode ficar vazio.");
    body.name = name;
  }
  if (a.capacidade !== undefined) body.capacity = capacityOf(a.capacidade);
  if (a.wifi !== undefined) body.hasWifi = !!a.wifi;
  if (a.ar_condicionado !== undefined) body.hasAirConditioning = !!a.ar_condicionado;
  if (a.metros !== undefined) {
    const m = Number(a.metros);
    if (!Number.isInteger(m) || m < 1 || m > 10000) throw new OperationError("metros deve ser um número inteiro.");
    body.squareMeters = m;
  }
  if (a.valor_hora !== undefined) body.hourlyRate = rateOf(a.valor_hora);
  return body;
}

const roomRows = (b: Record<string, any>) =>
  rows(
    ["Nome", b.name],
    ["Capacidade", b.capacity !== undefined ? `${b.capacity} pessoa(s)` : undefined],
    ["Wi-Fi", yesNo(b.hasWifi)],
    ["Ar-condicionado", yesNo(b.hasAirConditioning)],
    ["Área", b.squareMeters !== undefined ? `${b.squareMeters} m²` : undefined],
    ["Valor/hora", money(b.hourlyRate)],
  );

async function nameTaken(ctx: AgentContext, name: string, exceptId?: number) {
  const rooms = await storage.getAllRooms(ctx.companyId);
  return rooms.some((r) => r.id !== exceptId && plain(r.name) === plain(name));
}

const ROOM_PARAMS = {
  nome: { type: "string", description: "Nome da sala" },
  capacidade: { type: "integer", description: "Quantas pessoas cabem" },
  wifi: { type: "boolean", description: "Tem Wi-Fi" },
  ar_condicionado: { type: "boolean", description: "Tem ar-condicionado" },
  metros: { type: "integer", description: "Área em m²" },
  valor_hora: { type: "string", description: "Valor por hora em reais, ex.: 50 ou 50,00" },
} as const;

export const roomWrites: WriteOperation[] = [
  {
    key: "editar_reserva",
    kind: "write",
    area: "salas",
    feature: "rooms",
    roles: BOOKING_ROLES,
    hint: "muda sala, dia, horário ou finalidade de uma reserva avulsa (não de consulta): reserva_id, [sala_id|sala, data, inicio, fim, finalidade]",
    params: {
      reserva_id: { type: "integer", description: "Id da reserva (vem de reservas_de_sala)", required: true },
      sala_id: { type: "integer", description: "Nova sala (id)" },
      sala: { type: "string", description: "Nova sala, pelo nome" },
      data: { type: "string", description: "Novo dia, AAAA-MM-DD" },
      inicio: { type: "string", description: "Novo início, HH:MM" },
      fim: { type: "string", description: "Novo fim, HH:MM" },
      finalidade: { type: "string", description: "Nova finalidade" },
    },
    prepare: async (ctx, a) => {
      const booking = await ownBooking(ctx, a.reserva_id);
      const body: Record<string, unknown> = {};
      if (a.sala_id !== undefined || a.sala !== undefined) {
        const room = await clinicRoom(ctx, a);
        if (room.id !== booking.roomId) body.roomId = room.id;
      }
      if (a.data !== undefined) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(a.data)) throw new OperationError("data deve estar no formato AAAA-MM-DD.");
        if (a.data < ctx.today) throw new OperationError("Esse dia já passou.");
        if (a.data !== isoDate(booking.date)) body.date = a.data;
      }
      const start = a.inicio !== undefined ? clock(a.inicio, "inicio") : hhmm(booking.startTime);
      let end = a.fim !== undefined ? clock(a.fim, "fim") : hhmm(booking.endTime);
      if (a.inicio !== undefined && a.fim === undefined) {
        // Keeps the length when only the start moves
        const len = toMin(hhmm(booking.endTime)) - toMin(hhmm(booking.startTime));
        end = fromMin(toMin(start) + len);
      }
      if (start !== hhmm(booking.startTime)) body.startTime = start;
      if (end !== hhmm(booking.endTime)) body.endTime = end;
      if (a.finalidade !== undefined) body.purpose = String(a.finalidade).slice(0, 200) || null;
      if (!Object.keys(body).length) throw new OperationError("Diga o que mudar: sala, data, inicio, fim ou finalidade.");

      const next = {
        roomId: (body.roomId as number) ?? booking.roomId,
        psychologistId: booking.psychologistId,
        date: (body.date as string) ?? isoDate(booking.date),
        startTime: start,
        endTime: end,
        purpose: body.purpose !== undefined ? (body.purpose as string | null) : booking.purpose,
      };
      await checkRoomBooking(ctx.companyId, next, booking.id);
      const [before, after] = await Promise.all([roomLabel(ctx.companyId, booking.roomId), roomLabel(ctx.companyId, next.roomId)]);
      return {
        request: { method: "PUT", path: `/api/room-bookings/${booking.id}`, body },
        card: {
          title: "Alterar reserva de sala",
          tone: "default",
          icon: "door",
          rows: rows(
            ["Antes", `${before} · ${cardDate(isoDate(booking.date))}, ${cardTime(booking.startTime, booking.endTime)}`],
            ["Depois", `${after} · ${cardDate(next.date)}, ${cardTime(next.startTime, next.endTime)}`],
            ["Finalidade", next.purpose],
          ),
          confirmLabel: "Alterar",
          cancelLabel: "Manter",
        },
        done: `Reserva alterada: ${after}, ${cardDate(next.date)}, ${cardTime(next.startTime, next.endTime)}.`,
        invalidates: [...ROOM_KEYS, "/api/appointments"],
      };
    },
  },
  {
    key: "criar_sala",
    kind: "write",
    area: "salas",
    roles: ["admin"],
    hint: "cadastra uma sala da clínica: nome, capacidade, [wifi, ar_condicionado, metros, valor_hora]",
    params: {
      ...ROOM_PARAMS,
      nome: { ...ROOM_PARAMS.nome, required: true },
      capacidade: { ...ROOM_PARAMS.capacidade, required: true },
    },
    prepare: async (ctx, a) => {
      // Same rule as the route: without the "rooms" feature the clinic keeps one consulting room
      if (!hasFeature(ctx, "rooms") && (await storage.getAllRooms(ctx.companyId)).length >= 1) {
        throw new OperationError("O plano da clínica permite só um consultório.");
      }
      const body: Record<string, any> = { hasWifi: true, hasAirConditioning: true, ...roomBody(a) };
      if (await nameTaken(ctx, String(body.name))) throw new OperationError("Já existe uma sala com esse nome. Use editar_sala para mudá-la.");
      return {
        request: { method: "POST", path: "/api/rooms", body },
        card: {
          title: "Nova sala",
          tone: "default",
          icon: "door",
          rows: roomRows(body),
          confirmLabel: "Criar sala",
          cancelLabel: "Cancelar",
        },
        done: `Sala ${body.name} criada.`,
        invalidates: ROOM_KEYS,
      };
    },
    doneFrom: (body, done) => (body?.id ? `${done} (id ${body.id})` : done),
  },
  {
    key: "editar_sala",
    kind: "write",
    area: "salas",
    roles: ["admin"],
    hint: "muda dados de uma sala: sala_id|sala, [nome, capacidade, wifi, ar_condicionado, metros, valor_hora]",
    params: {
      sala_id: { type: "integer", description: "Id da sala" },
      sala: { type: "string", description: "Nome atual da sala, se não tiver o id" },
      ...ROOM_PARAMS,
      nome: { type: "string", description: "Novo nome" },
    },
    prepare: async (ctx, a) => {
      const room = await clinicRoom(ctx, { sala_id: a.sala_id, sala: a.sala });
      const body = roomBody(a);
      if (!Object.keys(body).length) throw new OperationError("Diga o que mudar: nome, capacidade, wifi, ar_condicionado, metros ou valor_hora.");
      if (body.name && (await nameTaken(ctx, String(body.name), room.id))) throw new OperationError("Já existe outra sala com esse nome.");
      return {
        request: { method: "PUT", path: `/api/rooms/${room.id}`, body },
        card: {
          title: `Editar sala ${room.name}`,
          tone: "default",
          icon: "door",
          rows: roomRows(body),
          confirmLabel: "Salvar",
          cancelLabel: "Cancelar",
        },
        done: `Sala ${body.name ?? room.name} atualizada.`,
        invalidates: ROOM_KEYS,
      };
    },
  },
];

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m: number) => {
  if (m > 23 * 60 + 59) throw new OperationError("A reserva precisa terminar no mesmo dia.");
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

// The room bookings the assistant already did before the catalog: they keep their own
// proposal/confirmation (actions.ts), now reached through propor().
export const roomOperations: LegacyWriteOperation[] = [
  {
    key: "reservar_sala",
    kind: "legacy-write",
    area: "salas",
    feature: "rooms",
    roles: BOOKING_ROLES,
    hint: "reserva sala (sem consulta): sala_id, psicologa_id, data, inicio, fim, [finalidade]",
    params: {
      sala_id: { type: "integer", description: "Id da sala", required: true },
      psicologa_id: { type: "integer", description: "Id da psicóloga", required: true },
      data: { type: "string", description: "Dia, AAAA-MM-DD", required: true },
      inicio: { type: "string", description: "Hora de início, HH:MM", required: true },
      fim: { type: "string", description: "Hora de fim, HH:MM", required: true },
      finalidade: { type: "string", description: "Para que é a reserva (opcional)" },
    },
    propose: async (ctx, a, conversationId) => {
      const action = await proposeRoomBooking(ctx, conversationId, {
        roomId: Number(a.sala_id),
        psychologistId: Number(a.psicologa_id),
        date: String(a.data),
        startTime: String(a.inicio),
        endTime: String(a.fim),
        purpose: a.finalidade ? String(a.finalidade) : null,
      });
      return { id: action.id, card: presentAction(action).card };
    },
  },
  {
    key: "cancelar_reserva",
    kind: "legacy-write",
    area: "salas",
    feature: "rooms",
    roles: BOOKING_ROLES,
    hint: "cancela uma reserva avulsa de sala: reserva_id (vem de reservas_de_sala)",
    params: { reserva_id: { type: "integer", description: "Id da reserva", required: true } },
    propose: async (ctx, a, conversationId) => {
      const action = await proposeBookingCancel(ctx, conversationId, Number(a.reserva_id));
      return { id: action.id, card: presentAction(action).card };
    },
  },
];
