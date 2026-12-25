import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import express, { type Express, type Request, type Response } from "express";
import { fileURLToPath } from "node:url";
import { adminRouter } from "./admin.js";
import type { BookingService } from "./service.js";
import { mcpBodyError, mcpRouter } from "./transport/mcp.js";
import { webRouter } from "./web.js";

/** The web page (customer and admin tabs): plain HTML/CSS/JS, next to dist/ and src/. */
const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));

export interface AppOptions {
  host: string;
  /** Bearer token required on /mcp. Weaver does not send one there: leave it unset when Weaver calls this server. */
  mcpToken?: string;
  /** Serve the admin API (/admin/api) and show the admin tabs. */
  admin: boolean;
  /** Basic-auth password for /admin (user "admin"). */
  adminPassword?: string;
}

export function createApp(service: BookingService, options: AppOptions): Express {
  const app = createMcpExpressApp({ host: options.host });

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok" });
  });
  app.use(mcpRouter(service, { token: options.mcpToken }));

  app.use("/api", webRouter(service, { admin: options.admin }));
  if (options.admin) app.use("/admin", adminRouter(service, { password: options.adminPassword }));
  app.use(express.static(PUBLIC_DIR, { index: "index.html" }));
  app.use("/mcp", mcpBodyError);
  return app;
}
