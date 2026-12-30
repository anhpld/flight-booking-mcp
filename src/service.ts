import { createHash, randomInt } from "node:crypto";
import {
  AIRCRAFT,
  AIRLINE_BY_CODE,
  AIRPORTS,
  AIRPORT_BY_CODE,
  BAGGAGE_PACKAGES,
  FARE_FAMILIES,
  HUBS,
  INTL_GATEWAYS,
  SEAT_FEES,
  type Airport,
  type AircraftType,
  type Cabin,
  type FareCode,
} from "./data.js";
import {
  aircraftOf,
  buildCustomFlight,
  defaultDurationMinutes,
  findByFlightNumber,
  findFlight,
  flightsOn,
  makeFlightId,
  nextDate,
  peakFactor,
  routeExists,
  routeSchedule,
  type CustomFlightDef,
  type Flight,
} from "./flights.js";
import {
  BookingError,
  DAY,
  HOUR,
  MINUTE,
  ageOn,
  formatLocalTime,
  hash32,
  localDate,
  normalizeText,
  parseDate,
  roundMoney,
  seededRandom,
  shuffle,
  toTicketName,
} from "./util.js";
import { FileStorage, type Storage } from "./storage.js";

export type PassengerType = "ADT" | "CHD" | "INF";
export type Title = "MR" | "MRS" | "MS" | "MSTR" | "MISS";
export type BookingStatus = "CONFIRMED" | "CANCELLED";
/** Where a booking was made: the MCP agent or the customer web page. */
export type BookingChannel = "MCP" | "WEB";
export type FlightStatus = "SCHEDULED" | "BOARDING" | "DEPARTED" | "ARRIVED";
export type SortBy = "departure" | "price" | "duration";

export interface DocumentInput {
  type: "PASSPORT" | "NATIONAL_ID";
  number: string;
  expiryDate?: string;
  issuingCountry?: string;
}

export interface PassengerInput {
  type: PassengerType;
  title: Title;
  /** Full name as on the ID, family name first, e.g. "Nguyễn Văn An". */
  name: string;
  dateOfBirth: string;
  nationality?: string;
  document: DocumentInput;
  /** Extra checked baggage bought on every segment, kg (one of BAGGAGE_PACKAGES). */
  extraBaggageKg?: number;
  /** Seat per segment, in segment order; "" or missing = no seat chosen. */
  seats?: string[];
}

export interface CreateBookingInput {
  segments: { flightId: string; fareCode: FareCode }[];
  passengers: PassengerInput[];
  contact: { name?: string; email?: string; phone: string };
  idempotencyKey?: string;
  /** Validate everything and price it, but book nothing. */
  dryRun?: boolean;
}

export interface SearchInput {
  origin: string;
  destination: string;
  departureDate: string;
  returnDate?: string;
  adults?: number;
  children?: number;
  infants?: number;
  cabin?: Cabin;
  airline?: string;
  maxPricePerAdult?: number;
  sortBy?: SortBy;
}

export interface CustomFlightInput {
  airline: string;
  flightNumber: string;
  origin: string;
  destination: string;
  date: string;
  /** Local departure time, HH:MM. */
  departureTime: string;
  /** Default: computed from the distance. */
  durationMinutes?: number;
  /** A321, A20N or B789. Default: B789 for long full-service routes, else A321. */
  aircraft?: string;
  /** Base fare of the cheapest fare per adult, VND before tax. Default: the pricing formula. */
  basePrice?: number;
}

interface Passenger extends Omit<PassengerInput, "document" | "extraBaggageKg" | "seats"> {
  id: string;
  nationality: string;
  document?: DocumentInput;
}

interface FareLine {
  segmentId: string;
  passengerId: string;
  passengerType: PassengerType;
  baseFare: number;
  vat: number;
  airportFee: number;
  total: number;
}

interface SeatLine {
  passengerId: string;
  segmentId: string;
  seatNumber: string;
  fee: number;
}

interface BaggageLine {
  passengerId: string;
  segmentId: string;
  extraKg: number;
  fee: number;
}

interface Booking {
  pnr: string;
  status: BookingStatus;
  channel: BookingChannel;
  createdAt: number;
  updatedAt: number;
  cancelledAt?: number;
  cancelReason?: string;
  contact: { name?: string; email?: string; phone: string };
  passengers: Passenger[];
  segments: { segmentId: string; flightId: string; fareCode: FareCode; cabin: Cabin }[];
  fares: FareLine[];
  seats: SeatLine[];
  baggage: BaggageLine[];
  tickets: { passengerId: string; ticketNumber: string }[];
  refund?: { amount: number; createdAt: number; lines: RefundLine[] };
}

export type RefundRule = "DEPARTED" | "REFUNDABLE" | "NON_REFUNDABLE";

interface RefundLine {
  segmentId: string;
  passengerId: string;
  amount: number;
  ruleCode: RefundRule;
  rule: string;
}

/** Admin changes to any flight (generated or admin-added), keyed by flightId. */
interface FlightOverride {
  /** Local departure time, HH:MM, on the flight's date. */
  departureTime?: string;
  durationMinutes?: number;
  /** Seats the admin closed for sale. */
  blockedSeats?: string[];
}

interface State {
  bookings: Booking[];
  customFlights: CustomFlightDef[];
  flightOverrides: Record<string, FlightOverride>;
  idempotency: Record<string, string>;
  /** What each key booked, so a key is never replayed for a different request. Keys from older state files have none. */
  idempotencyFingerprint: Record<string, string>;
  ticketSeq: number;
}

interface SeatInfo {
  seat: string;
  row: number;
  letter: string;
  cabin: Cabin;
  position: "WINDOW" | "AISLE" | "MIDDLE";
  category: "STANDARD" | "PREFERRED" | "EXTRA_LEGROOM";
}

export interface ServiceOptions {
  /** Clock source (tests). */
  now?: () => number;
  /** Where bookings and admin changes are kept (file or S3); in-memory only when omitted. */
  storage?: Storage;
  /** Shorthand for storage: new FileStorage(dataFile). */
  dataFile?: string;
  /** A real booking on the MCP channel needs a dry run of the same input in the last 30 minutes. */
  requireDryRun?: boolean;
}

/** The part of a booking request that decides what is booked: the key and dryRun are not part of it. */
function requestFingerprint(input: CreateBookingInput): string {
  const text = stableJson({
    segments: (input.segments ?? []).map((s) => ({ flightId: s.flightId, fareCode: s.fareCode })),
    passengers: input.passengers,
    contact: input.contact,
  });
  return createHash("sha256").update(text).digest("hex");
}

const DRY_RUN_TTL_MS = 30 * 60_000;

