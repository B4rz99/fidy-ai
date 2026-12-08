import { Effect, FileSystem, Layer, Path, Schema, Semaphore } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { AppCommand, AppState, runCommand } from "../src/driver/catalog";
import type { WebSessionOwner } from "../src/session/owner";
import { type HeadlessConfig, headlessApp } from "../src/runtime";

const ownerOnly = 0o600;

export const HostReply = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), state: AppState }),
  Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
]);

export type HostReply = typeof HostReply.Type;

const HostRequest = Schema.fromJsonString(AppCommand);

const HostResponse = Schema.fromJsonString(HostReply);

export const defaultSocket = Effect.gen(function* () {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;

  const directory =
    Bun.env.XDG_RUNTIME_DIR ?? (yield* fs.makeTempDirectory({ prefix: "fidy-app-" }));

  return path.join(directory, "fidy-app.sock");
});

export const serveHost = Effect.fn(function* (socket: string, config: HeadlessConfig) {
  const fs = yield* FileSystem.FileSystem;
  const services = yield* Layer.build(headlessApp(config));
  const serial = yield* Semaphore.make(1);

  const run: (effect: Effect.Effect<Response, never, WebSessionOwner>) => Promise<Response> =
    Effect.runPromiseWith(services);

  const reply = (body: string): Effect.Effect<Response, never, WebSessionOwner> =>
    Schema.decodeEffect(HostRequest)(body).pipe(
      Effect.mapError(() => "InvalidCommand"),
      Effect.flatMap((command) =>
        runCommand(command).pipe(Effect.mapError((failure) => failure.reason))
      ),
      Semaphore.withPermits(serial, 1),
      Effect.match({
        onFailure: (error): HostReply => ({ ok: false, error }),
        onSuccess: (state): HostReply => ({ ok: true, state }),
      }),
      Effect.flatMap(Schema.encodeEffect(HostResponse)),
      Effect.map((text) => new Response(text, { headers: { "content-type": "application/json" } })),
      Effect.orDie
    );

  yield* fs.remove(socket, { force: true });

  const server = Bun.serve({
    unix: socket,
    fetch: (request) => request.text().then((body) => run(reply(body))),
  });

  yield* Effect.addFinalizer(() =>
    Effect.tryPromise({ try: () => server.stop(true), catch: () => "HostStopFailed" }).pipe(
      Effect.andThen(fs.remove(socket, { force: true })),
      Effect.ignore
    )
  );
  yield* fs.chmod(socket, ownerOnly);
});

export const sendCommand = Effect.fn(function* (command: AppCommand) {
  const client = yield* HttpClient.HttpClient;

  const response = yield* HttpClientRequest.post("http://fidy-app/").pipe(
    HttpClientRequest.bodyText(
      yield* Schema.encodeEffect(HostRequest)(command),
      "application/json"
    ),
    client.execute
  );

  return yield* HttpClientResponse.schemaBodyJson(HostReply)(response);
});
