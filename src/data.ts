// All reference data below is mock data. Airport codes/cities are real places;
// the airlines are fictional.

export interface Airport {
  code: string;
  name: string;
  city: string;
  country: string;
  countryCode: string;
  lat: number;
  lon: number;
  /** Fixed UTC offset in hours (no DST at any airport listed). */
  utcOffset: number;
  aliases?: string[];
}

export const AIRPORTS: Airport[] = [
  // Vietnam
  { code: "HAN", name: "Noi Bai International Airport", city: "Hà Nội", country: "Vietnam", countryCode: "VN", lat: 21.2212, lon: 105.8072, utcOffset: 7, aliases: ["hanoi", "hn"] },
  { code: "SGN", name: "Tan Son Nhat International Airport", city: "TP. Hồ Chí Minh", country: "Vietnam", countryCode: "VN", lat: 10.8188, lon: 106.652, utcOffset: 7, aliases: ["sai gon", "saigon", "hcm", "tphcm", "ho chi minh city"] },
  { code: "DAD", name: "Da Nang International Airport", city: "Đà Nẵng", country: "Vietnam", countryCode: "VN", lat: 16.0439, lon: 108.1994, utcOffset: 7, aliases: ["danang"] },
  { code: "HPH", name: "Cat Bi International Airport", city: "Hải Phòng", country: "Vietnam", countryCode: "VN", lat: 20.8194, lon: 106.725, utcOffset: 7 },
  { code: "VDO", name: "Van Don International Airport", city: "Quảng Ninh", country: "Vietnam", countryCode: "VN", lat: 21.1178, lon: 107.4142, utcOffset: 7, aliases: ["ha long", "halong", "van don"] },
  { code: "THD", name: "Tho Xuan Airport", city: "Thanh Hóa", country: "Vietnam", countryCode: "VN", lat: 19.9017, lon: 105.4678, utcOffset: 7 },
  { code: "VII", name: "Vinh International Airport", city: "Vinh", country: "Vietnam", countryCode: "VN", lat: 18.7376, lon: 105.6708, utcOffset: 7, aliases: ["nghe an"] },
  { code: "VDH", name: "Dong Hoi Airport", city: "Đồng Hới", country: "Vietnam", countryCode: "VN", lat: 17.515, lon: 106.5906, utcOffset: 7, aliases: ["quang binh"] },
  { code: "HUI", name: "Phu Bai International Airport", city: "Huế", country: "Vietnam", countryCode: "VN", lat: 16.4015, lon: 107.7026, utcOffset: 7, aliases: ["hue"] },
  { code: "VCL", name: "Chu Lai Airport", city: "Quảng Nam", country: "Vietnam", countryCode: "VN", lat: 15.4033, lon: 108.706, utcOffset: 7, aliases: ["chu lai", "tam ky"] },
  { code: "UIH", name: "Phu Cat Airport", city: "Quy Nhơn", country: "Vietnam", countryCode: "VN", lat: 13.955, lon: 109.042, utcOffset: 7, aliases: ["binh dinh"] },
  { code: "TBB", name: "Tuy Hoa Airport", city: "Tuy Hòa", country: "Vietnam", countryCode: "VN", lat: 13.0496, lon: 109.334, utcOffset: 7, aliases: ["phu yen"] },
  { code: "CXR", name: "Cam Ranh International Airport", city: "Nha Trang", country: "Vietnam", countryCode: "VN", lat: 11.9982, lon: 109.2194, utcOffset: 7, aliases: ["cam ranh", "khanh hoa"] },
  { code: "DLI", name: "Lien Khuong Airport", city: "Đà Lạt", country: "Vietnam", countryCode: "VN", lat: 11.75, lon: 108.3667, utcOffset: 7, aliases: ["dalat", "lam dong"] },
  { code: "BMV", name: "Buon Ma Thuot Airport", city: "Buôn Ma Thuột", country: "Vietnam", countryCode: "VN", lat: 12.6683, lon: 108.12, utcOffset: 7, aliases: ["dak lak", "ban me thuot"] },
  { code: "PXU", name: "Pleiku Airport", city: "Pleiku", country: "Vietnam", countryCode: "VN", lat: 14.0045, lon: 108.0172, utcOffset: 7, aliases: ["gia lai"] },
  { code: "VCA", name: "Can Tho International Airport", city: "Cần Thơ", country: "Vietnam", countryCode: "VN", lat: 10.0851, lon: 105.7119, utcOffset: 7 },
  { code: "PQC", name: "Phu Quoc International Airport", city: "Phú Quốc", country: "Vietnam", countryCode: "VN", lat: 10.1698, lon: 103.9931, utcOffset: 7 },
  { code: "VKG", name: "Rach Gia Airport", city: "Rạch Giá", country: "Vietnam", countryCode: "VN", lat: 9.958, lon: 105.1324, utcOffset: 7, aliases: ["kien giang"] },
  { code: "CAH", name: "Ca Mau Airport", city: "Cà Mau", country: "Vietnam", countryCode: "VN", lat: 9.1777, lon: 105.1778, utcOffset: 7 },
  { code: "VCS", name: "Con Dao Airport", city: "Côn Đảo", country: "Vietnam", countryCode: "VN", lat: 8.7318, lon: 106.633, utcOffset: 7, aliases: ["con son"] },
  // Region
  { code: "BKK", name: "Suvarnabhumi Airport", city: "Bangkok", country: "Thailand", countryCode: "TH", lat: 13.69, lon: 100.7501, utcOffset: 7, aliases: ["thai lan"] },
  { code: "SIN", name: "Changi Airport", city: "Singapore", country: "Singapore", countryCode: "SG", lat: 1.3644, lon: 103.9915, utcOffset: 8 },
  { code: "KUL", name: "Kuala Lumpur International Airport", city: "Kuala Lumpur", country: "Malaysia", countryCode: "MY", lat: 2.7456, lon: 101.7099, utcOffset: 8 },
  { code: "PNH", name: "Phnom Penh International Airport", city: "Phnom Penh", country: "Cambodia", countryCode: "KH", lat: 11.5466, lon: 104.8441, utcOffset: 7, aliases: ["campuchia"] },
  { code: "CGK", name: "Soekarno-Hatta International Airport", city: "Jakarta", country: "Indonesia", countryCode: "ID", lat: -6.1256, lon: 106.6559, utcOffset: 7 },
  { code: "DPS", name: "Ngurah Rai International Airport", city: "Bali (Denpasar)", country: "Indonesia", countryCode: "ID", lat: -8.7482, lon: 115.167, utcOffset: 8, aliases: ["bali"] },
  { code: "MNL", name: "Ninoy Aquino International Airport", city: "Manila", country: "Philippines", countryCode: "PH", lat: 14.5086, lon: 121.0194, utcOffset: 8 },
  { code: "HKG", name: "Hong Kong International Airport", city: "Hong Kong", country: "Hong Kong", countryCode: "HK", lat: 22.308, lon: 113.9185, utcOffset: 8, aliases: ["hong kong"] },
  { code: "CAN", name: "Guangzhou Baiyun International Airport", city: "Quảng Châu (Guangzhou)", country: "China", countryCode: "CN", lat: 23.3924, lon: 113.2988, utcOffset: 8 },
  { code: "PVG", name: "Shanghai Pudong International Airport", city: "Thượng Hải (Shanghai)", country: "China", countryCode: "CN", lat: 31.1443, lon: 121.8083, utcOffset: 8 },
  { code: "TPE", name: "Taiwan Taoyuan International Airport", city: "Đài Bắc (Taipei)", country: "Taiwan", countryCode: "TW", lat: 25.0797, lon: 121.2342, utcOffset: 8, aliases: ["dai loan", "taiwan"] },
  { code: "ICN", name: "Incheon International Airport", city: "Seoul", country: "South Korea", countryCode: "KR", lat: 37.4602, lon: 126.4407, utcOffset: 9, aliases: ["han quoc", "korea"] },
  { code: "NRT", name: "Narita International Airport", city: "Tokyo", country: "Japan", countryCode: "JP", lat: 35.772, lon: 140.3929, utcOffset: 9, aliases: ["nhat ban", "japan"] },
  { code: "KIX", name: "Kansai International Airport", city: "Osaka", country: "Japan", countryCode: "JP", lat: 34.4347, lon: 135.244, utcOffset: 9 },
];

