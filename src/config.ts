import { BookingService } from "./service.js";

export function serviceFromEnv(): BookingService {
  return new BookingService({
    holdMinutes: process.env.HOLD_MINUTES ? Number(process.env.HOLD_MINUTES) : undefined,
    dataFile: process.env.DATA_FILE || undefined,
  });
}

export const adminEnabled = () => process.env.ENABLE_ADMIN_TOOLS !== "false";
