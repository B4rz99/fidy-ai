#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Config, Console, Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { CategoryId, DashboardPeriod } from "@fidy/server/client";
import { type AppCommand, Login, Logout, Open, State } from "../src/commands/catalog";
import { bridgePort } from "../src/bridge/protocol";
import { FixtureName, postToFixture } from "../src/commands/login-approval.fixture";
import { MoreTransactions, OpenCategory, SelectPeriod } from "../src/features/dashboard/contract";
import { TabName, tabRoute } from "../src/navigation/routes";
import { nativeHttpClient } from "../src/runtime";
import { failureDiagnostic } from "../src/transport/diagnostics";
import { CommandReply, defaultSocket, sendCommand, serveHost } from "./host";
import { sendRemoteCommand } from "./remote";

const usage = `Usage:
  fidy-app host [--socket <path>]
  fidy-app [--remote] login --as <alice|bob> [--socket <path>]
  fidy-app [--remote] state [--socket <path>]
  fidy-app [--remote] logout [--socket <path>]
  fidy-app [--remote] open <inicio|movimientos|registrar|presupuestos|asistente>
  fidy-app [--remote] period <this-week|this-month|last-week|last-month|last-7-days|last-30-days>
  fidy-app [--remote] category <CategoryId>
  fidy-app [--remote] more
  fidy-app seed --as <alice|bob> --ledger <full|worst-case|history>

--remote drives the development build running in a simulator instead of the headless host.`;

const CommandOutput = Schema.fromJsonString(CommandReply);

const flagValue = (args: ReadonlyArray<string>, name: string): Option.Option<string> => {
  const index = args.indexOf(name);

  return index === -1 ? Option.none() : Option.fromNullishOr(args[index + 1]);
};

const argv = Bun.argv.slice(2);

const remote = argv.includes("--remote");

const args = argv.filter((arg) => arg !== "--remote");

const [verb] = args;

const fixtureOrigin = Config.String("FIDY_APP_FIXTURE_ORIGIN").pipe(
  Config.withDefault("http://127.0.0.1:4177")
);

const apiOrigin = Config.String("FIDY_APP_API_ORIGIN").pipe(
  Config.withDefault("http://127.0.0.1:4176")
);

const socket = Option.match(flagValue(args, "--socket"), {
  onNone: () => defaultSocket,
  onSome: Effect.succeed,
});

const host = Effect.gen(function* () {
  const path = yield* socket;

  yield* serveHost(path, {
    apiOrigin: yield* apiOrigin,
    fixtureOrigin: yield* fixtureOrigin,
  });
  yield* Console.error(`fidy-app host listening on ${path}`);

  return yield* Effect.never;
}).pipe(Effect.scoped);

const argument = <A>(schema: Schema.Decoder<A>, value: unknown): Option.Option<A> =>
  Schema.decodeUnknownOption(schema)(value);

const parseCommand = (input: ReadonlyArray<string>): Option.Option<AppCommand> => {
  const [name, value] = input;

  if (name === "state") return Option.some(State.make({}));

  if (name === "logout") return Option.some(Logout.make({}));

  if (name === "more") return Option.some(MoreTransactions.make({}));

  if (name === "open") {
    return argument(TabName, value).pipe(Option.map((tab) => Open.make({ route: tabRoute(tab) })));
  }

  if (name === "period") {
    return Option.map(argument(DashboardPeriod, value), (period) => SelectPeriod.make({ period }));
  }

  if (name === "category") {
    return Option.map(argument(CategoryId, value), (category) => OpenCategory.make({ category }));
  }

  return name === "login"
    ? flagValue(input, "--as").pipe(
        Option.flatMap(Schema.decodeUnknownOption(FixtureName)),
        Option.map((as) => Login.make({ as }))
      )
    : Option.none();
};

const FixtureLedger = Schema.NonEmptyString;

const SeedOutput = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ seeded: Schema.Struct({ as: FixtureName, ledger: FixtureLedger }) }),
    Schema.Struct({ error: Schema.Literal("Unavailable") }),
  ])
);

const seed = Effect.gen(function* () {
  const request = Option.all({
    as: Option.flatMap(flagValue(args, "--as"), Schema.decodeUnknownOption(FixtureName)),
    ledger: Option.flatMap(flagValue(args, "--ledger"), Schema.decodeUnknownOption(FixtureLedger)),
  });

  if (Option.isNone(request)) {
    yield* Console.error(usage);
    process.exitCode = 2;

    return;
  }

  const seeded = yield* postToFixture({
    client: yield* HttpClient.HttpClient,
    url: new URL("/seed", yield* fixtureOrigin),
    body: request.value,
  }).pipe(
    Effect.tapErrorTag("FixtureRefused", ({ status }) =>
      Effect.logWarning("The fixture refused to seed the ledger", { status })
    ),
    Effect.tapErrorTag("HttpClientError", (failure) =>
      Effect.logWarning("The fixture ledger was not seeded", failureDiagnostic(failure))
    ),
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  );

  if (!seeded) process.exitCode = 1;

  yield* Console.log(
    yield* Schema.encodeEffect(SeedOutput)(
      seeded ? { seeded: request.value } : { error: "Unavailable" }
    )
  );
});

const client = Effect.gen(function* () {
  const command = parseCommand(args);

  if (Option.isNone(command)) {
    yield* Console.error(usage);
    process.exitCode = 2;

    return;
  }

  const output = yield* (
    remote
      ? sendRemoteCommand(command.value, { fixtureOrigin: yield* fixtureOrigin, port: bridgePort })
      : sendCommand(command.value)
  ).pipe(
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

  if (verb === "seed") return yield* seed;

  return yield* client;
});

BunRuntime.runMain(
  program.pipe(
    Effect.provide(
      (verb === "host" || verb === "seed" || remote ? nativeHttpClient : hostTransport).pipe(
        Layer.provideMerge(BunServices.layer)
      )
    )
  )
);
