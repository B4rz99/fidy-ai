import { StartedBrowserLoginPairing, WebAuthApi } from "@fidy/server/client";
import { it as effectIt } from "@effect/vitest";
import { Duration, Effect, Fiber, Layer, Schema, type Scope } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { TestClock } from "effect/testing";
import { expect, it, vi } from "vitest";
import {
  type ProviderEndpoints,
  closeProviderPopup,
  makeProviderPoller,
} from "@/browser/provider-popup";
import { browserClientLayer } from "@/transport/browser-client-layer";

const pairing = Schema.decodeSync(StartedBrowserLoginPairing)({
  pairingId: "30000000-0000-4000-8000-000000000001",
  privateVerifier: "v".repeat(43),
  publicCode: "BCDF-GHJK",
  confirmationNumber: 47,
  expiresAt: "2026-01-01T00:10:00.000Z",
  pollingIntervalSeconds: 5,
});

type StatusStandIn = Readonly<{ status: ProviderEndpoints["status"]; checks: () => number }>;

const apiOrigin = "https://api.test.fidyapp.com";

const pendingStatus = (
  firstAnswerTakes: Duration.Input
): Effect.Effect<StatusStandIn, never, Scope.Scope> =>
  Effect.gen(function* () {
    const seen = { checks: 0 };

    const answer = HttpClient.make((request) =>
      Effect.gen(function* () {
        seen.checks += 1;

        if (seen.checks === 1) yield* TestClock.adjust(firstAnswerTakes);

        return HttpClientResponse.fromWeb(request, Response.json({ status: "pending" }));
      })
    );

    const transport = yield* Layer.build(
      browserClientLayer({
        apiOrigin,
        httpClient: Layer.succeed(HttpClient.HttpClient, answer),
        boundary: "web-auth",
      })
    );

    const client = yield* HttpApiClient.make(WebAuthApi, { baseUrl: apiOrigin }).pipe(
      Effect.provideContext(transport)
    );

    return { status: client.providerAuthentication.status, checks: () => seen.checks };
  });

effectIt.effect(
  "checks provider verification again exactly one second after a pending answer",
  () =>
    Effect.gen(function* () {
      const { status, checks } = yield* pendingStatus(Duration.zero);
      const poll = makeProviderPoller();

      yield* poll(status, { pairing });
      const next = yield* Effect.forkChild(poll(status, { pairing }));

      yield* TestClock.adjust("999 millis");
      expect(checks()).toBe(1);

      yield* TestClock.adjust("1 millis");
      expect(yield* Fiber.join(next)).toEqual({ status: "pending" });
      expect(checks()).toBe(2);
    }).pipe(Effect.scoped)
);

effectIt.effect("measures the provider verification interval from the pending answer", () =>
  Effect.gen(function* () {
    const { status, checks } = yield* pendingStatus("300 millis");
    const poll = makeProviderPoller();

    yield* poll(status, { pairing });
    const next = yield* Effect.forkChild(poll(status, { pairing }));

    yield* TestClock.adjust("999 millis");
    expect(checks()).toBe(1);

    yield* TestClock.adjust("1 millis");
    expect(yield* Fiber.join(next)).toEqual({ status: "pending" });
    expect(checks()).toBe(2);
  }).pipe(Effect.scoped)
);

it("closes an app-opened popup without reading its cross-origin location", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const target = frame.contentWindow;

  if (target === null) throw new Error("Missing popup window");

  const close = vi.fn();

  const popup = new Proxy(target, {
    get: (window, property): boolean | (() => void) => {
      if (property === "location") {
        throw new DOMException("Cross-origin access", "SecurityError");
      }

      if (property === "close") return close;

      if (property === "closed") return window.closed;

      throw new Error("Unexpected window property " + String(property));
    },
  });

  closeProviderPopup(popup);

  expect(close).toHaveBeenCalledTimes(1);
  frame.remove();
});
