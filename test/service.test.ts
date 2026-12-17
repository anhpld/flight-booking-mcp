import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BookingService } from "../src/service.js";
import { BookingError, MINUTE } from "../src/util.js";
import { adult, contact, makeService, pickFlight, tempFile, type Json } from "./helpers.js";

const DATE = "2027-01-12";
const RETURN = "2027-01-15";

function expectError(fn: () => unknown, code: string) {
  assert.throws(fn, (e: unknown) => e instanceof BookingError && e.code === code, `expected ${code}`);
}

describe("search", () => {
  it("finds HAN-SGN flights, sorted, identical across instances", () => {
    const a: Json = makeService().service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE });
    const b: Json = makeService().service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE });
    assert.ok(a.outbound.flights.length >= 15, `trunk route should be busy, got ${a.outbound.flights.length}`);
    assert.deepEqual(a, b);
    const times = a.outbound.flights.map((f: Json) => f.departureTime);
    assert.deepEqual(times, [...times].sort());
    for (const f of a.outbound.flights) {
      assert.match(f.flightId, /^[A-Z]{2}\d{3,4}-HAN-SGN-20270112$/);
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
    assert.ok(biz.outbound.flights.every((f: Json) => f.fares.every((x: Json) => x.cabin === "BUSINESS") && f.airline.code !== "CD"));
    const capped: Json = service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE, maxPricePerAdult: 2_000_000 });
    assert.ok(capped.outbound.flights.every((f: Json) => f.lowestPricePerAdult <= 2_000_000));
  });

  it("finds a flight by number", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "DAD", DATE);
    const status: Json = service.getFlightStatus(f.flightNumber, DATE);
    assert.ok(status.flights.some((x: Json) => x.flightId === f.flightId));
  });
});

