// Public JSON API for the customer web page (public/): search, seat map, book, look up a booking.
import express, { type Request, type Response, type Router } from "express";
import { createBookingSchema } from "./schemas.js";
import type { BookingService } from "./service.js";
import { BookingError } from "./util.js";

export const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
export const num = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));

/** Wraps a service call: JSON result, or a BookingError mapped to an HTTP status. */
export const handle =
  (fn: (req: Request) => unknown) =>
  (req: Request, res: Response): void => {
    try {
      res.json(fn(req));
    } catch (error) {
      if (error instanceof BookingError) {
        const status = error.code.endsWith("NOT_FOUND") ? 404 : error.code === "FLIGHT_EXISTS" || error.code === "FLIGHT_HAS_BOOKINGS" ? 409 : 400;
        res.status(status).json({ error: { code: error.code, message: error.message, details: error.details } });
      } else {
        console.error("API error", error);
        res.status(500).json({ error: { code: "INTERNAL_ERROR", message: String(error) } });
      }
    }
  };

export const notFound = (_req: Request, res: Response) => {
  res.status(404).json({ error: { code: "NOT_FOUND", message: "Unknown API route." } });
};

export function webRouter(service: BookingService, options: { admin: boolean }): Router {
  const api = express.Router();
  const pax = (req: Request) => ({ adults: num(req.query.adults), children: num(req.query.children), infants: num(req.query.infants) });

  api.get("/info", handle(() => ({ admin: options.admin })));
  api.get("/airports", handle(() => service.listAirports()));
  api.get("/fare-rules", handle(() => service.getFareRules()));
  api.get(
    "/flights",
    handle((req) =>
      service.searchFlights({
        origin: String(req.query.origin ?? ""),
        destination: String(req.query.destination ?? ""),
        departureDate: String(req.query.date ?? ""),
        ...pax(req),
      }).outbound,
    ),
  );
  api.get("/flights/:flightId", handle((req) => service.getFlight(String(req.params.flightId), pax(req))));
  api.get("/flights/:flightId/seats", handle((req) => service.getSeatMap(String(req.params.flightId))));
  api.post(
    "/bookings",
    handle((req) => {
      const parsed = createBookingSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new BookingError("INVALID_REQUEST", `${issue.path.join(".") || "body"}: ${issue.message}`);
      }
      return service.createBooking(parsed.data, "WEB");
    }),
  );
  api.get("/bookings/:pnr", handle((req) => service.getBooking(String(req.params.pnr), String(req.query.name ?? ""))));
  api.use(notFound);
  return api;
}
