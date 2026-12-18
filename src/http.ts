#!/usr/bin/env node
import "./env.js"; // first: loads .env before anything reads process.env
import { createApp } from "./app.js";
import { adminEnabled, flushOnExit, serviceFromEnv } from "./config.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);
const mcpToken = process.env.MCP_AUTH_TOKEN || undefined;
const adminPassword = process.env.ADMIN_PASSWORD || undefined;
const admin = adminEnabled();

const { service, storage } = await serviceFromEnv();
flushOnExit(storage);
const app = createApp(service, { host, mcpToken, admin, adminPassword });

app.listen(port, host, () => {
  console.log(`flight-booking-mock MCP server: http://${host}:${port}/mcp (${mcpToken ? "bearer auth on" : "no auth"})`);
  console.log(`Data: ${storage?.label ?? "in memory only (DATA_FILE=memory)"}`);
  console.log(`Web: http://${host}:${port}/ (customer tabs${admin ? " + admin tabs" : ""})`);
  if (admin) {
    console.log(`Admin API: /admin/api (${adminPassword ? "user admin + ADMIN_PASSWORD" : "no password"})`);
    if (!adminPassword && host !== "127.0.0.1" && host !== "localhost") {
      console.warn("Warning: the admin API is reachable from the network without a password. Set ADMIN_PASSWORD.");
    }
  }
});
