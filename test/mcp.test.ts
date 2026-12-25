// The MCP tools through the SDK server (stdio path): behavior, envelope and JSON-RPC errors.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/server.js";
import { callTool } from "../src/tools/index.js";
import { makeService, pickFlight, type Json } from "./helpers.js";

async function connect() {
  const { service } = makeService();
  const server = createMcpServer(service);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const body: Json = JSON.parse((res.content as { type: string; text: string }[])[0].text);
    assert.equal(res.isError === true, !body.success, "isError only when success is false");
    if (body.success) assert.deepEqual([body.paging, body.total_page], [1, 1]);
    return { isError: res.isError === true, body };
  };
  return { client, call, service };
}

describe("MCP server", () => {
  it("lists only customer tools", async () => {
    const { client } = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, ["cancel_booking", "create_booking", "get_booking", "get_flight", "get_seat_map", "list_airports", "search_flights"]);
    assert.match(client.getInstructions() ?? "", /Vietnam Airlines.*Today is 2026-12-17/);
  });

  it("books with passenger details and baggage through tool calls", async () => {
    const { call } = await connect();
    const airports = await call("list_airports", { query: "phu quoc" });
    assert.equal(airports.body.today, "2026-12-17");
    assert.equal(airports.body.airports[0].code, "PQC");
    assert.ok(airports.body.airports[0].directDestinations.includes("SGN"));

    const search = await call("search_flights", { origin: "SGN", destination: "PQC", departureDate: "2027-01-12", adults: 2, sortBy: "price" });
    assert.equal(search.isError, false);
    assert.equal(search.body.today, "2026-12-17");
    const flight = search.body.outbound.flights.find((f: Json) => f.fares.some((x: Json) => x.fareCode === "STANDARD"));
    assert.equal(flight.fares[0].priceBreakdown, undefined, "search results are compact for the agent");
    const details = await call("get_flight", { flightId: flight.flightId, adults: 2 });
    assert.equal(details.body.extraBaggagePackages.prices["10kg"], 150_000);

    const input = {
      segments: [{ flightId: flight.flightId, fareCode: "STANDARD" }],
      passengers: [
        { type: "ADT", title: "MR", name: "Le An", dateOfBirth: "1990-01-01", extraBaggageKg: 10, document: { type: "NATIONAL_ID", number: "001090000123" } },
        { type: "ADT", title: "MS", name: "Le Binh", dateOfBirth: "1991-01-01", document: { type: "NATIONAL_ID", number: "001091000123" } },
      ],
      contact: { name: "Le An", phone: "0901234567" },
    };
    const quoted = flight.fares.find((x: Json) => x.fareCode === "STANDARD").totalPrice;

    // Dry run: exact price, nothing stored.
    const preview = await call("create_booking", { ...input, dryRun: true });
    assert.equal(preview.isError, false, JSON.stringify(preview.body));
    assert.equal(preview.body.dryRun, true);
    assert.equal(preview.body.pnr, undefined);
    assert.equal(preview.body.price.total, quoted + 150_000);
    const after = await call("get_flight", { flightId: flight.flightId, adults: 2 });
    assert.deepEqual(after.body.cabins, details.body.cabins, "dry run takes no seats");

    await assert.rejects(call("create_booking", { ...input, dryRun: true, passengers: [{ ...input.passengers[0], document: undefined }] }), { code: -32602 });

    const booking = await call("create_booking", { ...input, idempotencyKey: "chat-1" });
    assert.equal(booking.isError, false, JSON.stringify(booking.body));
    assert.equal(booking.body.status, "CONFIRMED");
    assert.equal(booking.body.channel, "MCP");
    assert.ok(booking.body.passengers.every((p: Json) => p.ticketNumber));
    assert.equal(booking.body.price.total, preview.body.price.total);
    const replay = await call("create_booking", { ...input, idempotencyKey: "chat-1" });
    assert.deepEqual([replay.body.pnr, replay.body.idempotentReplay], [booking.body.pnr, true]);

    const fetched = await call("get_booking", { pnr: booking.body.pnr, name: "le binh" });
    assert.equal(fetched.body.passengers[1].document.number, "001091000123");

    const cancelled = await call("cancel_booking", { pnr: booking.body.pnr, name: "Le An" });
    assert.equal(cancelled.body.status, "CANCELLED");
    assert.ok(cancelled.body.refund.amount > 0);
    const again = await call("cancel_booking", { pnr: booking.body.pnr, name: "Le An" });
    assert.equal(again.body.error.error_code, "ALREADY_CANCELLED");
  });

  it("returns the failure envelope for business errors and JSON-RPC errors for bad calls", async () => {
    const { call } = await connect();
    const missing = await call("get_booking", { pnr: "ZZZZZZ", name: "Nobody" });
    assert.equal(missing.isError, true);
    const { error_message, ...error } = missing.body.error;
    assert.deepEqual(error, { error_code: "NOT_FOUND", retryable: false, original_provider_error: null });
    assert.match(error_message, /ZZZZZZ/);
    assert.equal((await call("get_flight", { flightId: "VN999-HAN-SGN-20270112" })).body.error.error_code, "NOT_FOUND");

    const vague = await call("search_flights", { origin: "ha", destination: "SGN", departureDate: "2027-01-12" });
    assert.equal(vague.body.error.error_code, "UNKNOWN_AIRPORT");
    assert.ok(vague.body.details.candidates.length > 1);
    assert.equal((await call("list_airports", { query: "zzz" })).body.error.error_code, "UNKNOWN_AIRPORT");

    await assert.rejects(call("search_flights", { origin: "HAN", destination: "SGN", departureDate: "12/01/2027" }), { code: -32602 });
    await assert.rejects(call("search_flights", { origin: "HAN", destination: "SGN" }), { code: -32602 });
    await assert.rejects(call("approve_booking"), { code: -32601 });
  });
});

