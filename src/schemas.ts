// Zod input shapes shared by the MCP tools and the customer web API.
import { z } from "zod";
import { FARE_CODES } from "./data.js";

export const date = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe(`${what} (YYYY-MM-DD)`);
export const fareCode = z.enum(FARE_CODES);
/** Marks a value only the customer can supply: Weaver drops it unless the customer or a tool result contains it. */
const customerSupplied = (description: string) => z.string().meta({ description, "x-datumbridge-grounded": true });

/** Marks a value the customer states in their own words (a city, "tomorrow"): Weaver keeps it only when the customer's message supports it. */
export const stated = <T extends z.ZodType>(schema: T, description: string): T => schema.meta({ description, "x-datumbridge-grounded": "interpreted" }) as T;

export const baggageKg = z.union([z.literal(0), z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(40)]);

export const passengerSchema = z.object({
  type: z.enum(["ADT", "CHD", "INF"]).describe("ADT 12+, CHD 2-11, INF under 2 (on the first departure date)"),
  title: z.enum(["MR", "MRS", "MS", "MSTR", "MISS"]).describe("Adults: MR, MRS, MS. Children and infants: MSTR (boy), MISS (girl)"),
  name: customerSupplied("Full name exactly as on the ID, family name first, e.g. 'Nguyễn Văn An' (stored without diacritics, upper case)").min(1),
  dateOfBirth: date("Date of birth, a past date the customer stated").meta({ "x-datumbridge-grounded": true }),
  nationality: z.string().length(2).optional().describe("ISO alpha-2, default VN"),
  document: z
    .object({
      type: z.enum(["PASSPORT", "NATIONAL_ID"]).describe("NATIONAL_ID = CCCD, 9-12 digits (domestic only). PASSPORT for international"),
      number: customerSupplied("Document number the customer stated").min(1),
      expiryDate: date("Expiry").optional(),
      issuingCountry: z.string().length(2).optional(),
    })
    .describe("Required for every passenger, including children and infants. International flights need a PASSPORT (expiryDate optional; if given, valid 6 months past the last flight)."),
  extraBaggageKg: baggageKg.optional().describe("Extra checked baggage on top of the fare allowance, bought for every segment: 10, 15, 20, 30 or 40 kg"),
  seats: z
    .array(z.string())
    .max(4)
    .optional()
    .describe("Seat per segment in travel order, e.g. ['12A', '14C']; '' skips a segment. Not for infants. Free seats: get_seat_map"),
});

export const createBookingShape = {
  segments: z
    .array(z.object({ flightId: z.string(), fareCode }))
    .min(1)
    .max(4)
    .describe("Flights to book, in travel order (round trip = 2 segments)"),
  passengers: z.array(passengerSchema).min(1).max(18),
  contact: z.object({
    name: z.string().optional().describe("Contact person's full name"),
    email: z.string().optional().describe("Optional"),
    phone: customerSupplied("Mobile number the customer stated, e.g. 0901234567 or +84901234567"),
  }),
  idempotencyKey: z.string().max(100).optional().describe("A new unique string for every new booking; repeating the very same request with the same key returns the same booking, while the same key with a different request fails"),
  dryRun: z
    .boolean()
    .optional()
    .describe("true = validate everything and return the exact price (fares, seats, baggage) without booking. Use it before asking the customer to confirm"),
};

export const createBookingSchema = z.object(createBookingShape);
