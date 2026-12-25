// Weaver transport: GET /register and POST /mcp (Streamable HTTP, JSON only, protocol 2024-11-05).
// Written by hand because the registry client needs HTTP 200 for every JSON-RPC error, which the SDK transport does not give.
import { randomUUID } from "node:crypto";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { DISPLAY_NAME, LISTED_TOOLS, PROTOCOL_VERSION, SERVER_ID, SERVER_VERSION } from "../bind/index.js";
import { RPC, RpcError } from "../errors/index.js";
import { instructions } from "../server.js";
import type { BookingService } from "../service.js";
import { callTool } from "../tools/index.js";
import { DAY } from "../util.js";

const SESSION_TTL = DAY;
const MAX_SESSIONS = 10_000;
const SESSION_ERROR = "invalid or missing Mcp-Session-Id (call initialize first)";

type Id = string | number | null;

/** Session ids are continuity, not identity: kept in memory, dropped after a day without use. */
class Sessions {
  private readonly lastUsed = new Map<string, number>();
  constructor(private readonly now: () => number) {}

  open(): string {
    const oldest = this.now() - SESSION_TTL;
    // Insertion order is last-use order (touch re-inserts), so the stale ones come first.
    for (const [id, used] of this.lastUsed) {
      if (used >= oldest && this.lastUsed.size < MAX_SESSIONS) break;
      this.lastUsed.delete(id);
    }
    const id = randomUUID();
    this.lastUsed.set(id, this.now());
    return id;
  }

  touch(id: string | undefined): boolean {
    const used = id === undefined ? undefined : this.lastUsed.get(id);
    if (id === undefined || used === undefined) return false;
    this.lastUsed.delete(id);
    if (used < this.now() - SESSION_TTL) return false;
    this.lastUsed.set(id, this.now());
    return true;
  }
}

const sendError = (res: Response, id: Id, code: number, message: string) => {
  res.status(200).json({ jsonrpc: "2.0", id, error: { code, message } });
};

export function mcpRouter(service: BookingService, options: { token?: string }): Router {
  const router = express.Router();
  const sessions = new Sessions(() => service.now());

  // Install card for a remote gateway: public, no session.
  router.get("/register", (_req: Request, res: Response) => {
    res.json({ server_id: SERVER_ID, name: DISPLAY_NAME, version: SERVER_VERSION, tools: LISTED_TOOLS });
  });

  router.use("/mcp", (req: Request, res: Response, next: NextFunction) => {
    if (options.token && req.headers.authorization !== `Bearer ${options.token}`) {
      res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" }, id: null });
      return;
    }
    next();
  });

  router.post("/mcp", (req: Request, res: Response) => {
    const body = req.body as unknown;
    if (body === undefined) return sendError(res, null, RPC.PARSE, "Parse error: send a JSON body with Content-Type application/json");
    const message = (typeof body === "object" && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    const id: Id = typeof message.id === "string" || typeof message.id === "number" ? message.id : null;
    if (message.jsonrpc !== "2.0" || typeof message.method !== "string") return sendError(res, id, RPC.INVALID_REQUEST, "Invalid Request: expected one JSON-RPC 2.0 message");
    if (message.method.startsWith("notifications/")) {
      res.status(202).end();
      return;
    }
    if (id === null) return sendError(res, null, RPC.INVALID_REQUEST, "Invalid Request: id must be a string or a number");

    try {
      const params = (message.params ?? {}) as Record<string, unknown>;
      let result: unknown;
      if (message.method === "initialize") {
        res.setHeader("Mcp-Session-Id", sessions.open());
        result = {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_ID, version: SERVER_VERSION },
          instructions: instructions(service),
        };
      } else if (message.method === "tools/list" || message.method === "tools/call") {
        if (!sessions.touch(req.get("Mcp-Session-Id"))) throw new RpcError(RPC.SESSION, SESSION_ERROR);
        result = message.method === "tools/list" ? { tools: LISTED_TOOLS } : callTool(service, params.name, params.arguments);
      } else {
        throw new RpcError(RPC.NOT_FOUND, `Method not found: ${message.method}`);
      }
      res.json({ jsonrpc: "2.0", id, result });
    } catch (error) {
      if (error instanceof RpcError) return sendError(res, id, error.code, error.message);
      console.error("MCP request failed", error);
      sendError(res, id, RPC.INTERNAL, "Internal error");
    }
  });

  router.all("/mcp", (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: RPC.SESSION, message: "Method not allowed: use POST." }, id: null });
  });
  return router;
}

/** Body parser failures on /mcp (bad JSON, too large) as JSON-RPC errors. Mount after every route. */
export function mcpBodyError(error: any, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent || typeof error?.type !== "string") return next(error);
  if (error.type === "entity.parse.failed") return sendError(res, null, RPC.PARSE, "Parse error: body is not JSON");
  sendError(res, null, RPC.INVALID_REQUEST, `Invalid Request: ${error.type}`);
}
