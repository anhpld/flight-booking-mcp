import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Express, NextFunction, Request, Response } from "express";
import { adminRouter } from "./admin.js";
import { createMcpServer } from "./server.js";
import type { BookingService } from "./service.js";

export interface AppOptions {
  host: string;
  /** Bearer token required on /mcp. */
  mcpToken?: string;
  /** Admin tools and the /admin UI. */
  admin: boolean;
  /** Basic-auth password for /admin (user "admin"). */
  adminPassword?: string;
}

export function createApp(service: BookingService, options: AppOptions): Express {
  const app = createMcpExpressApp({ host: options.host });

  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok", now: new Date(service.now()).toISOString() });
  });

  if (options.admin) {
    app.use("/admin", adminRouter(service, { password: options.adminPassword }));
    app.get("/", (_req: Request, res: Response) => res.redirect("/admin/"));
  }

  app.use("/mcp", (req: Request, res: Response, next: NextFunction) => {
    if (options.mcpToken && req.headers.authorization !== `Bearer ${options.mcpToken}`) {
      res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
      return;
    }
    next();
  });

  // Stateless Streamable HTTP: a fresh MCP server per request, all sharing one BookingService.
  app.post("/mcp", async (req: Request, res: Response) => {
    const server = createMcpServer(service, { admin: options.admin });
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