export const AIRPORT_BY_CODE = new Map(AIRPORTS.map((a) => [a.code, a]));

/** Domestic hubs: every domestic route touches one of these. */
export const HUBS = new Set(["HAN", "SGN", "DAD"]);
/** Vietnamese airports with international service. */
export const INTL_GATEWAYS = new Set(["HAN", "SGN", "DAD", "CXR", "PQC", "HPH"]);

export type Cabin = "ECONOMY" | "BUSINESS";
export type FareCode = "ECO_LITE" | "ECO_STANDARD" | "ECO_FLEX" | "BUS_STANDARD" | "BUS_FLEX";
export const FARE_CODES = ["ECO_LITE", "ECO_STANDARD", "ECO_FLEX", "BUS_STANDARD", "BUS_FLEX"] as const;

export interface Airline {
  code: string;
  name: string;
  /** 3-digit prefix of ticket numbers. */
  ticketPrefix: string;
  lowCost: boolean;
  fares: FareCode[];
}

export const AIRLINES: Airline[] = [
  { code: "SM", name: "Sao Mai Airlines", ticketPrefix: "868", lowCost: false, fares: ["ECO_LITE", "ECO_STANDARD", "ECO_FLEX", "BUS_STANDARD", "BUS_FLEX"] },
  { code: "MK", name: "Mekong Air", ticketPrefix: "787", lowCost: false, fares: ["ECO_LITE", "ECO_STANDARD", "ECO_FLEX", "BUS_STANDARD", "BUS_FLEX"] },
  { code: "CD", name: "Canh Dieu Jet", ticketPrefix: "616", lowCost: true, fares: ["ECO_LITE", "ECO_STANDARD"] },
];

