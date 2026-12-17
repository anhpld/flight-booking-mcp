export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Error returned to MCP callers as `{ error: { code, message, details } }`. */
export class BookingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "BookingError";
  }
}

/** FNV-1a 32-bit hash. */
export function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic PRNG (mulberry32) seeded from a string: same seed, same mock data. */
export function seededRandom(seed: string): () => number {
  let a = hash32(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: readonly T[], rand: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function stripMarks(s: string): string {
  return s.replace(/đ/g, "d").replace(/Đ/g, "D").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** "Hồ Chí Minh" -> "ho chi minh" (for fuzzy matching). */
export function normalizeText(s: string): string {
  return stripMarks(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Passenger names as on a ticket: "Nguyễn Văn  An" -> "NGUYEN VAN AN". */
export function toTicketName(s: string): string {
  return stripMarks(s).toUpperCase().replace(/\s+/g, " ").trim();
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses YYYY-MM-DD into the UTC midnight of that calendar day. */
export function parseDate(value: string, field: string): number {
  const m = DATE_RE.exec(value);
  const ms = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
  if (!m || Number.isNaN(ms) || formatDate(ms) !== value) {
    throw new BookingError("INVALID_DATE", `${field} must be a valid date in YYYY-MM-DD format, got "${value}".`);
  }
  return ms;
}

/** UTC calendar date of an epoch, YYYY-MM-DD. */
export function formatDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Calendar date at an airport with the given UTC offset. */
export function localDate(utcMs: number, offsetHours: number): string {
  return formatDate(utcMs + offsetHours * HOUR);
}

/** "2026-12-20T08:15:00+07:00" */
export function formatLocalTime(utcMs: number, offsetHours: number): string {
  const local = new Date(utcMs + offsetHours * HOUR).toISOString().slice(0, 16);
  const sign = offsetHours >= 0 ? "+" : "-";
  const hh = String(Math.abs(offsetHours)).padStart(2, "0");
  return `${local}:00${sign}${hh}:00`;
}

export function roundMoney(vnd: number): number {
  return Math.round(vnd / 1000) * 1000;
}

export function round5(minutes: number): number {
  return Math.round(minutes / 5) * 5;
}

/** Whole years between a date of birth and a reference day (both UTC midnights). */
export function ageOn(dobMs: number, onMs: number): number {
  const dob = new Date(dobMs);
  const on = new Date(onMs);
  let age = on.getUTCFullYear() - dob.getUTCFullYear();
  const beforeBirthday =
    on.getUTCMonth() < dob.getUTCMonth() ||
    (on.getUTCMonth() === dob.getUTCMonth() && on.getUTCDate() < dob.getUTCDate());
  if (beforeBirthday) age--;
  return age;
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}
