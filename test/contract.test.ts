// The Weaver contract (CONTRACT.md section 6): HTTP transport, install card, guides and error codes.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.js";
import { BookingService } from "../src/service.js";
import { TOOLS, callTool } from "../src/tools/index.js";
import { DAY } from "../src/util.js";
import { adult, contact, makeService, pickFlight, type Json } from "./helpers.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const codes = new Map<string, boolean>(JSON.parse(read("contract/error-codes.json")).codes.map((c: Json) => [c.error_code, c.retryable]));
const card = JSON.parse(read("contract/tools.json"));
const section = (guide: string, title: string) => guide.split(`\n## ${title}\n`)[1]?.split("\n## ")[0] ?? "";
/** First-column names of a guide table. */
const rows = (text: string) => [...text.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);

describe("Weaver transport", () => {
  const { service, advance } = makeService();
  const app = createApp(service, { host: "127.0.0.1", admin: false });
  let base = "";
  let close: () => void;
  before(async () => {
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  after(() => close());

  const post = async (body: unknown, session?: string) => {
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(session ? { "Mcp-Session-Id": session } : {}) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, type: res.headers.get("content-type") ?? "", session: res.headers.get("mcp-session-id") ?? undefined, body: (text ? JSON.parse(text) : undefined) as Json };
  };
  const rpc = (method: string, params?: unknown, session?: string) => post({ jsonrpc: "2.0", id: 7, method, params }, session);
  const open = async () => (await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {} })).session!;

  it("opens a session on initialize", async () => {
    const res = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    assert.equal(res.status, 200);
    assert.match(res.type, /^application\/json/);
    assert.ok(res.session);
    assert.equal(res.body.id, 7);
    assert.equal(res.body.result.protocolVersion, "2024-11-05");
    assert.deepEqual(res.body.result.capabilities, { tools: {} });
    assert.equal(res.body.result.serverInfo.name, "flight_booking");
    const note = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, res.session);
    assert.deepEqual([note.status, note.body], [202, undefined]);
  });

  it("answers every protocol error with HTTP 200 and its JSON-RPC code", async () => {
    const session = await open();
    const cases: [string, Promise<Json>, number][] = [
      ["bad JSON", post("{nope", session), -32700],
      ["batch", post([{ jsonrpc: "2.0", id: 1, method: "tools/list" }], session), -32600],
      ["not 2.0", post({ id: 1, method: "tools/list" }, session), -32600],
      ["no id", post({ jsonrpc: "2.0", method: "tools/list" }, session), -32600],
      ["list without session", rpc("tools/list"), -32000],
      ["call without session", rpc("tools/call", { name: "list_airports" }), -32000],
      ["unknown session", rpc("tools/list", {}, "nope"), -32000],
      ["unknown method", rpc("resources/list", {}, session), -32601],
      ["unknown tool", rpc("tools/call", { name: "nope", arguments: {} }, session), -32601],
      ["missing argument", rpc("tools/call", { name: "get_flight", arguments: {} }, session), -32602],
      ["wrong type", rpc("tools/call", { name: "get_flight", arguments: { flightId: 5 } }, session), -32602],
      ["arguments not an object", rpc("tools/call", { name: "list_airports", arguments: "x" }, session), -32602],
    ];
    for (const [label, pending, code] of cases) {
      const res = await pending;
      assert.equal(res.status, 200, label);
      assert.match(res.type, /^application\/json/, label);
      assert.equal(res.body.error.code, code, label);
    }
    assert.equal((await rpc("tools/list")).body.error.message, "invalid or missing Mcp-Session-Id (call initialize first)");
    assert.equal((await fetch(`${base}/mcp`)).status, 405);
  });

  it("returns the envelope for a success and a handler failure", async () => {
    const session = await open();
    const good = (await rpc("tools/call", { name: "list_airports", arguments: { query: "tokyo" } }, session)).body.result;
    assert.equal(good.isError, false);
    assert.equal(JSON.parse(good.content[0].text).success, true);
    const bad = (await rpc("tools/call", { name: "get_booking", arguments: { pnr: "ZZZZZZ", name: "X" } }, session)).body.result;
    assert.equal(bad.isError, true);
    assert.deepEqual(Object.keys(JSON.parse(bad.content[0].text).error).sort(), ["error_code", "error_message", "original_provider_error", "retryable"]);
  });

  it("reports a bug as -32603 without leaking it", async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(service, "getSeatMap", () => {
      throw new TypeError("secret internals");
    });
    const res = await rpc("tools/call", { name: "get_seat_map", arguments: { flightId: "x" } }, await open());
    assert.deepEqual([res.status, res.body.error], [200, { code: -32603, message: "Internal error" }]);
  });

  it("serves the same tools on /register, without a session", async () => {
    const res = await fetch(`${base}/register`);
    assert.equal(res.status, 200);
    const manifest = (await res.json()) as Json;
    assert.equal(manifest.server_id, card.server_id);
    assert.ok(manifest.name && manifest.version);
    const listed = (await rpc("tools/list", {}, await open())).body.result.tools;
    assert.deepEqual(manifest.tools, listed);
    for (const tool of listed) {
      const capability = `flight_booking.${tool.name}`;
      assert.deepEqual(tool.inputSchema["x-datumbridge-capabilities"], [capability]);
      assert.equal(tool.inputSchema["x-datumbridge-docs"], read(`registry_docs/${tool.name}.md`).trim());
      assert.ok(tool.description.includes(`\nCapabilities: ${capability}\nOutputs: success, `));
      assert.doesNotMatch(tool.description, /20\d\d-\d\d-\d\d/, "Setup stores descriptions once: no dates");
    }
    const search = listed.find((t: Json) => t.name === "search_flights").inputSchema;
    assert.deepEqual(search.required, ["origin", "destination", "departureDate"], "arguments with a default stay optional");
    assert.deepEqual(search.properties.airline.enum, ["VN", "QH", "VJ"]);
  });

  it("works with the official MCP client over HTTP", async () => {
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    assert.equal((await client.listTools()).tools.length, 7);
    assert.equal((await client.callTool({ name: "list_airports", arguments: {} })).isError, false);
    await client.close();
  });

  it("drops a session after a day without use", async () => {
    const session = await open();
    advance(DAY - 1);
    assert.ok((await rpc("tools/list", {}, session)).body.result);
    advance(DAY + 1);
    assert.equal((await rpc("tools/list", {}, session)).body.error.code, -32000);
  });
});

