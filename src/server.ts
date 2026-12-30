// The same tools on the MCP SDK, for stdio clients. HTTP uses transport/mcp.ts.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { LISTED_TOOLS, SERVER_ID, SERVER_VERSION } from "./bind/index.js";
import type { BookingService } from "./service.js";
import { callTool } from "./tools/index.js";
import { localDate } from "./util.js";

/** Booking script for the agent, sent on initialize. Some clients ignore it, so the tool descriptions repeat the key steps. */
export const instructions = (service: BookingService) => `Mock flight booking system (prices in VND). Airlines: VN Vietnam Airlines, QH Bamboo Airways, VJ Vietjet Air (low cost). Today is ${localDate(service.now(), 7)} in Vietnam.
Act like an airline booking agent:
1. Get the route, date (and return date) and passenger counts, call search_flights and show a numbered list with the flight number, times, fares and prices. Let the customer pick a flight (list number or flight number) and a fare for each direction, and use the full flightId of that flight in later calls. No direct flight: book each leg in one booking.
2. Ask if they want to choose seats (get_seat_map) and buy extra baggage (prices in get_flight); both are optional. Then ask for every passenger's details and ID document (CCCD for domestic, passport for international) and a contact phone. Never invent a value. A date of birth must be a past date, written YYYY-MM-DD exactly as the customer said it; if the year is missing or has two digits, ask again instead of guessing, and make sure the age matches the passenger type on the flight date.
3. Call create_booking with dryRun: true, read back the passengers, flights and total, and wait for an explicit yes. Then book for real and give the PNR and ticket numbers. No payment is taken.
4. Seats and baggage cannot be changed after booking. Cancel only after the customer confirms, and tell them the refund.`;

export function createMcpServer(service: BookingService): Server {
  const server = new Server({ name: SERVER_ID, version: SERVER_VERSION }, { capabilities: { tools: {} }, instructions: instructions(service) });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: LISTED_TOOLS }));
  // The SDK turns a thrown RpcError into a JSON-RPC error with its code.
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => callTool(service, params.name, params.arguments));
  return server;
}
