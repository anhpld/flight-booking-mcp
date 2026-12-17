import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BookingService, type PassengerInput } from "../src/service.js";

/** 2026-12-17 10:00 in Vietnam. */
export const T0 = Date.UTC(2026, 11, 17, 3, 0, 0);

export function makeService(opts: { dataFile?: string; holdMinutes?: number } = {}) {
  let now = T0;
  const service = new BookingService({ now: () => now, ...opts });
  return { service, advance: (ms: number) => (now += ms) };
}

export function tempFile(name: string) {
  return join(mkdtempSync(join(tmpdir(), "flight-mcp-")), name);
}

export type Json = any;

/** First full-service flight on the route/date (has business + all economy fares). */
export function pickFlight(service: BookingService, origin: string, destination: string, date: string, extra: Record<string, unknown> = {}): Json {
  const res: Json = service.searchFlights({ origin, destination, departureDate: date, airline: "SM", ...extra });
  const flight = res.outbound.flights.find((f: Json) => f.fares.every((x: Json) => x.available));
  if (!flight) throw new Error(`no fully available SM flight ${origin}-${destination} ${date}`);
  return flight;
}

export const adult = (firstName: string, lastName: string, dob = "1990-05-01"): PassengerInput => ({
  type: "ADT",
  title: "MR",
  firstName,
  lastName,
  dateOfBirth: dob,
});

export const contact = { email: "test@example.com", phone: "+84 901 234 567" };