/** JSON with sorted keys, so the same booking input always gives the same text. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const VN_OFFSET = 7;
const CHECKIN_CLOSE_MINUTES = 45;
const MAX_SEATED_PASSENGERS = 9;
const PNR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const NAME_RE = /^[A-Z][A-Z '\-]{0,59}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ADULT_TITLES: Title[] = ["MR", "MRS", "MS"];
const CHILD_TITLES: Title[] = ["MSTR", "MISS"];

const emptyState = (): State => ({ bookings: [], customFlights: [], flightOverrides: {}, idempotency: {}, idempotencyFingerprint: {}, ticketSeq: 0 });
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const iso = (ms: number) => new Date(ms).toISOString();
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export class BookingService {
  private state: State;
  private readonly clock: () => number;
  private readonly storage?: Storage;
  private readonly requireDryRun: boolean;
  private readonly dryRuns = new Map<string, number>();
  private readonly seatCache = new Map<string, SeatInfo[]>();
  private readonly baselineCache = new Map<string, Set<string>>();

  constructor(options: ServiceOptions = {}) {
    this.clock = options.now ?? Date.now;
    this.requireDryRun = options.requireDryRun ?? false;
    this.storage = options.storage ?? (options.dataFile ? new FileStorage(options.dataFile) : undefined);
    const saved = this.storage?.load() as Partial<State> | undefined;
    this.state = this.load(saved);
    this.state.bookings = this.state.bookings.filter((b) => b.segments.every((s) => this.findFlight(s.flightId)));
    // Create the data file at startup so it is visible before the first booking.
    if (saved === undefined) this.save();
  }

  now(): number {
    return this.clock();
  }

  // ---------------------------------------------------------------- reference

  listAirports(query?: string) {
    const q = query ? normalizeText(query) : "";
    const list = AIRPORTS.filter(
      (a) => !q || [a.code, a.city, a.name, a.country, ...(a.aliases ?? [])].some((x) => normalizeText(x).includes(q)),
    );
    return {
      count: list.length,
      airports: list.map((a) => ({
        code: a.code,
        name: a.name,
        city: a.city,
        country: a.country,
        utcOffset: a.utcOffset,
        domesticHub: HUBS.has(a.code),
        internationalGateway: INTL_GATEWAYS.has(a.code) || a.countryCode !== "VN",
        ...(list.length <= 3 ? { directDestinations: this.directDestinations(a.code) } : {}),
      })),
    };
  }

  getFareRules(fareCode?: FareCode) {
    const families = fareCode ? [FARE_FAMILIES[fareCode]] : Object.values(FARE_FAMILIES);
    return {
      currency: "VND",
      fareFamilies: families.map((f) => ({
        fareCode: f.code,
        name: f.name,
        cabin: f.cabin,
        description: f.description,
        carryOnKg: f.carryOnKg,
        checkedBaggageKg: f.checkedBaggageKg,
        refundable: f.refundable,
        refundFeePerPassengerPerSegment: f.refundFee,
        changeable: f.changeable,
        changeFee: f.changeFee,
        seatSelection: f.seatSelection,
        seatFees: SEAT_FEES[f.seatSelection],
        offeredBy: [...AIRLINE_BY_CODE.values()].filter((a) => a.fares.includes(f.code)).map((a) => a.code),
      })),
      airlines: [...AIRLINE_BY_CODE.values()].map((a) => ({ code: a.code, name: a.name, lowCost: a.lowCost, fares: a.fares })),
      extraBaggagePackages: BAGGAGE_PACKAGES,
      notes: [
        "Children (2-11) pay 75% of the adult base fare, infants (<2, on lap, no seat) 10%.",
        "Taxes: 10% VAT on the base fare + airport fee per segment (domestic 100,000; international 450,000; infants 0 / 150,000).",
        "Seat fees x1.5 and extra baggage x2 on international flights.",
        `Extra baggage packages (kg: VND per passenger per segment, domestic): ${Object.entries(BAGGAGE_PACKAGES).map(([kg, p]) => `${kg}: ${p}`).join(", ")}.`,
        "No payment is taken here: a booking is confirmed and ticketed as soon as it is created; the customer owes the total shown.",
        `Booking, seat and baggage changes close ${CHECKIN_CLOSE_MINUTES} minutes before departure.`,
        "Non-refundable fares return taxes and airport fees only. Seat and baggage fees are not refunded.",
      ],
    };
  }

  // ------------------------------------------------------------------ flights

  searchFlights(input: SearchInput) {
    const adults = input.adults ?? 1;
    const children = input.children ?? 0;
    const infants = input.infants ?? 0;
    this.validatePaxCounts(adults, children, infants);
    const origin = this.resolveAirport(input.origin, "origin");
    const destination = this.resolveAirport(input.destination, "destination");
    if (origin.code === destination.code) throw new BookingError("INVALID_ROUTE", "Origin and destination must differ.");
    this.validateTravelDate(input.departureDate, "departureDate");
    if (input.returnDate) {
      this.validateTravelDate(input.returnDate, "returnDate");
      if (input.returnDate < input.departureDate) {
        throw new BookingError("INVALID_DATE", "returnDate must be on or after departureDate.");
      }
    }
    if (input.airline && !AIRLINE_BY_CODE.has(input.airline.toUpperCase())) {
      throw new BookingError("UNKNOWN_AIRLINE", `Unknown airline "${input.airline}". Known: ${[...AIRLINE_BY_CODE.keys()].join(", ")}.`);
    }
    const pax = { adults, children, infants };
    const leg = (from: Airport, to: Airport, date: string) => this.searchLeg(from, to, date, pax, input);
    return {
      currency: "VND",
      passengers: pax,
      outbound: leg(origin, destination, input.departureDate),
      ...(input.returnDate ? { inbound: leg(destination, origin, input.returnDate) } : {}),
    };
  }

  getFlight(flightId: string, passengers?: { adults?: number; children?: number; infants?: number }) {
    const flight = this.requireFlight(flightId);
    const pax = { adults: passengers?.adults ?? 1, children: passengers?.children ?? 0, infants: passengers?.infants ?? 0 };
    this.validatePaxCounts(pax.adults, pax.children, pax.infants);
    return {
      currency: "VND",
      ...this.flightSummary(flight),
      distanceKm: flight.distanceKm,
      bookable: this.isBookable(flight),
      cabins: this.cabinsOf(flight),
      fares: this.fareOptions(flight, pax),
      extraBaggagePackages: {
        note: "Optional extra checked baggage on top of the fare allowance, VND per passenger for this flight.",
        prices: Object.fromEntries(Object.entries(BAGGAGE_PACKAGES).map(([kg, p]) => [`${kg}kg`, p * (flight.international ? 2 : 1)])),
      },
    };
  }

  getFlightStatus(flightNumber: string, date: string) {
    const flights = this.flightsByNumber(flightNumber, date);
    if (flights.length === 0) {
      throw new BookingError("FLIGHT_NOT_FOUND", `Flight ${flightNumber} does not operate on ${date} (local departure date).`);
    }
    return { flights: flights.map((f) => this.flightSummary(f)) };
  }

  getSeatMap(flightId: string) {
    const flight = this.requireFlight(flightId);
    const layout = aircraftOf(flight);
    const taken = this.occupiedSeats(flight);
    const seats = this.seatsOf(layout);
    return {
      flightId: flight.flightId,
      flightNumber: flight.flightNumber,
      aircraft: layout.name,
      currency: "VND",
      legend: "Each row lists its free and taken seat letters. Seat fees depend on the fare (see seatFeesByFare).",
      cabins: layout.cabins.map((c) => {
        const cabinSeats = seats.filter((s) => s.cabin === c.cabin);
        const rows: { row: number; category: string; available: string[]; occupied: string[] }[] = [];
        for (let r = c.firstRow; r <= c.lastRow; r++) {
          const inRow = cabinSeats.filter((s) => s.row === r);
          rows.push({
            row: r,
            category: inRow[0]?.category ?? "STANDARD",
            available: inRow.filter((s) => !taken.has(s.seat)).map((s) => s.letter),
            occupied: inRow.filter((s) => taken.has(s.seat)).map((s) => s.letter),
          });
        }
        const letters = c.blocks.join("");
        return {
          cabin: c.cabin,
          layout: c.blocks.join(" | "),
          windowLetters: [letters[0], letters[letters.length - 1]],
          aisleLetters: c.blocks.flatMap((b, i) => [i > 0 ? b[0] : "", i < c.blocks.length - 1 ? b[b.length - 1] : ""]).filter(Boolean),
          extraLegroomRows: c.extraLegroomRows,
          preferredRows: c.preferredRows,
          seatsAvailable: cabinSeats.filter((s) => !taken.has(s.seat)).length,
          seatFeesByFare: Object.fromEntries(
            flight.airline.fares
              .filter((code) => FARE_FAMILIES[code].cabin === c.cabin)
              .map((code) => [
                code,
                {
                  STANDARD: this.seatFee(flight, code, "STANDARD"),
                  PREFERRED: this.seatFee(flight, code, "PREFERRED"),
                  EXTRA_LEGROOM: this.seatFee(flight, code, "EXTRA_LEGROOM"),
                },
              ]),
          ),
          rows,
        };
      }),
    };
  }

  // ----------------------------------------------------------------- bookings

  createBooking(input: CreateBookingInput, channel: BookingChannel = "MCP") {
    if (input.idempotencyKey && !input.dryRun) {
      const pnr = this.state.idempotency[input.idempotencyKey];
      const existing = pnr && this.state.bookings.find((b) => b.pnr === pnr);
      if (existing) {
        const stored = this.state.idempotencyFingerprint[input.idempotencyKey];
        if (stored !== undefined && stored !== requestFingerprint(input)) {
          throw new BookingError(
            "IDEMPOTENCY_KEY_REUSED",
            "This idempotencyKey already booked a different request. Nothing was booked. Use a new idempotencyKey for every new booking.",
          );
        }
        return { ...this.bookingView(existing), idempotentReplay: true };
      }
    }
    if (!Array.isArray(input.segments) || input.segments.length < 1 || input.segments.length > 4) {
      throw new BookingError("INVALID_ITINERARY", "A booking needs 1 to 4 segments.");
    }
    if (!Array.isArray(input.passengers)) throw new BookingError("INVALID_PASSENGERS", "passengers must be a list.");
    const flights = input.segments.map((s) => this.requireFlight(s.flightId));
    if (new Set(flights.map((f) => f.flightId)).size !== flights.length) {
      throw new BookingError("INVALID_ITINERARY", "The same flight appears twice.");
    }
    for (let i = 1; i < flights.length; i++) {
      if (flights[i].departureUtc < flights[i - 1].arrivalUtc + 60 * MINUTE) {
        throw new BookingError(
          "INVALID_ITINERARY",
          `Segment ${i + 1} (${flights[i].flightId}) departs less than 60 minutes after segment ${i} arrives. List segments in travel order.`,
        );
      }
    }
    flights.forEach((f, i) => {
      if (!this.isBookable(f)) {
        throw new BookingError("FLIGHT_NOT_BOOKABLE", `Flight ${f.flightId} can no longer be booked (booking closes ${CHECKIN_CLOSE_MINUTES} min before departure).`);
      }
      const fareCode = input.segments[i].fareCode;
      if (!f.airline.fares.includes(fareCode) || this.capacity(f, FARE_FAMILIES[fareCode].cabin) === 0) {
        throw new BookingError("FARE_NOT_AVAILABLE", `${f.airline.name} does not sell ${fareCode} on ${f.flightId}. Offered: ${this.fareOptions(f, { adults: 1, children: 0, infants: 0 }).map((o) => o.fareCode).join(", ")}.`);
      }
    });

    const passengers = this.validatePassengers(input.passengers, flights);
    const contact = this.validateContact(input.contact);
    const seated = passengers.filter((p) => p.type !== "INF").length;

    flights.forEach((f, i) => {
      const fareCode = input.segments[i].fareCode;
      const option = this.fareOptions(f, this.paxCounts(passengers)).find((o) => o.fareCode === fareCode);
      if (!option?.available) {
        throw new BookingError("SOLD_OUT", `${fareCode} on ${f.flightId} does not have ${seated} seat(s) left. Search again for another fare or flight.`, {
          seatsLeft: this.availableSeats(f, FARE_FAMILIES[fareCode].cabin),
        });
      }
    });

    const now = this.now();
    const segments = flights.map((f, i) => ({
      segmentId: `S${i + 1}`,
      flightId: f.flightId,
      fareCode: input.segments[i].fareCode,
      cabin: FARE_FAMILIES[input.segments[i].fareCode].cabin,
    }));
    const booking: Booking = {
      pnr: this.newPnr(),
      status: "CONFIRMED",
      channel,
      createdAt: now,
      updatedAt: now,
      contact,
      passengers,
      segments,
      fares: segments.flatMap((s, i) =>
        passengers.map((p) => ({ segmentId: s.segmentId, passengerId: p.id, passengerType: p.type, ...this.quote(flights[i], s.fareCode, p.type) })),
      ),
      seats: [],
      baggage: [],
      tickets: [],
    };

    // Seats and extra baggage asked for at booking time: validated before anything is stored.
    const seatRequests = input.passengers.flatMap((p, i) => {
      const seats = p.seats ?? [];
      if (seats.length > segments.length) {
        throw new BookingError("INVALID_SEAT", `P${i + 1}: seats has ${seats.length} entries but the booking has ${segments.length} segment(s).`);
      }
      return seats.flatMap((seatNumber, j) => (seatNumber?.trim() ? [{ passengerId: `P${i + 1}`, segmentId: `S${j + 1}`, seatNumber }] : []));
    });
    const baggageRequests = input.passengers.flatMap((p, i) =>
      p.extraBaggageKg ? segments.map((s) => ({ passengerId: `P${i + 1}`, segmentId: s.segmentId, extraKg: p.extraBaggageKg! })) : [],
    );
    booking.seats = seatRequests.length ? this.planSeats(booking, seatRequests) : [];
    booking.baggage = baggageRequests.length ? this.planBaggage(booking, baggageRequests).filter((b) => b.extraKg > 0) : [];
    const fingerprint = stableJson({
      segments: segments.map((s) => ({ flightId: s.flightId, fareCode: s.fareCode })),
      passengers: booking.passengers,
      contact: booking.contact,
      seats: booking.seats,
      baggage: booking.baggage,
    });
    if (this.requireDryRun && channel === "MCP") {
      for (const [key, at] of this.dryRuns) if (now - at > DRY_RUN_TTL_MS) this.dryRuns.delete(key);
      if (input.dryRun) this.dryRuns.set(fingerprint, now);
      else if (!this.dryRuns.delete(fingerprint)) {
        throw new BookingError(
          "DRY_RUN_REQUIRED",
          "Nothing was booked. Call create_booking with this same input and dryRun true first, read the passengers, flights and total to the customer, and book for real only after an explicit yes.",
        );
      }
    }
    if (input.dryRun) {
      // Everything passed: show the exact price without storing anything or issuing tickets.
      const { pnr: _pnr, status: _status, createdAt: _c, nextActions: _n, ...preview } = this.bookingView(booking);
      return {
        dryRun: true,
        valid: true,
        ...preview,
        nextActions: ["Read this summary and total to the customer. After an explicit yes, call create_booking again with the same input and dryRun false."],
      };
    }

    const prefix = flights[0].airline.ticketPrefix;
    booking.tickets = passengers.map((p) => ({
      passengerId: p.id,
      ticketNumber: `${prefix}${String(2_400_000_000 + ++this.state.ticketSeq).padStart(10, "0")}`,
    }));
    this.state.bookings.push(booking);
    if (input.idempotencyKey) {
      this.state.idempotency[input.idempotencyKey] = booking.pnr;
      this.state.idempotencyFingerprint[input.idempotencyKey] = requestFingerprint(input);
    }
    this.save();
    return this.bookingView(booking);
  }

  getBooking(pnr: string, name: string) {
    return this.bookingView(this.requireBooking(pnr, name));
  }

  selectSeats(pnr: string, name: string, requests: { passengerId: string; segmentId: string; seatNumber: string }[]) {
    const booking = this.requireBooking(pnr, name);
    this.requireActive(booking);
    if (requests.length === 0) throw new BookingError("INVALID_REQUEST", "No seats given.");
    for (const c of this.planSeats(booking, requests)) {
      booking.seats = booking.seats.filter((s) => !(s.passengerId === c.passengerId && s.segmentId === c.segmentId));
      booking.seats.push(c);
    }
    booking.updatedAt = this.now();
    this.save();
    return this.bookingView(booking);
  }

  addBaggage(pnr: string, name: string, items: { passengerId: string; segmentId: string; extraKg: number }[]) {
    const booking = this.requireBooking(pnr, name);
    this.requireActive(booking);
    if (items.length === 0) throw new BookingError("INVALID_REQUEST", "No baggage items given.");
    for (const c of this.planBaggage(booking, items)) {
      booking.baggage = booking.baggage.filter((b) => !(b.passengerId === c.passengerId && b.segmentId === c.segmentId));
      if (c.extraKg > 0) booking.baggage.push(c);
    }
    booking.updatedAt = this.now();
    this.save();
    return this.bookingView(booking);
  }

  cancelBooking(pnr: string, name: string, reason?: string) {
    const booking = this.requireBooking(pnr, name);
    if (booking.status === "CANCELLED") throw new BookingError("ALREADY_CANCELLED", `Booking ${booking.pnr} is already cancelled.`);
    const now = this.now();
    const lines: RefundLine[] = [];
    for (const segment of booking.segments) {
      const flight = this.requireFlight(segment.flightId);
      const fare = FARE_FAMILIES[segment.fareCode];
      for (const p of booking.passengers) {
        const line = booking.fares.find((f) => f.segmentId === segment.segmentId && f.passengerId === p.id)!;
        let amount: number;
        let rule: string;
        let ruleCode: RefundRule;
        if (now >= flight.departureUtc) {
          amount = 0;
          ruleCode = "DEPARTED";
          rule = "Segment already departed: no refund.";
        } else if (fare.refundable) {
          const fee = p.type === "INF" ? 0 : fare.refundFee;
          amount = Math.max(0, line.total - fee);
          ruleCode = "REFUNDABLE";
          rule = `${fare.name} is refundable minus a ${fee} VND fee; seat and baggage fees are not refunded.`;
        } else {
          amount = line.vat + line.airportFee;
          ruleCode = "NON_REFUNDABLE";
          rule = `${fare.name} is non-refundable: only taxes and airport fees are returned.`;
        }
        lines.push({ segmentId: segment.segmentId, passengerId: p.id, amount, ruleCode, rule });
      }
    }
    booking.refund = { amount: sum(lines.map((l) => l.amount)), createdAt: now, lines };
    booking.status = "CANCELLED";
    booking.cancelledAt = now;
    booking.cancelReason = reason;
    booking.updatedAt = now;
    this.save();
    return this.bookingView(booking);
  }

  // -------------------------------------------------------------------- admin

  adminListBookings(filter: { status?: BookingStatus; flightId?: string; query?: string; limit?: number; offset?: number }) {
    const q = filter.query ? normalizeText(filter.query) : "";
    const flightId = filter.flightId?.toUpperCase();
    const matches = this.state.bookings
      .filter((b) => !filter.status || b.status === filter.status)
      .filter((b) => !flightId || b.segments.some((s) => s.flightId === flightId))
      .filter(
        (b) =>
          !q ||
          normalizeText(b.pnr) === q ||
          normalizeText(b.contact.email ?? "").includes(q) ||
          b.contact.phone.includes(q) ||
          b.passengers.some((p) => normalizeText(p.name).includes(q)),
      )
      .sort((a, b) => b.createdAt - a.createdAt);
    const offset = filter.offset ?? 0;
    const limit = Math.min(filter.limit ?? 20, 100);
    return {
      total: matches.length,
      offset,
      limit,
      bookings: matches.slice(offset, offset + limit).map((b) => {
        const t = this.totals(b);
        return {
          pnr: b.pnr,
          status: b.status,
          channel: b.channel,
          createdAt: iso(b.createdAt),
          contact: b.contact,
          passengers: b.passengers.map((p) => `${p.name} (${p.type})`),
          segments: b.segments.map((s) => s.flightId),
          total: t.total,
          refunded: t.refunded,
        };
      }),
    };
  }

  adminGetBooking(pnr: string) {
    return this.bookingView(this.requireBooking(pnr));
  }

  /** Seat map plus who sits where (confirmed bookings only; baseline load has no names) and the seats the admin blocked. */
  adminSeatMap(flightId: string) {
    const map = this.getSeatMap(flightId);
    const blockedSeats = this.state.flightOverrides[map.flightId]?.blockedSeats ?? [];
    const occupants = this.activeBookings().flatMap((b) => {
      const seg = b.segments.find((s) => s.flightId === map.flightId);
      if (!seg) return [];
      return b.seats
        .filter((x) => x.segmentId === seg.segmentId)
        .map((x) => {
          const p = b.passengers.find((q) => q.id === x.passengerId)!;
          return { seatNumber: x.seatNumber, pnr: b.pnr, passenger: p.name };
        });
    });
    return { ...map, occupants, blockedSeats };
  }

  /** Changes the departure time and/or duration of any flight. The date and route stay (they make the flightId). */
  adminUpdateFlight(flightId: string, input: { departureTime?: string; durationMinutes?: number }) {
    const flight = this.requireFlight(flightId);
    if (this.statusOf(flight) !== "SCHEDULED") throw new BookingError("FLIGHT_DEPARTED", `Flight ${flight.flightId} is boarding or has departed.`);
    if (input.departureTime === undefined && input.durationMinutes === undefined) {
      throw new BookingError("INVALID_REQUEST", "Give departureTime (HH:MM) and/or durationMinutes.");
    }
    if (input.departureTime !== undefined && !TIME_RE.test(input.departureTime)) {
      throw new BookingError("INVALID_TIME", "departureTime must be HH:MM (24h, local time at the origin).");
    }
    const d = input.durationMinutes;
    if (d !== undefined && (!Number.isInteger(d) || d < 20 || d > 1200)) {
      throw new BookingError("INVALID_REQUEST", "durationMinutes must be a whole number between 20 and 1200.");
    }
    const o = { ...this.state.flightOverrides[flight.flightId] };
    if (input.departureTime !== undefined) o.departureTime = input.departureTime;
    if (d !== undefined) o.durationMinutes = d;
    const updated = this.applyOverride(flight, o);
    if (updated.departureUtc <= this.now()) throw new BookingError("INVALID_TIME", "The new departure time has already passed.");
    this.state.flightOverrides[flight.flightId] = o;
    this.save();
    return this.adminFlightRow(updated);
  }

  /** Closes (blocked: true) or reopens one seat. Seats already taken cannot be blocked. */
  adminSetSeatBlocked(flightId: string, seatNumber: string, blocked: boolean) {
    const flight = this.requireFlight(flightId);
    const seat = seatNumber.trim().toUpperCase();
    if (!this.seatsOf(aircraftOf(flight)).some((s) => s.seat === seat)) {
      throw new BookingError("INVALID_SEAT", `Seat ${seat} does not exist on ${flight.flightNumber} (${aircraftOf(flight).name}).`);
    }
    const o = { ...this.state.flightOverrides[flight.flightId] };
    const list = new Set(o.blockedSeats ?? []);
    if (blocked && !list.has(seat)) {
      if (this.occupiedSeats(flight).has(seat)) throw new BookingError("SEAT_TAKEN", `Seat ${seat} is already taken.`);
      list.add(seat);
    } else if (!blocked) list.delete(seat);
    o.blockedSeats = [...list].sort();
    this.state.flightOverrides[flight.flightId] = o;
    this.save();
    return this.adminSeatMap(flight.flightId);
  }

  adminCancelBooking(pnr: string, reason?: string) {
    const b = this.requireBooking(pnr);
    return this.cancelBooking(b.pnr, b.passengers[0].name, reason ?? "Cancelled by admin");
  }

  /** Flights of a route on a date (generated and admin-added) that can still be booked. */
  adminListFlights(origin: string, destination: string, date: string) {
    const from = this.resolveAirport(origin, "origin");
    const to = this.resolveAirport(destination, "destination");
    parseDate(date, "date");
    return {
      origin: from.code,
      destination: to.code,
      date,
      routeExists: this.routeExists(from.code, to.code),
      flights: this.flightsOn(from.code, to.code, date).filter((f) => this.isBookable(f)).map((f) => this.adminFlightRow(f)),
    };
  }

  adminCreateFlight(input: CustomFlightInput) {
    const airline = AIRLINE_BY_CODE.get(String(input.airline ?? "").trim().toUpperCase());
    if (!airline) throw new BookingError("UNKNOWN_AIRLINE", `Unknown airline "${input.airline}". Known: ${[...AIRLINE_BY_CODE.keys()].join(", ")}.`);
    let flightNumber = String(input.flightNumber ?? "").replace(/\s+/g, "").toUpperCase();
    if (/^\d{3,4}$/.test(flightNumber)) flightNumber = airline.code + flightNumber;
    if (!/^[A-Z]{2}\d{3,4}$/.test(flightNumber) || !flightNumber.startsWith(airline.code)) {
      throw new BookingError("INVALID_FLIGHT_NUMBER", `Flight number must be ${airline.code} followed by 3-4 digits, e.g. ${airline.code}1234.`);
    }
    const origin = this.resolveAirport(String(input.origin ?? ""), "origin");
    const destination = this.resolveAirport(String(input.destination ?? ""), "destination");
    if (origin.code === destination.code) throw new BookingError("INVALID_ROUTE", "Origin and destination must differ.");
    this.validateTravelDate(input.date, "date");
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.departureTime ?? "")) {
      throw new BookingError("INVALID_TIME", "departureTime must be HH:MM (24h, local time at the origin).");
    }
    const durationMinutes = input.durationMinutes ?? defaultDurationMinutes(origin, destination);
    if (!Number.isInteger(durationMinutes) || durationMinutes < 20 || durationMinutes > 1200) {
      throw new BookingError("INVALID_REQUEST", "durationMinutes must be a whole number between 20 and 1200.");
    }
    const far = defaultDurationMinutes(origin, destination) > 220;
    const aircraft = (input.aircraft || (!airline.lowCost && far ? "B789" : "A321")).toUpperCase();
    if (!AIRCRAFT[aircraft]) throw new BookingError("INVALID_REQUEST", `aircraft must be one of ${Object.keys(AIRCRAFT).join(", ")}.`);
    if (input.basePrice !== undefined && (!Number.isInteger(input.basePrice) || input.basePrice < 50_000 || input.basePrice > 100_000_000)) {
      throw new BookingError("INVALID_REQUEST", "basePrice must be a whole number of VND between 50,000 and 100,000,000.");
    }
    const flightId = makeFlightId(flightNumber, origin.code, destination.code, input.date);
    if (this.findFlight(flightId) || this.flightsByNumber(flightNumber, input.date).length > 0) {
      throw new BookingError("FLIGHT_EXISTS", `Flight ${flightNumber} already operates on ${input.date}. Choose another flight number.`);
    }
    const def: CustomFlightDef = {
      flightNumber,
      airline: airline.code,
      origin: origin.code,
      destination: destination.code,
      date: input.date,
      departureTime: input.departureTime,
      durationMinutes,
      aircraft,
      ...(input.basePrice ? { basePrice: input.basePrice } : {}),
      createdAt: this.now(),
    };
    const flight = buildCustomFlight(def);
    if (flight.departureUtc - CHECKIN_CLOSE_MINUTES * MINUTE <= this.now()) {
      throw new BookingError("INVALID_TIME", "The departure time has already passed (or is less than 45 minutes away).");
    }
    this.state.customFlights.push(def);
    this.save();
    return this.adminFlightRow(flight);
  }

  adminDeleteFlight(flightId: string) {
    const id = flightId.trim().toUpperCase();
    const index = this.state.customFlights.findIndex((d) => makeFlightId(d.flightNumber, d.origin, d.destination, d.date) === id);
    if (index < 0) {
      if (findFlight(id)) throw new BookingError("NOT_DELETABLE", "Generated flights cannot be deleted, only flights added by the admin.");
      throw new BookingError("FLIGHT_NOT_FOUND", `No flight with id "${flightId}".`);
    }
    const used = this.state.bookings.filter((b) => b.segments.some((s) => s.flightId === id));
    if (used.length > 0) {
      throw new BookingError("FLIGHT_HAS_BOOKINGS", `Flight ${id} has bookings (${used.map((b) => b.pnr).join(", ")}) and cannot be deleted.`);
    }
    this.state.customFlights.splice(index, 1);
    delete this.state.flightOverrides[id];
    this.save();
    return { deleted: id };
  }

  adminReset() {
    const removed = { bookingsRemoved: this.state.bookings.length, flightsRemoved: this.state.customFlights.length };
    this.state = emptyState();
    this.save();
    return { reset: true, ...removed };
  }

  private adminFlightRow(f: Flight) {
    const active = this.activeBookings().filter((b) => b.segments.some((s) => s.flightId === f.flightId));
    const fares = this.fareOptions(f, { adults: 1, children: 0, infants: 0 });
    const available = fares.filter((o) => o.available);
    const o = this.state.flightOverrides[f.flightId];
    return {
      ...this.flightSummary(f),
      custom: f.custom === true,
      timeChanged: o?.departureTime !== undefined || o?.durationMinutes !== undefined,
      blockedSeats: o?.blockedSeats?.length ?? 0,
      bookable: this.isBookable(f),
      cabins: this.cabinsOf(f),
      lowestPricePerAdult: available.length ? Math.min(...available.map((o) => o.pricePerAdult)) : null,
      fares: fares.map((o) => ({ fareCode: o.fareCode, fareName: o.fareName, cabin: o.cabin, available: o.available, seatsLeft: o.seatsLeft, pricePerAdult: o.pricePerAdult, checkedBaggageKg: o.checkedBaggageKg })),
      bookings: active.map((b) => b.pnr),
      passengers: sum(active.map((b) => b.passengers.length)),
    };
  }

  // ------------------------------------------------------------ flight lookup

  private flightsOn(origin: string, destination: string, date: string): Flight[] {
    const custom = this.state.customFlights
      .filter((d) => d.origin === origin && d.destination === destination && d.date === date)
      .map(buildCustomFlight);
    return [...flightsOn(origin, destination, date), ...custom].map((f) => this.applyOverride(f)).sort((a, b) => a.departureUtc - b.departureUtc);
  }

  private findFlight(flightId: string): Flight | undefined {
    const id = flightId.trim().toUpperCase();
    const def = this.state.customFlights.find((d) => makeFlightId(d.flightNumber, d.origin, d.destination, d.date) === id);
    const f = def ? buildCustomFlight(def) : findFlight(id);
    return f && this.applyOverride(f);
  }

  private flightsByNumber(flightNumber: string, date: string): Flight[] {
    const number = flightNumber.replace(/\s+/g, "").toUpperCase();
    const custom = this.state.customFlights.filter((d) => d.flightNumber === number && d.date === date).map(buildCustomFlight);
    return [...findByFlightNumber(number, date), ...custom].map((f) => this.applyOverride(f));
  }

  /** Applies the admin's time change, if any (the given override, or the stored one). */
  private applyOverride(f: Flight, o = this.state.flightOverrides[f.flightId]): Flight {
    if (!o || (o.departureTime === undefined && o.durationMinutes === undefined)) return f;
    let departureUtc = f.departureUtc;
    if (o.departureTime) {
      const [hh, mm] = o.departureTime.split(":").map(Number);
      departureUtc = parseDate(f.date, "date") + (hh * 60 + mm) * MINUTE - f.origin.utcOffset * HOUR;
    }
    const durationMinutes = o.durationMinutes ?? f.durationMinutes;
    return { ...f, departureUtc, durationMinutes, arrivalUtc: departureUtc + durationMinutes * MINUTE };
  }

  private routeExists(origin: string, destination: string): boolean {
    return routeExists(origin, destination) || this.state.customFlights.some((d) => d.origin === origin && d.destination === destination);
  }

  // ------------------------------------------------------------------ helpers

  private searchLeg(
    from: Airport,
    to: Airport,
    date: string,
    pax: { adults: number; children: number; infants: number },
    input: SearchInput,
  ) {
    const airline = input.airline?.toUpperCase();
    const leg = (d: string) =>
      this.flightsOn(from.code, to.code, d)
        .filter((f) => this.isBookable(f))
        .filter((f) => !airline || f.airline.code === airline);
    const flights = leg(date)
      .map((f) => {
        const fares = this.fareOptions(f, pax).filter((o) => !input.cabin || o.cabin === input.cabin);
        const cheapest = fares.filter((o) => o.available).map((o) => o.pricePerAdult);
        return { flight: f, fares, lowest: cheapest.length ? Math.min(...cheapest) : undefined };
      })
      .filter((x) => x.fares.length > 0)
      .filter((x) => input.maxPricePerAdult === undefined || (x.lowest !== undefined && x.lowest <= input.maxPricePerAdult));
    const sortBy = input.sortBy ?? "departure";
    flights.sort((a, b) =>
      sortBy === "price"
        ? (a.lowest ?? Infinity) - (b.lowest ?? Infinity)
        : sortBy === "duration"
          ? a.flight.durationMinutes - b.flight.durationMinutes || a.flight.departureUtc - b.flight.departureUtc
          : a.flight.departureUtc - b.flight.departureUtc,
    );
    const result: Record<string, unknown> = {
      origin: from.code,
      destination: to.code,
      date,
      ...(peakFactor(date).name ? { peakPeriod: peakFactor(date).name } : {}),
      count: flights.length,
      flights: flights.map((x) => ({ ...this.flightSummary(x.flight), lowestPricePerAdult: x.lowest ?? null, fares: x.fares })),
    };
    if (flights.length === 0) {
      if (!this.routeExists(from.code, to.code)) {
        result.message =
          `No direct flights between ${from.code} and ${to.code}. Domestic routes go through HAN, SGN or DAD; ` +
          `international flights use ${[...INTL_GATEWAYS].join(", ")}. Search each leg separately (e.g. ${from.code}→SGN, then SGN→${to.code}).`;
      } else {
        const alternatives: string[] = [];
        for (let i = 1; i <= 14 && alternatives.length < 3; i++) {
          const d = nextDate(date, i);
          if (d > this.maxTravelDate()) break;
          if (leg(d).length > 0) alternatives.push(d);
        }
        result.message = "No bookable flights matching the criteria on this date.";
        result.alternativeDates = alternatives;
      }
    }
    return result;
  }

  private flightSummary(f: Flight) {
    const status = this.statusOf(f);
    const nearDeparture = f.departureUtc - this.now() < DAY;
    return {
      flightId: f.flightId,
      flightNumber: f.flightNumber,
      airline: { code: f.airline.code, name: f.airline.name },
      aircraft: aircraftOf(f).name,
      origin: { code: f.origin.code, city: f.origin.city, airport: f.origin.name },
      destination: { code: f.destination.code, city: f.destination.city, airport: f.destination.name },
      departureTime: formatLocalTime(f.departureUtc, f.origin.utcOffset),
      arrivalTime: formatLocalTime(f.arrivalUtc, f.destination.utcOffset),
      durationMinutes: f.durationMinutes,
      stops: 0,
      international: f.international,
      status,
      ...(nearDeparture ? { gate: String(1 + (hash32(f.flightId) % 30)) } : {}),
    };
  }

  private statusOf(f: Flight): FlightStatus {
    const now = this.now();
    return now >= f.arrivalUtc ? "ARRIVED" : now >= f.departureUtc ? "DEPARTED" : now >= f.departureUtc - 40 * MINUTE ? "BOARDING" : "SCHEDULED";
  }

  private isBookable(f: Flight): boolean {
    return this.now() < f.departureUtc - CHECKIN_CLOSE_MINUTES * MINUTE;
  }

  private cabinsOf(f: Flight) {
    return aircraftOf(f).cabins.map((c) => ({
      cabin: c.cabin,
      capacity: this.capacity(f, c.cabin),
      seatsAvailable: this.availableSeats(f, c.cabin),
    }));
  }

  private fareOptions(f: Flight, pax: { adults: number; children: number; infants: number }) {
    const seatsNeeded = pax.adults + pax.children;
    return f.airline.fares
      .filter((code) => this.capacity(f, FARE_FAMILIES[code].cabin) > 0)
      .map((code) => {
        const fare = FARE_FAMILIES[code];
        const capacity = this.capacity(f, fare.cabin);
        const seatsLeft = this.availableSeats(f, fare.cabin);
        // The cheapest bucket closes when the cabin is nearly full.
        const liteClosed = code === "ECO" && (capacity - seatsLeft + seatsNeeded) / capacity > 0.9;
        const adult = this.quote(f, code, "ADT");
        const child = this.quote(f, code, "CHD");
        const infant = this.quote(f, code, "INF");
        return {
          fareCode: code,
          fareName: fare.name,
          cabin: fare.cabin,
          available: !liteClosed && seatsLeft >= seatsNeeded,
          seatsLeft: liteClosed ? 0 : seatsLeft,
          pricePerAdult: adult.total,
          priceBreakdown: { adult, ...(pax.children ? { child } : {}), ...(pax.infants ? { infant } : {}) },
          totalPrice: adult.total * pax.adults + child.total * pax.children + infant.total * pax.infants,
          carryOnKg: fare.carryOnKg,
          checkedBaggageKg: fare.checkedBaggageKg,
          refundable: fare.refundable,
          refundFee: fare.refundFee,
          changeFee: fare.changeFee,
          seatSelection: fare.seatSelection,
        };
      });
  }

  private quote(f: Flight, code: FareCode, type: PassengerType) {
    const fare = FARE_FAMILIES[code];
    let adultBase: number;
    if (f.basePrice) {
      adultBase = roundMoney(f.basePrice * fare.priceFactor);
    } else {
      let base = f.international ? 1_200_000 + f.distanceKm * 1_000 : 400_000 + f.distanceKm * 1_100;
      if (f.airline.lowCost) base *= 0.72;
      const hour = Math.floor(((f.departureUtc + f.origin.utcOffset * HOUR) % DAY) / HOUR);
      const timeOfDay = (hour >= 6 && hour < 9) || (hour >= 17 && hour < 20) ? 1.12 : hour >= 22 || hour < 6 ? 0.85 : 1;
      const daysUntil = (f.departureUtc - this.now()) / DAY;
      const advance = daysUntil <= 3 ? 1.6 : daysUntil <= 7 ? 1.3 : daysUntil <= 14 ? 1.12 : daysUntil >= 45 ? 0.9 : 1;
      const weekday = new Date(parseDate(f.date, "date")).getUTCDay();
      const weekend = weekday === 5 || weekday === 0 ? 1.08 : 1;
      const demand = 0.9 + f.baseLoad * 0.3;
      adultBase = roundMoney(base * timeOfDay * advance * weekend * peakFactor(f.date).factor * demand * f.priceNoise * fare.priceFactor);
    }
    const baseFare = type === "ADT" ? adultBase : type === "CHD" ? roundMoney(adultBase * 0.75) : Math.max(100_000, roundMoney(adultBase * 0.1));
    const vat = roundMoney(baseFare * 0.1);
    const airportFee = f.international ? (type === "INF" ? 150_000 : 450_000) : type === "INF" ? 0 : 100_000;
    return { baseFare, vat, airportFee, total: baseFare + vat + airportFee };
  }

  /** Validates seat requests against the booking and the flights; returns the seat lines without storing them. */
  private planSeats(booking: Booking, requests: { passengerId: string; segmentId: string; seatNumber: string }[]): SeatLine[] {
    const planned = new Set<string>();
    return requests.map((r) => {
      const passenger = this.requirePassenger(booking, r.passengerId);
      const segment = this.requireSegment(booking, r.segmentId);
      const flight = this.requireFlight(segment.flightId);
      if (!this.isBookable(flight)) throw new BookingError("FLIGHT_NOT_BOOKABLE", `Seat selection for ${flight.flightId} is closed.`);
      if (passenger.type === "INF") throw new BookingError("INFANT_NO_SEAT", `${passenger.id} is an infant and travels on an adult's lap.`);
      const seatNumber = r.seatNumber.trim().toUpperCase();
      const seat = this.seatsOf(aircraftOf(flight)).find((s) => s.seat === seatNumber);
      if (!seat) throw new BookingError("INVALID_SEAT", `Seat ${seatNumber} does not exist on ${flight.flightNumber} (${aircraftOf(flight).name}).`);
      if (seat.cabin !== segment.cabin) {
        throw new BookingError("WRONG_CABIN", `Seat ${seatNumber} is in ${seat.cabin}, but the fare ${segment.fareCode} is ${segment.cabin}.`);
      }
      if (seat.category === "EXTRA_LEGROOM" && passenger.type === "CHD") {
        throw new BookingError("SEAT_RESTRICTED", `Children cannot sit in exit/bulkhead row ${seat.row}.`);
      }
      const taken = this.occupiedSeats(flight, booking.pnr);
      const ownOther = booking.seats.find((s) => s.segmentId === segment.segmentId && s.seatNumber === seatNumber && s.passengerId !== passenger.id);
      const key = `${segment.segmentId}:${seatNumber}`;
      if (taken.has(seatNumber) || (ownOther && !requests.some((x) => x.passengerId === ownOther.passengerId && x.segmentId === segment.segmentId)) || planned.has(key)) {
        throw new BookingError("SEAT_TAKEN", `Seat ${seatNumber} on ${flight.flightNumber} is not available. Call get_seat_map for free seats.`);
      }
      planned.add(key);
      return { passengerId: passenger.id, segmentId: segment.segmentId, seatNumber, fee: this.seatFee(flight, segment.fareCode, seat.category) };
    });
  }

  /** Validates extra baggage requests; extraKg 0 means remove. */
  private planBaggage(booking: Booking, items: { passengerId: string; segmentId: string; extraKg: number }[]): BaggageLine[] {
    return items.map((item) => {
      const passenger = this.requirePassenger(booking, item.passengerId);
      const segment = this.requireSegment(booking, item.segmentId);
      const flight = this.requireFlight(segment.flightId);
      if (!this.isBookable(flight)) throw new BookingError("FLIGHT_NOT_BOOKABLE", `Baggage changes for ${flight.flightId} are closed.`);
      if (item.extraKg === 0) return { passengerId: passenger.id, segmentId: segment.segmentId, extraKg: 0, fee: 0 };
      const price = BAGGAGE_PACKAGES[item.extraKg];
      if (price === undefined) {
        throw new BookingError("INVALID_BAGGAGE", `extraKg must be one of ${Object.keys(BAGGAGE_PACKAGES).join(", ")} (or 0 for none).`);
      }
      return { passengerId: passenger.id, segmentId: segment.segmentId, extraKg: item.extraKg, fee: price * (flight.international ? 2 : 1) };
    });
  }

  private seatFee(f: Flight, code: FareCode, category: SeatInfo["category"]): number {
    const policy = FARE_FAMILIES[code].seatSelection;
    const key = category === "EXTRA_LEGROOM" ? "extraLegroom" : category === "PREFERRED" ? "preferred" : "standard";
    return roundMoney(SEAT_FEES[policy][key] * (f.international ? 1.5 : 1));
  }

  private seatsOf(aircraft: AircraftType): SeatInfo[] {
    const cached = this.seatCache.get(aircraft.code);
    if (cached) return cached;
    const seats: SeatInfo[] = [];
    for (const c of aircraft.cabins) {
      const letters = c.blocks.join("");
      const aisle = new Set(c.blocks.flatMap((b, i) => [i > 0 ? b[0] : "", i < c.blocks.length - 1 ? b[b.length - 1] : ""]));
      for (let row = c.firstRow; row <= c.lastRow; row++) {
        for (const letter of letters) {
          seats.push({
            seat: `${row}${letter}`,
            row,
            letter,
            cabin: c.cabin,
            position: letter === letters[0] || letter === letters[letters.length - 1] ? "WINDOW" : aisle.has(letter) ? "AISLE" : "MIDDLE",
            category: c.extraLegroomRows.includes(row) ? "EXTRA_LEGROOM" : c.preferredRows.includes(row) ? "PREFERRED" : "STANDARD",
          });
        }
      }
    }
    this.seatCache.set(aircraft.code, seats);
    return seats;
  }

  /** Seats sold to mock "other" customers: fixed per flight (none on admin-added flights). */
  private baselineOccupied(f: Flight): Set<string> {
    const cached = this.baselineCache.get(f.flightId);
    if (cached) return cached;
    const taken = new Set<string>();
    const all = this.seatsOf(aircraftOf(f));
    for (const cabin of ["ECONOMY", "BUSINESS"] as const) {
      const seats = all.filter((s) => s.cabin === cabin);
      const load = cabin === "BUSINESS" ? f.baseLoad * 0.8 : f.baseLoad;
      shuffle(seats, seededRandom(`seats:${f.flightId}:${cabin}`))
        .slice(0, Math.round(seats.length * load))
        .forEach((s) => taken.add(s.seat));
    }
    if (this.baselineCache.size > 5000) this.baselineCache.clear();
    this.baselineCache.set(f.flightId, taken);
    return taken;
  }

  private occupiedSeats(f: Flight, excludePnr?: string): Set<string> {
    const taken = new Set(this.baselineOccupied(f));
    for (const s of this.state.flightOverrides[f.flightId]?.blockedSeats ?? []) taken.add(s);
    for (const b of this.activeBookings()) {
      if (b.pnr === excludePnr) continue;
      for (const s of b.seats) {
        if (b.segments.find((seg) => seg.segmentId === s.segmentId)?.flightId === f.flightId) taken.add(s.seatNumber);
      }
    }
    return taken;
  }

  private capacity(f: Flight, cabin: Cabin): number {
    return this.seatsOf(aircraftOf(f)).filter((s) => s.cabin === cabin).length;
  }

  private availableSeats(f: Flight, cabin: Cabin): number {
    const seats = this.seatsOf(aircraftOf(f));
    const baseline = this.baselineOccupied(f);
    const blocked = new Set(this.state.flightOverrides[f.flightId]?.blockedSeats ?? []);
    const baselineInCabin = seats.filter((s) => s.cabin === cabin && (baseline.has(s.seat) || blocked.has(s.seat))).length;
    let booked = 0;
    for (const b of this.activeBookings()) {
      if (b.segments.some((s) => s.flightId === f.flightId && s.cabin === cabin)) {
        booked += b.passengers.filter((p) => p.type !== "INF").length;
      }
    }
    return Math.max(0, this.capacity(f, cabin) - baselineInCabin - booked);
  }

  private activeBookings(): Booking[] {
    return this.state.bookings.filter((b) => b.status === "CONFIRMED");
  }

  private directDestinations(code: string): string[] {
    return [...AIRPORT_BY_CODE.keys()].filter((d) => routeSchedule(code, d).length > 0 || this.state.customFlights.some((c) => c.origin === code && c.destination === d));
  }

  private resolveAirport(input: string, field: string): Airport {
    const code = input.trim().toUpperCase();
    const direct = AIRPORT_BY_CODE.get(code);
    if (direct) return direct;
    const q = normalizeText(input);
    const names = (a: Airport) => [a.city, a.name, ...(a.aliases ?? [])].map(normalizeText);
    const exact = AIRPORTS.filter((a) => names(a).includes(q));
    if (exact.length === 1) return exact[0];
    const partial = q ? AIRPORTS.filter((a) => names(a).some((n) => n.includes(q))) : [];
    if (partial.length === 1) return partial[0];
    throw new BookingError(
      "UNKNOWN_AIRPORT",
      `${field}: cannot resolve "${input}" to one airport. Use a 3-letter IATA code (list_airports).`,
      partial.length ? { candidates: partial.map((a) => `${a.code} (${a.city})`) } : undefined,
    );
  }

  private todayVN(): string {
    return localDate(this.now(), VN_OFFSET);
  }

  private maxTravelDate(): string {
    return nextDate(this.todayVN(), 365);
  }

  private validateTravelDate(date: string, field: string) {
    parseDate(date, field);
    if (date < this.todayVN()) throw new BookingError("DATE_IN_PAST", `${field} ${date} is in the past (today is ${this.todayVN()}).`);
    if (date > this.maxTravelDate()) throw new BookingError("DATE_TOO_FAR", `${field} must be within 365 days (until ${this.maxTravelDate()}).`);
  }

  private validatePaxCounts(adults: number, children: number, infants: number) {
    if (![adults, children, infants].every((n) => Number.isInteger(n) && n >= 0)) {
      throw new BookingError("INVALID_PASSENGERS", "Passenger counts must be non-negative integers.");
    }
    if (adults < 1) throw new BookingError("INVALID_PASSENGERS", "At least one adult (12+) is required.");
    if (adults + children > MAX_SEATED_PASSENGERS) {
      throw new BookingError("INVALID_PASSENGERS", `At most ${MAX_SEATED_PASSENGERS} seated passengers (adults + children) per booking.`);
    }
    if (infants > adults) throw new BookingError("INVALID_PASSENGERS", "Each infant must travel on an adult's lap: infants cannot outnumber adults.");
  }

  private paxCounts(passengers: Passenger[]) {
    return {
      adults: passengers.filter((p) => p.type === "ADT").length,
      children: passengers.filter((p) => p.type === "CHD").length,
      infants: passengers.filter((p) => p.type === "INF").length,
    };
  }

  private validatePassengers(input: PassengerInput[], flights: Flight[]): Passenger[] {
    if (input.length === 0) throw new BookingError("INVALID_PASSENGERS", "At least one passenger is required.");
    const firstDay = parseDate(flights[0].date, "date");
    const lastDeparture = flights[flights.length - 1].departureUtc;
    const international = flights.some((f) => f.international);
    const passengers = input.map((p, i): Passenger => {
      const id = `P${i + 1}`;
      const name = toTicketName(String(p.name ?? ""));
      if (!NAME_RE.test(name)) {
        throw new BookingError("INVALID_NAME", `${id}: name may contain letters, spaces, hyphens and apostrophes only, up to 60 characters (got "${p.name ?? ""}").`);
      }
      const dob = parseDate(String(p.dateOfBirth ?? ""), `${id}.dateOfBirth`);
      if (dob > parseDate(this.todayVN(), "today")) throw new BookingError("INVALID_PASSENGERS", `${id}: dateOfBirth is in the future.`);
      const age = ageOn(dob, firstDay);
      const expected: PassengerType = age >= 12 ? "ADT" : age >= 2 ? "CHD" : "INF";
      if (expected !== p.type) {
        throw new BookingError(
          "PASSENGER_TYPE_MISMATCH",
          `${id} is ${age} years old on ${flights[0].date}, so the type must be ${expected} (ADT 12+, CHD 2-11, INF under 2), not ${p.type}.`,
        );
      }
      const titles = p.type === "ADT" ? ADULT_TITLES : CHILD_TITLES;
      if (!titles.includes(p.title)) {
        throw new BookingError("INVALID_TITLE", `${id}: title must be one of ${titles.join(", ")} for ${p.type === "ADT" ? "adults" : "children and infants"}.`);
      }
      const nationality = (p.nationality ?? "VN").toUpperCase();
      if (!/^[A-Z]{2}$/.test(nationality)) throw new BookingError("INVALID_PASSENGERS", `${id}: nationality must be an ISO 3166 alpha-2 code like VN.`);
      if (!p.document?.number?.trim()) {
        throw new BookingError("DOCUMENT_REQUIRED", `${id}: an ID document is required for every passenger (NATIONAL_ID = CCCD for domestic flights, PASSPORT for international).`);
      }
      let document: DocumentInput | undefined;
      {
        const number = p.document.number.replace(/\s/g, "").toUpperCase();
        if (p.document.type === "PASSPORT" && !/^[A-Z0-9]{6,12}$/.test(number)) {
          throw new BookingError("INVALID_DOCUMENT", `${id}: passport number must be 6-12 letters/digits.`);
        }
        if (p.document.type === "NATIONAL_ID" && !/^\d{9,12}$/.test(number)) {
          throw new BookingError("INVALID_DOCUMENT", `${id}: national ID (CCCD) must be 9-12 digits.`);
        }
        document = { ...p.document, number };
        if (!document.expiryDate) delete document.expiryDate;
        if (!document.issuingCountry) delete document.issuingCountry;
      }
      if (international) {
        if (document?.type !== "PASSPORT") {
          throw new BookingError("DOCUMENT_REQUIRED", `${id}: international itineraries need a passport (document.type PASSPORT and number).`);
        }
        // Expiry is optional; when given, the passport must stay valid 6 months past the last departure.
        if (document.expiryDate && parseDate(document.expiryDate, `${id}.document.expiryDate`) < lastDeparture + 180 * DAY) {
          throw new BookingError("PASSPORT_EXPIRES_TOO_SOON", `${id}: the passport must be valid for 6 months after the last departure.`);
        }
      }
      return { id, type: p.type, title: p.title, name, dateOfBirth: p.dateOfBirth, nationality, ...(document ? { document } : {}) };
    });
    const counts = this.paxCounts(passengers);
    this.validatePaxCounts(counts.adults, counts.children, counts.infants);
    const keys = passengers.map((p) => `${p.name}|${p.dateOfBirth}`);
    if (new Set(keys).size !== keys.length) throw new BookingError("INVALID_PASSENGERS", "The same passenger is listed twice.");
    return passengers;
  }

  private validateContact(contact: CreateBookingInput["contact"]) {
    const email = String(contact?.email ?? "").trim();
    const phone = String(contact?.phone ?? "").replace(/[\s.\-()]/g, "");
    if (email && !EMAIL_RE.test(email)) throw new BookingError("INVALID_CONTACT", `Invalid contact email "${contact?.email ?? ""}".`);
    if (!/^\+?\d{8,15}$/.test(phone)) throw new BookingError("INVALID_CONTACT", `Invalid contact phone "${contact?.phone ?? ""}".`);
    return { ...(contact.name?.trim() ? { name: contact.name.trim() } : {}), ...(email ? { email } : {}), phone };
  }

  private requireFlight(flightId: string): Flight {
    const flight = this.findFlight(String(flightId ?? ""));
    if (!flight) {
      throw new BookingError("FLIGHT_NOT_FOUND", `No flight with id "${flightId}". Ids look like VN214-HAN-SGN-20270112 and come from search_flights.`);
    }
    return flight;
  }

  /** With a name, it must be the full name of a passenger on the booking (case, diacritics and extra spaces ignored). */
  private requireBooking(pnr: string, name?: string): Booking {
    const code = pnr.trim().toUpperCase();
    const booking = this.state.bookings.find((b) => b.pnr === code);
    const nameOk = name === undefined || booking?.passengers.some((p) => normalizeText(p.name) === normalizeText(name));
    if (!booking || !nameOk) {
      throw new BookingError("BOOKING_NOT_FOUND", `No booking ${code} with a passenger named ${name ?? ""}. Check the PNR and the passenger's full name.`.replace(" with a passenger named .", "."));
    }
    return booking;
  }

  private requireActive(b: Booking) {
    if (b.status === "CANCELLED") throw new BookingError("BOOKING_CANCELLED", `Booking ${b.pnr} is cancelled.`);
  }

  private requirePassenger(b: Booking, id: string) {
    const p = b.passengers.find((x) => x.id === id.toUpperCase());
    if (!p) throw new BookingError("PASSENGER_NOT_FOUND", `No passenger ${id} in ${b.pnr}. Passenger ids: ${b.passengers.map((x) => x.id).join(", ")}.`);
    return p;
  }

  private requireSegment(b: Booking, id: string) {
    const s = b.segments.find((x) => x.segmentId === id.toUpperCase());
    if (!s) throw new BookingError("SEGMENT_NOT_FOUND", `No segment ${id} in ${b.pnr}. Segment ids: ${b.segments.map((x) => x.segmentId).join(", ")}.`);
    return s;
  }

  private totals(b: Booking) {
    const baseFares = sum(b.fares.map((f) => f.baseFare));
    const taxesAndFees = sum(b.fares.map((f) => f.vat + f.airportFee));
    const seatFees = sum(b.seats.map((s) => s.fee));
    const baggageFees = sum(b.baggage.map((x) => x.fee));
    return { baseFares, taxesAndFees, seatFees, baggageFees, total: baseFares + taxesAndFees + seatFees + baggageFees, refunded: b.refund?.amount ?? 0 };
  }

  private bookingView(b: Booking) {
    const nextActions =
      b.status === "CONFIRMED"
        ? [
            "Tell the customer the PNR, the ticket numbers and the total price.",
            "get_booking (PNR + a passenger's full name) to check it later",
            "cancel_booking only if the customer asks and confirms (refund follows the fare rules)",
          ]
        : [];
    return {
      pnr: b.pnr,
      status: b.status,
      channel: b.channel,
      createdAt: iso(b.createdAt),
      ...(b.cancelledAt ? { cancelledAt: iso(b.cancelledAt), cancelReason: b.cancelReason ?? null } : {}),
      contact: b.contact,
      passengers: b.passengers.map((p) => ({
        ...p,
        ticketNumber: b.tickets.find((t) => t.passengerId === p.id)?.ticketNumber ?? null,
      })),
      segments: b.segments.map((s) => {
        const fare = FARE_FAMILIES[s.fareCode];
        return {
          segmentId: s.segmentId,
          ...this.flightSummary(this.requireFlight(s.flightId)),
          fareCode: s.fareCode,
          fareName: fare.name,
          cabin: s.cabin,
          baggageAllowance: { carryOnKg: fare.carryOnKg, checkedKg: fare.checkedBaggageKg },
        };
      }),
      seats: b.seats,
      extraBaggage: b.baggage,
      price: { currency: "VND", ...this.totals(b), lines: b.fares },
      ...(b.refund ? { refund: { ...b.refund, createdAt: iso(b.refund.createdAt) } } : {}),
      nextActions,
    };
  }

  private newPnr(): string {
    for (;;) {
      let pnr = "";
      for (let i = 0; i < 6; i++) pnr += PNR_ALPHABET[randomInt(PNR_ALPHABET.length)];
      if (!this.state.bookings.some((b) => b.pnr === pnr)) return pnr;
    }
  }

  private load(raw: Partial<State> | undefined): State {
    if (!raw) return emptyState();
    return {
      ...emptyState(),
      ...raw,
      // Files from older versions may hold bookings in other states, with old fare codes, split passenger names, or on flights that no longer exist.
      bookings: (raw.bookings ?? []).filter(
        (b) =>
          (b.status === "CONFIRMED" || b.status === "CANCELLED") &&
          Array.isArray(b.tickets) &&
          b.segments.every((s) => s.fareCode in FARE_FAMILIES) &&
          b.passengers.every((p) => typeof p.name === "string"),
      ),
      customFlights: raw.customFlights ?? [],
      flightOverrides: raw.flightOverrides ?? {},
    };
  }

  private save() {
    this.storage?.save(this.state);
  }
}
