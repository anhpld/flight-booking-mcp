import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BookingService, type PassengerInput } from "../src/service.js";
import { BookingError, DAY } from "../src/util.js";
import { adult, contact, makeService, pickFlight, tempFile, type Json } from "./helpers.js";

const DATE = "2027-01-12";
const RETURN = "2027-01-15";

function expectError(fn: () => unknown, code: string) {
  assert.throws(fn, (e: unknown) => e instanceof BookingError && e.code === code, `expected ${code}`);
}

const child = (given: string, family: string, dateOfBirth: string, title: "MSTR" | "MISS" = "MSTR") => ({ type: "CHD" as const, title, name: `${family} ${given}`, dateOfBirth, document: { type: "NATIONAL_ID" as const, number: "001218000456" } });
const infant = (given: string, family: string, dateOfBirth: string, title: "MSTR" | "MISS" = "MISS") => ({ type: "INF" as const, title, name: `${family} ${given}`, dateOfBirth, document: { type: "NATIONAL_ID" as const, number: "001226000789" } });

/** A free STANDARD economy seat row with at least n free letters. */
function freeRow(service: BookingService, flightId: string, n = 1): Json {
  const map: Json = service.getSeatMap(flightId);
  return map.cabins.find((c: Json) => c.cabin === "ECONOMY").rows.find((r: Json) => r.category === "STANDARD" && r.available.length >= n);
}

describe("search", () => {
  it("finds HAN-SGN flights of the three airlines, sorted, identical across instances", () => {
    const a: Json = makeService().service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE });
    const b: Json = makeService().service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE });
    assert.ok(a.outbound.flights.length >= 15, `trunk route should be busy, got ${a.outbound.flights.length}`);
    assert.deepEqual(a, b);
    assert.deepEqual([...new Set(a.outbound.flights.map((f: Json) => f.airline.code))].sort(), ["QH", "VJ", "VN"]);
    const times = a.outbound.flights.map((f: Json) => f.departureTime);
    assert.deepEqual(times, [...times].sort());
    for (const f of a.outbound.flights) {
      assert.match(f.flightId, /^(VN|QH|VJ)\d{3,4}-HAN-SGN-20270112$/);
      assert.ok(f.arrivalTime > f.departureTime);
      for (const fare of f.fares) assert.equal(fare.pricePerAdult, fare.priceBreakdown.adult.baseFare + fare.priceBreakdown.adult.vat + fare.priceBreakdown.adult.airportFee);
    }
  });

  it("resolves Vietnamese city names", () => {
    const { service } = makeService();
    const res: Json = service.searchFlights({ origin: "Hà Nội", destination: "sai gon", departureDate: DATE });
    assert.equal(res.outbound.origin, "HAN");
    assert.equal(res.outbound.destination, "SGN");
    expectError(() => service.searchFlights({ origin: "Atlantis", destination: "SGN", departureDate: DATE }), "UNKNOWN_AIRPORT");
  });

  it("returns round trips and explains routes without direct service", () => {
    const { service } = makeService();
    const rt: Json = service.searchFlights({ origin: "SGN", destination: "PQC", departureDate: DATE, returnDate: RETURN });
    assert.equal(rt.inbound.origin, "PQC");
    assert.ok(rt.inbound.flights.length > 0);
    const none: Json = service.searchFlights({ origin: "VII", destination: "BMV", departureDate: DATE });
    assert.equal(none.outbound.count, 0);
    assert.match(none.outbound.message, /No direct flights/);
  });

  it("validates dates and passengers", () => {
    const { service } = makeService();
    expectError(() => service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: "2026-12-01" }), "DATE_IN_PAST");
    expectError(() => service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: "2028-06-01" }), "DATE_TOO_FAR");
    expectError(() => service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: "2027-02-30" }), "INVALID_DATE");
    expectError(() => service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE, adults: 1, infants: 2 }), "INVALID_PASSENGERS");
  });

  it("prices Tết higher than a normal week and filters by cabin and price", () => {
    const { service } = makeService();
    const cheapest = (date: string) => {
      const r: Json = service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: date, sortBy: "price" });
      return r.outbound.flights[0].lowestPricePerAdult as number;
    };
    assert.ok(cheapest("2027-02-04") > cheapest("2027-01-20") * 1.2);
    const biz: Json = service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE, cabin: "BUSINESS" });
    assert.ok(biz.outbound.flights.every((f: Json) => f.fares.every((x: Json) => x.cabin === "BUSINESS")));
    assert.deepEqual([...new Set(biz.outbound.flights.map((f: Json) => f.airline.code))].sort(), ["QH", "VJ", "VN"], "all three airlines sell BUSINESS");
    const capped: Json = service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE, maxPricePerAdult: 2_000_000 });
    assert.ok(capped.outbound.flights.every((f: Json) => f.lowestPricePerAdult <= 2_000_000));
  });

  it("finds a flight by number", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "DAD", DATE);
    const status: Json = service.getFlightStatus(f.flightNumber, DATE);
    assert.ok(status.flights.some((x: Json) => x.flightId === f.flightId && x.status === "SCHEDULED"));
  });
});

