import express, { type Express, type Request, Response, NextFunction } from "express";
import { type Server } from "http";
import { registerRoutes } from "./routes";
import { seedSpecializationAreas } from "./seed-specializations";
import { seedCareTemplates } from "./seed-care";
import { runStartupMigrations } from "./migrations";
import { log } from "./log";
import { painelCors } from "./middleware/painel-cors";
import { setAgentApp } from "./agent/dispatch";

export async function createApp(): Promise<{ app: Express; server: Server }> {
  const app = express();
  app.use(painelCors());
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: false, limit: "10mb" }));

  app.use((req, res, next) => {
    const start = Date.now();
    const path = req.path;
    let capturedJsonResponse: Record<string, any> | undefined = undefined;

    const originalResJson = res.json;
    res.json = function (bodyJson, ...args) {
      capturedJsonResponse = bodyJson;
      return originalResJson.apply(res, [bodyJson, ...args]);
    };

    res.on("finish", () => {
      const duration = Date.now() - start;
      if (path.startsWith("/api")) {
        let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
        if (capturedJsonResponse) {
          logLine += ` :: ${JSON.stringify(capturedJsonResponse)}`;
        }

        if (logLine.length > 80) {
          logLine = logLine.slice(0, 79) + "…";
        }

        log(logLine);
      }
    });

    next();
  });

  await runStartupMigrations();
  await seedSpecializationAreas();
  await seedCareTemplates();
  const server = await registerRoutes(app);
  // The assistant runs its operations through these same routes (server/agent/dispatch.ts)
  setAgentApp(app);

  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    console.error(`${req.method} ${req.path} falhou:`, err);
    if (res.headersSent) return;
    // Never rethrow: on Vercel that destroyed the socket and the browser waited forever
    // (e.g. "Cadastrando..." stuck on a duplicate e-mail). Database errors stay in the log.
    const message = status >= 500 ? "Erro interno no servidor. Tente novamente em instantes." : err.message || "Erro na requisição";
    res.status(status).json({ message });
  });

  return { app, server };
}
