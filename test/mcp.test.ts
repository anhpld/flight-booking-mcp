// The MCP tools through the SDK server (stdio path): behavior, envelope and JSON-RPC errors.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/server.js";
import { makeService, type Json } from "./helpers.js";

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
  return { client, call };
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
