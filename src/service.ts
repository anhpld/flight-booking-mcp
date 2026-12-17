import { randomBytes, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  AIRLINE_BY_CODE,
  AIRPORTS,
  AIRPORT_BY_CODE,
  BAGGAGE_PACKAGES,
  FARE_FAMILIES,
  HUBS,
  INTL_GATEWAYS,
  SEAT_FEES,
  TEST_CARDS,
  type Airport,
  type AircraftType,
  type Cabin,
  type FareCode,
} from "./data.js";
import { aircraftOf, findByFlightNumber, findFlight, flightsOn, nextDate, peakFactor, routeExists, routeSchedule, type Flight } from "./flights.js";
import {
  BookingError,
  DAY,
  HOUR,
  MINUTE,
  ageOn,
  formatLocalTime,
  hash32,
  localDate,
  luhnValid,
  normalizeText,
  parseDate,
  roundMoney,
  seededRandom,
  shuffle,
  toTicketName,
} from "./util.js";

export type PassengerType = "ADT" | "CHD" | "INF";
export type BookingStatus = "HELD" | "TICKETED" | "CANCELLED" | "EXPIRED";
export type FlightStatus = "SCHEDULED" | "DELAYED" | "BOARDING" | "DEPARTED" | "ARRIVED" | "CANCELLED";
export type PaymentMethod = "CARD" | "BANK_TRANSFER" | "EWALLET";
export type SortBy = "departure" | "price" | "duration";

export interface DocumentInput {
  type: "PASSPORT" | "NATIONAL_ID";
  number: string;
  expiryDate?: string;
  issuingCountry?: string;
}

export interface PassengerInput {
  type: PassengerType;
  title?: "MR" | "MRS" | "MS" | "MSTR" | "MISS";
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  nationality?: string;
  document?: DocumentInput;
}

