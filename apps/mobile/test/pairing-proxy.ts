import { BrowserLoginPairingInvalidApi, PendingBrowserLoginPairing } from "@fidy/server/client";
import { DateTime, Deferred, Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

type Answer = (forwarded: Effect.Effect<Response>) => Effect.Effect<Response>;

const cutConnection: Answer = () =>
  Effect.sync(
    () =>
      new Response(
        new ReadableStream({ start: (body) => body.error(new Error("connection lost")) })
      )
  );

export const lostAnswer: Answer = (forwarded) =>
  Effect.andThen(forwarded, cutConnection(forwarded));

export const noAnswer: Answer = () => Effect.never;

export const heldUntil =
  (released: Effect.Effect<void>): Answer =>
  (forwarded) =>
    Effect.andThen(released, forwarded);

export const answeredLate =
  ({
    processed,
    released,
  }: Readonly<{ processed: Deferred.Deferred<void>; released: Deferred.Deferred<void> }>): Answer =>
  (forwarded) =>
    forwarded.pipe(
      Effect.tap(Deferred.succeed(processed, undefined)),
      Effect.tap(Deferred.await(released))
    );

export const limited: Answer = () =>
  Effect.sync(() =>
    Response.json({ error: { code: "rate_limited", retryAfterSeconds: 60 } }, { status: 429 })
  );

export const unavailable: Answer = () => Effect.sync(() => new Response(null, { status: 503 }));

export const undecodable: Answer = () => Effect.sync(() => Response.json({ status: "unknown" }));

export const invalidBody = Schema.encodeSync(BrowserLoginPairingInvalidApi)(
  BrowserLoginPairingInvalidApi.make({
    error: {
      code: "pairing_invalid",
      message: "Esta vinculación ya no es válida. Inicia de nuevo.",
    },
  })
);

export const invalid: Answer = () => Effect.sync(() => Response.json(invalidBody, { status: 400 }));

const pendingBody = Schema.encodeSync(PendingBrowserLoginPairing)(
  PendingBrowserLoginPairing.make({
    status: "pending_approval",
    expiresAt: DateTime.makeUnsafe("2026-12-24T12:10:00.000Z"),
    pollingIntervalSeconds: 5,
  })
);

export const pending: Answer = () => Effect.sync(() => Response.json(pendingBody, { status: 202 }));

export const startPath = "/app/pairings";

export const redeemPath = "/app/pairings/redeem";

export const userPath = "/user";

export const logoutPath = "/app/session/logout";

const retryKeyOf = (request: Request): Option.Option<string> =>
  Option.fromNullishOr(request.headers.get("fidy-retry-key"));

export const pairingProxy = Effect.fn(function* (api: string) {
  const seen: Array<string> = [];
  const retryKeys = new Set<string>();
  const answers = new Map<string, Array<Answer>>();
  const client = yield* HttpClient.HttpClient;
  const run = Effect.runPromiseWith(yield* Effect.context());

  const forward = (request: Request, path: string): Effect.Effect<Response> =>
    client
      .execute(HttpClientRequest.setUrl(HttpClientRequest.fromWeb(request), new URL(path, api)))
      .pipe(
        Effect.flatMap((response) =>
          Effect.map(
            response.arrayBuffer,
            (body) =>
              new Response(body.byteLength === 0 ? null : body, {
                status: response.status,
                headers: response.headers,
              })
          )
        ),
        Effect.orDie
      );

  const listen = (port: number): ReturnType<typeof Bun.serve> =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch: (request) => {
        const { pathname, search } = new URL(request.url);
        seen.push(pathname);
        Option.map(retryKeyOf(request), (key) => retryKeys.add(key));

        const forwarded = forward(request, pathname + search);

        return run(answers.get(pathname)?.shift()?.(forwarded) ?? forwarded);
      },
    });

  const proxy = { server: listen(0) };
  const { url } = proxy.server;

  const refuseConnections = Effect.tryPromise(() => proxy.server.stop(true)).pipe(Effect.orDie);

  yield* Effect.addFinalizer(() => refuseConnections);

  const answerNext = (path: string, ...next: ReadonlyArray<Answer>): void => {
    answers.set(path, [...next]);
  };

  return {
    api: url.origin,
    retryKeys,
    refuseConnections,
    acceptConnections: Effect.sync(() => {
      proxy.server = listen(Number(url.port));
    }),
    answerNext,
    askedNext: Effect.fnUntraced(function* (path: string, answer: Answer) {
      const asked = yield* Deferred.make<void>();

      answerNext(path, (forwarded) =>
        Deferred.succeed(asked, undefined).pipe(Effect.andThen(answer(forwarded)))
      );

      return { asked: Deferred.await(asked) };
    }),
    requests: (path: string): number => seen.filter((pathname) => pathname === path).length,
    allRequests: (): number => seen.length,
  };
});
