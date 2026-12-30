import { fileURLToPath } from "node:url";
import { BookingService } from "./service.js";
import { FileStorage, S3Storage, type Storage } from "./storage.js";

/** Default data file: <project>/data/state.json, whatever the working directory (src/ and dist/ sit one level down). */
export const DEFAULT_DATA_FILE = fileURLToPath(new URL("../data/state.json", import.meta.url));

/** Bookings and admin flights are saved to DATA_FILE (default data/state.json). DATA_FILE=memory keeps them in RAM only. */
export function dataFileFromEnv(): string | undefined {
  const env = process.env.DATA_FILE?.trim();
  return env === "memory" ? undefined : env || DEFAULT_DATA_FILE;
}

/**
 * S3_BUCKET set: state in s3://S3_BUCKET/S3_KEY (credentials and region from the usual AWS env vars or IAM role).
 * Otherwise the local file from dataFileFromEnv().
 */
export async function storageFromEnv(): Promise<Storage | undefined> {
  const bucket = process.env.S3_BUCKET?.trim();
  if (bucket) {
    const s3 = new S3Storage(bucket, process.env.S3_KEY?.trim() || "flight-booking/state.json");
    await s3.init();
    return s3;
  }
  const file = dataFileFromEnv();
  return file ? new FileStorage(file) : undefined;
}

export async function serviceFromEnv(): Promise<{ service: BookingService; storage?: Storage }> {
  const storage = await storageFromEnv();
  return { service: new BookingService({ storage, requireDryRun: process.env.REQUIRE_DRY_RUN !== "false" }), storage };
}

/** On SIGTERM/SIGINT (e.g. a redeploy), wait for pending S3 writes (at most 10 s) before exiting. */
export function flushOnExit(storage: Storage | undefined) {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, async () => {
      await Promise.race([storage?.flush(), new Promise((r) => setTimeout(r, 10_000))]);
      process.exit(0);
    });
  }
}

/** The admin API and admin tabs are on unless ENABLE_ADMIN=false. */
export const adminEnabled = () => process.env.ENABLE_ADMIN !== "false";
