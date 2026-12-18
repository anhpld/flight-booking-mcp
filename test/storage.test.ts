import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { S3Storage, type S3Like } from "../src/storage.js";
import { adult, contact, makeService, pickFlight, type Json } from "./helpers.js";
import { BookingService } from "../src/service.js";

/** In-memory S3: one object per key; failPuts makes the next n PUTs throw. */
function fakeS3() {
  const objects = new Map<string, string>();
  const s3 = {
    objects,
    puts: 0,
    failPuts: 0,
    async send(cmd: GetObjectCommand | PutObjectCommand): Promise<any> {
      const { Bucket, Key } = cmd.input;
      const id = `${Bucket}/${Key}`;
      if (cmd instanceof GetObjectCommand) {
        const body = objects.get(id);
        if (body === undefined) throw Object.assign(new Error("not found"), { name: "NoSuchKey" });
        return { Body: { transformToString: async () => body } };
      }
      s3.puts++;
      if (s3.failPuts > 0) {
        s3.failPuts--;
        throw new Error("network down");
      }
      objects.set(id, String((cmd as PutObjectCommand).input.Body));
      return {};
    },
  };
  return s3 satisfies S3Like;
}

describe("S3 storage", () => {
  it("keeps bookings in an S3 object across restarts", async () => {
    const s3 = fakeS3();
    const first = new S3Storage("bucket", "app/state.json", s3);
    await first.init();
    const { service } = makeService();
    const svc = new BookingService({ storage: first, now: () => Date.parse("2026-12-17T03:00:00Z") });
    await first.flush();
    assert.ok(s3.objects.has("bucket/app/state.json"), "an empty state is created at startup");

    const f = pickFlight(service, "HAN", "SGN", "2027-01-12");
    const b: Json = svc.createBooking({ segments: [{ flightId: f.flightId, fareCode: "ECO" }], passengers: [adult("An", "Le")], contact });
    await first.flush();

    const second = new S3Storage("bucket", "app/state.json", s3);
    await second.init();
    const again = new BookingService({ storage: second, now: () => Date.parse("2026-12-17T03:00:00Z") });
    assert.equal((again.getBooking(b.pnr, "Le An") as Json).status, "CONFIRMED");
  });

  it("uploads only the latest state and retries failed uploads", async () => {
    const s3 = fakeS3();
    const storage = new S3Storage("b", "k", s3, 1);
    await storage.init();
    s3.failPuts = 1;
    storage.save({ n: 1 });
    storage.save({ n: 2 });
    storage.save({ n: 3 });
    await storage.flush();
    assert.deepEqual(JSON.parse(s3.objects.get("b/k")!), { n: 3 });
    assert.ok(s3.puts <= 3, `saves made during an upload are merged (got ${s3.puts} PUTs)`);
  });
});
