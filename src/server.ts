import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createBookingShape, date } from "./schemas.js";
import { BookingService } from "./service.js";
import { BookingError, localDate } from "./util.js";

const pnr = z.string().min(6).max(6).describe("6-character booking code (PNR) returned by create_booking");
const name = z.string().min(1).describe("Full name of any passenger on the booking, e.g. 'Nguyen Van An' (case and diacritics ignored)");

function ok(result: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}

function fail(error: unknown): CallToolResult {
  const body =
    error instanceof BookingError
      ? { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } }
      : { error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } };
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }] };
}

function run(fn: () => unknown): CallToolResult {
  try {
    return ok(fn());
  } catch (error) {
    return fail(error);
  }
}

type Json = Record<string, any>;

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

function compactSearch(result: Json): Json {
  return { ...result, outbound: compactLeg(result.outbound), ...(result.inbound ? { inbound: compactLeg(result.inbound) } : {}) };
}

const INSTRUCTIONS = `Mock flight booking system (prices in VND). Airlines: VN Vietnam Airlines, QH Bamboo Airways, VJ Vietjet Air (low cost).
Act like an airline booking agent:
1. Get the route, date (and return date) and passenger counts, call search_flights and let the customer pick a flight and fare for each direction. No direct flight: book each leg in one booking.
2. Ask the customer for every passenger's details and ID document (CCCD for domestic, passport for international), optional extra baggage and seats, and a contact phone. Never invent a value.
3. Call create_booking with dryRun: true, read back the passengers, flights and total, and wait for an explicit yes. Then book for real and give the PNR and ticket numbers. No payment is taken.
4. Seats and baggage cannot be changed after booking. Cancel only after the customer confirms, and tell them the refund.`;

export function createMcpServer(service: BookingService): McpServer {
  const server = new McpServer({ name: "flight-booking-mock", version: "3.0.0" }, { instructions: INSTRUCTIONS });

  const read = { readOnlyHint: true, openWorldHint: false } as const;
  const today = localDate(service.now(), 7);

  server.registerTool(
    "list_airports",
    {
      title: "List airports",
      description:
        "Lists airports served (Vietnam + region). Filter by code, city, name or country; Vietnamese with or without diacritics works (e.g. 'Hà Nội', 'sai gon', 'Phu Quoc'). When 3 or fewer match, each includes its directDestinations.",
      inputSchema: { query: z.string().optional().describe("Text to match; omit to list all") },
      annotations: read,
    },
    ({ query }) => run(() => service.listAirports(query)),
  );

  server.registerTool(
    "search_flights",
    {
      title: "Search flights",
      description:
        `Today is ${today} (Vietnam time): resolve dates like "tomorrow" from it. Before calling, ask the customer for origin, destination, date and number of passengers if not given. ` +
        "Searches direct flights for a date (one-way) or with returnDate (round trip: separate outbound and inbound lists; book both flightIds in one create_booking). " +
        "origin/destination take IATA codes or city names. Each flight lists its bookable fares with seats left, price per adult (incl. taxes), total price for all passengers and baggage allowance; use get_flight for price breakdown, refund/change fees and seat rules. " +
        "Empty results include a message and, when the route exists, alternativeDates.",
      inputSchema: {
        origin: z.string().describe("IATA code or city, e.g. HAN or 'Hà Nội'"),
        destination: z.string().describe("IATA code or city, e.g. SGN or 'Sài Gòn'"),
        departureDate: date("Local departure date"),
        returnDate: date("Local departure date of the return flight").optional(),
        adults: z.number().int().min(1).max(9).default(1).describe("Passengers aged 12+"),
        children: z.number().int().min(0).max(8).default(0).describe("Passengers aged 2-11"),
        infants: z.number().int().min(0).max(9).default(0).describe("Under 2, on an adult's lap"),
        cabin: z.enum(["ECONOMY", "BUSINESS"]).optional().describe("Only show fares of this cabin"),
        airline: z.string().optional().describe("Airline code: VN (Vietnam Airlines), QH (Bamboo Airways), VJ (Vietjet Air, low cost)"),
        maxPricePerAdult: z.number().int().positive().optional().describe("Only flights whose cheapest available fare per adult is at most this (VND)"),
        sortBy: z.enum(["departure", "price", "duration"]).default("departure"),
      },
      annotations: read,
    },
    (args) => run(() => compactSearch(service.searchFlights(args))),
  );

  server.registerTool(
    "get_flight",
    {
      title: "Get flight details",
      description:
        "Details of one flight: schedule, cabins with seats left, all fares priced for the given passenger mix (baggage, refund and seat rules included), and extra baggage package prices.",
      inputSchema: {
        flightId: z.string().describe("Flight id from search_flights, e.g. VN214-HAN-SGN-20270112"),
        adults: z.number().int().min(1).max(9).default(1),
        children: z.number().int().min(0).max(8).default(0),
        infants: z.number().int().min(0).max(9).default(0),
      },
      annotations: read,
    },
    ({ flightId, ...pax }) => run(() => service.getFlight(flightId, pax)),
  );

  server.registerTool(
    "get_seat_map",
    {
      title: "Seat map",
      description:
        "Seat map of a flight per cabin: layout, window/aisle letters, extra-legroom and preferred rows, free/taken letters per row, and seat fees per fare code.",
      inputSchema: { flightId: z.string() },
      annotations: read,
    },
    ({ flightId }) => run(() => service.getSeatMap(flightId)),
  );

  server.registerTool(
    "create_booking",
    {
      title: "Create booking",
      description:
        "Ask the customer for every passenger detail and the contact phone; never guess or invent a value (title, name, date of birth, document number). " +
        "Books the chosen flights (one-way, round trip or connecting legs, in travel order) for all passengers. " +
        "First call it with dryRun: true: it validates everything and returns the exact total without booking. " +
        "Read the passengers, flights and exact total back to the customer and wait for an explicit yes. Only then call it again with dryRun false: the booking is confirmed and ticketed immediately (status CONFIRMED, PNR and one ticket number per passenger); no payment is taken. " +
        "Every passenger needs a document (NATIONAL_ID for domestic, PASSPORT for international); type must match the age on the first departure date. Each passenger can include extraBaggageKg and seats. " +
        "All-or-nothing: on any error nothing is booked. Pass a new idempotencyKey on the real call.",
      inputSchema: createBookingShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) => run(() => service.createBooking(args)),
  );

  server.registerTool(
    "get_booking",
    {
      title: "Get booking",
      description: "Retrieves a booking by PNR + the full name of any passenger on it: status, passengers with ticket numbers, segments with flight status, seats, extra baggage, price and refund.",
      inputSchema: { pnr, name },
      annotations: read,
    },
    ({ pnr, name }) => run(() => service.getBooking(pnr, name)),
  );

  server.registerTool(
    "cancel_booking",
    {
      title: "Cancel booking",
      description:
        "Cancels a booking, only after the customer explicitly confirmed. Refund per passenger and segment follows the fare rules (refundable fares minus the fee; non-refundable: taxes only; departed segments: nothing). Seat and baggage fees are not refunded. The refund breakdown is returned.",
      inputSchema: { pnr, name, reason: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ pnr, name, reason }) => run(() => service.cancelBooking(pnr, name, reason)),
  );

  return server;
}