export interface CreateBookingInput {
  segments: { flightId: string; fareCode: FareCode }[];
  passengers: PassengerInput[];
  contact: { name?: string; email: string; phone: string };
  idempotencyKey?: string;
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

export interface PaymentInput {
  method: PaymentMethod;
  amount?: number;
  card?: { number: string; holderName: string; expiry: string; cvv: string };
}

export interface FlightOverride {
  /** Admin input only: drop every override of the flight first. */
  clear?: boolean;
  status?: "SCHEDULED" | "DELAYED" | "CANCELLED";
  delayMinutes?: number;
  gate?: string;
  priceMultiplier?: number;
}

interface Passenger extends Omit<PassengerInput, "document"> {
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

interface PaymentRecord {
  transactionId: string;
  method: PaymentMethod;
  amount: number;
  status: "SUCCEEDED" | "FAILED";
  createdAt: number;
  cardBrand?: string;
  cardLast4?: string;
  failureCode?: string;
  failureMessage?: string;
}

interface Booking {
  pnr: string;
  status: BookingStatus;
  createdAt: number;
  updatedAt: number;
  holdExpiresAt: number;
  ticketedAt?: number;
  cancelledAt?: number;
  cancelReason?: string;
  contact: { name?: string; email: string; phone: string };
  passengers: Passenger[];
  segments: { segmentId: string; flightId: string; fareCode: FareCode; cabin: Cabin }[];
  fares: FareLine[];
  seats: { passengerId: string; segmentId: string; seatNumber: string; fee: number }[];
  baggage: { passengerId: string; segmentId: string; extraKg: number; fee: number }[];
  payments: PaymentRecord[];
  tickets: { passengerId: string; ticketNumber: string }[];
  refund?: { amount: number; createdAt: number; lines: RefundLine[] };
}

export type RefundRule = "FLIGHT_CANCELLED" | "DEPARTED" | "REFUNDABLE" | "NON_REFUNDABLE";

interface RefundLine {
  segmentId: string;
  passengerId: string;
  amount: number;
  ruleCode: RefundRule;
  rule: string;
}

interface State {
  bookings: Booking[];
  flightOverrides: Record<string, FlightOverride>;
  idempotency: Record<string, string>;
  ticketSeq: number;
  clockOffsetMs: number;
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
  /** How long an unpaid booking holds its seats. Default 30 minutes. */
  holdMinutes?: number;
  /** Clock source (tests). Admin time travel is added on top. */
  now?: () => number;
  /** JSON file to persist bookings and overrides; in-memory only when omitted. */
  dataFile?: string;
}

const VN_OFFSET = 7;
const CHECKIN_CLOSE_MINUTES = 45;
const MAX_SEATED_PASSENGERS = 9;
const PNR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const NAME_RE = /^[A-Z][A-Z '\-]{0,39}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const emptyState = (): State => ({ bookings: [], flightOverrides: {}, idempotency: {}, ticketSeq: 0, clockOffsetMs: 0 });
const iso = (ms: number) => new Date(ms).toISOString();
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export class BookingService {
  private state: State;
  private readonly holdMinutes: number;
  private readonly clock: () => number;
  private readonly dataFile?: string;
  private readonly seatCache = new Map<string, SeatInfo[]>();
  private readonly baselineCache = new Map<string, Set<string>>();

  constructor(options: ServiceOptions = {}) {
    this.holdMinutes = options.holdMinutes ?? 30;
    this.clock = options.now ?? Date.now;
    this.dataFile = options.dataFile;
    this.state = this.load();
  }

  now(): number {
    return this.clock() + this.state.clockOffsetMs;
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
      notes: [
        "Children (2-11) pay 75% of the adult base fare, infants (<2, on lap, no seat) 10%.",
        "Taxes: 10% VAT on the base fare + airport fee per segment (domestic 100,000; international 450,000; infants 0 / 150,000).",
        "Seat fees x1.5 and extra baggage x2 on international flights.",
        `Extra baggage packages (kg: VND, domestic): ${Object.entries(BAGGAGE_PACKAGES).map(([kg, p]) => `${kg}: ${p}`).join(", ")}.`,
        `Unpaid bookings are held for ${this.holdMinutes} minutes, then expire.`,
        `Booking and seat changes close ${CHECKIN_CLOSE_MINUTES} minutes before departure.`,
        "Non-refundable fares return taxes and airport fees only. Flights cancelled by the airline are refunded in full.",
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
    const layout = aircraftOf(flight);
    return {
      currency: "VND",
      ...this.flightSummary(flight),
      distanceKm: flight.distanceKm,
      bookable: this.isBookable(flight),
      cabins: layout.cabins.map((c) => ({
        cabin: c.cabin,
        capacity: this.capacity(flight, c.cabin),
        seatsAvailable: this.availableSeats(flight, c.cabin),
      })),
      fares: this.fareOptions(flight, pax),
    };
  }

  getFlightStatus(flightNumber: string, date: string) {
    const flights = findByFlightNumber(flightNumber, date);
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

  createBooking(input: CreateBookingInput) {
    this.sweepExpired();
    if (input.idempotencyKey) {
      const pnr = this.state.idempotency[input.idempotencyKey];
      const existing = pnr && this.state.bookings.find((b) => b.pnr === pnr);
      if (existing) return { ...this.bookingView(existing), idempotentReplay: true };
    }
    if (input.segments.length < 1 || input.segments.length > 4) {
      throw new BookingError("INVALID_ITINERARY", "A booking needs 1 to 4 segments.");
    }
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
        throw new BookingError("FLIGHT_NOT_BOOKABLE", `Flight ${f.flightId} can no longer be booked (status ${this.statusOf(f).status}, booking closes ${CHECKIN_CLOSE_MINUTES} min before departure).`);
      }
      const fareCode = input.segments[i].fareCode;
      if (!f.airline.fares.includes(fareCode) || this.capacity(f, FARE_FAMILIES[fareCode].cabin) === 0) {
        throw new BookingError("FARE_NOT_AVAILABLE", `${f.airline.name} does not sell ${fareCode} on ${f.flightId}. Offered: ${f.airline.fares.join(", ")}.`);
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
    const fares: FareLine[] = segments.flatMap((s, i) =>
      passengers.map((p) => ({ segmentId: s.segmentId, passengerId: p.id, passengerType: p.type, ...this.quote(flights[i], s.fareCode, p.type) })),
    );
    const booking: Booking = {
      pnr: this.newPnr(),
      status: "HELD",
      createdAt: now,
      updatedAt: now,
      holdExpiresAt: Math.min(now + this.holdMinutes * MINUTE, flights[0].departureUtc - CHECKIN_CLOSE_MINUTES * MINUTE),
      contact,
      passengers,
      segments,
      fares,
      seats: [],
      baggage: [],
      payments: [],
      tickets: [],
    };
    this.state.bookings.push(booking);
    if (input.idempotencyKey) this.state.idempotency[input.idempotencyKey] = booking.pnr;
    this.save();
    return this.bookingView(booking);
  }

  getBooking(pnr: string, lastName: string) {
    this.sweepExpired();
    return this.bookingView(this.requireBooking(pnr, lastName));
  }

  selectSeats(pnr: string, lastName: string, requests: { passengerId: string; segmentId: string; seatNumber: string }[]) {
    this.sweepExpired();
    const booking = this.requireBooking(pnr, lastName);
    this.requireActive(booking);
    if (requests.length === 0) throw new BookingError("INVALID_REQUEST", "No seats given.");
    const planned = new Map<string, string>(); // seat key -> passenger/segment
    const changes = requests.map((r) => {
      const passenger = this.requirePassenger(booking, r.passengerId);
      const segment = this.requireSegment(booking, r.segmentId);
      const flight = this.requireFlight(segment.flightId);
      if (!this.isBookable(flight)) {
        throw new BookingError("FLIGHT_NOT_BOOKABLE", `Seat selection for ${flight.flightId} is closed.`);
      }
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
      const ownOther = booking.seats.find(
        (s) => s.segmentId === segment.segmentId && s.seatNumber === seatNumber && s.passengerId !== passenger.id,
      );
      const plannedKey = `${segment.segmentId}:${seatNumber}`;
      if (taken.has(seatNumber) || (ownOther && !requests.some((x) => x.passengerId === ownOther.passengerId && x.segmentId === segment.segmentId)) || planned.has(plannedKey)) {
        throw new BookingError("SEAT_TAKEN", `Seat ${seatNumber} on ${flight.flightNumber} is not available. Call get_seat_map for free seats.`);
      }
      planned.set(plannedKey, passenger.id);
      return { passengerId: passenger.id, segmentId: segment.segmentId, seatNumber, fee: this.seatFee(flight, segment.fareCode, seat.category) };
    });
    for (const c of changes) {
      booking.seats = booking.seats.filter((s) => !(s.passengerId === c.passengerId && s.segmentId === c.segmentId));
      booking.seats.push(c);
    }
    booking.updatedAt = this.now();
    this.save();
    return this.bookingView(booking);
  }

  addBaggage(pnr: string, lastName: string, items: { passengerId: string; segmentId: string; extraKg: number }[]) {
    this.sweepExpired();
    const booking = this.requireBooking(pnr, lastName);
    this.requireActive(booking);
    if (items.length === 0) throw new BookingError("INVALID_REQUEST", "No baggage items given.");
    const changes = items.map((item) => {
      const passenger = this.requirePassenger(booking, item.passengerId);
      const segment = this.requireSegment(booking, item.segmentId);
      const flight = this.requireFlight(segment.flightId);
      if (!this.isBookable(flight)) throw new BookingError("FLIGHT_NOT_BOOKABLE", `Baggage purchase for ${flight.flightId} is closed.`);
      const current = booking.baggage.find((b) => b.passengerId === passenger.id && b.segmentId === segment.segmentId);
      if (item.extraKg === 0) {
        if (booking.status !== "HELD" && current) {
          throw new BookingError("BAGGAGE_ALREADY_PAID", "Paid extra baggage cannot be removed.");
        }
        return { passengerId: passenger.id, segmentId: segment.segmentId, extraKg: 0, fee: 0 };
      }
      const price = BAGGAGE_PACKAGES[item.extraKg];
      if (price === undefined) {
        throw new BookingError("INVALID_BAGGAGE", `extraKg must be one of ${Object.keys(BAGGAGE_PACKAGES).join(", ")} (or 0 to remove).`);
      }
      if (booking.status !== "HELD" && current && item.extraKg < current.extraKg) {
        throw new BookingError("BAGGAGE_ALREADY_PAID", "Paid extra baggage can only be upgraded, not reduced.");
      }
      return { passengerId: passenger.id, segmentId: segment.segmentId, extraKg: item.extraKg, fee: price * (flight.international ? 2 : 1) };
    });
    for (const c of changes) {
      booking.baggage = booking.baggage.filter((b) => !(b.passengerId === c.passengerId && b.segmentId === c.segmentId));
      if (c.extraKg > 0) booking.baggage.push(c);
    }
    booking.updatedAt = this.now();
    this.save();
    return this.bookingView(booking);
  }

  payBooking(pnr: string, lastName: string, payment: PaymentInput) {
    this.sweepExpired();
    const booking = this.requireBooking(pnr, lastName);
    this.requireActive(booking);
    const due = this.totals(booking).balanceDue;
    if (due <= 0) throw new BookingError("NOTHING_TO_PAY", `Booking ${booking.pnr} is already fully paid.`);
    if (booking.status === "HELD") {
      for (const s of booking.segments) {
        const f = this.requireFlight(s.flightId);
        if (!this.isBookable(f)) throw new BookingError("FLIGHT_NOT_BOOKABLE", `Flight ${f.flightId} can no longer be ticketed. Cancel the booking.`);
      }
    }
    if (payment.amount !== undefined && payment.amount !== due) {
      throw new BookingError("AMOUNT_MISMATCH", `Amount ${payment.amount} does not match the balance due ${due} VND.`, { balanceDue: due });
    }

    const record: PaymentRecord = {
      transactionId: `TXN${randomBytes(6).toString("hex").toUpperCase()}`,
      method: payment.method,
      amount: due,
      status: "SUCCEEDED",
      createdAt: this.now(),
    };
    if (payment.method === "CARD") {
      const card = payment.card;
      if (!card) throw new BookingError("INVALID_CARD", "card is required when method is CARD.");
      const number = card.number.replace(/[\s-]/g, "");
      if (!/^\d{13,19}$/.test(number) || !luhnValid(number)) throw new BookingError("INVALID_CARD", "Card number is invalid (fails the Luhn check).");
      if (!/^\d{3,4}$/.test(card.cvv)) throw new BookingError("INVALID_CARD", "CVV must be 3 or 4 digits.");
      const exp = /^(\d{2})\/(\d{2})$/.exec(card.expiry);
      if (!exp || +exp[1] < 1 || +exp[1] > 12) throw new BookingError("INVALID_CARD", 'Card expiry must be "MM/YY".');
      record.cardBrand = number.startsWith("4") ? "VISA" : number.startsWith("5") ? "MASTERCARD" : number.startsWith("35") ? "JCB" : "OTHER";
      record.cardLast4 = number.slice(-4);
      const expiresAt = Date.UTC(2000 + +exp[2], +exp[1], 1); // first day after the expiry month
      const failure = expiresAt <= this.now() ? { code: "CARD_EXPIRED", message: "The card has expired." } : TEST_CARDS[number];
      if (failure) {
        record.status = "FAILED";
        record.failureCode = failure.code;
        record.failureMessage = failure.message;
        booking.payments.push(record);
        booking.updatedAt = this.now();
        this.save();
        throw new BookingError("PAYMENT_FAILED", `${failure.message} The booking is still ${booking.status}; you can retry with another card.`, {
          reason: failure.code,
          transactionId: record.transactionId,
          holdExpiresAt: booking.status === "HELD" ? iso(booking.holdExpiresAt) : undefined,
        });
      }
    }
    booking.payments.push(record);
    if (booking.status === "HELD") {
      booking.status = "TICKETED";
      booking.ticketedAt = this.now();
      const prefix = AIRLINE_BY_CODE.get(this.requireFlight(booking.segments[0].flightId).airline.code)!.ticketPrefix;
      booking.tickets = booking.passengers.map((p) => ({
        passengerId: p.id,
        ticketNumber: `${prefix}${String(2_400_000_000 + ++this.state.ticketSeq).padStart(10, "0")}`,
      }));
    }
    booking.updatedAt = this.now();
    this.save();
    return { payment: this.paymentView(record), booking: this.bookingView(booking) };
  }

  cancelBooking(pnr: string, lastName: string, reason?: string) {
    this.sweepExpired();
    const booking = this.requireBooking(pnr, lastName);
    if (booking.status === "CANCELLED") throw new BookingError("ALREADY_CANCELLED", `Booking ${booking.pnr} is already cancelled.`);
    if (booking.status === "EXPIRED") throw new BookingError("BOOKING_EXPIRED", `Booking ${booking.pnr} has expired; there is nothing to cancel.`);
    const now = this.now();
    const lines: RefundLine[] = [];
    if (booking.status === "TICKETED") {
      for (const segment of booking.segments) {
        const flight = this.requireFlight(segment.flightId);
        const fare = FARE_FAMILIES[segment.fareCode];
        const cancelledByAirline = this.statusOf(flight).status === "CANCELLED";
        for (const p of booking.passengers) {
          const line = booking.fares.find((f) => f.segmentId === segment.segmentId && f.passengerId === p.id)!;
          const extras = sum(
            [...booking.seats, ...booking.baggage].filter((x) => x.segmentId === segment.segmentId && x.passengerId === p.id).map((x) => x.fee),
          );
          let amount: number;
          let rule: string;
          let ruleCode: RefundRule;
          if (cancelledByAirline) {
            amount = line.total + extras;
            ruleCode = "FLIGHT_CANCELLED";
            rule = "Flight cancelled by the airline: full refund including seats and baggage.";
          } else if (now >= flight.departureUtc) {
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
      const paid = this.totals(booking).amountPaid;
      booking.refund = { amount: Math.min(paid, sum(lines.map((l) => l.amount))), createdAt: now, lines };
    }
    booking.status = "CANCELLED";
    booking.cancelledAt = now;
    booking.cancelReason = reason;
    booking.updatedAt = now;
    this.save();
    return this.bookingView(booking);
  }

  // -------------------------------------------------------------------- admin

  adminListBookings(filter: { status?: BookingStatus; flightId?: string; query?: string; limit?: number; offset?: number }) {
    this.sweepExpired();
    const q = filter.query ? normalizeText(filter.query) : "";
    const flightId = filter.flightId?.toUpperCase();
    const matches = this.state.bookings
      .filter((b) => !filter.status || b.status === filter.status)
      .filter((b) => !flightId || b.segments.some((s) => s.flightId === flightId))
      .filter(
        (b) =>
          !q ||
          normalizeText(b.pnr) === q ||
          normalizeText(b.contact.email).includes(q) ||
          b.contact.phone.includes(q) ||
          b.passengers.some((p) => normalizeText(`${p.firstName} ${p.lastName}`).includes(q)),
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
          createdAt: iso(b.createdAt),
          contactEmail: b.contact.email,
          passengers: b.passengers.map((p) => `${p.lastName}/${p.firstName} (${p.type})`),
          segments: b.segments.map((s) => s.flightId),
          total: t.total,
          amountPaid: t.amountPaid,
          refunded: t.refunded,
        };
      }),
    };
  }

  adminGetBooking(pnr: string) {
    this.sweepExpired();
    return this.bookingView(this.requireBooking(pnr));
  }

  adminUpdateFlight(flightId: string, change: FlightOverride) {
    const flight = this.requireFlight(flightId);
    const current = change.clear ? {} : (this.state.flightOverrides[flight.flightId] ?? {});
    const next: FlightOverride = { ...current };
    if (change.status !== undefined) next.status = change.status;
    if (change.delayMinutes !== undefined) next.delayMinutes = change.delayMinutes;
    if (change.gate !== undefined) next.gate = change.gate;
    if (change.priceMultiplier !== undefined) next.priceMultiplier = change.priceMultiplier;
    if (next.status === "SCHEDULED") next.delayMinutes = change.delayMinutes ?? 0;
    if (next.status === "DELAYED" && !next.delayMinutes) {
      throw new BookingError("INVALID_REQUEST", "Set delayMinutes > 0 when status is DELAYED.");
    }
    if (next.gate === "") delete next.gate;
    if (next.priceMultiplier === 1) delete next.priceMultiplier;
    if (next.status === "SCHEDULED" && !next.delayMinutes) {
      delete next.status;
      delete next.delayMinutes;
    }
    if (Object.keys(next).length === 0) delete this.state.flightOverrides[flight.flightId];
    else this.state.flightOverrides[flight.flightId] = next;
    this.save();
    const affected = this.state.bookings.filter((b) => (b.status === "HELD" || b.status === "TICKETED") && b.segments.some((s) => s.flightId === flight.flightId));
    return { flight: this.flightSummary(flight), override: this.state.flightOverrides[flight.flightId] ?? null, affectedBookings: affected.map((b) => b.pnr) };
  }

  /** Every flight of a route on a date, including cancelled and departed ones. */
  adminListFlights(origin: string, destination: string, date: string) {
    const from = this.resolveAirport(origin, "origin");
    const to = this.resolveAirport(destination, "destination");
    parseDate(date, "date");
    return {
      origin: from.code,
      destination: to.code,
      date,
      routeExists: routeExists(from.code, to.code),
      flights: flightsOn(from.code, to.code, date).map((f) => this.adminFlightRow(f)),
    };
  }

  /** Flights that have at least one active (HELD/TICKETED) booking, soonest first. */
  adminBookedFlights() {
    this.sweepExpired();
    const ids = new Set(this.activeBookings().flatMap((b) => b.segments.map((s) => s.flightId)));
    return {
      flights: [...ids]
        .map((id) => this.requireFlight(id))
        .sort((a, b) => a.departureUtc - b.departureUtc)
        .map((f) => this.adminFlightRow(f)),
    };
  }

  adminCancelBooking(pnr: string, reason?: string) {
    const b = this.requireBooking(pnr);
    return this.cancelBooking(b.pnr, b.passengers[0].lastName, reason ?? "Cancelled by admin");
  }

  /** Records an offline payment (bank transfer / e-wallet) for the balance due. */
  adminPayBooking(pnr: string, method: "BANK_TRANSFER" | "EWALLET") {
    const b = this.requireBooking(pnr);
    return this.payBooking(b.pnr, b.passengers[0].lastName, { method });
  }

  private adminFlightRow(f: Flight) {
    const active = this.activeBookings().filter((b) => b.segments.some((s) => s.flightId === f.flightId));
    const fares = this.fareOptions(f, { adults: 1, children: 0, infants: 0 }).filter((o) => o.available);
    return {
      ...this.flightSummary(f),
      bookable: this.isBookable(f),
      override: this.state.flightOverrides[f.flightId] ?? null,
      cabins: aircraftOf(f).cabins.map((c) => ({
        cabin: c.cabin,
        capacity: this.capacity(f, c.cabin),
        seatsAvailable: this.availableSeats(f, c.cabin),
      })),
      lowestPricePerAdult: fares.length ? Math.min(...fares.map((o) => o.pricePerAdult)) : null,
      bookings: active.map((b) => b.pnr),
      passengers: sum(active.map((b) => b.passengers.length)),
    };
  }

  adminStats() {
    this.sweepExpired();
    const byStatus: Record<BookingStatus, number> = { HELD: 0, TICKETED: 0, CANCELLED: 0, EXPIRED: 0 };
    const routes = new Map<string, number>();
    let collected = 0;
    let refunded = 0;
    for (const b of this.state.bookings) {
      byStatus[b.status]++;
      const t = this.totals(b);
      collected += t.amountPaid;
      refunded += t.refunded;
      for (const s of b.segments) {
        const route = s.flightId.split("-").slice(1, 3).join("-");
        routes.set(route, (routes.get(route) ?? 0) + 1);
      }
    }
    return {
      now: iso(this.now()),
      clockOffsetMinutes: Math.round(this.state.clockOffsetMs / MINUTE),
      bookings: { total: this.state.bookings.length, ...byStatus },
      ticketedPassengers: sum(this.state.bookings.filter((b) => b.status === "TICKETED").map((b) => b.passengers.length)),
      revenueVnd: { collected, refunded, net: collected - refunded },
      topRoutes: [...routes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([route, segments]) => ({ route, segments })),
      flightOverrides: Object.keys(this.state.flightOverrides).length,
    };
  }

  adminTimeTravel(advanceMinutes?: number, reset?: boolean) {
    if (reset) this.state.clockOffsetMs = 0;
    if (advanceMinutes) this.state.clockOffsetMs += advanceMinutes * MINUTE;
    this.save();
    const expired = this.sweepExpired();
    return { now: iso(this.now()), clockOffsetMinutes: Math.round(this.state.clockOffsetMs / MINUTE), holdsExpired: expired };
  }

  adminReset() {
    const removed = this.state.bookings.length;
    this.state = emptyState();
    this.save();
    return { reset: true, bookingsRemoved: removed };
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
      flightsOn(from.code, to.code, d)
        .filter((f) => this.isBookable(f))
        .filter((f) => !airline || f.airline.code === airline);
    let flights = leg(date)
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
      if (!routeExists(from.code, to.code)) {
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
    const ov = this.state.flightOverrides[f.flightId];
    const nearDeparture = f.departureUtc - this.now() < DAY;
    const gate = ov?.gate ?? (nearDeparture ? String(1 + (hash32(f.flightId) % 30)) : undefined);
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
      status: status.status,
      ...(status.delayMinutes
        ? {
            delayMinutes: status.delayMinutes,
            estimatedDepartureTime: formatLocalTime(f.departureUtc + status.delayMinutes * MINUTE, f.origin.utcOffset),
            estimatedArrivalTime: formatLocalTime(f.arrivalUtc + status.delayMinutes * MINUTE, f.destination.utcOffset),
          }
        : {}),
      ...(gate && status.status !== "CANCELLED" ? { gate } : {}),
    };
  }

  private statusOf(f: Flight): { status: FlightStatus; delayMinutes: number } {
    const ov = this.state.flightOverrides[f.flightId];
    if (ov?.status === "CANCELLED") return { status: "CANCELLED", delayMinutes: 0 };
    const delay = ov?.delayMinutes ?? 0;
    const dep = f.departureUtc + delay * MINUTE;
    const arr = f.arrivalUtc + delay * MINUTE;
    const now = this.now();
    const status: FlightStatus =
      now >= arr ? "ARRIVED" : now >= dep ? "DEPARTED" : now >= dep - 40 * MINUTE ? "BOARDING" : delay > 0 ? "DELAYED" : "SCHEDULED";
    return { status, delayMinutes: delay };
  }

  private isBookable(f: Flight): boolean {
    const s = this.statusOf(f);
    if (s.status !== "SCHEDULED" && s.status !== "DELAYED") return false;
    return this.now() < f.departureUtc + s.delayMinutes * MINUTE - CHECKIN_CLOSE_MINUTES * MINUTE;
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
        const liteClosed = code === "ECO_LITE" && (capacity - seatsLeft + seatsNeeded) / capacity > 0.9;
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
    let base = f.international ? 1_200_000 + f.distanceKm * 1_000 : 400_000 + f.distanceKm * 1_100;
    if (f.airline.lowCost) base *= 0.72;
    const hour = Math.floor(((f.departureUtc + f.origin.utcOffset * HOUR) % DAY) / HOUR);
    const timeOfDay = (hour >= 6 && hour < 9) || (hour >= 17 && hour < 20) ? 1.12 : hour >= 22 || hour < 6 ? 0.85 : 1;
    const daysUntil = (f.departureUtc - this.now()) / DAY;
    const advance = daysUntil <= 3 ? 1.6 : daysUntil <= 7 ? 1.3 : daysUntil <= 14 ? 1.12 : daysUntil >= 45 ? 0.9 : 1;
    const weekday = new Date(parseDate(f.date, "date")).getUTCDay();
    const weekend = weekday === 5 || weekday === 0 ? 1.08 : 1;
    const demand = 0.9 + f.baseLoad * 0.3;
    const multiplier = this.state.flightOverrides[f.flightId]?.priceMultiplier ?? 1;
    const adultBase = roundMoney(base * timeOfDay * advance * weekend * peakFactor(f.date).factor * demand * f.priceNoise * multiplier * fare.priceFactor);
    const baseFare = type === "ADT" ? adultBase : type === "CHD" ? roundMoney(adultBase * 0.75) : Math.max(100_000, roundMoney(adultBase * 0.1));
    const vat = roundMoney(baseFare * 0.1);
    const airportFee = f.international ? (type === "INF" ? 150_000 : 450_000) : type === "INF" ? 0 : 100_000;
    return { baseFare, vat, airportFee, total: baseFare + vat + airportFee };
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

  /** Seats sold to mock "other" customers: fixed per flight. */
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
    const baselineInCabin = seats.filter((s) => s.cabin === cabin && baseline.has(s.seat)).length;
    let held = 0;
    for (const b of this.activeBookings()) {
      if (b.segments.some((s) => s.flightId === f.flightId && s.cabin === cabin)) {
        held += b.passengers.filter((p) => p.type !== "INF").length;
      }
    }
    return Math.max(0, this.capacity(f, cabin) - baselineInCabin - held);
  }

  private activeBookings(): Booking[] {
    return this.state.bookings.filter((b) => b.status === "HELD" || b.status === "TICKETED");
  }

  private directDestinations(code: string): string[] {
    return [...AIRPORT_BY_CODE.keys()].filter((d) => routeSchedule(code, d).length > 0);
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
      const firstName = toTicketName(p.firstName);
      const lastName = toTicketName(p.lastName);
      if (!NAME_RE.test(firstName) || !NAME_RE.test(lastName)) {
        throw new BookingError("INVALID_NAME", `${id}: names may contain letters, spaces, hyphens and apostrophes only (got "${p.lastName}, ${p.firstName}").`);
      }
      const dob = parseDate(p.dateOfBirth, `${id}.dateOfBirth`);
      if (dob > parseDate(this.todayVN(), "today")) throw new BookingError("INVALID_PASSENGERS", `${id}: dateOfBirth is in the future.`);
      const age = ageOn(dob, firstDay);
      const expected: PassengerType = age >= 12 ? "ADT" : age >= 2 ? "CHD" : "INF";
      if (expected !== p.type) {
        throw new BookingError(
          "PASSENGER_TYPE_MISMATCH",
          `${id} is ${age} years old on ${flights[0].date}, so the type must be ${expected} (ADT 12+, CHD 2-11, INF under 2), not ${p.type}.`,
        );
      }
      const nationality = (p.nationality ?? "VN").toUpperCase();
      if (!/^[A-Z]{2}$/.test(nationality)) throw new BookingError("INVALID_PASSENGERS", `${id}: nationality must be an ISO 3166 alpha-2 code like VN.`);
      let document: DocumentInput | undefined;
      if (p.document) {
        const number = p.document.number.replace(/\s/g, "").toUpperCase();
        if (p.document.type === "PASSPORT" && !/^[A-Z0-9]{6,12}$/.test(number)) {
          throw new BookingError("INVALID_DOCUMENT", `${id}: passport number must be 6-12 letters/digits.`);
        }
        if (p.document.type === "NATIONAL_ID" && !/^\d{9,12}$/.test(number)) {
          throw new BookingError("INVALID_DOCUMENT", `${id}: national ID (CCCD/CMND) must be 9-12 digits.`);
        }
        document = { ...p.document, number };
      }
      if (international) {
        if (document?.type !== "PASSPORT") {
          throw new BookingError("DOCUMENT_REQUIRED", `${id}: international itineraries need a passport (document.type PASSPORT, number, expiryDate).`);
        }
        if (!document.expiryDate) throw new BookingError("DOCUMENT_REQUIRED", `${id}: passport expiryDate is required.`);
        const expiry = parseDate(document.expiryDate, `${id}.document.expiryDate`);
        if (expiry < lastDeparture + 180 * DAY) {
          throw new BookingError("PASSPORT_EXPIRES_TOO_SOON", `${id}: the passport must be valid for 6 months after the last departure.`);
        }
      }
      return { id, type: p.type, title: p.title, firstName, lastName, dateOfBirth: p.dateOfBirth, nationality, document };
    });
    const counts = this.paxCounts(passengers);
    this.validatePaxCounts(counts.adults, counts.children, counts.infants);
    const keys = passengers.map((p) => `${p.firstName}|${p.lastName}|${p.dateOfBirth}`);
    if (new Set(keys).size !== keys.length) throw new BookingError("INVALID_PASSENGERS", "The same passenger is listed twice.");
    return passengers;
  }

  private validateContact(contact: CreateBookingInput["contact"]) {
    const email = contact.email.trim();
    const phone = contact.phone.replace(/[\s.\-()]/g, "");
    if (!EMAIL_RE.test(email)) throw new BookingError("INVALID_CONTACT", `Invalid contact email "${contact.email}".`);
    if (!/^\+?\d{8,15}$/.test(phone)) throw new BookingError("INVALID_CONTACT", `Invalid contact phone "${contact.phone}".`);
    return { ...(contact.name ? { name: contact.name.trim() } : {}), email, phone };
  }

  private requireFlight(flightId: string): Flight {
    const flight = findFlight(flightId);
    if (!flight) {
      throw new BookingError("FLIGHT_NOT_FOUND", `No flight with id "${flightId}". Ids look like SM214-HAN-SGN-20261220 and come from search_flights.`);
    }
    return flight;
  }

  private requireBooking(pnr: string, lastName?: string): Booking {
    const code = pnr.trim().toUpperCase();
    const booking = this.state.bookings.find((b) => b.pnr === code);
    const nameOk = lastName === undefined || booking?.passengers.some((p) => normalizeText(p.lastName) === normalizeText(lastName));
    if (!booking || !nameOk) {
      throw new BookingError("BOOKING_NOT_FOUND", `No booking ${code} with a passenger named ${lastName ?? ""}. Check the PNR and last name.`.replace(" with a passenger named .", "."));
    }
    return booking;
  }

  private requireActive(b: Booking) {
    if (b.status === "EXPIRED") throw new BookingError("BOOKING_EXPIRED", `Booking ${b.pnr} expired at ${iso(b.holdExpiresAt)} without payment. Create a new booking.`);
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
    const fares = sum(b.fares.map((f) => f.baseFare));
    const taxes = sum(b.fares.map((f) => f.vat + f.airportFee));
    const seatFees = sum(b.seats.map((s) => s.fee));
    const baggageFees = sum(b.baggage.map((x) => x.fee));
    const total = fares + taxes + seatFees + baggageFees;
    const amountPaid = sum(b.payments.filter((p) => p.status === "SUCCEEDED").map((p) => p.amount));
    const refunded = b.refund?.amount ?? 0;
    const active = b.status === "HELD" || b.status === "TICKETED";
    return { baseFares: fares, taxesAndFees: taxes, seatFees, baggageFees, total, amountPaid, refunded, balanceDue: active ? Math.max(0, total - amountPaid) : 0 };
  }

  private paymentView(p: PaymentRecord) {
    return { ...p, createdAt: iso(p.createdAt) };
  }

  private bookingView(b: Booking) {
    const totals = this.totals(b);
    const nextActions: string[] = [];
    if (b.status === "HELD") {
      nextActions.push(
        `pay_booking before ${iso(b.holdExpiresAt)} to issue tickets (balance ${totals.balanceDue} VND)`,
        "select_seats / add_baggage (optional, before paying)",
        "cancel_booking to release the seats",
      );
    } else if (b.status === "TICKETED") {
      if (totals.balanceDue > 0) nextActions.push(`pay_booking to pay ${totals.balanceDue} VND for added seats/baggage`);
      nextActions.push("select_seats / add_baggage (optional)", "cancel_booking (refund follows the fare rules)");
    }
    return {
      pnr: b.pnr,
      status: b.status,
      createdAt: iso(b.createdAt),
      ...(b.status === "HELD" || b.status === "EXPIRED" ? { holdExpiresAt: iso(b.holdExpiresAt) } : {}),
      ...(b.ticketedAt ? { ticketedAt: iso(b.ticketedAt) } : {}),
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
      price: { currency: "VND", ...totals, lines: b.fares },
      payments: b.payments.map((p) => this.paymentView(p)),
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

  /** Expires unpaid holds; returns how many expired. */
  private sweepExpired(): number {
    const now = this.now();
    let count = 0;
    for (const b of this.state.bookings) {
      if (b.status === "HELD" && b.holdExpiresAt <= now) {
        b.status = "EXPIRED";
        b.updatedAt = now;
        count++;
      }
    }
    if (count > 0) this.save();
    return count;
  }

  private load(): State {
    if (!this.dataFile || !existsSync(this.dataFile)) return emptyState();
    return { ...emptyState(), ...(JSON.parse(readFileSync(this.dataFile, "utf8")) as Partial<State>) };
  }

  private save() {
    if (!this.dataFile) return;
    mkdirSync(dirname(this.dataFile), { recursive: true });
    const tmp = `${this.dataFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.dataFile);
  }
}