export const AIRLINE_BY_CODE = new Map(AIRLINES.map((a) => [a.code, a]));

export type SeatPolicy = "PAID" | "STANDARD_FREE" | "FREE";

export interface FareFamily {
  code: FareCode;
  name: string;
  cabin: Cabin;
  /** Multiplier on the route's base economy price. */
  priceFactor: number;
  carryOnKg: number;
  checkedBaggageKg: number;
  refundable: boolean;
  /** Per passenger and segment, VND. */
  refundFee: number;
  changeable: boolean;
  changeFee: number;
  seatSelection: SeatPolicy;
  description: string;
}

export const FARE_FAMILIES: Record<FareCode, FareFamily> = {
  ECO_LITE: { code: "ECO_LITE", name: "Economy Lite", cabin: "ECONOMY", priceFactor: 1, carryOnKg: 7, checkedBaggageKg: 0, refundable: false, refundFee: 0, changeable: true, changeFee: 500_000, seatSelection: "PAID", description: "Cheapest. Carry-on only, seats are paid, not refundable (only taxes and airport fees are returned)." },
  ECO_STANDARD: { code: "ECO_STANDARD", name: "Economy Standard", cabin: "ECONOMY", priceFactor: 1.25, carryOnKg: 7, checkedBaggageKg: 20, refundable: true, refundFee: 500_000, changeable: true, changeFee: 300_000, seatSelection: "STANDARD_FREE", description: "20 kg checked bag, free standard seats, refundable with a fee." },
  ECO_FLEX: { code: "ECO_FLEX", name: "Economy Flex", cabin: "ECONOMY", priceFactor: 1.6, carryOnKg: 10, checkedBaggageKg: 30, refundable: true, refundFee: 100_000, changeable: true, changeFee: 0, seatSelection: "FREE", description: "30 kg checked bag, any economy seat free, refundable with a small fee." },
  BUS_STANDARD: { code: "BUS_STANDARD", name: "Business Standard", cabin: "BUSINESS", priceFactor: 2.8, carryOnKg: 14, checkedBaggageKg: 40, refundable: true, refundFee: 300_000, changeable: true, changeFee: 0, seatSelection: "FREE", description: "Business cabin, 40 kg checked, refundable with a fee." },
  BUS_FLEX: { code: "BUS_FLEX", name: "Business Flex", cabin: "BUSINESS", priceFactor: 3.5, carryOnKg: 18, checkedBaggageKg: 50, refundable: true, refundFee: 0, changeable: true, changeFee: 0, seatSelection: "FREE", description: "Business cabin, 50 kg checked, fully refundable." },
};

