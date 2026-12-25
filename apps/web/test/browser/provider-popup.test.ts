import { StartedBrowserLoginPairing, WebAuthApi } from "@fidy/server/client";
import { it as effectIt } from "@effect/vitest";
import { Effect, Exit, Fiber, Layer, Schema, type Scope } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { TestClock } from "effect/testing";
import { afterEach, expect, it, vi } from "vitest";
import { tryMountProviderReturn } from "@/app/provider-return";
import {
  type ProviderEndpoints,
  awaitProviderVerification,
  closeProviderPopup,
  makeProviderPoller,
} from "@/browser/provider-popup";
import { browserClientLayer } from "@/transport/browser-client-layer";
import { type Tally, makeTally } from "../support/transitions";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const pairing = Schema.decodeSync(StartedBrowserLoginPairing)({
  pairingId: "30000000-0000-4000-8000-000000000001",
  privateVerifier: "v".repeat(43),
  publicCode: "BCDF-GHJK",
  confirmationNumber: 47,
  expiresAt: "1970-01-01T00:10:00.000Z",
  pollingIntervalSeconds: 5,
});

type StatusStandIn = Readonly<{ status: ProviderEndpoints["status"]; checks: () => number }>;

const apiOrigin = "https://api.test.fidyapp.com";

type Answer =
  | "pending"
  | "verified"
  | "rejected"
  | "refused"
  | "limited"
  | "unavailable"
  | "unreachable"
  | "cut-off";

