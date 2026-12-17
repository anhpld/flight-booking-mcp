import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { FARE_CODES } from "./data.js";
import { BookingService } from "./service.js";
import { BookingError } from "./util.js";

export interface ServerOptions {
  /** Register admin_* tools. Default true. */
  admin?: boolean;
}

const date = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe(`${what} (YYYY-MM-DD)`);
const pnr = z.string().min(6).max(6).describe("6-character booking code (PNR) returned by create_booking");
const lastName = z.string().min(1).describe("Last name of any passenger on the booking (diacritics ignored)");
const fareCode = z.enum(FARE_CODES);

function ok(result: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
}

function fail(error: unknown): CallToolResult {
  const body =
    error instanceof BookingError
      ? { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } }
      : { error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } };
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
}

function run(fn: () => unknown): CallToolResult {
  try {
    return ok(fn());
  } catch (error) {
    return fail(error);
  }
}

export function createMcpServer(service: BookingService, options: ServerOptions = {}): McpServer {
  const server = new McpServer(
    { name: "flight-booking-mock", version: "1.0.0" },
    {
      instructions:
        "Mock flight booking system (all data is fake, prices in VND). Typical flow: list_airports → search_flights → " +
        "(get_flight / get_seat_map) → create_booking (status HELD, seats held for a limited time) → optional select_seats / " +
        "add_baggage → pay_booking (status TICKETED, ticket numbers issued) → get_booking / cancel_booking. " +
        "Every tool returns JSON text; failures have isError=true and { error: { code, message } }. " +
        "Flight times are airport-local with offset; createdAt/holdExpiresAt etc. are UTC.",
    },
  );

  const read = { readOnlyHint: true, openWorldHint: false } as const;

  server.registerTool(
    "list_airports",
    {
      title: "List airports",
      description:
        "Lists airports served by the mock system (Vietnam + region). Filter by code, city, name or country; Vietnamese with or without diacritics works (e.g. 'Hà Nội', 'sai gon', 'Phu Quoc'). When 3 or fewer match, each includes its directDestinations.",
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
        "Searches direct flights for a date (one-way) or with returnDate (round trip: separate outbound and inbound lists; book both flightIds in one create_booking). " +
        "origin/destination take IATA codes or city names. Each flight lists fares with availability, price per adult (incl. taxes) and total price for all passengers. " +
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
        airline: z.string().optional().describe("Airline code: SM (Sao Mai Airlines), MK (Mekong Air), CD (Canh Dieu Jet, low cost)"),
        maxPricePerAdult: z.number().int().positive().optional().describe("Only flights whose cheapest available fare per adult is at most this (VND)"),
        sortBy: z.enum(["departure", "price", "duration"]).default("departure"),
      },
      annotations: read,
    },
    (args) => run(() => service.searchFlights(args)),
  );

  server.registerTool(
    "get_flight",
    {
      title: "Get flight details",
      description: "Details of one flight: schedule, status, cabins with seats left, and all fares priced for the given passenger mix.",
      inputSchema: {
        flightId: z.string().describe("Flight id from search_flights, e.g. SM214-HAN-SGN-20261220"),
        adults: z.number().int().min(1).max(9).default(1),
        children: z.number().int().min(0).max(8).default(0),
        infants: z.number().int().min(0).max(9).default(0),
      },
      annotations: read,
    },
    ({ flightId, ...pax }) => run(() => service.getFlight(flightId, pax)),
  );

  server.registerTool(
    "get_flight_status",
    {
      title: "Flight status",
      description: "Live (mock) status by flight number and local departure date: SCHEDULED, DELAYED, BOARDING, DEPARTED, ARRIVED or CANCELLED, with delay and gate.",
      inputSchema: { flightNumber: z.string().describe("e.g. SM214"), date: date("Local departure date") },
      annotations: read,
    },
    ({ flightNumber, date }) => run(() => service.getFlightStatus(flightNumber, date)),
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
    "get_fare_rules",
    {
      title: "Fare rules",
      description: "Fare families (baggage, refund/change fees, seat selection policy), which airline sells which fare, and the pricing rules for children, infants, taxes and extras.",
      inputSchema: { fareCode: fareCode.optional() },
      annotations: read,
    },
    ({ fareCode }) => run(() => service.getFareRules(fareCode)),
  );

  server.registerTool(
    "create_booking",
    {
      title: "Create booking",
      description:
        "Creates a booking (status HELD) and holds the seats until holdExpiresAt; unpaid holds expire. Prices are locked at creation. " +
        "Segments must be in travel order (round trip = 2 segments). Passenger type must match the age on the first departure date (ADT 12+, CHD 2-11, INF <2). " +
        "International itineraries require a PASSPORT valid 6 months past the last departure. Passengers get ids P1, P2…, segments S1, S2… " +
        "Pass idempotencyKey to make retries safe.",
      inputSchema: {
        segments: z
          .array(z.object({ flightId: z.string(), fareCode: fareCode }))
          .min(1)
          .max(4)
          .describe("Flights to book, in travel order"),
        passengers: z
          .array(
            z.object({
              type: z.enum(["ADT", "CHD", "INF"]),
              title: z.enum(["MR", "MRS", "MS", "MSTR", "MISS"]).optional(),
              firstName: z.string().min(1).describe("Given + middle names, e.g. 'Van An'"),
              lastName: z.string().min(1).describe("Family name, e.g. 'Nguyen'"),
              dateOfBirth: date("Date of birth"),
              nationality: z.string().length(2).optional().describe("ISO alpha-2, default VN"),
              document: z
                .object({
                  type: z.enum(["PASSPORT", "NATIONAL_ID"]),
                  number: z.string(),
                  expiryDate: date("Expiry").optional(),
                  issuingCountry: z.string().length(2).optional(),
                })
                .optional(),
            }),
          )
          .min(1)
          .max(18),
        contact: z.object({ name: z.string().optional(), email: z.string(), phone: z.string() }),
        idempotencyKey: z.string().max(100).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) => run(() => service.createBooking(args)),
  );

  server.registerTool(
    "get_booking",
    {
      title: "Get booking",
      description: "Retrieves a booking by PNR + passenger last name: status, passengers, segments with live flight status, seats, baggage, price, payments, tickets, refund and nextActions.",
      inputSchema: { pnr, lastName },
      annotations: read,
    },
    ({ pnr, lastName }) => run(() => service.getBooking(pnr, lastName)),
  );

  server.registerTool(
    "select_seats",
    {
      title: "Select seats",
      description:
        "Assigns seats (e.g. '12A') to passengers per segment; replaces any earlier seat for that passenger and segment. All-or-nothing. " +
        "Seat must be free and in the fare's cabin; infants get no seat; children cannot take exit/bulkhead rows. Fees depend on the fare (see get_seat_map) and are added to the balance.",
      inputSchema: {
        pnr,
        lastName,
        seats: z.array(z.object({ passengerId: z.string().describe("P1, P2…"), segmentId: z.string().describe("S1, S2…"), seatNumber: z.string() })).min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ pnr, lastName, seats }) => run(() => service.selectSeats(pnr, lastName, seats)),
  );

  server.registerTool(
    "add_baggage",
    {
      title: "Add extra baggage",
      description:
        "Buys extra checked baggage on top of the fare allowance, per passenger and segment: 10, 15, 20, 30 or 40 kg (0 removes it, only before payment). Replaces the previous package. International prices x2.",
      inputSchema: {
        pnr,
        lastName,
        items: z.array(z.object({ passengerId: z.string(), segmentId: z.string(), extraKg: z.number().int().min(0) })).min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ pnr, lastName, items }) => run(() => service.addBaggage(pnr, lastName, items)),
  );

  server.registerTool(
    "pay_booking",
    {
      title: "Pay booking",
      description:
        "Pays the balance due (mock gateway). Paying a HELD booking tickets it (status TICKETED, ticket numbers issued); on a TICKETED booking it pays added seats/baggage. " +
        "BANK_TRANSFER and EWALLET always succeed. CARD needs a Luhn-valid number: 4111111111111111 succeeds; 4000000000000002 declined, " +
        "4000000000009995 insufficient funds, 4000000000000119 processing error, a past expiry is rejected. Failed payments leave the booking unchanged.",
      inputSchema: {
        pnr,
        lastName,
        method: z.enum(["CARD", "BANK_TRANSFER", "EWALLET"]),
        amount: z.number().int().positive().optional().describe("If given, must equal the balance due (guards against stale prices)"),
        card: z
          .object({
            number: z.string(),
            holderName: z.string(),
            expiry: z.string().describe("MM/YY"),
            cvv: z.string(),
          })
          .optional()
          .describe("Required for CARD"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ pnr, lastName, ...payment }) => run(() => service.payBooking(pnr, lastName, payment)),
  );

  server.registerTool(
    "cancel_booking",
    {
      title: "Cancel booking",
      description:
        "Cancels a booking. HELD: released, nothing charged. TICKETED: refund per passenger and segment by fare rules (refundable fares minus fee; non-refundable: taxes only; airline-cancelled flight: everything). The refund breakdown is returned.",
      inputSchema: { pnr, lastName, reason: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ pnr, lastName, reason }) => run(() => service.cancelBooking(pnr, lastName, reason)),
  );

  if (options.admin !== false) registerAdminTools(server, service);
  return server;
}

function registerAdminTools(server: McpServer, service: BookingService) {
  server.registerTool(
    "admin_list_bookings",
    {
      title: "[Admin] List bookings",
      description: "Lists bookings, newest first. Filter by status, flightId, or query (PNR, email, phone, passenger name).",
      inputSchema: {
        status: z.enum(["HELD", "TICKETED", "CANCELLED", "EXPIRED"]).optional(),
        flightId: z.string().optional(),
        query: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).default(0),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (args) => run(() => service.adminListBookings(args)),
  );

  server.registerTool(
    "admin_get_booking",
    {
      title: "[Admin] Get booking",
      description: "Full booking by PNR without the last-name check.",
      inputSchema: { pnr },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ pnr }) => run(() => service.adminGetBooking(pnr)),
  );

  server.registerTool(
    "admin_update_flight",
    {
      title: "[Admin] Update flight",
      description:
        "Overrides a flight: status SCHEDULED/DELAYED/CANCELLED, delayMinutes, gate, priceMultiplier (e.g. 1.5 = +50% for new quotes). " +
        "Use it to simulate disruptions: bookings on a CANCELLED flight get a full refund when cancelled. Returns the affected PNRs.",
      inputSchema: {
        flightId: z.string(),
        clear: z.boolean().optional().describe("Remove all earlier overrides first (back to the generated schedule)"),
        status: z.enum(["SCHEDULED", "DELAYED", "CANCELLED"]).optional(),
        delayMinutes: z.number().int().min(0).max(1440).optional(),
        gate: z.string().max(5).optional(),
        priceMultiplier: z.number().min(0.1).max(10).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ flightId, ...change }) => run(() => service.adminUpdateFlight(flightId, change)),
  );

  server.registerTool(
    "admin_stats",
    {
      title: "[Admin] Stats",
      description: "Booking counts by status, ticketed passengers, revenue collected/refunded, top routes, and the mock clock.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => run(() => service.adminStats()),
  );

  server.registerTool(
    "admin_time_travel",
    {
      title: "[Admin] Move the mock clock",
      description: "Moves the server clock forward (to test hold expiry, flight status, last-minute prices) or resets it to real time.",
      inputSchema: {
        advanceMinutes: z.number().int().min(-525600).max(525600).optional(),
        reset: z.boolean().optional().describe("Back to real time first"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ advanceMinutes, reset }) => run(() => service.adminTimeTravel(advanceMinutes, reset)),
  );

  server.registerTool(
    "admin_reset",
    {
      title: "[Admin] Reset data",
      description: "Deletes all bookings, flight overrides and the clock offset. Flights themselves are generated and stay the same.",
      inputSchema: { confirm: z.literal(true).describe("Must be true") },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    () => run(() => service.adminReset()),
  );
}