describe("Lowercased argument names (Weaver)", () => {
  const lower = (args: Json) => Object.fromEntries(Object.entries(args).map(([key, value]) => [key.toLowerCase(), value]));
  const trip = { origin: "HAN", destination: "SGN", departureDate: "2027-01-12", returnDate: "2027-01-15", sortBy: "price" };
  const order = (flightId: string) => ({
    segments: [{ flightId, fareCode: "STANDARD" }],
    passengers: [{ type: "ADT", title: "MR", name: "Le An", dateOfBirth: "1990-01-01", document: { type: "NATIONAL_ID", number: "001090000123" } }],
    contact: { phone: "0901234567" },
  });

  it("searches both ways, sorted by price", async () => {
    const { call } = await connect();
    const { body } = await call("search_flights", { origin: "HAN", destination: "SGN", departuredate: "2027-01-12", returndate: "2027-01-15", sortby: "price" });
    for (const leg of [body.outbound, body.inbound]) {
      const prices = leg.flights.map((f: Json) => Math.min(...f.fares.map((x: Json) => x.pricePerAdult)));
      assert.ok(prices.length > 1);
      assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
    }
    assert.deepEqual(body, (await call("search_flights", trip)).body, "same result as the documented names");
    const limit = body.outbound.flights[0].fares[0].pricePerAdult;
    const capped = { ...trip, maxPricePerAdult: limit };
    const cheap = (await call("search_flights", lower(capped))).body;
    assert.deepEqual(cheap, (await call("search_flights", capped)).body);
    assert.ok(cheap.outbound.count < body.outbound.count);
  });

  it("finds a flight and its seat map", async () => {
    const { call, service } = await connect();
    const { flightId } = pickFlight(service, "HAN", "SGN", "2027-01-12");
    for (const tool of ["get_flight", "get_seat_map"]) {
      const { body } = await call(tool, { flightid: flightId });
      assert.equal(body.flightId, flightId);
      assert.deepEqual(body, (await call(tool, { flightId })).body);
    }
  });

  it("does not book on dryrun, and replays idempotencykey", async () => {
    const { call, service } = await connect();
    const input = order(pickFlight(service, "HAN", "SGN", "2027-01-12").flightId);
    const count = () => (service.adminListBookings({}) as Json).total;
    const preview = await call("create_booking", { ...input, dryrun: true });
    assert.deepEqual([preview.body.dryRun, preview.body.pnr, count()], [true, undefined, 0]);

    const booking = await call("create_booking", { ...input, idempotencykey: "chat-1" });
    const replay = await call("create_booking", { ...input, idempotencykey: "chat-1" });
    assert.match(booking.body.pnr, /^[A-Z0-9]{6}$/);
    assert.deepEqual([replay.body.pnr, replay.body.idempotentReplay, count()], [booking.body.pnr, true, 1]);
    assert.equal((await call("create_booking", { ...input, idempotencyKey: "chat-1" })).body.pnr, booking.body.pnr, "same key under either name");
  });

  it("prefers the documented name, and leaves other input alone", async () => {
    const { call, service } = await connect();
    const { flightId } = pickFlight(service, "HAN", "SGN", "2027-01-12");
    for (const args of [{ flightId, flightid: "VN999-HAN-SGN-20270112" }, { flightid: "VN999-HAN-SGN-20270112", flightId }]) {
      assert.equal((await call("get_flight", args)).body.flightId, flightId);
    }
    assert.equal((await call("get_flight", { flightId, unknown: 1 })).body.flightId, flightId, "unknown names are ignored");
    await assert.rejects(call("get_flight", { flight_id: flightId }), { code: -32602 });
    const nested = { ...order(flightId), segments: [{ flightid: flightId, fareCode: "STANDARD" }], dryRun: true };
    await assert.rejects(call("create_booking", nested), { code: -32602 }, "nested names are not changed");
    for (const args of ["x", [flightId], 5]) assert.throws(() => callTool(service, "get_flight", args), { code: -32602 });
  });
});
