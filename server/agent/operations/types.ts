import type { AgentContext } from "../context";
import type { RouteRequest } from "../dispatch";
import type { Card } from "../card";

// One thing the assistant may do. The catalog (operations/index.ts) is a whitelist: whatever is
// not in it, the assistant cannot reach. Reads run right away; writes become a confirmation card
// and, on Confirmar, run the screen's own route (dispatch.ts) with the user's session.

export type Param = {
  type: "string" | "integer" | "boolean";
  description: string;
  required?: boolean;
  enum?: string[];
};

/** A write ready for the card: what will run and what the user sees. */
export type Prepared = {
  /** The screen's route run on Confirmar; none = the card only opens `card.openOnConfirm`. */
  request?: RouteRequest;
  card: Card;
  /** Sentence left in the chat once it is done. */
  done: string;
  /** Query keys the screens reload after it (web and app). */
  invalidates?: string[];
};

type Base = {
  key: string;
  area: "agenda" | "salas" | "pacientes" | "cuidados" | "reunioes" | "financeiro" | "perfil";
  /** One line in the prompt: what it does and its fields ([] = optional). */
  hint: string;
  params: Record<string, Param>;
  /** Roles that may use it (role in the active clinic); none = everyone. */
  roles?: string[];
  /** Plan feature it needs besides "ai" (shared/plans.ts). */
  feature?: string;
};

export type ReadOperation = Base & {
  kind: "read";
  run: (ctx: AgentContext, args: Record<string, any>) => Promise<unknown>;
};

export type WriteOperation = Base & {
  kind: "write";
  /** Validates, looks up names and checks conflicts; throws OperationError with what to fix. */
  prepare: (ctx: AgentContext, args: Record<string, any>) => Promise<Prepared>;
  /** The chat sentence from the route's answer (e.g. whether the patient was told). */
  doneFrom?: (body: any, done: string) => string;
};

/** Writes with their own confirmation flow (the room bookings from before the catalog). */
export type LegacyWriteOperation = Base & {
  kind: "legacy-write";
  propose: (ctx: AgentContext, args: Record<string, any>, conversationId: number) => Promise<{ id: number; card: Card }>;
};

export type Operation = ReadOperation | WriteOperation | LegacyWriteOperation;

/** A rule the request broke; the model gets the message and explains it to the user. */
export class OperationError extends Error {
  constructor(message: string, public extra?: Record<string, unknown>) {
    super(message);
    this.name = "OperationError";
  }
}
