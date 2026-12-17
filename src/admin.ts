// Admin web UI (static files in public/admin) and the JSON API it calls.
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { BookingService, BookingStatus } from "./service.js";
import { BookingError } from "./util.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public/admin", import.meta.url));

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** HTTP Basic auth (user "admin") when a password is set. */
function basicAuth(password: string | undefined) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!password) return next();
    const header = req.headers.authorization ?? "";
    const decoded = header.startsWith("Basic ") ? Buffer.from(header.slice(6), "base64").toString() : "";
    const sep = decoded.indexOf(":");
    if (sep > 0 && safeEqual(decoded.slice(0, sep), "admin") && safeEqual(decoded.slice(sep + 1), password)) return next();
    res.set("WWW-Authenticate", 'Basic realm="Flight booking admin", charset="UTF-8"').status(401).send("Unauthorized");
  };
}

const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
const num = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));

export function adminRouter(service: BookingService, options: { password?: string }): Router {
  const router = express.Router();
  router.use(basicAuth(options.password));
  router.use((req: Request, res: Response, next: NextFunction) => {
    // Relative asset and API URLs need the trailing slash.
    if (req.originalUrl === req.baseUrl) return res.redirect(301, `${req.baseUrl}/`);
    next();
  });
  router.use(express.static(PUBLIC_DIR, { index: "index.html" }));

  const api = express.Router();
  const handle =
    (fn: (req: Request) => unknown) =>
    (req: Request, res: Response): void => {
      try {
        res.json(fn(req));
      } catch (error) {
        if (error instanceof BookingError) {
          const status = error.code.endsWith("NOT_FOUND") ? 404 : error.code === "PAYMENT_FAILED" ? 402 : 400;
          res.status(status).json({ error: { code: error.code, message: error.message, details: error.details } });
        } else {
          console.error("admin API error", error);
          res.status(500).json({ error: { code: "INTERNAL_ERROR", message: String(error) } });
        }
      }
    };

  api.get("/stats", handle(() => service.adminStats()));
  api.get("/airports", handle(() => service.listAirports()));
  api.get("/fare-rules", handle(() => service.getFareRules()));
  api.get(
    "/bookings",
    handle((req) =>
      service.adminListBookings({
        status: str(req.query.status) as BookingStatus | undefined,
        flightId: str(req.query.flightId),
        query: str(req.query.query),
        limit: num(req.query.limit),
        offset: num(req.query.offset),
      }),
    ),
  );
  api.get("/bookings/:pnr", handle((req) => service.adminGetBooking(String(req.params.pnr))));
  api.post("/bookings/:pnr/cancel", handle((req) => service.adminCancelBooking(String(req.params.pnr), str(req.body?.reason))));
  api.post(
    "/bookings/:pnr/pay",
    handle((req) => service.adminPayBooking(String(req.params.pnr), req.body?.method === "EWALLET" ? "EWALLET" : "BANK_TRANSFER")),
  );
  api.get("/flights/booked", handle(() => service.adminBookedFlights()));
  api.get(
    "/flights",
    handle((req) => service.adminListFlights(String(req.query.origin ?? ""), String(req.query.destination ?? ""), String(req.query.date ?? ""))),
  );
  api.get("/flights/:flightId/seats", handle((req) => service.getSeatMap(String(req.params.flightId))));
  api.post(
    "/flights/:flightId",
    handle((req) => {
      const b = req.body ?? {};
      return service.adminUpdateFlight(String(req.params.flightId), {
        clear: b.clear === true,
        status: str(b.status) as "SCHEDULED" | "DELAYED" | "CANCELLED" | undefined,
        delayMinutes: num(b.delayMinutes),
        gate: typeof b.gate === "string" ? b.gate.trim() : undefined,
        priceMultiplier: num(b.priceMultiplier),
      });
    }),
  );
  api.post("/clock", handle((req) => service.adminTimeTravel(num(req.body?.advanceMinutes), req.body?.reset === true)));
  api.post(
    "/reset",
    handle((req) => {
      if (req.body?.confirm !== true) throw new BookingError("INVALID_REQUEST", "Send { confirm: true }.");
      return service.adminReset();
    }),
  );
  api.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { code: "NOT_FOUND", message: "Unknown admin API route." } });
  });

  router.use("/api", api);
  return router;
}
