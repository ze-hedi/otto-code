// The skeleton both pod servers (runtime, observability) are built on
import express from "express";
import { PROJECT_ID, RUNTIME_TOKEN } from "./config.js";

const PORT = Number(process.env.PORT ?? 8080);

/** An app with /healthz open and every route added after it reserved to the control plane */
export function createServer(name: string): express.Express {
  const app = express();
  app.use(express.json({ limit: "10mb" }));

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, project: PROJECT_ID, server: name });
  });

  app.use((req, res, next) => {
    if (req.headers.authorization !== `Bearer ${RUNTIME_TOKEN}`) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    next();
  });
  return app;
}

/** Call once the routes are mounted: adds the error handler and listens; SIGTERM runs onShutdown */
export function start(app: express.Express, name: string, onShutdown: () => Promise<void> = async () => {}): void {
  // A route that throws (e.g. control plane unreachable) answers with the reason instead of a bare 500
  app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(`[${name}] ${req.method} ${req.originalUrl}:`, err.message);
    if (res.headersSent) res.end();
    else res.status(502).json({ error: err.message });
  });

  const server = app.listen(PORT, () => {
    console.log(`[${name}] project ${PROJECT_ID} on :${PORT}`);
  });

  process.on("SIGTERM", async () => {
    server.close();
    await onShutdown();
    process.exit(0);
  });
}
