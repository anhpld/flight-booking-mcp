// The MCP tools: name, schema, validation and envelope. Business logic stays in BookingService.
import { z } from "zod";
import { AIRLINES } from "../data.js";
import { ERROR_CODES, RPC, RpcError, contractCode, errorEnvelope } from "../errors/index.js";
import { createBookingShape, date, stated } from "../schemas.js";
import type { BookingService } from "../service.js";
import { BookingError, localDate } from "../util.js";

type Json = Record<string, any>;

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError: boolean;
}

export interface ToolDefinition {
  name: string;
  /** Short: Weaver stores it once at Setup, so nothing here may change from day to day. */
  description: string;
  /** Every top-level success field, as listed in the guide's success table. */
  outputs: string[];
  schema: z.ZodObject;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean };
  run(service: BookingService, args: any): Json;
}

function define<S extends z.ZodRawShape>(
  tool: Omit<ToolDefinition, "schema" | "run"> & { input: S; run(service: BookingService, args: z.output<z.ZodObject<S>>): Json },
): ToolDefinition {
  const { input, ...rest } = tool;
  return { ...rest, schema: z.object(input) };
}

const todayVN = (service: BookingService) => localDate(service.now(), 7);

const pnr = z.string().min(6).max(6).describe("6-character booking code (PNR) returned by create_booking or given by the customer");
const name = z.string().min(1).describe("Full name of any passenger on the booking, e.g. 'Nguyen Van An' (case and diacritics ignored)");
const flightId = z.string().meta({
  description: "Flight id from search_flights, e.g. VN214-HAN-SGN-20270112",
  "x-datumbridge-related-tool": "search_flights",
  "x-datumbridge-output-field": "outbound.flights[0].flightId",
});
const adults = z.number().int().min(1).max(9).default(1).describe("Passengers aged 12+");
const children = z.number().int().min(0).max(8).default(0).describe("Passengers aged 2-11");
const infants = z.number().int().min(0).max(9).default(0).describe("Under 2, on an adult's lap");

/** search_flights for the agent: only what a customer needs to choose; details come from get_flight. */
function compactLeg(leg: Json): Json {
  const flights = (leg.flights as Json[])
    .map((f) => ({
      flightId: f.flightId,
      flightNumber: f.flightNumber,
      airline: f.airline.name,
      departureTime: f.departureTime,
      arrivalTime: f.arrivalTime,
      durationMinutes: f.durationMinutes,
      fares: (f.fares as Json[])
        .filter((x) => x.available)
        .map((x) => ({
          fareCode: x.fareCode,
          seatsLeft: x.seatsLeft,
          pricePerAdult: x.pricePerAdult,
          totalPrice: x.totalPrice,
          carryOnKg: x.carryOnKg,
          checkedBaggageKg: x.checkedBaggageKg,
          refundable: x.refundable,
        })),
    }))
    .filter((f) => f.fares.length > 0);
  return { ...leg, count: flights.length, flights };
}

const read = { readOnlyHint: true, openWorldHint: false } as const;
const BOOKING_FIELDS = ["pnr", "status", "channel", "createdAt", "contact", "passengers", "segments", "seats", "extraBaggage", "price", "nextActions"];