describe("booking", () => {
  it("confirms at once with seats and baggage, then changes and cancels with refund", () => {
    const { service } = makeService();
    const out = pickFlight(service, "HAN", "SGN", DATE);
    const back = pickFlight(service, "SGN", "HAN", RETURN);
    const seatsBefore: Json = service.getFlight(out.flightId);
    const row = freeRow(service, out.flightId, 2);
    const backRow = freeRow(service, back.flightId);

    const booking: Json = service.createBooking({
      segments: [
        { flightId: out.flightId, fareCode: "STANDARD" },
        { flightId: back.flightId, fareCode: "ECO" },
      ],
      passengers: [
        { ...adult("Văn An", "Nguyễn"), seats: [`${row.row}${row.available[0]}`, `${backRow.row}${backRow.available[0]}`] },
        { ...adult("Thi Binh", "Tran", "1992-03-03"), title: "MRS", extraBaggageKg: 20 },
        { ...child("Minh", "Nguyen", "2018-07-07"), seats: [`${row.row}${row.available[1]}`.toLowerCase()] },
        infant("Bao", "Nguyen", "2026-01-01"),
      ],
      contact: { ...contact, name: "Nguyen Van An" },
    });
    assert.equal(booking.status, "CONFIRMED");
    assert.equal(booking.channel, "MCP");
    assert.match(booking.pnr, /^[A-Z2-9]{6}$/);
    assert.equal(booking.passengers[0].name, "NGUYEN VAN AN");
    assert.ok(booking.passengers.every((p: Json) => /^738\d{10}$/.test(p.ticketNumber)), "Vietnam Airlines ticket numbers");
    assert.equal(booking.price.lines.length, 8);
    // Seats: free standard seat on STANDARD, paid on ECO. Baggage: 20 kg on both segments.
    assert.deepEqual(booking.seats.map((s: Json) => [s.passengerId, s.segmentId, s.fee]), [["P1", "S1", 0], ["P1", "S2", 90_000], ["P3", "S1", 0]]);
    assert.deepEqual(booking.extraBaggage.map((b: Json) => [b.passengerId, b.segmentId, b.extraKg, b.fee]), [["P2", "S1", 20, 250_000], ["P2", "S2", 20, 250_000]]);
    assert.equal(booking.price.total, booking.price.baseFares + booking.price.taxesAndFees + 90_000 + 500_000);

    // Booked seats leave inventory (infant takes none).
    const seatsAfter: Json = service.getFlight(out.flightId);
    assert.equal(seatsAfter.cabins.find((c: Json) => c.cabin === "ECONOMY").seatsAvailable, seatsBefore.cabins.find((c: Json) => c.cabin === "ECONOMY").seatsAvailable - 3);

    expectError(() => service.selectSeats(booking.pnr, "Nguyen Van An", [{ passengerId: "P4", segmentId: "S1", seatNumber: "20A" }]), "INFANT_NO_SEAT");
    expectError(() => service.selectSeats(booking.pnr, "Nguyen Van An", [{ passengerId: "P2", segmentId: "S1", seatNumber: "1A" }]), "WRONG_CABIN");
    expectError(() => service.selectSeats(booking.pnr, "Nguyen Van An", [{ passengerId: "P3", segmentId: "S1", seatNumber: "10A" }]), "SEAT_RESTRICTED");
    expectError(() => service.selectSeats(booking.pnr, "Nguyen Van An", [{ passengerId: "P2", segmentId: "S1", seatNumber: "99Z" }]), "INVALID_SEAT");
    expectError(() => service.addBaggage(booking.pnr, "Tran Thi Binh", [{ passengerId: "P2", segmentId: "S2", extraKg: 12 }]), "INVALID_BAGGAGE");
    expectError(() => service.getBooking(booking.pnr, "Le"), "BOOKING_NOT_FOUND");
    expectError(() => service.getBooking(booking.pnr, "Nguyen"), "BOOKING_NOT_FOUND"); // the family name alone is not enough
    assert.equal((service.getBooking(booking.pnr, "  nguyễn văn   AN ") as Json).pnr, booking.pnr);

    const changed: Json = service.addBaggage(booking.pnr, "Tran Thi Binh", [{ passengerId: "P2", segmentId: "S2", extraKg: 0 }, { passengerId: "P1", segmentId: "S1", extraKg: 10 }]);
    assert.equal(changed.price.baggageFees, 250_000 + 150_000);

    const cancelled: Json = service.cancelBooking(booking.pnr, "Nguyen Van An", "change of plans");
    assert.equal(cancelled.status, "CANCELLED");
    const lines = cancelled.refund.lines;
    const fare = (seg: string, pax: string) => cancelled.price.lines.find((l: Json) => l.segmentId === seg && l.passengerId === pax);
    // S1 STANDARD: refundable minus 300k (infant no fee). S2 ECO: taxes only.
    assert.equal(lines.find((l: Json) => l.segmentId === "S1" && l.passengerId === "P1").amount, fare("S1", "P1").total - 300_000);
    assert.equal(lines.find((l: Json) => l.segmentId === "S1" && l.passengerId === "P4").amount, fare("S1", "P4").total);
    assert.equal(lines.find((l: Json) => l.segmentId === "S2" && l.passengerId === "P2").amount, fare("S2", "P2").vat + fare("S2", "P2").airportFee);
    assert.ok(cancelled.refund.amount < cancelled.price.total);
    expectError(() => service.cancelBooking(booking.pnr, "Nguyen Van An"), "ALREADY_CANCELLED");
    expectError(() => service.selectSeats(booking.pnr, "Nguyen Van An", [{ passengerId: "P1", segmentId: "S1", seatNumber: "20A" }]), "BOOKING_CANCELLED");

    // Inventory is back.
    assert.deepEqual((service.getFlight(out.flightId) as Json).cabins, seatsBefore.cabins);
  });

  it("books nothing when a seat or baggage request is invalid", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const seg = [{ flightId: f.flightId, fareCode: "STANDARD" as const }];
    expectError(() => service.createBooking({ segments: seg, passengers: [{ ...adult("An", "Le"), seats: ["99Z"] }], contact }), "INVALID_SEAT");
    expectError(() => service.createBooking({ segments: seg, passengers: [{ ...adult("An", "Le"), seats: ["20A", "21A"] }], contact }), "INVALID_SEAT");
    expectError(() => service.createBooking({ segments: seg, passengers: [{ ...adult("An", "Le"), extraBaggageKg: 12 }], contact }), "INVALID_BAGGAGE");
    const row = freeRow(service, f.flightId);
    const seat = `${row.row}${row.available[0]}`;
    expectError(
      () => service.createBooking({ segments: seg, passengers: [{ ...adult("An", "Le"), seats: [seat] }, { ...adult("Binh", "Le"), seats: [seat] }], contact }),
      "SEAT_TAKEN",
    );
    assert.equal((service.adminListBookings({}) as Json).total, 0);
  });

  it("rejects bad passengers and documents", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const seg = [{ flightId: f.flightId, fareCode: "ECO" as const }];
    expectError(() => service.createBooking({ segments: seg, passengers: [{ ...adult("Minh", "Pham", "2016-01-01") }], contact }), "PASSENGER_TYPE_MISMATCH");
    expectError(() => service.createBooking({ segments: seg, passengers: [child("Minh", "Pham", "2016-01-01")], contact }), "INVALID_PASSENGERS");
    expectError(() => service.createBooking({ segments: seg, passengers: [{ ...adult("An", "Le"), title: "MSTR" }], contact }), "INVALID_TITLE");
    expectError(() => service.createBooking({ segments: seg, passengers: [adult("An", "Le"), { ...child("Minh", "Le", "2018-01-01"), title: "MR" }], contact }), "INVALID_TITLE");
    expectError(() => service.createBooking({ segments: seg, passengers: [adult("An1", "Le")], contact }), "INVALID_NAME");
    expectError(() => service.createBooking({ segments: seg, passengers: [adult("An", "Le")], contact: { email: "nope", phone: "0901234567" } }), "INVALID_CONTACT");
    const { document: _doc, ...noDoc } = adult("An", "Le");
    expectError(() => service.createBooking({ segments: seg, passengers: [noDoc as PassengerInput], contact }), "DOCUMENT_REQUIRED");
    const dry: Json = service.createBooking({ segments: seg, passengers: [adult("Dung", "Vo")], contact, dryRun: true, idempotencyKey: "k-dry" });
    assert.equal(dry.dryRun, true);
    assert.equal((service.adminListBookings({}) as Json).total, 0, "dry run stores nothing");
    const noEmail: Json = service.createBooking({ segments: seg, passengers: [adult("Chi", "Pham")], contact: { phone: "0901234567" } });
    assert.deepEqual(noEmail.contact, { phone: "0901234567" });
    expectError(() => service.createBooking({ segments: [{ flightId: "VN999-HAN-SGN-20270112", fareCode: "ECO" }], passengers: [adult("An", "Le")], contact }), "FLIGHT_NOT_FOUND");

    const intl = pickFlight(service, "SGN", "ICN", DATE);
    const iseg = [{ flightId: intl.flightId, fareCode: "BUSINESS" as const }];
    expectError(() => service.createBooking({ segments: iseg, passengers: [adult("An", "Le")], contact }), "DOCUMENT_REQUIRED");
    expectError(
      () => service.createBooking({ segments: iseg, passengers: [{ ...adult("An", "Le"), document: { type: "PASSPORT", number: "C1234567", expiryDate: "2027-03-01" } }], contact }),
      "PASSPORT_EXPIRES_TOO_SOON",
    );
    assert.equal(
      (service.createBooking({ segments: iseg, passengers: [{ ...adult("Binh", "Tran"), document: { type: "PASSPORT", number: "C7654321" } }], contact }) as Json).status,
      "CONFIRMED",
    );
    const ok: Json = service.createBooking({
      segments: iseg,
      passengers: [{ ...adult("An", "Le"), document: { type: "PASSPORT", number: "c1234567", expiryDate: "2032-01-01", issuingCountry: "VN" } }],
      contact,
    });
    assert.equal(ok.passengers[0].document.number, "C1234567");
    assert.equal(ok.segments[0].international, true);
    assert.equal(ok.price.lines[0].airportFee, 450_000);
  });

  it("validates itineraries and fares", () => {
    const { service } = makeService();
    const out = pickFlight(service, "HAN", "SGN", DATE);
    const back = pickFlight(service, "SGN", "HAN", RETURN);
    expectError(
      () => service.createBooking({ segments: [{ flightId: back.flightId, fareCode: "ECO" }, { flightId: out.flightId, fareCode: "ECO" }], passengers: [adult("An", "Le")], contact }),
      "INVALID_ITINERARY",
    );
    const lowCost: Json = (service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE, airline: "VJ" }) as Json).outbound.flights[0];
    const narrow: Json = service.adminCreateFlight({ airline: "VJ", flightNumber: "1999", origin: "HAN", destination: "SGN", date: DATE, departureTime: "23:00", aircraft: "A20N" });
    expectError(() => service.createBooking({ segments: [{ flightId: narrow.flightId, fareCode: "BUSINESS" }], passengers: [adult("An", "Le")], contact }), "FARE_NOT_AVAILABLE");
    const vj: Json = service.createBooking({ segments: [{ flightId: lowCost.flightId, fareCode: "ECO" }], passengers: [adult("An", "Le")], contact });
    assert.match(vj.passengers[0].ticketNumber, /^978/);
  });

  it("does not give one seat to two bookings", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const row = freeRow(service, f.flightId);
    const seat = `${row.row}${row.available[0]}`;
    const mk = () => service.createBooking({ segments: [{ flightId: f.flightId, fareCode: "STANDARD" }], passengers: [adult("An", "Le")], contact }) as Json;
    const a = mk();
    const b = mk();
    service.selectSeats(a.pnr, "Le An", [{ passengerId: "P1", segmentId: "S1", seatNumber: seat }]);
    expectError(() => service.selectSeats(b.pnr, "Le An", [{ passengerId: "P1", segmentId: "S1", seatNumber: seat }]), "SEAT_TAKEN");
    const map: Json = service.getSeatMap(f.flightId);
    assert.ok(map.cabins.find((c: Json) => c.cabin === "ECONOMY").rows.find((r: Json) => r.row === row.row).occupied.includes(row.available[0]));
  });

  it("replays idempotent creates", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const input = { segments: [{ flightId: f.flightId, fareCode: "ECO" as const }], passengers: [adult("An", "Le")], contact, idempotencyKey: "order-42" };
    const a: Json = service.createBooking(input);
    const b: Json = service.createBooking(input);
    assert.equal(a.pnr, b.pnr);
    assert.equal(b.idempotentReplay, true);
    assert.equal((service.adminListBookings({}) as Json).total, 1);
  });

  it("closes booking 45 minutes before departure and shows flight status by time", () => {
    const { service, advance } = makeService();
    const today = "2026-12-17"; // T0 is 10:00 local
    const later: Json = (service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: today }) as Json).outbound.flights.at(-1);
    const b: Json = service.createBooking({ segments: [{ flightId: later.flightId, fareCode: later.fares.find((x: Json) => x.available).fareCode }], passengers: [adult("An", "Le")], contact });
    const depart = Date.parse(later.departureTime);
    advance(depart - Date.parse("2026-12-17T10:00:00+07:00") - 30 * 60_000);
    assert.equal((service.getBooking(b.pnr, "Le An") as Json).segments[0].status, "BOARDING");
    expectError(() => service.addBaggage(b.pnr, "Le An", [{ passengerId: "P1", segmentId: "S1", extraKg: 10 }]), "FLIGHT_NOT_BOOKABLE");
    advance(DAY);
    assert.equal((service.getBooking(b.pnr, "Le An") as Json).segments[0].status, "ARRIVED");
    assert.equal((service.cancelBooking(b.pnr, "Le An") as Json).refund.amount, 0);
  });
});