describe("Weaver guides", () => {
  it("names the same tools in code, contract/tools.json and registry_docs/", () => {
    const names = TOOLS.map((t) => t.name).sort();
    assert.deepEqual([...card.tools].sort(), names);
    const guides = readdirSync(new URL("../registry_docs/", import.meta.url)).filter((f) => !f.startsWith("_"));
    assert.deepEqual(guides.map((f) => f.replace(/\.md$/, "")).sort(), names);
  });

  it("documents every argument, success field and Audience as the code has them", () => {
    for (const tool of TOOLS) {
      const guide = read(`registry_docs/${tool.name}.md`).replace(/\r\n/g, "\n");
      assert.deepEqual(rows(section(guide, "Parameters")).filter((n) => !/[.[]/.test(n)), Object.keys(tool.schema.shape), `${tool.name} parameters`);
      assert.deepEqual(rows(section(guide, "Success fields")).filter((n) => !/[.[]/.test(n)), ["success", ...tool.outputs, "paging", "total_page"], `${tool.name} outputs`);
      assert.match(section(guide, "Audience"), /^\| internal \| none \|$/m, tool.name);
    }
  });

  it("uses arguments in the guide cases that pass the schema", () => {
    for (const tool of TOOLS) {
      const cases = section(read(`registry_docs/${tool.name}.md`).replace(/\r\n/g, "\n"), "Cases").split("\n### ").slice(1);
      for (const c of cases) {
        const input = /Input:\n\n```json\n([\s\S]*?)```/.exec(c)?.[1];
        assert.ok(input, `${tool.name}: case without input: ${c.split("\n")[0]}`);
        assert.equal(tool.schema.safeParse(JSON.parse(input)).success, !/-32602/.test(c), `${tool.name}: ${c.split("\n")[0]}`);
      }
    }
  });

  it("lists every code the tools can emit", () => {
    // Codes thrown by the service but only reachable from the web or admin API, or stopped earlier by the tool schema.
    const notOnMcp = new Set([
      "UNKNOWN_AIRLINE", "INVALID_BAGGAGE", "INVALID_REQUEST", "INVALID_TIME", "INVALID_FLIGHT_NUMBER", "FLIGHT_DEPARTED", "FLIGHT_EXISTS",
      "FLIGHT_HAS_BOOKINGS", "NOT_DELETABLE", "BOOKING_CANCELLED", "PASSENGER_NOT_FOUND", "SEGMENT_NOT_FOUND",
    ]);
    const source = ["src/service.ts", "src/util.ts", "src/tools/index.ts"].map(read).join("\n");
    const thrown = new Set([...source.matchAll(/new BookingError\(\s*"([A-Z_]+)"/g)].map((m) => m[1].replace(/^(FLIGHT|BOOKING)_NOT_FOUND$/, "NOT_FOUND")));
    assert.deepEqual([...thrown].filter((c) => !notOnMcp.has(c)).sort(), [...codes.keys()].sort());
  });

  it("returns each code that a guide documents, and only documented fields", () => {
    const { service, advance } = makeService();
    const seen = new Map(TOOLS.map((t) => [t.name, new Set<string>()]));
    const run = (name: string, args: Json) => {
      const body = JSON.parse(callTool(service, name, args).content[0].text) as Json;
      if (body.success) {
        const known = new Set(["success", "paging", "total_page", ...TOOLS.find((t) => t.name === name)!.outputs]);
        assert.deepEqual(Object.keys(body).filter((k) => !known.has(k)), [], `${name} undocumented fields`);
      } else {
        assert.equal(body.error.retryable, codes.get(body.error.error_code), body.error.error_code);
        seen.get(name)!.add(body.error.error_code);
      }
      return body;
    };

    const day = "2027-01-12";
    const flight = pickFlight(service, "HAN", "SGN", day);
    const back = pickFlight(service, "SGN", "HAN", "2027-01-15");
    const abroad = pickFlight(service, "HAN", "BKK", day);
    const seats = run("get_seat_map", { flightId: flight.flightId }).cabins;
    const economy = seats.find((c: Json) => c.cabin === "ECONOMY");
    const free = (cabin: Json, category?: string) => {
      const row = cabin.rows.find((r: Json) => r.available.length && (!category || r.category === category));
      return `${row.row}${row.available[0]}`;
    };
    const takenRow = economy.rows.find((r: Json) => r.occupied.length);

    run("list_airports", {});
    run("list_airports", { query: "zzz" });

    const search = { origin: "HAN", destination: "SGN", departureDate: day };
    run("search_flights", { ...search, returnDate: "2027-01-15" });
    run("search_flights", { ...search, origin: "zzz" });
    run("search_flights", { ...search, destination: "Hà Nội" });
    run("search_flights", { ...search, departureDate: "2027-02-30" });
    run("search_flights", { ...search, departureDate: "2026-01-01" });
    run("search_flights", { ...search, departureDate: "2028-06-01" });
    run("search_flights", { ...search, infants: 2 });

    run("get_flight", { flightId: flight.flightId });
    run("get_flight", { flightId: "nope" });
    run("get_flight", { flightId: flight.flightId, infants: 2 });
    run("get_seat_map", { flightId: "nope" });

    const an = adult("An", "Le");
    const child = { ...adult("Be", "Le", "2020-01-01"), type: "CHD" as const, title: "MSTR" as const };
    const infant = { ...adult("Ti", "Le", "2026-06-01"), type: "INF" as const, title: "MSTR" as const };
    const passport = { type: "PASSPORT", number: "C1234567" };
    const book = (passengers: Json[], extra: Json = {}) =>
      run("create_booking", { segments: [{ flightId: flight.flightId, fareCode: "STANDARD" }], contact, passengers, ...extra });
    const segment = (f: Json, fareCode = "STANDARD") => ({ flightId: f.flightId, fareCode });
    book([an], { segments: [segment({ flightId: "nope" })] });
    book([an], { segments: [segment(back), segment(flight)] });
    book([{ ...an, name: "An 123" }]);
    book([{ ...an, title: "MISS" }]);
    book([{ ...an, type: "CHD" }]);
    book([{ ...an, dateOfBirth: "1990-02-30" }]);
    book([an, an]);
    book([{ ...an, document: { type: "NATIONAL_ID", number: "12" } }]);
    book([an], { segments: [segment(abroad)] });
    book([{ ...an, document: { ...passport, expiryDate: "2027-02-01" } }], { segments: [segment(abroad)] });
    book([an], { contact: { phone: "12" } });
    book([{ ...an, seats: ["99Z"] }]);
    book([{ ...an, seats: [`${takenRow.row}${takenRow.occupied[0]}`] }]);
    book([{ ...an, seats: [free(seats.find((c: Json) => c.cabin === "BUSINESS"))] }]);
    book([an, { ...child, seats: [free(economy, "EXTRA_LEGROOM")] }]);
    book([an, { ...infant, seats: [free(economy)] }]);
    // An aircraft without a business cabin, and a business cabin with fewer seats than passengers.
    service.adminCreateFlight({ airline: "VJ", flightNumber: "1234", origin: "SGN", destination: "DAD", date: day, departureTime: "21:15", aircraft: "A20N" });
    book([an], { segments: [segment({ flightId: "VJ1234-SGN-DAD-20270112" }, "BUSINESS")] });
    const business = service.adminCreateFlight({ airline: "VJ", flightNumber: "1235", origin: "SGN", destination: "DAD", date: day, departureTime: "21:15" }) as Json;
    const map = service.getSeatMap(business.flightId) as Json;
    for (const row of map.cabins.find((c: Json) => c.cabin === "BUSINESS").rows) for (const l of row.available) service.adminSetSeatBlocked(business.flightId, `${row.row}${l}`, true);
    assert.equal(book([an], { segments: [segment(business, "BUSINESS")] }).details.seatsLeft, 0);

    const preview = book([an], { dryRun: true });
    assert.equal(preview.valid, true);
    const { pnr } = book([an], { idempotencyKey: "k" });
    book([an], { idempotencyKey: "k" });
    run("get_booking", { pnr, name: "le an" });
    run("get_booking", { pnr, name: "Someone Else" });
    run("cancel_booking", { pnr, name: "Someone Else" });
    run("cancel_booking", { pnr, name: "le an", reason: "test" });
    run("cancel_booking", { pnr, name: "le an" });
    book([an], { idempotencyKey: "reuse-key" });
    book([an], { idempotencyKey: "reuse-key", segments: [segment(flight, "ECO")] });
    advance(60 * DAY);
    book([an]);

    // A service that requires a dry run first refuses a real booking that has none.
    const strict = new BookingService({ now: () => Date.UTC(2026, 11, 29, 3, 0, 0), requireDryRun: true });
    const strictFlight = pickFlight(strict, "HAN", "SGN", day);
    const refused = JSON.parse(
      callTool(strict, "create_booking", { segments: [{ flightId: strictFlight.flightId, fareCode: "STANDARD" }], contact, passengers: [an] }).content[0].text,
    ) as Json;
    assert.equal(refused.error.error_code, "DRY_RUN_REQUIRED");
    assert.equal(refused.error.retryable, codes.get("DRY_RUN_REQUIRED"));
    seen.get("create_booking")!.add("DRY_RUN_REQUIRED");

    for (const tool of TOOLS) {
      const table = section(read(`registry_docs/${tool.name}.md`).replace(/\r\n/g, "\n"), "Error codes");
      const documented = [...table.matchAll(/^\| `([A-Z_]+)` \| (true|false) \|/gm)].map((m) => m[1]).sort();
      assert.deepEqual([...seen.get(tool.name)!].sort(), documented, `${tool.name} error codes`);
    }
  });
});
