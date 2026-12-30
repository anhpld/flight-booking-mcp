import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { createBookingSchema } from "../src/schemas.js";
import { TOOLS } from "../src/tools/index.js";

test("create_booking marks customer-supplied passenger and contact fields as grounded", () => {
  const json: any = z.toJSONSchema(createBookingSchema);
  const passenger = json.properties.passengers.items.properties;
  assert.equal(passenger.name["x-datumbridge-grounded"], true);
  assert.equal(passenger.dateOfBirth["x-datumbridge-grounded"], true);
  assert.equal(passenger.document.properties.number["x-datumbridge-grounded"], true);
  assert.equal(json.properties.contact.properties.phone["x-datumbridge-grounded"], true);
  assert.equal(json.properties.segments.items.properties.flightId["x-datumbridge-grounded"], undefined);
});

test("search_flights marks route and dates as stated by the customer, not literal", () => {
  const tool = TOOLS.find((t) => t.name === "search_flights")!;
  const json: any = z.toJSONSchema(tool.schema);
  for (const key of ["origin", "destination", "departureDate", "returnDate"]) {
    assert.equal(json.properties[key]["x-datumbridge-grounded"], "interpreted", key);
    assert.ok(json.properties[key].description, key);
  }
  assert.equal(json.properties.adults["x-datumbridge-grounded"], undefined);
});
