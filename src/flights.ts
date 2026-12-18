// Deterministic flight generation: the same route and date always yield the same
// flights, so nothing needs to be stored except bookings and flights added by the admin.
import { AIRCRAFT, AIRLINE_BY_CODE, AIRLINES, AIRPORT_BY_CODE, HUBS, INTL_GATEWAYS, PEAK_PERIODS, type Airline, type Airport } from "./data.js";
import { DAY, HOUR, MINUTE, formatDate, hash32, parseDate, round5, seededRandom } from "./util.js";

export interface ScheduledService {
  airline: Airline;
  flightNumber: string;
  /** Local departure time, minutes after midnight. */
  departureMinutes: number;
  /** 0 = Sunday … 6 = Saturday. */
  daysOfWeek: number[];
  aircraft: string;
}

export interface Flight {
  flightId: string;
  flightNumber: string;
  airline: Airline;
  origin: Airport;
  destination: Airport;
  /** Local departure date, YYYY-MM-DD. */
  date: string;
  departureUtc: number;
  arrivalUtc: number;
  durationMinutes: number;
  distanceKm: number;
  aircraft: string;
  international: boolean;
  /** Share of seats already sold to "other" (mock) customers, 0..1. */
  baseLoad: number;
  /** Per-flight price variation, around 1. */
  priceNoise: number;
  /** Added by the admin (not generated). */
  custom?: boolean;
  /** Admin-set base fare of the cheapest fare per adult (VND, before tax); replaces the pricing formula. */
  basePrice?: number;
}

/** A flight added by the admin, as stored. */
export interface CustomFlightDef {
  flightNumber: string;
  airline: string;
  origin: string;
  destination: string;
  /** Local departure date, YYYY-MM-DD. */
  date: string;
  /** Local departure time, HH:MM. */
  departureTime: string;
  durationMinutes: number;
  aircraft: string;
  basePrice?: number;
  createdAt: number;
}

export function buildCustomFlight(d: CustomFlightDef): Flight {
  const a = AIRPORT_BY_CODE.get(d.origin)!;
  const b = AIRPORT_BY_CODE.get(d.destination)!;
  const [hh, mm] = d.departureTime.split(":").map(Number);
  const departureUtc = parseDate(d.date, "date") + (hh * 60 + mm) * MINUTE - a.utcOffset * HOUR;
  return {
    flightId: makeFlightId(d.flightNumber, d.origin, d.destination, d.date),
    flightNumber: d.flightNumber,
    airline: AIRLINE_BY_CODE.get(d.airline)!,
    origin: a,
    destination: b,
    date: d.date,
    departureUtc,
    arrivalUtc: departureUtc + d.durationMinutes * MINUTE,
    durationMinutes: d.durationMinutes,
    distanceKm: distanceKm(a, b),
    aircraft: d.aircraft,
    international: a.countryCode !== b.countryCode,
    baseLoad: 0,
    priceNoise: 1,
    custom: true,
    ...(d.basePrice ? { basePrice: d.basePrice } : {}),
  };
}

/** Block time the generator uses for a route, in minutes. */
export function defaultDurationMinutes(a: Airport, b: Airport): number {
  return round5((distanceKm(a, b) / 800) * 60 + 30);
}

export function distanceKm(a: Airport, b: Airport): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)));
}

/** Direct service exists: domestic routes touching a hub, or a Vietnamese gateway to/from abroad. */
export function routeExists(origin: string, destination: string): boolean {
  const a = AIRPORT_BY_CODE.get(origin);
  const b = AIRPORT_BY_CODE.get(destination);
  if (!a || !b || a.code === b.code) return false;
  if (distanceKm(a, b) < 120) return false;
  const aVN = a.countryCode === "VN";
  const bVN = b.countryCode === "VN";
  if (aVN && bVN) return HUBS.has(a.code) || HUBS.has(b.code);
  if (aVN !== bVN) return INTL_GATEWAYS.has(aVN ? a.code : b.code);
  return false;
}

const scheduleCache = new Map<string, ScheduledService[]>();

