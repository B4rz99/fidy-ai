import { expect, it } from "@effect/vitest";
import { DateTime } from "effect";
import { IanaTimeZone } from "~/kernel/context.pure";
import { decideInsightDelivery, deliveryWindowOf } from "./decisions.pure";

it("maps ready, deferred and expired decisions to their observable delivery windows", () => {
  const scheduledAt = DateTime.makeUnsafe("2026-10-11T23:00:00Z");
  const expiresAt = DateTime.makeUnsafe("2026-10-12T23:00:00Z");
  const timeZone = IanaTimeZone.make("America/Bogota");

  const ready = decideInsightDelivery({
    scheduledAt,
    expiresAt,
    timeZone,
    now: DateTime.makeUnsafe("2026-10-11T23:59:59.999Z"),
  });

  const deferred = decideInsightDelivery({
    scheduledAt,
    expiresAt,
    timeZone,
    now: DateTime.makeUnsafe("2026-10-12T00:00:00Z"),
  });

  const expired = decideInsightDelivery({ scheduledAt, expiresAt, timeZone, now: expiresAt });

  expect(deliveryWindowOf(ready)).toEqual({ status: "ready" });
  expect(deliveryWindowOf(deferred)).toEqual({
    status: "deferred",
    until: DateTime.makeUnsafe("2026-10-12T14:00:00Z").epochMilliseconds,
  });
  expect(deliveryWindowOf(expired)).toEqual({ status: "expired" });
});