describe("booking flow", () => {
  it("holds, seats, baggage, failed then successful payment, cancel with refund", () => {
    const { service } = makeService();
    const out = pickFlight(service, "HAN", "SGN", DATE);
    const back = pickFlight(service, "SGN", "HAN", RETURN);
    const seatsBefore: Json = service.getFlight(out.flightId);

    const booking: Json = service.createBooking({
      segments: [
        { flightId: out.flightId, fareCode: "ECO_STANDARD" },
        { flightId: back.flightId, fareCode: "ECO_LITE" },
      ],
      passengers: [
        adult("Văn An", "Nguyễn"),
        { ...adult("Thi Binh", "Tran", "1992-03-03"), title: "MRS" },
        { type: "CHD", firstName: "Minh", lastName: "Nguyen", dateOfBirth: "2018-07-07" },
        { type: "INF", firstName: "Bao", lastName: "Nguyen", dateOfBirth: "2026-01-01" },
      ],
      contact,
    });
    assert.equal(booking.status, "HELD");
    assert.match(booking.pnr, /^[A-Z2-9]{6}$/);
    assert.equal(booking.passengers[0].firstName, "VAN AN");
    assert.equal(booking.passengers[0].lastName, "NGUYEN");
    assert.equal(booking.price.lines.length, 8);
    assert.equal(booking.price.total, booking.price.balanceDue);
    assert.equal(booking.holdExpiresAt, new Date(Date.UTC(2026, 11, 17, 3, 30)).toISOString());

    // Held seats leave inventory (infant takes none).
    const seatsAfter: Json = service.getFlight(out.flightId);
    assert.equal(seatsAfter.cabins.find((c: Json) => c.cabin === "ECONOMY").seatsAvailable, seatsBefore.cabins.find((c: Json) => c.cabin === "ECONOMY").seatsAvailable - 3);

    // Seats: free standard seat on ECO_STANDARD, paid on ECO_LITE.
    const map: Json = service.getSeatMap(out.flightId);
    const eco = map.cabins.find((c: Json) => c.cabin === "ECONOMY");
    const row = eco.rows.find((r: Json) => r.category === "STANDARD" && r.available.length >= 2);
    const backMap: Json = service.getSeatMap(back.flightId);
    const backRow = backMap.cabins.find((c: Json) => c.cabin === "ECONOMY").rows.find((r: Json) => r.category === "STANDARD" && r.available.length >= 1);
    const seated: Json = service.selectSeats(booking.pnr, "nguyen", [
      { passengerId: "P1", segmentId: "S1", seatNumber: `${row.row}${row.available[0]}` },
      { passengerId: "P3", segmentId: "S1", seatNumber: `${row.row}${row.available[1]}`.toLowerCase() },
      { passengerId: "P1", segmentId: "S2", seatNumber: `${backRow.row}${backRow.available[0]}` },
    ]);
    assert.deepEqual(seated.seats.map((s: Json) => s.fee), [0, 0, 90_000]);
    expectError(() => service.selectSeats(booking.pnr, "Nguyen", [{ passengerId: "P4", segmentId: "S1", seatNumber: "20A" }]), "INFANT_NO_SEAT");
    expectError(() => service.selectSeats(booking.pnr, "Nguyen", [{ passengerId: "P2", segmentId: "S1", seatNumber: "1A" }]), "WRONG_CABIN");
    expectError(() => service.selectSeats(booking.pnr, "Nguyen", [{ passengerId: "P3", segmentId: "S1", seatNumber: "10A" }]), "SEAT_RESTRICTED");
    expectError(() => service.selectSeats(booking.pnr, "Nguyen", [{ passengerId: "P2", segmentId: "S1", seatNumber: "99Z" }]), "INVALID_SEAT");

    const bagged: Json = service.addBaggage(booking.pnr, "Tran", [{ passengerId: "P2", segmentId: "S2", extraKg: 20 }]);
    assert.equal(bagged.price.baggageFees, 250_000);
    expectError(() => service.addBaggage(booking.pnr, "Tran", [{ passengerId: "P2", segmentId: "S2", extraKg: 12 }]), "INVALID_BAGGAGE");
    expectError(() => service.getBooking(booking.pnr, "Le"), "BOOKING_NOT_FOUND");

    const due = bagged.price.balanceDue;
    assert.equal(due, bagged.price.total);
    const card = { holderName: "NGUYEN VAN AN", expiry: "12/29", cvv: "123" };
    expectError(() => service.payBooking(booking.pnr, "Nguyen", { method: "CARD", card: { ...card, number: "4000 0000 0000 0002" } }), "PAYMENT_FAILED");
    expectError(() => service.payBooking(booking.pnr, "Nguyen", { method: "CARD", card: { ...card, number: "4111111111111112" } }), "INVALID_CARD");
    expectError(() => service.payBooking(booking.pnr, "Nguyen", { method: "CARD", card: { ...card, number: "4111111111111111", expiry: "11/26" } }), "PAYMENT_FAILED");
    expectError(() => service.payBooking(booking.pnr, "Nguyen", { method: "BANK_TRANSFER", amount: due - 1000 }), "AMOUNT_MISMATCH");
    assert.equal((service.getBooking(booking.pnr, "Nguyen") as Json).status, "HELD");

    const paid: Json = service.payBooking(booking.pnr, "Nguyen", { method: "CARD", amount: due, card: { ...card, number: "4111111111111111" } });
    assert.equal(paid.payment.status, "SUCCEEDED");
    assert.equal(paid.payment.cardLast4, "1111");
    assert.equal(paid.booking.status, "TICKETED");
    assert.equal(paid.booking.price.balanceDue, 0);
    assert.equal(paid.booking.payments.length, 3); // declined + expired card + success (Luhn errors are not attempts)
    assert.ok(paid.booking.passengers.every((p: Json) => /^868\d{10}$/.test(p.ticketNumber)));
    expectError(() => service.payBooking(booking.pnr, "Nguyen", { method: "EWALLET" }), "NOTHING_TO_PAY");

    // Extras after ticketing create a balance.
    const upgraded: Json = service.addBaggage(booking.pnr, "Nguyen", [{ passengerId: "P1", segmentId: "S1", extraKg: 10 }]);
    assert.equal(upgraded.price.balanceDue, 150_000);
    expectError(() => service.addBaggage(booking.pnr, "Nguyen", [{ passengerId: "P1", segmentId: "S1", extraKg: 0 }]), "BAGGAGE_ALREADY_PAID");
    service.payBooking(booking.pnr, "Nguyen", { method: "EWALLET" });

    const cancelled: Json = service.cancelBooking(booking.pnr, "Nguyen", "change of plans");
    assert.equal(cancelled.status, "CANCELLED");
    const lines = cancelled.refund.lines;
    const fare = (seg: string, pax: string) => cancelled.price.lines.find((l: Json) => l.segmentId === seg && l.passengerId === pax);
    // S1 ECO_STANDARD: refundable minus 500k (infant no fee). S2 ECO_LITE: taxes only.
    assert.equal(lines.find((l: Json) => l.segmentId === "S1" && l.passengerId === "P1").amount, fare("S1", "P1").total - 500_000);
    assert.equal(lines.find((l: Json) => l.segmentId === "S1" && l.passengerId === "P4").amount, fare("S1", "P4").total);
    assert.equal(lines.find((l: Json) => l.segmentId === "S2" && l.passengerId === "P2").amount, fare("S2", "P2").vat + fare("S2", "P2").airportFee);
    assert.ok(cancelled.refund.amount < cancelled.price.amountPaid);
    expectError(() => service.cancelBooking(booking.pnr, "Nguyen"), "ALREADY_CANCELLED");

    // Inventory is back.
    const released: Json = service.getFlight(out.flightId);
    assert.deepEqual(released.cabins, seatsBefore.cabins);
  });

  it("expires unpaid holds and releases their seats", () => {
    const { service, advance } = makeService({ holdMinutes: 15 });
    const f = pickFlight(service, "SGN", "DAD", DATE);
    const before: Json = service.getFlight(f.flightId);
    const b: Json = service.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO_FLEX" }], passengers: [adult("An", "Le")], contact });
    advance(14 * MINUTE);
    assert.equal((service.getBooking(b.pnr, "Le") as Json).status, "HELD");
    advance(2 * MINUTE);
    assert.equal((service.getBooking(b.pnr, "Le") as Json).status, "EXPIRED");
    expectError(() => service.payBooking(b.pnr, "Le", { method: "BANK_TRANSFER" }), "BOOKING_EXPIRED");
    assert.deepEqual((service.getFlight(f.flightId) as Json).cabins, before.cabins);
  });

  it("admin time travel expires holds too", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const b: Json = service.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO_LITE" }], passengers: [adult("An", "Le")], contact });
    const tt: Json = service.adminTimeTravel(31);
    assert.equal(tt.holdsExpired, 1);
    assert.equal((service.adminGetBooking(b.pnr) as Json).status, "EXPIRED");
  });

  it("rejects bad passengers and documents", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const seg = [{ flightId: f.flightId, fareCode: "ECO_LITE" as const }];
    expectError(() => service.createBooking({ segments: seg, passengers: [{ ...adult("Minh", "Pham", "2016-01-01") }], contact }), "PASSENGER_TYPE_MISMATCH");
    expectError(() => service.createBooking({ segments: seg, passengers: [{ type: "CHD", firstName: "Minh", lastName: "Pham", dateOfBirth: "2016-01-01" }], contact }), "INVALID_PASSENGERS");
    expectError(() => service.createBooking({ segments: seg, passengers: [adult("An1", "Le")], contact }), "INVALID_NAME");
    expectError(() => service.createBooking({ segments: seg, passengers: [adult("An", "Le")], contact: { email: "nope", phone: "0901234567" } }), "INVALID_CONTACT");
    expectError(() => service.createBooking({ segments: [{ flightId: "SM999-HAN-SGN-20270112", fareCode: "ECO_LITE" }], passengers: [adult("An", "Le")], contact }), "FLIGHT_NOT_FOUND");

    const intl = pickFlight(service, "SGN", "ICN", DATE);
    const iseg = [{ flightId: intl.flightId, fareCode: "BUS_FLEX" as const }];
    expectError(() => service.createBooking({ segments: iseg, passengers: [adult("An", "Le")], contact }), "DOCUMENT_REQUIRED");
    expectError(
      () => service.createBooking({ segments: iseg, passengers: [{ ...adult("An", "Le"), document: { type: "PASSPORT", number: "C1234567", expiryDate: "2027-03-01" } }], contact }),
      "PASSPORT_EXPIRES_TOO_SOON",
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
      () => service.createBooking({ segments: [{ flightId: back.flightId, fareCode: "ECO_LITE" }, { flightId: out.flightId, fareCode: "ECO_LITE" }], passengers: [adult("An", "Le")], contact }),
      "INVALID_ITINERARY",
    );
    const lowCost: Json = (service.searchFlights({ origin: "HAN", destination: "SGN", departureDate: DATE, airline: "CD" }) as Json).outbound.flights[0];
    expectError(() => service.createBooking({ segments: [{ flightId: lowCost.flightId, fareCode: "BUS_FLEX" }], passengers: [adult("An", "Le")], contact }), "FARE_NOT_AVAILABLE");
  });

  it("does not give one seat to two bookings", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const seat = (service.getSeatMap(f.flightId) as Json).cabins[1].rows.find((r: Json) => r.category === "STANDARD" && r.available.length).row;
    const letter = (service.getSeatMap(f.flightId) as Json).cabins[1].rows.find((r: Json) => r.row === seat).available[0];
    const mk = () => service.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO_FLEX" }], passengers: [adult("An", "Le")], contact }) as Json;
    const a = mk();
    const b = mk();
    service.selectSeats(a.pnr, "Le", [{ passengerId: "P1", segmentId: "S1", seatNumber: `${seat}${letter}` }]);
    expectError(() => service.selectSeats(b.pnr, "Le", [{ passengerId: "P1", segmentId: "S1", seatNumber: `${seat}${letter}` }]), "SEAT_TAKEN");
    const map: Json = service.getSeatMap(f.flightId);
    assert.ok(map.cabins[1].rows.find((r: Json) => r.row === seat).occupied.includes(letter));
  });

  it("replays idempotent creates", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const input = { segments: [{ flightId: f.flightId, fareCode: "ECO_LITE" as const }], passengers: [adult("An", "Le")], contact, idempotencyKey: "order-42" };
    const a: Json = service.createBooking(input);
    const b: Json = service.createBooking(input);
    assert.equal(a.pnr, b.pnr);
    assert.equal(b.idempotentReplay, true);
    assert.equal((service.adminListBookings({}) as Json).total, 1);
  });
});