describe("admin", () => {
  const flight = { airline: "QH", flightNumber: "2001", origin: "HAN", destination: "PQC", date: DATE, departureTime: "07:30" };

  it("adds a flight that customers can search and book, priced from its base price", () => {
    const { service } = makeService();
    const row: Json = service.adminCreateFlight({ ...flight, basePrice: 1_000_000 });
    assert.equal(row.flightId, "QH2001-HAN-PQC-20270112");
    assert.equal(row.custom, true);
    assert.equal(row.departureTime, "2027-01-12T07:30:00+07:00");
    assert.equal(row.aircraft, "Airbus A321");
    assert.equal(row.cabins.find((c: Json) => c.cabin === "ECONOMY").seatsAvailable, 168, "admin flights start empty");

    const search: Json = service.searchFlights({ origin: "HAN", destination: "PQC", departureDate: DATE });
    const found = search.outbound.flights.find((f: Json) => f.flightId === row.flightId);
    const lite = found.fares.find((x: Json) => x.fareCode === "ECO");
    assert.equal(lite.priceBreakdown.adult.baseFare, 1_000_000);
    assert.equal(found.fares.find((x: Json) => x.fareCode === "STANDARD").priceBreakdown.adult.baseFare, 1_300_000);

    expectError(() => service.adminCreateFlight(flight), "FLIGHT_EXISTS");
    expectError(() => service.adminCreateFlight({ ...flight, flightNumber: "VN2001" }), "INVALID_FLIGHT_NUMBER");
    expectError(() => service.adminCreateFlight({ ...flight, flightNumber: "2002", departureTime: "25:00" }), "INVALID_TIME");
    expectError(() => service.adminCreateFlight({ ...flight, flightNumber: "2002", date: "2026-12-01" }), "DATE_IN_PAST");
    expectError(() => service.adminCreateFlight({ ...flight, airline: "XX" }), "UNKNOWN_AIRLINE");

    const b: Json = service.createBooking(
      { segments: [{ flightId: row.flightId, fareCode: "STANDARD" }], passengers: [{ ...adult("An", "Le"), seats: ["3A"] }], contact },
      "WEB",
    );
    assert.equal(b.channel, "WEB");
    const seats: Json = service.adminSeatMap(row.flightId);
    assert.deepEqual(seats.occupants, [{ seatNumber: "3A", pnr: b.pnr, passenger: "LE AN" }]);
    assert.match(b.passengers[0].ticketNumber, /^926/);
    const listed: Json = service.adminListFlights("HAN", "PQC", DATE);
    assert.deepEqual(listed.flights.find((f: Json) => f.flightId === row.flightId).bookings, [b.pnr]);
    expectError(() => service.adminDeleteFlight(row.flightId), "FLIGHT_HAS_BOOKINGS");
    expectError(() => service.adminDeleteFlight(pickFlight(service, "HAN", "SGN", DATE).flightId), "NOT_DELETABLE");
  });

  it("deletes an unused admin flight", () => {
    const { service } = makeService();
    const row: Json = service.adminCreateFlight(flight);
    assert.deepEqual(service.adminDeleteFlight(row.flightId), { deleted: row.flightId });
    expectError(() => service.getFlight(row.flightId), "FLIGHT_NOT_FOUND");
  });

  it("lets the admin change any flight's time and block seats", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const row: Json = service.adminUpdateFlight(f.flightId, { departureTime: "23:10", durationMinutes: 150 });
    assert.equal(row.departureTime, `${DATE}T23:10:00+07:00`);
    assert.equal(row.durationMinutes, 150);
    assert.equal(row.timeChanged, true);
    assert.equal((service.getFlight(f.flightId) as Json).arrivalTime, "2027-01-13T01:40:00+07:00");
    expectError(() => service.adminUpdateFlight(f.flightId, { departureTime: "9:00" }), "INVALID_TIME");

    const map: Json = service.getSeatMap(f.flightId);
    const eco = map.cabins.find((c: Json) => c.cabin === "ECONOMY");
    const row1 = eco.rows.find((r: Json) => r.available.length > 0);
    const seat = `${row1.row}${row1.available[0]}`;
    const before = eco.seatsAvailable;
    const blocked: Json = service.adminSetSeatBlocked(f.flightId, seat, true);
    assert.deepEqual(blocked.blockedSeats, [seat]);
    assert.equal(blocked.cabins.find((c: Json) => c.cabin === "ECONOMY").seatsAvailable, before - 1);
    expectError(
      () => service.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO" }], passengers: [{ ...adult("An", "Le"), seats: [seat] }], contact }),
      "SEAT_TAKEN",
    );
    const taken = `${row1.row}${eco.rows.find((r: Json) => r.row === row1.row).occupied[0] ?? ""}`;
    if (taken.length > String(row1.row).length) expectError(() => service.adminSetSeatBlocked(f.flightId, taken, true), "SEAT_TAKEN");
    assert.deepEqual((service.adminSetSeatBlocked(f.flightId, seat, false) as Json).blockedSeats, []);
  });

  it("lists and filters bookings", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const a: Json = service.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO" }], passengers: [adult("An", "Le")], contact });
    service.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO" }], passengers: [adult("Binh", "Tran")], contact }, "WEB");
    service.adminCancelBooking(a.pnr);
    assert.equal((service.adminListBookings({ status: "CONFIRMED" }) as Json).total, 1);
    assert.equal((service.adminListBookings({ query: "le an" }) as Json).bookings[0].pnr, a.pnr);
    assert.equal((service.adminListBookings({ flightId: f.flightId }) as Json).total, 2);
  });

  it("persists bookings and admin flights to a data file and resets", () => {
    const file = tempFile("state.json");
    const first = makeService({ dataFile: file }).service;
    const row: Json = first.adminCreateFlight(flight);
    const b: Json = first.createBooking({ segments: [{ flightId: row.flightId, fareCode: "ECO" }], passengers: [adult("An", "Le")], contact });

    const second = makeService({ dataFile: file }).service;
    assert.equal((second.getBooking(b.pnr, "Le An") as Json).status, "CONFIRMED");
    assert.ok((second.adminListFlights("HAN", "PQC", DATE) as Json).flights.some((f: Json) => f.flightId === row.flightId));
    assert.deepEqual(second.adminReset(), { reset: true, bookingsRemoved: 1, flightsRemoved: 1 });
    const third = new BookingService({ dataFile: file });
    expectError(() => third.getBooking(b.pnr, "Le An"), "BOOKING_NOT_FOUND");
  });
});

