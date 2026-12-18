import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { fileURLToPath } from "node:url";
import { adminRouter } from "./admin.js";
import { createMcpServer } from "./server.js";
import type { BookingService } from "./service.js";
import { webRouter } from "./web.js";

/** The web page (customer and admin tabs): plain HTML/CSS/JS, next to dist/ and src/. */
const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));

export interface AppOptions {
  host: string;
  /** Bearer token required on /mcp. */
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

  app.use("/api", webRouter(service, { admin: options.admin }));
  if (options.admin) app.use("/admin", adminRouter(service, { password: options.adminPassword }));
  app.use(express.static(PUBLIC_DIR, { index: "index.html" }));

  app.use("/mcp", (req: Request, res: Response, next: NextFunction) => {
    if (options.mcpToken && req.headers.authorization !== `Bearer ${options.mcpToken}`) {
      res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
      return;
    }
    next();
  });

  // Stateless Streamable HTTP: a fresh MCP server per request, all sharing one BookingService.
  app.post("/mcp", async (req: Request, res: Response) => {
    const server = createMcpServer(service);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("MCP request failed", error);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) => {
    res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed (stateless server: use POST)." }, id: null });
  };
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);
  return app;
}