export const TOOLS: ToolDefinition[] = [
  define({
    name: "list_airports",
    description:
      "Lists the airports served (Vietnam and region) and today's date in Vietnam. Filter by code, city, airport name or country, with or without Vietnamese diacritics. When 3 or fewer match, each includes its directDestinations.",
    outputs: ["today", "count", "airports"],
    input: { query: z.string().optional().describe("Text to match, e.g. 'Hà Nội', 'sai gon', 'PQC'. Omit to list all") },
    annotations: { title: "List airports", ...read },
    run: (service, { query }) => {
      const result = service.listAirports(query);
      if (result.count === 0) throw new BookingError("UNKNOWN_AIRPORT", `No airport served matches "${query}". Call list_airports without query to see all.`);
      return { today: todayVN(service), ...result };
    },
  }),

  define({
    name: "search_flights",
    description:
      "Searches direct flights on a date, one way or round trip (returnDate). Ask the customer for origin, destination, date and passenger counts if not given. Resolve words like \"tomorrow\" from today's date in Vietnam; if you do not know it, call list_airports first and read `today`. " +
      "Each flight lists its bookable fares with total price for all passengers; get_flight has the price breakdown and fare rules. " +
      "Show a numbered list with the flightNumber, times, fares and prices, and let the customer pick by number or flightNumber plus fare. Pass the full flightId of that flight to the other tools, never the flightNumber alone.",
    outputs: ["today", "currency", "passengers", "outbound", "inbound"],
    input: {
      origin: stated(z.string(), "IATA code or city the customer departs from, e.g. HAN or 'Hà Nội'"),
      destination: stated(z.string(), "IATA code or city the customer flies to, e.g. SGN or 'Sài Gòn'"),
      departureDate: stated(date("Local departure date"), "Local departure date (YYYY-MM-DD) the customer named, such as a date or 'tomorrow'"),
      returnDate: stated(date("Local departure date of the return flight"), "Local date (YYYY-MM-DD) of the return flight the customer named").optional(),
      adults,
      children,
      infants,
      cabin: z.enum(["ECONOMY", "BUSINESS"]).optional().describe("Only show fares of this cabin"),
      airline: z.enum(AIRLINES.map((a) => a.code) as [string, ...string[]]).optional().describe(`Only this airline: ${AIRLINES.map((a) => `${a.code} ${a.name}`).join(", ")}`),
      maxPricePerAdult: z.number().int().positive().optional().describe("Only flights whose cheapest available fare per adult is at most this (VND)"),
      sortBy: z.enum(["departure", "price", "duration"]).default("departure").describe("Order of the flights"),
    },
    annotations: { title: "Search flights", ...read },
    run: (service, args) => {
      const result: Json = service.searchFlights(args);
      return {
        today: todayVN(service),
        ...result,
        outbound: compactLeg(result.outbound),
        ...(result.inbound ? { inbound: compactLeg(result.inbound) } : {}),
      };
    },
  }),

  define({
    name: "get_flight",
    description:
      "Details of one flight: schedule, seats left per cabin, every fare priced for the given passengers (breakdown, baggage, refund and seat rules) and extra baggage prices.",
    outputs: [
      "currency", "flightId", "flightNumber", "airline", "aircraft", "origin", "destination", "departureTime", "arrivalTime", "durationMinutes",
      "stops", "international", "status", "gate", "distanceKm", "bookable", "cabins", "fares", "extraBaggagePackages",
    ],
    input: { flightId, adults, children, infants },
    annotations: { title: "Get flight details", ...read },
    run: (service, { flightId, ...pax }) => service.getFlight(flightId, pax),
  }),

  define({
    name: "get_seat_map",
    description: "Seat map of a flight per cabin: free and taken seat letters per row, window and aisle letters, extra-legroom rows and seat fees per fare. Once the customer has picked a flight and fare, ask if they want to choose seats, and call this if they do.",
    outputs: ["flightId", "flightNumber", "aircraft", "currency", "legend", "cabins"],
    input: { flightId },
    annotations: { title: "Seat map", ...read },
    run: (service, { flightId }) => service.getSeatMap(flightId),
  }),

  define({
    name: "create_booking",
    description:
      "Books the chosen flights (one way, round trip or connecting legs) for all passengers. Ask the customer for every passenger detail and the contact phone; never guess or invent a value. " +
      "dateOfBirth must be a past date as YYYY-MM-DD; if the customer gives no year or only two digits, ask again, and the age on the first flight date must match the passenger type. " +
      "First call with dryRun true: it validates everything and returns the exact total without booking. Read it back and wait for an explicit yes, then call again with dryRun false and an idempotencyKey: the booking is confirmed and ticketed at once, no payment is taken. On any error nothing is booked.",
    outputs: ["dryRun", "valid", ...BOOKING_FIELDS, "idempotentReplay", "cancelledAt", "cancelReason", "refund"],
    input: createBookingShape,
    annotations: { title: "Create booking", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (service, args) => service.createBooking(args),
  }),

  define({
    name: "get_booking",
    description: "Retrieves a booking by PNR and the full name of any passenger on it: status, ticket numbers, flights, seats, extra baggage, price and refund.",
    outputs: [...BOOKING_FIELDS, "cancelledAt", "cancelReason", "refund"],
    input: { pnr, name },
    annotations: { title: "Get booking", ...read },
    run: (service, { pnr, name }) => service.getBooking(pnr, name),
  }),

  define({
    name: "cancel_booking",
    description:
      "Cancels a booking for good and returns the refund breakdown. Call it only after the customer explicitly confirmed the cancellation. Refundable fares return the fare minus a fee; other fares return taxes only.",
    outputs: [...BOOKING_FIELDS, "cancelledAt", "cancelReason", "refund"],
    input: { pnr, name, reason: z.string().optional().describe("Why the customer cancels, in their words") },
    annotations: { title: "Cancel booking", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    run: (service, { pnr, name, reason }) => service.cancelBooking(pnr, name, reason),
  }),
];

const text = (body: unknown, isError: boolean): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(body) }], isError });

/**
 * Weaver sends top-level argument names in lowercase (departureDate -> departuredate). Restores the schema's names,
 * otherwise zod drops them: a lost dryRun would book for real. A name that is already right wins; nested keys are untouched.
 */
function restoreNames(schema: z.ZodObject, args: unknown): unknown {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
  const names = new Map(Object.keys(schema.shape).map((n) => [n.toLowerCase(), n]));
  const restored: Record<string, unknown> = { ...args };
  for (const [key, value] of Object.entries(args)) {
    const name = names.get(key.toLowerCase());
    if (name !== undefined && !Object.hasOwn(restored, name)) restored[name] = value;
  }
  return restored;
}

/**
 * Runs a tool. Unknown tool, bad arguments and bugs throw RpcError; a BookingError becomes the failure envelope.
 * Every result contains lists, so every success carries paging and total_page. All lists fit on one page.
 */
export function callTool(service: BookingService, toolName: unknown, args: unknown): ToolResult {
  if (typeof toolName !== "string") throw new RpcError(RPC.INVALID_PARAMS, "Invalid params: name must be a string");
  const tool = TOOLS.find((t) => t.name === toolName);
  if (!tool) throw new RpcError(RPC.NOT_FOUND, `Unknown tool: ${toolName}`);
  const parsed = tool.schema.safeParse(restoreNames(tool.schema, args ?? {}));
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`);
    throw new RpcError(RPC.INVALID_PARAMS, `Invalid params: ${issues.join("; ")}`);
  }
  try {
    return text({ success: true, ...tool.run(service, parsed.data), paging: 1, total_page: 1 }, false);
  } catch (error) {
    if (error instanceof BookingError && ERROR_CODES.has(contractCode(error.code))) return text(errorEnvelope(error), true);
    // Arguments hold personal data: log the failure, not the call.
    console.error(`Tool ${tool.name} failed`, error);
    throw new RpcError(RPC.INTERNAL, "Internal error");
  }
}
