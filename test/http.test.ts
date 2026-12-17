import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.js";
import { adult, contact, makeService, pickFlight, type Json } from "./helpers.js";

describe("HTTP app (MCP + admin API)", () => {
  const { service } = makeService();
  const app = createApp(service, { host: "127.0.0.1", mcpToken: "tok", admin: true, adminPassword: "pw" });
  let base = "";
  let close: () => void;
  before(async () => {
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  after(() => close());

  const auth = { Authorization: `Basic ${Buffer.from("admin:pw").toString("base64")}` };
  const admin = async (path: string, body?: unknown) => {
    const res = await fetch(`${base}/admin/api${path}`, {
      method: body ? "POST" : "GET",
      headers: { ...auth, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Json };
  };

  it("protects /admin and /mcp", async () => {
    assert.equal((await fetch(`${base}/admin/`)).status, 401);
    assert.equal((await fetch(`${base}/admin/api/stats`)).status, 401);
    const page = await fetch(`${base}/admin/`, { headers: auth });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Quản trị đặt vé/);
    const redirect = await fetch(`${base}/admin`, { headers: auth, redirect: "manual" });
    assert.equal(redirect.status, 301);
    const mcp = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(mcp.status, 401);
  });

  it("serves MCP with the bearer token", async () => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { Authorization: "Bearer tok", "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(res.status, 200);
    const json = (await res.json()) as Json;
    assert.ok(json.result.tools.length >= 18);
  });

  it("lets the admin manage flights and bookings", async () => {
    const f = pickFlight(service, "HAN", "SGN", "2027-01-12");
    const b: Json = service.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO_LITE" }], passengers: [adult("An", "Le")], contact });

    const flights = await admin("/flights?origin=HAN&destination=SGN&date=2027-01-12");
    const row = flights.body.flights.find((x: Json) => x.flightId === f.flightId);
    assert.deepEqual(row.bookings, [b.pnr]);

    const paid = await admin(`/bookings/${b.pnr}/pay`, { method: "BANK_TRANSFER" });
    assert.equal(paid.body.booking.status, "TICKETED");

    const upd = await admin(`/flights/${f.flightId}`, { status: "CANCELLED" });
    assert.equal(upd.body.flight.status, "CANCELLED");
    assert.deepEqual((await admin("/flights/booked")).body.flights.map((x: Json) => x.flightId), [f.flightId]);

    const cancelled = await admin(`/bookings/${b.pnr}/cancel`, { reason: "test" });
    assert.equal(cancelled.body.refund.amount, cancelled.body.price.amountPaid);
    assert.equal(cancelled.body.refund.lines[0].ruleCode, "FLIGHT_CANCELLED");

    const restored = await admin(`/flights/${f.flightId}`, { clear: true });
    assert.equal(restored.body.override, null);

    const list = await admin("/bookings?status=CANCELLED");
    assert.equal(list.body.total, 1);
    assert.equal((await admin("/bookings/ZZZZZZ")).status, 404);
    assert.equal((await admin("/flights?origin=XXX&destination=SGN&date=2027-01-12")).status, 400);

    const clock = await admin("/clock", { advanceMinutes: 60 });
    assert.equal(clock.body.clockOffsetMinutes, 60);
    assert.equal((await admin("/reset", {})).status, 400);
    assert.equal((await admin("/reset", { confirm: true })).body.bookingsRemoved, 1);
  });
});
