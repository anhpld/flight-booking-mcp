// The two error channels of CONTRACT.md: JSON-RPC errors (RpcError) and business failures (the envelope).
import { readFileSync } from "node:fs";
import type { BookingError } from "../util.js";

/** Thrown when the handler does not run (or crashed): becomes a JSON-RPC `error`, never an envelope. */
export class RpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export const RPC = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  SESSION: -32000,
  NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
} as const;

/** contract/error-codes.json is the only list of codes; `retryable` is sent exactly as written there. */
const file = new URL("../../contract/error-codes.json", import.meta.url);
export const ERROR_CODES: ReadonlyMap<string, boolean> = new Map(
  (JSON.parse(readFileSync(file, "utf8")).codes as { error_code: string; retryable: boolean }[]).map((c) => [c.error_code, c.retryable]),
);

/** The web API keeps its own names; Weaver has one code for every failed id lookup. */
export const contractCode = (code: string) => (code === "FLIGHT_NOT_FOUND" || code === "BOOKING_NOT_FOUND" ? "NOT_FOUND" : code);

/** Failure envelope (contract/envelope.schema.json). `details` sits beside `error`, whose fields are fixed. */
export function errorEnvelope(error: BookingError) {
  const code = contractCode(error.code);
  return {
    success: false,
    error: { error_code: code, error_message: error.message, retryable: ERROR_CODES.get(code) ?? false, original_provider_error: null },
    ...(error.details ? { details: error.details } : {}),
  };
}
