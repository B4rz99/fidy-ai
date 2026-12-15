import {
  Config,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Semaphore,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { AppCommand, AppState, runCommand } from "../src/commands/catalog";
import { SessionFailureReason } from "../src/session/contract";
import { type HeadlessApp, type HeadlessConfig, headlessApp } from "../src/runtime";

const ownerOnly = 0o600;

export const HostError = Schema.Union([
  SessionFailureReason,
  Schema.Literals(["InvalidCommand", "HostUnavailable"]),
]);

export const HostReply = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), state: AppState }),
  Schema.Struct({ ok: Schema.Literal(false), error: HostError }),
]);

export type HostReply = typeof HostReply.Type;

export const CommandReply = Schema.Union([AppState, Schema.Struct({ error: HostError })]);

export class HostFailure extends Schema.TaggedError<
  HostFailure,
  { readonly brand: unique symbol }
>()("HostFailure", { reason: HostError }) {}

const HostRequest = Schema.fromJsonString(AppCommand);

const HostResponse = Schema.fromJsonString(HostReply);

export const defaultSocket = Effect.gen(function* () {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;

  const runtimeDirectory = yield* Config.option(Config.String("XDG_RUNTIME_DIR"));

  const directory = Option.isSome(runtimeDirectory)
    ? runtimeDirectory.value
    : yield* fs.makeTempDirectory({ prefix: "fidy-app-" });

  return path.join(directory, "fidy-app.sock");
});

const reportedShutdown = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<void, never, R> =>
  effect.pipe(
    Effect.tapCause((cause) => Console.error("fidy-app host shutdown failed", cause)),
    Effect.ignore
  );

export const serveHost = Effect.fn(function* (socket: string, config: HeadlessConfig) {
  const fs = yield* FileSystem.FileSystem;
  const services = yield* Layer.build(headlessApp(config));
  const serial = yield* Semaphore.make(1);

  const run: (effect: Effect.Effect<Response, never, HeadlessApp>) => Promise<Response> =
    Effect.runPromiseWith(services);

  const reply = (body: string): Effect.Effect<Response, never, HeadlessApp> =>
    Schema.decodeEffect(HostRequest)(body).pipe(
      Effect.mapError(() => "InvalidCommand" as const),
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
    Effect.andThen(
      reportedShutdown(Effect.tryPromise(() => server.stop(true))),
      reportedShutdown(fs.remove(socket, { force: true }))
    )
  );
  yield* fs.chmod(socket, ownerOnly);
});

const exchange = Effect.fn(function* (command: AppCommand) {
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

export const sendCommand = Effect.fn(function* (command: AppCommand) {
  const reply = yield* exchange(command).pipe(
    Effect.tapCause((cause) => Console.error("fidy-app host unreachable", cause)),
    Effect.mapError(() => HostFailure.make({ reason: "HostUnavailable" }))
  );

  if (!reply.ok) return yield* HostFailure.make({ reason: reply.error });

  return reply.state;
});
