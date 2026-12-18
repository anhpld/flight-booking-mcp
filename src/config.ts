import { fileURLToPath } from "node:url";
import { BookingService } from "./service.js";

/** Default data file: <project>/data/state.json, whatever the working directory (src/ and dist/ sit one level down). */
export const DEFAULT_DATA_FILE = fileURLToPath(new URL("../data/state.json", import.meta.url));

/** Bookings and admin flights are saved to DATA_FILE (default data/state.json). DATA_FILE=memory keeps them in RAM only. */
export function dataFileFromEnv(): string | undefined {
  const env = process.env.DATA_FILE?.trim();
  return env === "memory" ? undefined : env || DEFAULT_DATA_FILE;
}

export function serviceFromEnv(): BookingService {
  return new BookingService({ dataFile: dataFileFromEnv() });
}

/** The admin API and admin tabs are on unless ENABLE_ADMIN=false. */
export const adminEnabled = () => process.env.ENABLE_ADMIN !== "false";
