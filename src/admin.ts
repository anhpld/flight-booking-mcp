// Admin JSON API (/admin/api), behind optional Basic auth. The page itself is public/ (admin tabs).
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { timingSafeEqual } from "node:crypto";
import type { BookingService, BookingStatus } from "./service.js";
import { BookingError } from "./util.js";
import { handle, notFound, num, str } from "./web.js";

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

export function adminRouter(service: BookingService, options: { password?: string }): Router {
  const router = express.Router();
  // The UI lives at "/": send old links to its admin tabs.
  router.get(["/", "/index.html"], (_req: Request, res: Response) => res.redirect("/#/admin/flights"));
  router.use(basicAuth(options.password));
  const api = express.Router();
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
  api.get(
    "/flights",
    handle((req) => service.adminListFlights(String(req.query.origin ?? ""), String(req.query.destination ?? ""), String(req.query.date ?? ""))),
  );
  api.post(
    "/flights",
    handle((req) => {
      const b = req.body ?? {};
      return service.adminCreateFlight({
        airline: String(b.airline ?? ""),
        flightNumber: String(b.flightNumber ?? ""),
        origin: String(b.origin ?? ""),
        destination: String(b.destination ?? ""),
        date: String(b.date ?? ""),
        departureTime: String(b.departureTime ?? ""),
        durationMinutes: num(b.durationMinutes),
        aircraft: str(b.aircraft),
        basePrice: num(b.basePrice),
      });
    }),
  );
  api.patch(
    "/flights/:flightId",
    handle((req) => service.adminUpdateFlight(String(req.params.flightId), { departureTime: str(req.body?.departureTime), durationMinutes: num(req.body?.durationMinutes) })),
  );
  api.get("/flights/:flightId/seats", handle((req) => service.adminSeatMap(String(req.params.flightId))));
  api.post(
    "/flights/:flightId/seats/:seat",
    handle((req) => service.adminSetSeatBlocked(String(req.params.flightId), String(req.params.seat), req.body?.blocked === true)),
  );
  api.delete("/flights/:flightId", handle((req) => service.adminDeleteFlight(String(req.params.flightId))));
  api.post(
    "/reset",
    handle((req) => {
      if (req.body?.confirm !== true) throw new BookingError("INVALID_REQUEST", "Send { confirm: true }.");
      return service.adminReset();
    }),
  );
  api.use(notFound);

  router.use("/api", api);
  return router;
}
