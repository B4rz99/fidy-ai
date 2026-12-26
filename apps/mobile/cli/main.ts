#!/usr/bin/env bun
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Array as Arr, Config, Console, Effect, Layer, Option, Predicate, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { CategoryId, DashboardPeriod } from "@fidy/server/client";
import {
  type AppCommand,
  Continue,
  ContinueWithWhatsApp,
  Login,
  Logout,
  Open,
  RecoveryCodeSaved,
  SensorAnswers,
  State,
} from "@/commands/catalog";
import { bridgePort } from "@/bridge/protocol";
import { SensorAnswer } from "@/commands/biometrics.fixture";
import { FixtureName, postToFixture } from "@/commands/login-approval.fixture";
import {
  AnswerOffer,
  ChangePresence,
  Presence,
  SetProtection,
  Unlock,
} from "@/features/app-lock/contract";
import {
  AcceptConsent,
  Cancel,
  ChooseIntent,
  CopyRecoveryCode,
  Intent,
  LoginMethod,
  OpenPrivacyPolicy,
  OpenRecovery,
  ReopenWhatsApp,
  RetryDisclosure,
} from "@/features/authentication/contract";
import {
  FocusBar,
  FocusedBar,
  MoreTransactions,
  OpenCategory,
  RefreshDashboard,
  SelectPeriod,
} from "@/features/dashboard/contract";
import {
  Detail,
  DraftChanges,
  EditDraft,
  HideFailure,
  OpenDetail,
  RecordDraft,
  RetryRecording,
} from "@/features/quick-record/contract";
import { RouteName, routeNamed } from "@/navigation/routes";
import { nativeHttpClient } from "@/runtime";
import { failureDiagnostic } from "@/transport/diagnostics";
import { CommandReply, defaultSocket, sendCommand, serveHost } from "./host";
import { sendRemoteCommand } from "./remote";

