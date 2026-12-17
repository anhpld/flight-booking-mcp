#!/usr/bin/env node
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { NextFunction, Request, Response } from "express";
import { adminEnabled, serviceFromEnv } from "./config.js";
import { createMcpServer } from "./server.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);
const token = process.env.MCP_AUTH_TOKEN;
const service = serviceFromEnv(); // shared by all requests: bookings live here
const admin = adminEnabled();

const app = createMcpExpressApp({ host });

app.get("/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", now: new Date(service.now()).toISOString() });
});

app.use("/mcp", (req: Request, res: Response, next: NextFunction) => {
  if (token && req.headers.authorization !== `Bearer ${token}`) {
    res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
    return;
  }
  next();
});

// Stateless Streamable HTTP: a fresh MCP server per request, all sharing one BookingService.
app.post("/mcp", async (req: Request, res: Response) => {
  const server = createMcpServer(service, { admin });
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

app.listen(port, host, () => {
  console.log(`flight-booking-mock MCP server: http://${host}:${port}/mcp (admin tools ${admin ? "on" : "off"}${token ? ", bearer auth on" : ""})`);
});
