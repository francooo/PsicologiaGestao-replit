import type { AgentContext } from "../context";
import { readOperations } from "./reads";
import { agendaOperations } from "./agenda";
import { roomOperations, roomWrites } from "./rooms";
import { peopleReads, peopleWrites } from "./people";
import { financeReads, financeWrites } from "./finance";
import { profileReads, profileWrites } from "./profile";
import { OperationError, type Operation, type Param } from "./types";

// The assistant's whitelist: whatever is not here it cannot reach. Out on purpose (user's
// decision): clinical records, deletions, subscription/billing, team and permissions, clinic
// settings and invoices (NFS-e).

const catalog: Operation[] = [...readOperations, ...agendaOperations, ...roomOperations, ...roomWrites, ...peopleReads, ...peopleWrites, ...financeReads, ...financeWrites, ...profileReads, ...profileWrites];

const byKey = new Map(catalog.map((op) => [op.key, op]));

/** The operations this user may use: role in the clinic and the plan's features. */
export function operationsFor(ctx: AgentContext) {
  const has = (f?: string) => !f || ctx.features.includes("*") || ctx.features.includes(f);
  return catalog.filter((op) => (!op.roles || op.roles.includes(ctx.role)) && has(op.feature));
}

export function findOperation(ctx: AgentContext, key: unknown) {
  const op = byKey.get(String(key ?? ""));
  if (!op) throw new OperationError(`Operação desconhecida: ${key}. Use uma da lista.`);
  if (!operationsFor(ctx).includes(op)) throw new OperationError("Esta operação não está disponível para você ou para o plano da clínica.");
  return op;
}

/** Operation by key, ignoring the user (confirmation of something already allowed on proposal). */
export const operationByKey = (key: string) => byKey.get(key);

/** One line per operation for the system prompt (reads and writes apart). */
export function operationIndex(ctx: AgentContext) {
  const ops = operationsFor(ctx);
  const line = (op: Operation) => `- ${op.key}: ${op.hint}`;
  return {
    reads: ops.filter((op) => op.kind === "read").map(line).join("\n"),
    writes: ops.filter((op) => op.kind !== "read").map(line).join("\n"),
  };
}

/** What `detalhar` returns: every field with its description. */
export function describeOperation(op: Operation) {
  return {
    operacao: op.key,
    tipo: op.kind === "read" ? "consultar" : "propor",
    campos: Object.fromEntries(
      Object.entries(op.params).map(([k, p]) => [k, `${p.type}${p.required ? ", obrigatório" : ""}${p.enum ? `, um de: ${p.enum.join("|")}` : ""} — ${p.description}`]),
    ),
  };
}

/** Checks required fields and types; unknown fields are dropped. */
export function validateArgs(op: Operation, raw: unknown): Record<string, any> {
  const input = raw && typeof raw === "object" ? (raw as Record<string, any>) : {};
  const args: Record<string, any> = {};
  const missing: string[] = [];
  for (const [k, p] of Object.entries(op.params) as [string, Param][]) {
    let v = input[k];
    if (v === undefined || v === null || v === "") {
      if (p.required) missing.push(k);
      continue;
    }
    if (p.type === "integer") {
      if (!Number.isInteger(Number(v))) throw new OperationError(`${k} precisa ser um número inteiro.`);
      v = Number(v);
    } else if (p.type === "boolean") {
      v = v === true || v === "true";
    } else {
      v = String(v).trim();
      if (p.enum && !p.enum.includes(v)) throw new OperationError(`${k} deve ser um de: ${p.enum.join(", ")}.`);
    }
    args[k] = v;
  }
  if (missing.length) throw new OperationError(`Faltam campos: ${missing.join(", ")}.`, { campos: describeOperation(op).campos });
  return args;
}
