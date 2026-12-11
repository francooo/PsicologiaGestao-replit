import { storage } from "../../storage";
import type { AgentContext } from "../context";
import { OperationError } from "./types";

export const LIST_LIMIT = 50;
const MAX_RANGE_DAYS = 366;
export const ONLINE_ROOM_ID = 0;

export const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
export const matches = (name: string, query?: string) => !query || plain(name).includes(plain(String(query)));
export const hhmm = (t: string) => String(t).slice(0, 5);
export const hours = (start: string, end: string) => {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  return Math.max(0, m(end) - m(start)) / 60;
};
export const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
export const isoDate = (v: unknown) => String(v).slice(0, 10);

export function range(args: Record<string, any>) {
  const from = String(args.de ?? "");
  const to = String(args.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new OperationError("Datas devem estar no formato AAAA-MM-DD.");
  if (from > to) throw new OperationError("A data inicial é depois da final.");
  if ((day(to).getTime() - day(from).getTime()) / 86400000 > MAX_RANGE_DAYS) throw new OperationError("Use um período de até um ano.");
  return { from, to };
}

export function isoDay(v: unknown, field = "data") {
  const s = String(v ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new OperationError(`${field} deve estar no formato AAAA-MM-DD.`);
  return s;
}

export function clock(v: unknown, field = "horário") {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v ?? "").trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new OperationError(`${field} deve estar no formato HH:MM.`);
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

export const addMinutes = (t: string, minutes: number) => {
  const total = Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
};

/** psychologists.id -> name, for the active company. */
export async function psychologistNames(companyId: number) {
  const [psychs, members] = await Promise.all([storage.getAllPsychologists(companyId), storage.getAllUsers(companyId)]);
  const byUser = new Map(members.map((u) => [u.id, u.fullName]));
  return new Map(psychs.map((p) => [p.id, byUser.get(p.userId) ?? `Psicóloga #${p.id}`]));
}

/** A psychologist only ever sees her own rows; staff may filter by one. */
export function scopePsychologist(ctx: AgentContext, requested?: number) {
  if (ctx.role === "psychologist") return ctx.ownPsychologistId ?? -1;
  return requested ? Number(requested) : undefined;
}

/** The psychologist of a new appointment: always herself for a psychologist; staff must say who. */
export async function resolvePsychologist(ctx: AgentContext, args: Record<string, any>) {
  if (ctx.role === "psychologist") {
    if (!ctx.ownPsychologistId) throw new OperationError("Seu perfil de psicóloga não foi encontrado nesta clínica.");
    return ctx.ownPsychologistId;
  }
  const names = await psychologistNames(ctx.companyId);
  if (args.psicologa_id) {
    const id = Number(args.psicologa_id);
    if (!names.has(id)) throw new OperationError("Psicóloga não encontrada. Use buscar_psicologas.");
    return id;
  }
  if (args.psicologa) {
    const found = Array.from(names).filter(([, n]) => matches(n, args.psicologa));
    if (found.length === 1) return found[0][0];
    if (found.length > 1) throw new OperationError("Mais de uma psicóloga com esse nome: pergunte qual.", { opcoes: found.map(([id, nome]) => ({ id, nome })) });
    throw new OperationError("Psicóloga não encontrada. Use buscar_psicologas.");
  }
  throw new OperationError("Falta a psicóloga (psicologa_id).");
}

/** Room id from sala_id / sala (name) / online; 0 = online. */
export async function resolveRoom(ctx: AgentContext, args: Record<string, any>) {
  if (args.online === true || args.online === "true") return ONLINE_ROOM_ID;
  const rooms = await storage.getAllRooms(ctx.companyId);
  if (args.sala_id !== undefined && args.sala_id !== null && args.sala_id !== "") {
    const id = Number(args.sala_id);
    if (id === ONLINE_ROOM_ID) return ONLINE_ROOM_ID;
    if (!rooms.some((r) => r.id === id)) throw new OperationError("Sala não encontrada. Use buscar_salas.");
    return id;
  }
  if (args.sala) {
    const found = rooms.filter((r) => matches(r.name, args.sala));
    if (found.length === 1) return found[0].id;
    if (found.length > 1) throw new OperationError("Mais de uma sala com esse nome: pergunte qual.", { opcoes: found.map((r) => ({ id: r.id, nome: r.name })) });
    throw new OperationError("Sala não encontrada. Use buscar_salas.");
  }
  throw new OperationError("Falta a sala (sala_id) ou online: true.");
}

export async function roomLabel(companyId: number, roomId: number) {
  if (roomId === ONLINE_ROOM_ID) return "Online";
  return (await storage.getRoom(companyId, roomId))?.name ?? `Sala #${roomId}`;
}

/**
 * The patient's name as registered: one match among the patients the user sees is used as is;
 * several → the model must ask which; none → the typed name (appointments keep only the name).
 */
export async function resolvePatientName(ctx: AgentContext, typed: unknown) {
  const name = String(typed ?? "").trim();
  if (!name) throw new OperationError("Falta o nome do paciente.");
  const all = await storage.listPatients(ctx.companyId, true);
  const visible = ctx.role === "psychologist"
    ? all.filter((p) => p.psychologistId === (ctx.ownPsychologistId ?? -1) || p.createdBy === ctx.userId)
    : all;
  const exact = visible.filter((p) => plain(p.fullName) === plain(name));
  if (exact.length === 1) return { name: exact[0].fullName, registered: true };
  const partial = visible.filter((p) => matches(p.fullName, name));
  if (partial.length === 1) return { name: partial[0].fullName, registered: true };
  if (partial.length > 1) {
    throw new OperationError("Mais de um paciente com esse nome: pergunte qual.", { opcoes: partial.slice(0, 10).map((p) => p.fullName) });
  }
  return { name, registered: false };
}
