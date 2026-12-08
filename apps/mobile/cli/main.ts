#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { type AppCommand, AppState, Login, Logout, State } from "../src/driver/catalog";
import { FixtureName } from "../src/driver/fixture-approval";
import { nativeHttpClient } from "../src/runtime";
import { HostError, defaultSocket, sendCommand, serveHost } from "./host";

const usage = `Usage:
  fidy-app host [--socket <path>]
  fidy-app login --as <alice|bob> [--socket <path>]
  fidy-app state [--socket <path>]
  fidy-app logout [--socket <path>]`;

const CommandOutput = Schema.fromJsonString(
  Schema.Union([AppState, Schema.Struct({ error: HostError })])
);

const flagValue = (args: ReadonlyArray<string>, name: string): Option.Option<string> => {
  const index = args.indexOf(name);

  return index === -1 ? Option.none() : Option.fromNullishOr(args[index + 1]);
};

const args = Bun.argv.slice(2);

const [verb] = args;

const socket = Option.match(flagValue(args, "--socket"), {
  onNone: () => defaultSocket,
  onSome: Effect.succeed,
});

const host = Effect.gen(function* () {
  const path = yield* socket;

  yield* serveHost(path, {
    apiOrigin: Bun.env.FIDY_APP_API_ORIGIN ?? "http://127.0.0.1:4176",
    fixtureOrigin: Bun.env.FIDY_APP_FIXTURE_ORIGIN ?? "http://127.0.0.1:4177",
  });
  yield* Console.error(`fidy-app host listening on ${path}`);

  return yield* Effect.never;
}).pipe(Effect.scoped);

const parseCommand = (input: ReadonlyArray<string>): Option.Option<AppCommand> => {
  const [name] = input;

  if (name === "state") return Option.some(State.make({}));

  if (name === "logout") return Option.some(Logout.make({}));

  return name === "login"
    ? flagValue(input, "--as").pipe(
        Option.flatMap(Schema.decodeUnknownOption(FixtureName)),
        Option.map((as) => Login.make({ as }))
      )
    : Option.none();
};

const client = Effect.gen(function* () {
  const command = parseCommand(args);

  if (Option.isNone(command)) {
    yield* Console.error(usage);
    process.exitCode = 2;

    return;
  }

  const output = yield* sendCommand(command.value).pipe(
    Effect.catchTag("HostFailure", ({ reason }) =>
      Effect.sync(() => {
        process.exitCode = 1;

        return { error: reason };
      })
    )
  );

  yield* Console.log(yield* Schema.encodeEffect(CommandOutput)(output));
});

const hostTransport = Layer.unwrap(
  Effect.map(socket, (unix) => {
    const init: BunFetchRequestInit = { unix };

    return FetchHttpClient.layer.pipe(
      Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, init))
    );
  })
);

const program = Effect.gen(function* () {
  if (verb === "host") return yield* host;

  return yield* client;
});

BunRuntime.runMain(
  program.pipe(
    Effect.provide(
      (verb === "host" ? nativeHttpClient : hostTransport).pipe(
        Layer.provideMerge(BunServices.layer)
      )
    )
  )
);
