#!/usr/bin/env node
import { createApp } from "./app.js";
import { adminEnabled, serviceFromEnv } from "./config.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3000);
const mcpToken = process.env.MCP_AUTH_TOKEN || undefined;
const adminPassword = process.env.ADMIN_PASSWORD || undefined;
const admin = adminEnabled();

const app = createApp(serviceFromEnv(), { host, mcpToken, admin, adminPassword });

app.listen(port, host, () => {
  console.log(`flight-booking-mock MCP server: http://${host}:${port}/mcp (admin tools ${admin ? "on" : "off"}${mcpToken ? ", bearer auth on" : ""})`);
  if (admin) {
    console.log(`Admin UI: http://${host}:${port}/admin/ (${adminPassword ? "user admin + ADMIN_PASSWORD" : "no password"})`);
    if (!adminPassword && host !== "127.0.0.1" && host !== "localhost") {
      console.warn("Warning: the admin UI is reachable from the network without a password. Set ADMIN_PASSWORD.");
    }
  }
});