describe("admin", () => {
  it("airline cancellation refunds everything; delays show up in status", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "PQC", DATE);
    const b: Json = service.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO_LITE" }], passengers: [adult("An", "Le")], contact });
    service.payBooking(b.pnr, "Le", { method: "BANK_TRANSFER" });

    const delayed: Json = service.adminUpdateFlight(f.flightId, { status: "DELAYED", delayMinutes: 90, gate: "B7" });
    assert.equal(delayed.flight.status, "DELAYED");
    assert.equal(delayed.flight.gate, "B7");
    assert.deepEqual(delayed.affectedBookings, [b.pnr]);

    service.adminUpdateFlight(f.flightId, { status: "CANCELLED" });
    const search: Json = service.searchFlights({ origin: "HAN", destination: "PQC", departureDate: DATE });
    assert.ok(!search.outbound.flights.some((x: Json) => x.flightId === f.flightId), "cancelled flights are not offered");
    const cancelled: Json = service.cancelBooking(b.pnr, "Le");
    assert.equal(cancelled.refund.amount, cancelled.price.amountPaid);

    const stats: Json = service.adminStats();
    assert.equal(stats.bookings.CANCELLED, 1);
    assert.equal(stats.revenueVnd.net, 0);
  });

  it("price multiplier affects new quotes", () => {
    const { service } = makeService();
    const f = pickFlight(service, "HAN", "SGN", DATE);
    const before = (service.getFlight(f.flightId) as Json).fares[0].priceBreakdown.adult.baseFare;
    service.adminUpdateFlight(f.flightId, { priceMultiplier: 2 });
    const after = (service.getFlight(f.flightId) as Json).fares[0].priceBreakdown.adult.baseFare;
    assert.ok(Math.abs(after - before * 2) <= 1000);
  });

  it("persists to a data file and resets", () => {
    const file = tempFile("state.json");
    const first = makeService({ dataFile: file }).service;
    const f = pickFlight(first, "HAN", "SGN", DATE);
    const b: Json = first.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO_LITE" }], passengers: [adult("An", "Le")], contact });
    first.payBooking(b.pnr, "Le", { method: "EWALLET" });

    const second = makeService({ dataFile: file }).service;
    assert.equal((second.getBooking(b.pnr, "Le") as Json).status, "TICKETED");
    second.adminReset();
    const third = new BookingService({ dataFile: file });
    expectError(() => third.getBooking(b.pnr, "Le"), "BOOKING_NOT_FOUND");
  });
});