export function routeSchedule(origin: string, destination: string): ScheduledService[] {
  const key = `${origin}-${destination}`;
  const cached = scheduleCache.get(key);
  if (cached) return cached;
  const services: ScheduledService[] = [];
  if (routeExists(origin, destination)) {
    const a = AIRPORT_BY_CODE.get(origin)!;
    const b = AIRPORT_BY_CODE.get(destination)!;
    const dist = distanceKm(a, b);
    const international = a.countryCode !== b.countryCode;
    const bothHubs = HUBS.has(origin) && HUBS.has(destination);
    const trunk = bothHubs && (key === "HAN-SGN" || key === "SGN-HAN");
    for (const airline of AIRLINES) {
      const rand = seededRandom(`schedule:${airline.code}:${key}`);
      const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
      let count: number;
      if (international) {
        const vnSide = a.countryCode === "VN" ? origin : destination;
        if (airline.lowCost && dist > 3000) count = 0;
        else if (!HUBS.has(vnSide)) count = rand() < 0.5 ? 1 : 0;
        else count = airline.lowCost ? (rand() < 0.6 ? 1 : 0) : between(1, 2);
      } else if (trunk) count = airline.lowCost ? between(5, 6) : between(7, 9);
      else if (bothHubs) count = airline.lowCost ? between(2, 3) : between(3, 5);
      else count = airline.lowCost ? between(0, 2) : between(1, 3);
      if (count === 0) continue;

      const base = 100 + (hash32(`${airline.code}${key}`) % 440) * 2;
      const daily = count > 2 || rand() < 0.65;
      const days = daily ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4, 5, 6].filter(() => rand() < 0.6);
      const aircraft = !airline.lowCost && dist > 2500 ? "B789" : "A321";
      for (let i = 0; i < count; i++) {
        // Spread departures between 05:30 and 22:30 local time.
        const departureMinutes = round5(330 + (i + rand()) * (1020 / count));
        services.push({
          airline,
          flightNumber: `${airline.code}${base + i * 2}`,
          departureMinutes,
          daysOfWeek: days.length > 0 ? days : [1, 3, 5],
          aircraft,
        });
      }
    }
    services.sort((x, y) => x.departureMinutes - y.departureMinutes);
  }
  scheduleCache.set(key, services);
  return services;
}

export function peakFactor(date: string): { factor: number; name?: string } {
  const p = PEAK_PERIODS.find((p) => date >= p.from && date <= p.to);
  return p ? { factor: p.factor, name: p.name } : { factor: 1 };
}

export function makeFlightId(flightNumber: string, origin: string, destination: string, date: string): string {
  return `${flightNumber}-${origin}-${destination}-${date.replace(/-/g, "")}`;
}

export const FLIGHT_ID_RE = /^([A-Z]{2}\d{3,4})-([A-Z]{3})-([A-Z]{3})-(\d{4})(\d{2})(\d{2})$/;

/** All flights of a route on a local departure date. */
export function flightsOn(origin: string, destination: string, date: string): Flight[] {
  const dayMs = parseDate(date, "date");
  const weekday = new Date(dayMs).getUTCDay();
  const a = AIRPORT_BY_CODE.get(origin);
  const b = AIRPORT_BY_CODE.get(destination);
  if (!a || !b) return [];
  const dist = distanceKm(a, b);
  const international = a.countryCode !== b.countryCode;
  const durationMinutes = defaultDurationMinutes(a, b);
  const weekend = weekday === 0 || weekday === 5 || weekday === 6;
  const peak = peakFactor(date).factor;
  return routeSchedule(origin, destination)
    .filter((s) => s.daysOfWeek.includes(weekday))
    .map((s) => {
      const flightId = makeFlightId(s.flightNumber, origin, destination, date);
      const rand = seededRandom(`day:${flightId}`);
      const departureUtc = dayMs + s.departureMinutes * MINUTE - a.utcOffset * HOUR;
      const baseLoad = Math.min(0.95, 0.3 + rand() * 0.45 + (weekend ? 0.08 : 0) + (peak > 1.2 ? 0.15 : 0));
      return {
        flightId,
        flightNumber: s.flightNumber,
        airline: s.airline,
        origin: a,
        destination: b,
        date,
        departureUtc,
        arrivalUtc: departureUtc + durationMinutes * MINUTE,
        durationMinutes,
        distanceKm: dist,
        aircraft: s.aircraft,
        international,
        baseLoad,
        priceNoise: 0.94 + rand() * 0.12,
      };
    });
}

export function findFlight(flightId: string): Flight | undefined {
  const m = FLIGHT_ID_RE.exec(flightId.trim().toUpperCase());
  if (!m) return undefined;
  const date = `${m[4]}-${m[5]}-${m[6]}`;
  try {
    return flightsOn(m[2], m[3], date).find((f) => f.flightNumber === m[1]);
  } catch {
    return undefined;
  }
}

/** Finds flights by number on a local departure date (a number can serve one route only). */
export function findByFlightNumber(flightNumber: string, date: string): Flight[] {
  parseDate(date, "date");
  const number = flightNumber.replace(/\s+/g, "").toUpperCase();
  const result: Flight[] = [];
  for (const origin of AIRPORT_BY_CODE.keys()) {
    for (const destination of AIRPORT_BY_CODE.keys()) {
      if (!routeSchedule(origin, destination).some((s) => s.flightNumber === number)) continue;
      result.push(...flightsOn(origin, destination, date).filter((f) => f.flightNumber === number));
    }
  }
  return result;
}

export function aircraftOf(flight: Flight) {
  return AIRCRAFT[flight.aircraft];
}

export function nextDate(date: string, days: number): string {
  return formatDate(parseDate(date, "date") + days * DAY);
}