describe("dry run required", () => {
  const strict = () => {
    let now = Date.UTC(2026, 11, 29, 3, 0, 0);
    const service = new BookingService({ now: () => now, requireDryRun: true });
    return { service, advance: (ms: number) => (now += ms) };
  };
  const input = (service: BookingService, overrides: Json = {}) => {
    const flight = pickFlight(service, "HAN", "SGN", DATE);
    return { segments: [{ flightId: flight.flightId, fareCode: "ECO" as const }], passengers: [adult("An", "Le")], contact, ...overrides };
  };

  it("refuses a real booking without a dry run and books nothing", () => {
    const { service } = strict();
    expectError(() => service.createBooking(input(service)), "DRY_RUN_REQUIRED");
  });

  it("books after a dry run of the same input, once", () => {
    const { service } = strict();
    const booking = input(service);
    service.createBooking({ ...booking, dryRun: true });
    const real: Json = service.createBooking({ ...booking, idempotencyKey: "k1" });
    assert.ok(real.pnr);
    expectError(() => service.createBooking({ ...booking, idempotencyKey: "k2" }), "DRY_RUN_REQUIRED");
  });

  it("refuses when the passenger data changed after the dry run", () => {
    const { service } = strict();
    service.createBooking({ ...input(service), dryRun: true });
    expectError(() => service.createBooking(input(service, { passengers: [adult("Binh", "Le")] })), "DRY_RUN_REQUIRED");
  });

  it("refuses a dry run older than 30 minutes", () => {
    const { service, advance } = strict();
    const booking = input(service);
    service.createBooking({ ...booking, dryRun: true });
    advance(31 * 60_000);
    expectError(() => service.createBooking(booking), "DRY_RUN_REQUIRED");
  });

  it("replays an earlier booking by idempotency key without a new dry run", () => {
    const { service } = strict();
    const booking = input(service);
    service.createBooking({ ...booking, dryRun: true });
    const first: Json = service.createBooking({ ...booking, idempotencyKey: "same" });
    const again: Json = service.createBooking({ ...booking, idempotencyKey: "same" });
    assert.equal(again.pnr, first.pnr);
    assert.equal(again.idempotentReplay, true);
  });

  it("does not block the web channel", () => {
    const { service } = strict();
    const real: Json = service.createBooking(input(service), "WEB");
    assert.ok(real.pnr);
  });
});

