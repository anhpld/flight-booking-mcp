#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { adminEnabled, serviceFromEnv } from "./config.js";
import { createMcpServer } from "./server.js";

const server = createMcpServer(serviceFromEnv(), { admin: adminEnabled() });
await server.connect(new StdioServerTransport());
console.error("flight-booking-mock MCP server running on stdio");
