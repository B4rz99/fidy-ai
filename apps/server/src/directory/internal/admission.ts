import { Array as Arr, Clock, Effect, Option, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import { unavailable } from "~/browser-login/browser-login";
import {
  appLoginPaths,
  browserLoginPaths,
  browserLoginUnavailableBody,
} from "~/browser-login/declarations";
import { patPairingUnavailableBody } from "~/tokens/declarations";
import { hourMs } from "~/kernel/time.pure";

const minute = 60000;

const millisecondsPerSecond = 1000;

const limitedStartBodies = new Map<string, unknown>([
  [browserLoginPaths.start, browserLoginUnavailableBody],
  [appLoginPaths.start, browserLoginUnavailableBody],
  ["/pat-pairings", patPairingUnavailableBody],
]);

const limitedResponse = (retryAfterSeconds: number, body: unknown): Response =>
  Response.json(body, {
    status: 429,
    headers: { "cache-control": "no-store", "retry-after": String(retryAfterSeconds) },
  });

export const limitReply = (retryAfterSeconds: number): Response =>
  limitedResponse(retryAfterSeconds, { error: { code: "rate_limited", retryAfterSeconds } });

type Window = Readonly<{ scope: string; limit: number; duration: number }>;

export const whatsAppSendWindow: Window = {
  scope: "whatsapp-sends",
  limit: 1000,
  duration: hourMs,
};

const FullWindow = Schema.Array(Schema.Struct({ reopensAt: Schema.Int }));

const fullUntil = Effect.fn(function* (window: Window, now: number) {
  const sql = yield* SqliteClient;

  const rows = yield* Schema.decodeUnknownEffect(FullWindow)(
    yield* sql`SELECT expires_at_ms AS reopensAt FROM bootstrap_admissions WHERE scope=${window.scope} AND expires_at_ms>${now} ORDER BY expires_at_ms DESC LIMIT 1 OFFSET ${window.limit - 1}`
  );

  return Option.map(Arr.head(rows), ({ reopensAt }) => reopensAt);
});

export const chargeBootstrapWindows = Effect.fn(function* (windows: ReadonlyArray<Window>) {
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* sql`DELETE FROM bootstrap_admissions WHERE id IN(SELECT id FROM bootstrap_admissions WHERE expires_at_ms<=${now} ORDER BY expires_at_ms LIMIT 32)`;

    const full = Arr.getSomes(yield* Effect.forEach(windows, (window) => fullUntil(window, now)));

    if (Arr.isArrayNonEmpty(full)) {
      return Option.some(Math.ceil((Math.max(...full) - now) / millisecondsPerSecond));
    }

    yield* Effect.forEach(
      windows,
      (window) =>
        sql`INSERT INTO bootstrap_admissions(scope,expires_at_ms) VALUES(${window.scope},${now + window.duration})`,
      { discard: true }
    );

    return Option.none<number>();
  }).pipe(withStoreCapacity("growth"));
});

export const admitBootstrap = Effect.fn(function* (
  request: Request,
  sourceHeader: string = "x-provider-source"
) {
  const source = request.headers.get(sourceHeader) ?? "";

  if (!/^[a-f0-9]{64}$/u.test(source)) return Option.some(unavailable());
  const path = new URL(request.url).pathname;

  const cheap =
    path.endsWith("/status") || path.endsWith("/disclosure") || path.endsWith("/redeem");

  const exchangeWindows = cheap
    ? []
    : [
        { scope: "exchange:" + source, limit: 30, duration: minute },
        { scope: "exchanges", limit: 300, duration: minute },
      ];

  const limited = yield* chargeBootstrapWindows([
    { scope: "source:" + source, limit: 120, duration: minute },
    { scope: "global", limit: 1200, duration: minute },
    ...exchangeWindows,
  ]);

  return Option.map(limited, (seconds) => {
    const startBody = limitedStartBodies.get(path);

    return startBody === undefined ? limitReply(seconds) : limitedResponse(seconds, startBody);
  });
});