describe("idempotency key scope", () => {
  const setup = () => {
    const service = new BookingService({ now: () => Date.UTC(2026, 11, 29, 3, 0, 0) });
    const flight = pickFlight(service, "HAN", "SGN", DATE);
    const base = { segments: [{ flightId: flight.flightId, fareCode: "ECO" as const }], passengers: [adult("An", "Le")], contact };
    return { service, flight, base };
  };

  it("replays the same request under the same key", () => {
    const { service, base } = setup();
    const first: Json = service.createBooking({ ...base, idempotencyKey: "k" });
    const again: Json = service.createBooking({ ...base, idempotencyKey: "k" });
    assert.equal(again.pnr, first.pnr);
    assert.equal(again.idempotentReplay, true);
  });

  it("refuses the same key for another passenger and books nothing", () => {
    const { service, base } = setup();
    service.createBooking({ ...base, idempotencyKey: "k" });
    expectError(() => service.createBooking({ ...base, passengers: [adult("Binh", "Le")], idempotencyKey: "k" }), "IDEMPOTENCY_KEY_REUSED");
  });

  it("refuses the same key for another fare", () => {
    const { service, base } = setup();
    service.createBooking({ ...base, idempotencyKey: "k" });
    expectError(
      () => service.createBooking({ ...base, segments: [{ ...base.segments[0], fareCode: "STANDARD" as const }], idempotencyKey: "k" }),
      "IDEMPOTENCY_KEY_REUSED",
    );
  });

  it("keeps replaying a key stored without a fingerprint (older state)", () => {
    const { service, base } = setup();
    const first: Json = service.createBooking({ ...base, idempotencyKey: "old" });
    (service as unknown as { state: { idempotencyFingerprint: Record<string, string> } }).state.idempotencyFingerprint = {};
    const again: Json = service.createBooking({ ...base, passengers: [adult("Binh", "Le")], idempotencyKey: "old" });
    assert.equal(again.pnr, first.pnr);
  });
});