const cutOff = (): Response =>
  new Response(
    new ReadableStream({
      start: (controller): void => {
        controller.enqueue(new TextEncoder().encode('{"status":'));
      },
      pull: (controller): void => {
        controller.error(new TypeError("network connection was lost"));
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

const statusReply = (answer: Exclude<Answer, "unreachable">): Response => {
  switch (answer) {
    case "refused":
      return Response.json({ status: "invalid" }, { status: 400 });
    case "limited":
      return Response.json(
        { error: { code: "rate_limited", retryAfterSeconds: 30 } },
        { status: 429 }
      );
    case "unavailable":
      return Response.json({ status: "unavailable" }, { status: 503 });
    case "cut-off":
      return cutOff();
    case "pending":
    case "verified":
    case "rejected":
      return Response.json({ status: answer });
  }
};

const providerStatus = ({
  answers,
  duringFirstAnswer,
}: Readonly<{
  answers: ReadonlyArray<Answer>;
  duringFirstAnswer: Effect.Effect<void>;
}>): Effect.Effect<StatusStandIn, never, Scope.Scope> =>
  Effect.gen(function* () {
    const seen = { checks: 0 };

    const answer = HttpClient.make((request) =>
      Effect.gen(function* () {
        seen.checks += 1;

        const status = answers[seen.checks - 1] ?? "pending";

        if (seen.checks === 1) yield* duringFirstAnswer;

        if (status === "unreachable") {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          });
        }

        return HttpClientResponse.fromWeb(request, statusReply(status));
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
      const { status, checks } = yield* providerStatus({
        answers: [],
        duringFirstAnswer: Effect.void,
      });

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
    const { status, checks } = yield* providerStatus({
      answers: [],
      duringFirstAnswer: TestClock.adjust("300 millis"),
    });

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

const returnChannelName = "fidy:provider-return";

const installBroadcastChannel = (): (() => number) => {
  const channels = new Set<StandInChannel>();

  class StandInChannel {
    readonly name: string;

    onmessage: (event: MessageEvent<unknown>) => void = () => undefined;

    constructor(name: string) {
      this.name = name;
      channels.add(this);
    }

    postMessage(data: unknown): void {
      for (const channel of channels) {
        if (channel !== this && channel.name === this.name) {
          channel.onmessage(new MessageEvent("message", { data }));
        }
      }
    }

    close(): void {
      channels.delete(this);
    }
  }

  vi.stubGlobal("BroadcastChannel", StandInChannel);

  return () => channels.size;
};

const post = (message: unknown): Effect.Effect<void> =>
  Effect.sync(() => {
    const channel = new BroadcastChannel(returnChannelName);
    channel.postMessage(message);
    channel.close();
  });

const signalReturn = post("returned");

type Waiting = Readonly<{
  verification: Fiber.Fiber<void, "rejected">;
  checks: () => number;
  answered: Tally;
}>;

const awaitingReturn = (
  answers: ReadonlyArray<Answer>,
  duringFirstAnswer: Effect.Effect<void> = Effect.void
): Effect.Effect<Waiting, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { status, checks } = yield* providerStatus({ answers, duringFirstAnswer });
    const answered = yield* makeTally;
    const poll = makeProviderPoller();

    const verification = yield* awaitProviderVerification({
      status,
      pairing,
      poll: (read, input) => poll(read, input).pipe(Effect.ensuring(answered.add)),
    }).pipe(Effect.forkScoped);

    yield* answered.reaches(1);

    return { verification, checks, answered };
  });

effectIt.effect("reads the status as soon as the return page announces itself and closes", () =>
  Effect.gen(function* () {
    installBroadcastChannel();
    const { verification, checks } = yield* awaitingReturn(["pending", "verified"]);
    yield* TestClock.adjust("2 seconds");
    expect(checks()).toBe(1);

    const received: Array<unknown> = [];
    const beforeClosing: Array<unknown> = [];
    const listener = new BroadcastChannel(returnChannelName);
    listener.onmessage = (event): void => {
      received.push(event.data);
    };

    vi.spyOn(window, "close").mockImplementation(() => {
      beforeClosing.push(...received);
    });
    window.history.replaceState(null, "", "/auth/google-return");

    expect(tryMountProviderReturn()).toBe(true);
    yield* Fiber.join(verification);

    expect(checks()).toBe(2);
    expect(beforeClosing).toEqual(["returned"]);
    listener.close();
  }).pipe(Effect.scoped)
);

effectIt.effect.each(["without a signal", "without BroadcastChannel"])(
  "finds the verification at the five-second backup read %s",
  (condition) =>
    Effect.gen(function* () {
      installBroadcastChannel();

      if (condition === "without BroadcastChannel") vi.stubGlobal("BroadcastChannel", undefined);

      const { verification, checks } = yield* awaitingReturn(["pending", "verified"]);

      yield* TestClock.adjust("4999 millis");
      expect(checks()).toBe(1);

      yield* TestClock.adjust("1 millis");
      yield* Fiber.join(verification);
      expect(checks()).toBe(2);
    }).pipe(Effect.scoped)
);

effectIt.effect("keeps one second between status reads however many return signals arrive", () =>
  Effect.gen(function* () {
    installBroadcastChannel();

    const { verification, checks, answered } = yield* awaitingReturn([
      "pending",
      "pending",
      "verified",
    ]);

    const burst = Effect.all([signalReturn, signalReturn, signalReturn]);

    yield* burst;
    yield* TestClock.adjust("999 millis");
    expect(checks()).toBe(1);
    yield* TestClock.adjust("1 millis");
    yield* answered.reaches(2);

    yield* burst;
    yield* TestClock.adjust("999 millis");
    expect(checks()).toBe(2);
    yield* TestClock.adjust("1 millis");
    yield* Fiber.join(verification);
    expect(checks()).toBe(3);
  }).pipe(Effect.scoped)
);

effectIt.effect("keeps a return signal that arrives while a status read is in flight", () =>
  Effect.gen(function* () {
    installBroadcastChannel();
    const { verification, checks } = yield* awaitingReturn(["pending", "verified"], signalReturn);

    yield* TestClock.adjust("1 second");
    yield* Fiber.join(verification);
    expect(checks()).toBe(2);
  }).pipe(Effect.scoped)
);

effectIt.effect("ignores any other message on the return channel", () =>
  Effect.gen(function* () {
    installBroadcastChannel();
    const { verification, checks } = yield* awaitingReturn(["pending", "verified"]);

    yield* Effect.forEach(
      ["verified", "", null, 1, { event: "returned" }, ["returned"]],
      (message) => post(message)
    );
    yield* TestClock.adjust("4999 millis");
    expect(checks()).toBe(1);

    yield* TestClock.adjust("1 millis");
    yield* Fiber.join(verification);
    expect(checks()).toBe(2);
  }).pipe(Effect.scoped)
);

effectIt.effect.each(["unavailable", "unreachable", "cut-off"] as const)(
  "reads the status again after an answer that was %s",
  (failure) =>
    Effect.gen(function* () {
      installBroadcastChannel();
      const { verification, checks } = yield* awaitingReturn([failure, failure, "verified"]);

      yield* TestClock.adjust("9999 millis");
      expect(checks()).toBe(2);

      yield* TestClock.adjust("1 millis");
      yield* Fiber.join(verification);
      expect(checks()).toBe(3);
    }).pipe(Effect.scoped)
);

effectIt.effect("waits as long as a limited read asked for, even after a return signal", () =>
  Effect.gen(function* () {
    installBroadcastChannel();
    const { verification, checks } = yield* awaitingReturn(["limited", "verified"]);

    yield* signalReturn;
    yield* TestClock.adjust("29999 millis");
    expect(checks()).toBe(1);

    yield* TestClock.adjust("1 millis");
    yield* Fiber.join(verification);
    expect(checks()).toBe(2);
  }).pipe(Effect.scoped)
);

const nextBackupRead = (): Effect.Effect<void> => TestClock.adjust("5 seconds");

const pairingExpiry = (): Effect.Effect<void> => TestClock.adjust("10 minutes");

const interruption = (verification: Waiting["verification"]): Effect.Effect<void> =>
  Fiber.interrupt(verification);

effectIt.effect.each([
  { ending: "verified", answers: ["pending", "verified"], end: nextBackupRead },
  { ending: "rejected", answers: ["pending", "rejected"], end: nextBackupRead },
  { ending: "refused", answers: ["pending", "refused"], end: nextBackupRead },
  { ending: "expired", answers: [], end: pairingExpiry },
  { ending: "interrupted", answers: [], end: interruption },
] as const)("stops listening once verification is $ending", ({ ending, answers, end }) =>
  Effect.gen(function* () {
    const openChannels = installBroadcastChannel();
    const { verification } = yield* awaitingReturn(answers);
    expect(openChannels()).toBe(1);

    yield* end(verification);
    const exit = yield* Fiber.await(verification);

    expect(Exit.isSuccess(exit)).toBe(ending === "verified");
    expect(openChannels()).toBe(0);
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
