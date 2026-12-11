import { proposeBookingCancel, proposeRoomBooking, presentAction } from "../actions";
import type { LegacyWriteOperation } from "./types";

// The room bookings the assistant already did before the catalog: they keep their own
// proposal/confirmation (actions.ts), now reached through propor().

export const roomOperations: LegacyWriteOperation[] = [
  {
    key: "reservar_sala",
    kind: "legacy-write",
    area: "salas",
    feature: "rooms",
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
    hint: "cancela uma reserva de sala: reserva_id (vem de reservas_de_sala)",
    params: { reserva_id: { type: "integer", description: "Id da reserva", required: true } },
    propose: async (ctx, a, conversationId) => {
      const action = await proposeBookingCancel(ctx, conversationId, Number(a.reserva_id));
      return { id: action.id, card: presentAction(action).card };
    },
  },
];
