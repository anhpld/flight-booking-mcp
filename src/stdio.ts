#!/usr/bin/env node
import "./env.js"; // first: loads .env before anything reads process.env
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { flushOnExit, serviceFromEnv } from "./config.js";
import { createMcpServer } from "./server.js";

const { service, storage } = await serviceFromEnv();
flushOnExit(storage);
const server = createMcpServer(service);
await server.connect(new StdioServerTransport());
console.error("flight-booking-mock MCP server running on stdio");
