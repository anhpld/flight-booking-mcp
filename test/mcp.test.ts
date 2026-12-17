import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/server.js";
import { makeService, type Json } from "./helpers.js";

async function connect(admin = true) {
  const { service } = makeService();
  const server = createMcpServer(service, { admin });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { type: string; text: string }[])[0].text;
    let body: Json;
    try {
      body = JSON.parse(text);
    } catch {
      body = text; // SDK schema validation errors are plain text
    }
    return { isError: res.isError === true, body };
  };
  return { client, call };
}

describe("MCP server", () => {
  it("lists public and admin tools", async () => {
    const { client } = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "add_baggage",
      "admin_get_booking",
      "admin_list_bookings",
      "admin_reset",
      "admin_stats",
      "admin_time_travel",
      "admin_update_flight",
      "cancel_booking",
      "create_booking",
      "get_booking",
      "get_fare_rules",
      "get_flight",
      "get_flight_status",
      "get_seat_map",
      "list_airports",
      "pay_booking",
      "search_flights",
      "select_seats",
    ]);
    const { client: publicOnly } = await connect(false);
    assert.ok((await publicOnly.listTools()).tools.every((t) => !t.name.startsWith("admin_")));
  });

  it("books and pays through tool calls", async () => {
    const { call } = await connect();
    const airports = await call("list_airports", { query: "phu quoc" });
    assert.equal(airports.body.airports[0].code, "PQC");
    assert.ok(airports.body.airports[0].directDestinations.includes("SGN"));

    const search = await call("search_flights", { origin: "SGN", destination: "PQC", departureDate: "2027-01-12", adults: 2, sortBy: "price" });
    assert.equal(search.isError, false);
    const flight = search.body.outbound.flights.find((f: Json) => f.fares.some((x: Json) => x.fareCode === "ECO_STANDARD" && x.available));
    const booking = await call("create_booking", {
      segments: [{ flightId: flight.flightId, fareCode: "ECO_STANDARD" }],
      passengers: [
        { type: "ADT", firstName: "An", lastName: "Le", dateOfBirth: "1990-01-01" },
        { type: "ADT", firstName: "Binh", lastName: "Le", dateOfBirth: "1991-01-01" },
      ],
      contact: { email: "a@example.com", phone: "0901234567" },
    });
    assert.equal(booking.body.status, "HELD");
    const quoted = flight.fares.find((x: Json) => x.fareCode === "ECO_STANDARD").totalPrice;
    assert.equal(booking.body.price.total, quoted);

    const paid = await call("pay_booking", {
      pnr: booking.body.pnr,
      lastName: "Le",
      method: "CARD",
      amount: quoted,
      card: { number: "4111111111111111", holderName: "LE AN", expiry: "10/30", cvv: "999" },
    });
    assert.equal(paid.body.booking.status, "TICKETED");

    const list = await call("admin_list_bookings", { status: "TICKETED" });
    assert.equal(list.body.total, 1);
  });

  it("returns structured errors", async () => {
    const { call } = await connect();
    const res = await call("get_booking", { pnr: "ZZZZZZ", lastName: "Nobody" });
    assert.equal(res.isError, true);
    assert.equal(res.body.error.code, "BOOKING_NOT_FOUND");
    const bad = await call("search_flights", { origin: "HAN", destination: "SGN", departureDate: "12/01/2027" });
    assert.equal(bad.isError, true);
    assert.match(bad.body, /-32602/);
  });
});
