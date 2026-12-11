import { BookingError } from "../lib/room-bookings";
import type { AgentContext } from "./context";
import { presentAction, proposeOperation } from "./actions";
import { describeOperation, findOperation, validateArgs } from "./operations/index";
import { OperationError } from "./operations/types";

/**
 * What the model sees: three generic tools over the operation catalog (operations/*), instead
 * of one tool per operation — dozens of tool schemas in every request would not fit Groq's
 * per-minute token limit. The prompt lists the operations this user may use (one line each).
 * Writes are only proposals: the user confirms them on a card (actions.ts).
 */

type ToolResult = { data: unknown; actionId?: number };

const opField = { type: "string", description: "Nome da operação, exatamente como na lista" } as const;
const argsField = {
  type: "object",
  description: "Campos da operação (nomes como na lista). Datas AAAA-MM-DD, horas HH:MM.",
  additionalProperties: true,
} as const;

const definitions = [
  {
    type: "function" as const,
    function: {
      name: "consultar",
      description: "Lê dados da clínica com uma operação de CONSULTA da lista. Não grava nada.",
      parameters: { type: "object", properties: { operacao: opField, campos: argsField }, required: ["operacao"] },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "propor",
      description:
        "Prepara uma operação de AÇÃO da lista para o usuário confirmar. NÃO grava nada: aparece um cartão no chat e só acontece quando ele clica em Confirmar.",
      parameters: { type: "object", properties: { operacao: opField, campos: argsField }, required: ["operacao", "campos"] },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "detalhar",
      description: "Mostra todos os campos de uma operação, quando tiver dúvida do que mandar.",
      parameters: { type: "object", properties: { operacao: opField }, required: ["operacao"] },
    },
  },
];

/** Tool definitions in the OpenAI/Groq format. */
export function toolDefinitions(_ctx: AgentContext) {
  return definitions;
}

/** Runs one tool call; rule violations come back as data, so the model can explain them. */
export async function runTool(ctx: AgentContext, name: string, rawArgs: string, conversationId: number): Promise<ToolResult> {
  let input: { operacao?: unknown; campos?: unknown };
  try {
    input = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return { data: { erro: "Argumentos inválidos." } };
  }
  try {
    const op = findOperation(ctx, input.operacao);
    if (name === "detalhar") return { data: describeOperation(op) };

    if (name !== "consultar" && name !== "propor") return { data: { erro: `Ferramenta desconhecida: ${name}` } };
    if (op.kind === "read") {
      if (name === "propor") return { data: { erro: `${op.key} é uma consulta: use consultar.` } };
      return { data: await op.run(ctx, validateArgs(op, input.campos)) };
    }
    if (name === "consultar") return { data: { erro: `${op.key} é uma ação: use propor.` } };
    const args = validateArgs(op, input.campos);
    if (op.kind === "legacy-write") {
      const { id, card } = await op.propose(ctx, args, conversationId);
      return { data: { ok: true, aguardandoConfirmacao: card }, actionId: id };
    }
    const prepared = await op.prepare(ctx, args);
    const action = await proposeOperation(ctx, conversationId, op, args, prepared);
    return { data: { ok: true, aguardandoConfirmacao: presentAction(action).card }, actionId: action.id };
  } catch (error) {
    if (error instanceof OperationError) return { data: { erro: error.message, ...(error.extra ?? {}) } };
    if (error instanceof BookingError) return { data: { erro: error.message } };
    throw error;
  }
}
