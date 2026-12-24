import { BrowserLoginPairingInvalidApi, PendingBrowserLoginPairing } from "@fidy/server/client";
import { DateTime, Deferred, Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

type Answer = (forwarded: Effect.Effect<Response>) => Effect.Effect<Response>;

export const cutConnection: Answer = () =>
  Effect.sync(
    () =>
      new Response(
        new ReadableStream({ start: (body) => body.error(new Error("connection lost")) })
      )
  );

export const lostAnswer: Answer = (forwarded) =>
  Effect.andThen(forwarded, cutConnection(forwarded));

export const noAnswer: Answer = () => Effect.never;

export const unavailable: Answer = () =>
  Effect.sync(() => Response.json({ status: "unavailable" }, { status: 503 }));

export const badGateway: Answer = () =>
  Effect.sync(() => new Response("Bad gateway", { status: 502 }));

export const limited: Answer = () =>
  Effect.sync(() =>
    Response.json({ status: "limited" }, { status: 429, headers: { "retry-after": "60" } })
  );

const oversizedBytes = 1_048_577;

export const oversized: Answer = () =>
  Effect.sync(() => new Response(new Uint8Array(oversizedBytes)));

export const undecodable: Answer = () => Effect.sync(() => Response.json({ status: "unknown" }));

const invalidBody = Schema.encodeSync(BrowserLoginPairingInvalidApi)(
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

export const pairingProxy = Effect.fn(function* (api: string) {
  const seen: Array<string> = [];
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

  const proxy = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
          const { pathname, search } = new URL(request.url);
          seen.push(pathname);

          const forwarded = forward(request, pathname + search);

          return run(answers.get(pathname)?.shift()?.(forwarded) ?? forwarded);
        },
      })
    ),
    (server) => Effect.tryPromise(() => server.stop(true)).pipe(Effect.orDie)
  );

  const answerNext = (path: string, ...next: ReadonlyArray<Answer>): void => {
    answers.set(path, [...next]);
  };

  return {
    api: `http://127.0.0.1:${proxy.port}`,
    answerNext,
    askedNext: Effect.fnUntraced(function* (path: string, answer: Answer) {
      const asked = yield* Deferred.make<void>();

      answerNext(path, (forwarded) =>
        Deferred.succeed(asked, undefined).pipe(Effect.andThen(answer(forwarded)))
      );

      return { asked: Deferred.await(asked) };
    }),
    requests: (path: string): number => seen.filter((pathname) => pathname === path).length,
  };
});
