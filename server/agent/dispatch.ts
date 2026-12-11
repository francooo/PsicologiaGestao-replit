import type { Express } from "express";
import inject from "light-my-request";

// The assistant runs operations through the same routes the screens call, inside this process
// and with the user's own session (the cookie / bearer of the request that reached the
// assistant). So role rules, plan features, validations, Google Calendar and WhatsApp behave
// exactly as on the screens, with no second copy of the rules.

let agentApp: Express | null = null;

/** createApp() hands its app over once the routes are registered. */
export function setAgentApp(app: Express) {
  agentApp = app;
}

/** The headers that carry the user's session (cookie on the web, bearer on the app). */
export type AgentAuth = { cookie?: string; authorization?: string };

export type RouteRequest = { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; body?: unknown };
export type RouteResponse = { status: number; ok: boolean; body: any };

export async function callRoute(auth: AgentAuth, req: RouteRequest): Promise<RouteResponse> {
  if (!agentApp) throw new Error("callRoute: app not registered (setAgentApp)");
  // Only the clinic API; operations build their paths from validated integers
  if (!req.path.startsWith("/api/") || req.path.includes("..")) throw new Error(`callRoute: invalid path ${req.path}`);
  const headers: Record<string, string> = { accept: "application/json", "x-agent-dispatch": "1" };
  if (auth.cookie) headers.cookie = auth.cookie;
  if (auth.authorization) headers.authorization = auth.authorization;
  const res = await inject(agentApp as any, {
    method: req.method,
    url: req.path,
    headers,
    ...(req.body !== undefined ? { payload: req.body as object } : {}),
  });
  let body: any = res.payload;
  try {
    body = res.payload ? JSON.parse(res.payload) : null;
  } catch {
    // not JSON
  }
  return { status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, body };
}

/** The server's message for a failed call ({message} JSON or text). */
export function routeError(res: RouteResponse) {
  if (res.body && typeof res.body === "object" && typeof res.body.message === "string") return res.body.message as string;
  if (res.status === 401) return "Sua sessão expirou. Entre de novo no sistema.";
  if (res.status === 403) return "Você não tem permissão para isso.";
  if (res.status === 404) return "Não encontrei esse registro.";
  return "Não foi possível concluir agora.";
}