const usage = `Usage:
  fidy-app host [--socket <path>]
  fidy-app [--remote] login --as <alice|bob> [--socket <path>]
  fidy-app [--remote] state [--socket <path>]
  fidy-app [--remote] logout [--socket <path>]
  fidy-app [--remote] intent <login|signup>
  fidy-app [--remote] consent <accept|decline>
  fidy-app [--remote] continue <apple|google|microsoft> --as <alice|bob|new name|dismiss|deny>
  fidy-app [--remote] continue whatsapp --as <alice|bob|dismiss>
  fidy-app [--remote] cancel
  fidy-app [--remote] reopen-whatsapp
  fidy-app [--remote] retry-disclosure
  fidy-app [--remote] privacy-policy
  fidy-app [--remote] recover
  fidy-app [--remote] copy-recovery-code
  fidy-app [--remote] saved
  fidy-app [--remote] open <inicio|movimientos|registrar|presupuestos|asistente|ajustes>
  fidy-app [--remote] period <this-week|this-month|last-week|last-month|last-7-days|last-30-days>
  fidy-app [--remote] focus <Currency> <CategoryId>
  fidy-app [--remote] category <CategoryId>
  fidy-app [--remote] more
  fidy-app [--remote] refresh
  fidy-app [--remote] draft [--direction <outflow|inflow>] [--amount <45.000,50>]
    [--day <YYYY-MM-DD|today>] [--category <CategoryId|automatic>]
    [--counterparty <text>] [--notes <text>]
  fidy-app [--remote] detail <day|category|counterparty|notes|close>
  fidy-app [--remote] record
  fidy-app [--remote] retry-recording
  fidy-app [--remote] hide-failure <retryKey>
  fidy-app [--remote] unlock
  fidy-app [--remote] offer <accept|decline>
  fidy-app [--remote] protection <on|off>
  fidy-app [--remote] presence <active|inactive|background>
  fidy-app sensor <match|mismatch|cancel|wait|unenrolled>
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

const Acceptance = Schema.Literals(["accept", "decline"]);

const Toggle = Schema.Literals(["on", "off"]);

type CommandParser = (input: ReadonlyArray<string>) => Option.Option<AppCommand>;

const always =
  (command: AppCommand): CommandParser =>
  () =>
    Option.some(command);

const commandParsers = new Map<string, CommandParser>([
  ["state", always(State.make({}))],
  ["logout", always(Logout.make({}))],
  ["more", always(MoreTransactions.make({}))],
  ["cancel", always(Cancel.make({}))],
  ["saved", always(RecoveryCodeSaved.make({}))],
  ["reopen-whatsapp", always(ReopenWhatsApp.make({}))],
  ["retry-disclosure", always(RetryDisclosure.make({}))],
  ["privacy-policy", always(OpenPrivacyPolicy.make({}))],
  ["recover", always(OpenRecovery.make({}))],
  ["copy-recovery-code", always(CopyRecoveryCode.make({}))],
  ["refresh", always(RefreshDashboard.make({}))],
  ["record", always(RecordDraft.make({}))],
  ["retry-recording", always(RetryRecording.make({}))],
  [
    "hide-failure",
    ([, value]): Option.Option<AppCommand> =>
      Option.fromUndefinedOr(value).pipe(Option.map((retryKey) => HideFailure.make({ retryKey }))),
  ],
  [
    "detail",
    ([, value]): Option.Option<AppCommand> =>
      value === "close"
        ? Option.some(OpenDetail.make({ detail: Option.none() }))
        : argument(Detail, value).pipe(
            Option.map((detail) => OpenDetail.make({ detail: Option.some(detail) }))
          ),
  ],
  [
    "open",
    ([, value]): Option.Option<AppCommand> =>
      argument(RouteName, value).pipe(Option.map((name) => Open.make({ route: routeNamed(name) }))),
  ],
  [
    "period",
    ([, value]): Option.Option<AppCommand> =>
      Option.map(argument(DashboardPeriod, value), (period) => SelectPeriod.make({ period })),
  ],
  [
    "focus",
    ([, currency, category]): Option.Option<AppCommand> =>
      Option.map(argument(FocusedBar, { currency, category }), (bar) => FocusBar.make({ bar })),
  ],
  [
    "category",
    ([, value]): Option.Option<AppCommand> =>
      Option.map(argument(CategoryId, value), (category) => OpenCategory.make({ category })),
  ],
  [
    "intent",
    ([, value]): Option.Option<AppCommand> =>
      Option.map(argument(Intent, value), (intent) => ChooseIntent.make({ intent })),
  ],
  [
    "consent",
    ([, value]): Option.Option<AppCommand> =>
      Option.map(argument(Acceptance, value), (answer) =>
        AcceptConsent.make({ accepted: answer === "accept" })
      ),
  ],
  ["unlock", always(Unlock.make({}))],
  [
    "offer",
    ([, value]): Option.Option<AppCommand> =>
      Option.map(argument(Acceptance, value), (answer) =>
        AnswerOffer.make({ accepted: answer === "accept" })
      ),
  ],
  [
    "protection",
    ([, value]): Option.Option<AppCommand> =>
      Option.map(argument(Toggle, value), (toggle) =>
        SetProtection.make({ enabled: toggle === "on" })
      ),
  ],
  [
    "presence",
    ([, value]): Option.Option<AppCommand> =>
      Option.map(argument(Presence, value), (presence) => ChangePresence.make({ presence })),
  ],
  [
    "sensor",
    ([, value]): Option.Option<AppCommand> =>
      Option.map(argument(SensorAnswer, value), (answer) => SensorAnswers.make({ answer })),
  ],
  [
    "continue",
    (input): Option.Option<AppCommand> =>
      Option.all({
        method: argument(LoginMethod, input[1]),
        as: Option.flatMap(flagValue(input, "--as"), Schema.decodeUnknownOption(FixtureName)),
      }).pipe(
        Option.map(({ method, as }) =>
          method === "whatsapp"
            ? ContinueWithWhatsApp.make({ as })
            : Continue.make({ provider: method, as })
        )
      ),
  ],
  [
    "login",
    (input): Option.Option<AppCommand> =>
      flagValue(input, "--as").pipe(
        Option.flatMap(Schema.decodeUnknownOption(FixtureName)),
        Option.map((as) => Login.make({ as }))
      ),
  ],
]);

const draftFlags = new Map<string, keyof DraftChanges>([
  ["--direction", "direction"],
  ["--amount", "amount"],
  ["--day", "day"],
  ["--category", "category"],
  ["--counterparty", "counterparty"],
  ["--notes", "notes"],
]);

const unsetDraftValues: Readonly<Partial<Record<keyof DraftChanges, string>>> = {
  day: "today",
  category: "automatic",
};

const parseDraft: CommandParser = ([, ...flags]) => {
  const pairs = Arr.chunksOf(flags, 2)
    .filter(([flag]) => flag !== "--socket")
    .map(([flag, value]) => ({
      field: draftFlags.get(flag),
      value,
    }));

  const changes = pairs.flatMap(({ field, value }) =>
    field === undefined || value === undefined
      ? []
      : [[field, value === unsetDraftValues[field] ? null : value] as const]
  );

  return changes.length === pairs.length
    ? argument(DraftChanges, Object.fromEntries(changes)).pipe(
        Option.map((decoded) => EditDraft.make({ changes: decoded }))
      )
    : Option.none();
};

commandParsers.set("draft", parseDraft);

const parseCommand = (input: ReadonlyArray<string>): Option.Option<AppCommand> =>
  Option.fromUndefinedOr(commandParsers.get(input[0] ?? "")).pipe(
    Option.flatMap((parse) => parse(input))
  );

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

const headlessOnly = (command: AppCommand): boolean => Predicate.isTagged(command, "sensor");

const client = Effect.gen(function* () {
  const command = parseCommand(args);

  if (Option.isNone(command) || (remote && headlessOnly(command.value))) {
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

const hostTransport = socket.pipe(
  Effect.map((unix) => {
    const init: BunFetchRequestInit = { unix };

    return FetchHttpClient.layer.pipe(
      Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, init))
    );
  }),
  Layer.unwrap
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
