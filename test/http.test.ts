import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.js";
import { adult, contact, makeService, type Json } from "./helpers.js";

describe("HTTP app (MCP + web API + admin API)", () => {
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
  const admin = async (path: string, body?: unknown, method?: string) => {
    const res = await fetch(`${base}/admin/api${path}`, {
      method: method ?? (body ? "POST" : "GET"),
      headers: { ...auth, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Json };
  };

  const web = async (path: string, body?: unknown) => {
    const res = await fetch(`${base}/api${path}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as Json };
  };

  it("serves the health check without credentials", async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
  });

  it("serves the page publicly and protects /admin/api and /mcp", async () => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Đặt vé máy bay/);
    assert.equal((await fetch(`${base}/admin/`, { redirect: "manual" })).headers.get("location"), "/#/admin/flights");
    assert.equal((await fetch(`${base}/admin/api/bookings`)).status, 401);
    assert.equal((await admin("/bookings")).status, 200);
    assert.deepEqual((await web("/info")).body, { admin: true });
    const mcp = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(mcp.status, 401);
  });

  it("serves the customer API docs, covering every /api route", async () => {
    assert.equal((await fetch(`${base}/docs/`)).status, 200);
    const spec = await (await fetch(`${base}/openapi.yaml`)).text();
    const documented = [...spec.matchAll(/^  (\/api\/\S+):$/gm)].map((m) => m[1].replace(/\{(\w+)\}/g, ":$1")).sort();
    const { webRouter } = await import("../src/web.js");
    const routes = (webRouter(service, { admin: true }).stack as Json[])
      .filter((l) => l.route)
      .map((l) => `/api${l.route.path}`)
      .sort();
    assert.deepEqual(documented, [...new Set(routes)]);
  });

  it("lets a customer search, see seats, book and look up a booking", async () => {
    const search = await web("/flights?origin=HAN&destination=SGN&date=2027-01-12&adults=2");
    assert.equal(search.status, 200);
    const f = search.body.flights.find((x: Json) => x.airline.code === "VN" && x.fares.every((o: Json) => o.available));
    assert.ok(f);
    assert.equal(search.body.flights[0].fares[0].totalPrice, search.body.flights[0].fares[0].pricePerAdult * 2);
    assert.equal((await web("/flights?origin=XXX&destination=SGN&date=2027-01-12")).status, 400);
    assert.equal((await web(`/flights/${f.flightId}?adults=2`)).body.flightId, f.flightId);
    const map = await web(`/flights/${f.flightId}/seats`);
    const eco = map.body.cabins.find((c: Json) => c.cabin === "ECONOMY");
    const row = eco.rows.find((r: Json) => r.available.length >= 2);
    const seat = `${row.row}${row.available[0]}`;

    const bad = await web("/bookings", { segments: [{ flightId: f.flightId, fareCode: "ECO" }], passengers: [{ type: "ADT", name: "An" }], contact });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, "INVALID_REQUEST");
    const booked = await web("/bookings", {
      segments: [{ flightId: f.flightId, fareCode: "STANDARD" }],
      passengers: [{ ...adult("An", "Nguyễn"), seats: [seat], extraBaggageKg: 10 }],
      contact,
    });
    assert.equal(booked.status, 200, JSON.stringify(booked.body));
    assert.equal(booked.body.channel, "WEB");
    const pnr = booked.body.pnr;
    const after = await web(`/flights/${f.flightId}/seats`);
    assert.ok(after.body.cabins.find((c: Json) => c.cabin === "ECONOMY").rows.find((r: Json) => r.row === row.row).occupied.includes(row.available[0]));

    const found = await web(`/bookings/${pnr}?name=nguyen an`);
    assert.equal(found.status, 200);
    assert.equal(found.body.seats[0].seatNumber, seat);
    assert.equal((await web(`/bookings/${pnr}?name=Nguyen`)).status, 404);
    assert.equal((await admin(`/flights/${f.flightId}/seats`)).body.occupants[0].pnr, pnr);
    assert.equal((await web("/nope")).status, 404);
  });

  it("serves MCP with the bearer token", async () => {
    const mcp = (method: string, headers: Record<string, string> = {}) =>
      fetch(`${base}/mcp`, {
        method: "POST",
        headers: { Authorization: "Bearer tok", "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }),
      });
    const session = (await mcp("initialize")).headers.get("mcp-session-id")!;
    const res = await mcp("tools/list", { "Mcp-Session-Id": session });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as Json).result.tools.length, 7);
    assert.equal((await fetch(`${base}/register`)).status, 200, "the install card is public");
  });

  it("lets the admin add flights and manage bookings", async () => {
    const created = await admin("/flights", { airline: "VJ", flightNumber: "1234", origin: "SGN", destination: "DAD", date: "2027-01-12", departureTime: "21:15" });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const flightId = created.body.flightId;
    assert.equal(flightId, "VJ1234-SGN-DAD-20270112");
    assert.equal((await admin("/flights", { airline: "VJ", flightNumber: "1234", origin: "SGN", destination: "DAD", date: "2027-01-12", departureTime: "21:15" })).status, 409);
    const moved = await admin(`/flights/${flightId}`, { departureTime: "22:00" }, "PATCH");
    assert.equal(moved.body.departureTime, "2027-01-12T22:00:00+07:00", JSON.stringify(moved.body));
    const blocked = await admin(`/flights/${flightId}/seats/5D`, { blocked: true });
    assert.deepEqual(blocked.body.blockedSeats, ["5D"]);
    const route = await admin("/flights?origin=SGN&destination=DAD&date=2027-01-12");
    assert.ok(route.body.flights.some((x: Json) => x.flightId === flightId && x.custom));

    const booked = await web("/bookings", {
      segments: [{ flightId, fareCode: "STANDARD" }],
      passengers: [{ ...adult("An", "Le"), extraBaggageKg: 15, seats: ["5C"] }],
      contact,
    });
    assert.equal(booked.status, 200, JSON.stringify(booked.body));
    assert.equal(booked.body.seats[0].seatNumber, "5C");
    const pnr = booked.body.pnr;

    assert.equal((await admin(`/flights/${flightId}`, undefined, "DELETE")).status, 409);
    const cancelled = await admin(`/bookings/${pnr}/cancel`, { reason: "test" });
    assert.equal(cancelled.body.status, "CANCELLED");
    assert.equal(cancelled.body.refund.lines[0].ruleCode, "REFUNDABLE");

    const list = await admin("/bookings?status=CANCELLED");
    assert.equal(list.body.total, 1);
    assert.equal((await admin("/bookings/ZZZZZZ")).status, 404);
    assert.equal((await admin("/flights?origin=XXX&destination=SGN&date=2027-01-12")).status, 400);
    assert.equal((await admin("/clock", { advanceMinutes: 60 })).status, 404);
    assert.equal((await admin("/bookings", { segments: [] })).status, 404);

    assert.equal((await admin("/reset", {})).status, 400);
    assert.deepEqual((await admin("/reset", { confirm: true })).body, { reset: true, bookingsRemoved: 2, flightsRemoved: 1 });
  });
});
