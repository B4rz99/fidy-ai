import { expect, it } from "@effect/vitest";
import { Effect, Exit, Layer, Option } from "effect";
import { FetchHttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { nativeHttpClient } from "@/runtime";
import { BearerSource, BearerTransport } from "@/transport/http";

const oversizedBytes = 1_024 * 1_024 + 1;

const transport = BearerTransport.layer.pipe(
  Layer.provide(Layer.succeed(BearerSource, BearerSource.of({ read: Effect.succeedNone }))),
  Layer.provide(nativeHttpClient)
);

const oversizedServer = Effect.acquireRelease(
  Effect.sync(() =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(new Uint8Array(oversizedBytes)),
    })
  ),
  (server) => Effect.orDie(Effect.tryPromise(() => server.stop(true)))
);

const withoutBodyStream = (response: Response): Response =>
  Object.defineProperty(response, "body", { value: null });

const bufferingTransport = (respond: () => Response): Layer.Layer<BearerTransport> =>
  BearerTransport.layer.pipe(
    Layer.provide(Layer.succeed(BearerSource, BearerSource.of({ read: Effect.succeedNone }))),
    Layer.provide(
      FetchHttpClient.layer.pipe(
        Layer.provide(
          Layer.succeed(
            FetchHttpClient.Fetch,
            Object.assign(() => Promise.resolve(withoutBodyStream(respond())), {
              preconnect: globalThis.fetch.preconnect,
            })
          )
        )
      )
    )
  );

const interruptedBody = (): Response =>
  new Response(new ReadableStream({ start: (body) => body.error(new Error("connection lost")) }));

it.layer(bufferingTransport(interruptedBody))((test) => {
  test.effect("transport reports a buffered response body cut midway as a lost connection", () =>
    Effect.gen(function* () {
      const { anonymous } = yield* BearerTransport;

      const exit = yield* Effect.exit(
        anonymous.execute(HttpClientRequest.get("http://127.0.0.1:9/"))
      );

      const { reason } = exit.pipe(Exit.findErrorOption, Option.getOrThrow);

      expect(reason).toBeInstanceOf(HttpClientError.TransportError);
      expect(reason.message).toContain("response body interrupted");
    })
  );
});

it.layer(bufferingTransport(() => new Response(new Uint8Array(oversizedBytes))))((test) => {
  test.effect("transport refuses a buffered response body over its bound", () =>
    Effect.gen(function* () {
      const { anonymous } = yield* BearerTransport;

      const exit = yield* Effect.exit(
        anonymous.execute(HttpClientRequest.get("http://127.0.0.1:9/"))
      );

      const { reason } = exit.pipe(Exit.findErrorOption, Option.getOrThrow);

      expect(reason).toBeInstanceOf(HttpClientError.DecodeError);
      expect(reason.message).toContain("response body too large");
    })
  );
});

it.layer(transport)((test) => {
  test.effect("transport refuses a response body over its bound", () =>
    Effect.gen(function* () {
      const server = yield* oversizedServer;
      const { anonymous } = yield* BearerTransport;

      const exit = yield* Effect.exit(anonymous.execute(HttpClientRequest.get(server.url)));

      const { reason } = exit.pipe(Exit.findErrorOption, Option.getOrThrow);

      expect(reason).toBeInstanceOf(HttpClientError.DecodeError);
      expect(reason.message).toContain("response body too large");
    }).pipe(Effect.scoped)
  );

  test.effect("transport refuses an authorized request without a stored bearer", () =>
    Effect.gen(function* () {
      const { client } = yield* BearerTransport;

      const exit = yield* Effect.exit(client.execute(HttpClientRequest.get("http://127.0.0.1:9/")));

      expect(Option.map(Exit.findErrorOption(exit), (error) => error._tag)).toEqual(
        Option.some("BearerMissing")
      );
    })
  );
});
