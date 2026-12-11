import type { Express } from "express";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";

// The assistant runs operations through the same routes the screens call, inside this process
// and with the user's own session (the cookie / bearer of the request that reached the
// assistant). So role rules, plan features, validations, Google Calendar and WhatsApp behave
// exactly as on the screens, with no second copy of the rules.
//
// The call goes over HTTP to a private listener on 127.0.0.1 (random port), opened on first use.
// No in-process injection library: light-my-request needs the ESM-only "cookie" 2, which the
// Vercel runtime cannot require() — it crashed the whole API at startup (2026-12-10).

let agentApp: Express | null = null;

/** createApp() hands its app over once the routes are registered. */
export function setAgentApp(app: Express) {
  agentApp = app;
}

let loopback: Promise<string> | null = null;

/** Base URL of the private listener (http://127.0.0.1:<port>), opened once per process. */
function loopbackBase(app: Express): Promise<string> {
  if (!loopback) {
    loopback = new Promise<string>((resolve, reject) => {
      const server: Server = createServer(app);
      server.once("error", (err) => {
        loopback = null;
        reject(err);
      });
      server.listen(0, "127.0.0.1", () => {
        // Never keeps a serverless instance (or a local script) alive by itself
        server.unref();
        resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      });
    });
  }
  return loopback;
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
  if (req.body !== undefined) headers["content-type"] = "application/json";
  const base = await loopbackBase(agentApp);
  const res = await fetch(`${base}${req.path}`, {
    method: req.method,
    headers,
    body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
    redirect: "manual",
    signal: AbortSignal.timeout(50_000),
  });
  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // not JSON
  }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, body };
}

/** The server's message for a failed call ({message} JSON or text). */
export function routeError(res: RouteResponse) {
  if (res.body && typeof res.body === "object" && typeof res.body.message === "string") return res.body.message as string;
  if (res.status === 401) return "Sua sessão expirou. Entre de novo no sistema.";
  if (res.status === 403) return "Você não tem permissão para isso.";
  if (res.status === 404) return "Não encontrei esse registro.";
  return "Não foi possível concluir agora.";
}