export interface CabinLayout {
  cabin: Cabin;
  firstRow: number;
  lastRow: number;
  /** Seat letters grouped by aisle, e.g. ["ABC", "DEF"]. */
  blocks: string[];
  /** Rows with extra legroom (exit rows / bulkhead). */
  extraLegroomRows: number[];
  /** Rows counted as "preferred" (front of the cabin). */
  preferredRows: number[];
}

export interface AircraftType {
  code: string;
  name: string;
  cabins: CabinLayout[];
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

export const AIRCRAFT: Record<string, AircraftType> = {
  A321: {
    code: "A321",
    name: "Airbus A321",
    cabins: [
      { cabin: "BUSINESS", firstRow: 1, lastRow: 2, blocks: ["AC", "DF"], extraLegroomRows: [], preferredRows: [] },
      { cabin: "ECONOMY", firstRow: 3, lastRow: 30, blocks: ["ABC", "DEF"], extraLegroomRows: [3, 10, 11], preferredRows: range(4, 8) },
    ],
  },
  A20N: {
    code: "A20N",
    name: "Airbus A320neo",
    cabins: [{ cabin: "ECONOMY", firstRow: 1, lastRow: 30, blocks: ["ABC", "DEF"], extraLegroomRows: [1, 12, 13], preferredRows: range(2, 6) }],
  },
  B789: {
    code: "B789",
    name: "Boeing 787-9",
    cabins: [
      { cabin: "BUSINESS", firstRow: 1, lastRow: 7, blocks: ["A", "DG", "K"], extraLegroomRows: [], preferredRows: [] },
      { cabin: "ECONOMY", firstRow: 10, lastRow: 40, blocks: ["ABC", "DEFG", "HJK"], extraLegroomRows: [10, 24], preferredRows: range(11, 15) },
    ],
  },
};

/** Seat fee per fare policy and seat category, VND (domestic; x1.5 international). */
export const SEAT_FEES: Record<SeatPolicy, { standard: number; preferred: number; extraLegroom: number }> = {
  PAID: { standard: 90_000, preferred: 150_000, extraLegroom: 250_000 },
  STANDARD_FREE: { standard: 0, preferred: 100_000, extraLegroom: 200_000 },
  FREE: { standard: 0, preferred: 0, extraLegroom: 0 },
};

/** Extra checked baggage packages, VND per passenger per segment (domestic; x2 international). */
export const BAGGAGE_PACKAGES: Record<number, number> = {
  10: 150_000,
  15: 200_000,
  20: 250_000,
  30: 350_000,
  40: 450_000,
};

/** Price peaks (local departure date, inclusive). */
export const PEAK_PERIODS = [
  { from: "2026-12-23", to: "2027-01-03", factor: 1.15, name: "Year end" },
  { from: "2027-01-28", to: "2027-02-14", factor: 1.5, name: "Tết Đinh Mùi" },
  { from: "2027-04-28", to: "2027-05-03", factor: 1.3, name: "30/4 – 1/5" },
];

/** Card numbers that make mock payments fail (all pass the Luhn check). */
export const TEST_CARDS: Record<string, { code: string; message: string }> = {
  "4000000000000002": { code: "CARD_DECLINED", message: "The card was declined by the issuer." },
  "4000000000009995": { code: "INSUFFICIENT_FUNDS", message: "The card has insufficient funds." },
  "4000000000000119": { code: "PROCESSING_ERROR", message: "The payment gateway had a processing error. Try again." },
};
