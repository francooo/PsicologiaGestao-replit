import { and, eq, gte, lte, ne, notInArray } from "drizzle-orm";
import { db } from "../db";
import { appointments, roomBookings, rooms } from "@shared/schema";
import type { PackageItem } from "@shared/packages";
import { normalizeTime } from "./room-bookings";

/** Online appointments have no room: they are saved with roomId 0. */
export const ONLINE_ROOM_ID = 0;

export type ItemConflict = { index: number; reasons: string[] };

const hhmm = (t: string) => t.slice(0, 5);
const overlaps = (aStart: string, aEnd: string, bStart: string, bEnd: string) => aStart < bEnd && aEnd > bStart;

/** "09:00" -> "09:00:00" on every item; null when a time is invalid. */
export function normalizeItems(items: PackageItem[]) {
  const out: PackageItem[] = [];
  for (const it of items) {
    const startTime = normalizeTime(it.startTime);
    const endTime = normalizeTime(it.endTime);
    if (!startTime || !endTime) return null;
    out.push({ date: it.date, startTime, endTime });
  }
  return out;
}

/**
 * Why each session of the package cannot be booked: the room is already booked, the psychologist
 * already has an appointment at that time (canceled ones don't count) or two sessions of the
 * package overlap. Items must be normalized (HH:MM:SS). Only items with a problem are returned.
 */
export async function findPackageConflicts(
  companyId: number,
  data: { psychologistId: number; roomId: number; items: PackageItem[] },
  {
    selfBooking = false,
    excludeAppointmentId,
    excludeBookingIds = [],
  }: {
    selfBooking?: boolean;
    /** Moving an existing session: it and its own room booking never conflict with the new time. */
    excludeAppointmentId?: number;
    excludeBookingIds?: number[];
  } = {},
): Promise<ItemConflict[]> {
  if (!data.items.length) return [];
  const dates = data.items.map((i) => i.date).sort();
  const [from, to] = [dates[0], dates[dates.length - 1]];

  const busy = await db
    .select({ date: appointments.date, startTime: appointments.startTime, endTime: appointments.endTime })
    .from(appointments)
    .where(
      and(
        eq(appointments.companyId, companyId),
        eq(appointments.psychologistId, data.psychologistId),
        ne(appointments.status, "canceled"),
        excludeAppointmentId != null ? ne(appointments.id, excludeAppointmentId) : undefined,
        gte(appointments.date, from),
        lte(appointments.date, to),
      ),
    );

  const online = data.roomId === ONLINE_ROOM_ID;
  const bookings = online
    ? []
    : await db
        .select({ date: roomBookings.date, startTime: roomBookings.startTime, endTime: roomBookings.endTime })
        .from(roomBookings)
        .where(
          and(
            eq(roomBookings.companyId, companyId),
            eq(roomBookings.roomId, data.roomId),
            gte(roomBookings.date, from),
            lte(roomBookings.date, to),
            excludeBookingIds.length ? notInArray(roomBookings.id, excludeBookingIds) : undefined,
          ),
        );
  const [room] = online ? [] : await db.select({ name: rooms.name }).from(rooms).where(and(eq(rooms.id, data.roomId), eq(rooms.companyId, companyId)));
  const roomName = room?.name ?? "A sala";

  const conflicts: ItemConflict[] = [];
  data.items.forEach((it, index) => {
    const reasons: string[] = [];
    const appt = busy.find((b) => b.date === it.date && overlaps(it.startTime, it.endTime, b.startTime, b.endTime));
    if (appt) {
      reasons.push(`${selfBooking ? "Você já tem" : "A psicóloga já tem"} consulta das ${hhmm(appt.startTime)} às ${hhmm(appt.endTime)}`);
    }
    // A booking made for the overlapping appointment above is the same conflict: name the room only when it is someone else's
    const booking = bookings.find((b) => b.date === it.date && overlaps(it.startTime, it.endTime, b.startTime, b.endTime));
    if (booking && !(appt && hhmm(appt.startTime) === hhmm(booking.startTime))) {
      reasons.push(`${roomName} ocupada das ${hhmm(booking.startTime)} às ${hhmm(booking.endTime)}`);
    }
    const twin = data.items.findIndex((o, j) => j !== index && o.date === it.date && overlaps(it.startTime, it.endTime, o.startTime, o.endTime));
    if (twin !== -1) reasons.push("Choca com outra sessão deste pacote no mesmo dia");
    if (reasons.length) conflicts.push({ index, reasons });
  });
  return conflicts;
}
