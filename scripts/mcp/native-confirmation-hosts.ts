#!/usr/bin/env bun
import { VerificationHttpLive } from "./verification-http";
import { BunCrypto, BunFileSystem, BunRuntime } from "@effect/platform-bun";
import { FetchHttpClient, HttpClient } from "effect/http";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  Cause,
  Data,
  Effect,
  FileSystem,
  Layer,
  Option,
  type PlatformError,
  Redacted,
  Schema,
  Stream,
} from "effect";
import {
  type NativeHost,
  type NativeMode,
  NativeProofError,
  nativeTools,
} from "./production-native";

const stringify = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

class LocalProofFailure extends Data.TaggedError("LocalProofFailure")<{
  message: string;
  cause: Option.Option<Redacted.Redacted<unknown>>;
}> {}

const isLocalProofFailure = Schema.is(Schema.instanceOf(LocalProofFailure));

const isNativeProofError = Schema.is(Schema.instanceOf(NativeProofError));

const privateDirectoryMode = 0o700;

const privateFileMode = 0o600;

const bridgeUrl = "http://127.0.0.1:19488";

const httpOk = 200;

const requestTimeout = 10_000;

const bridgeResponseLimit = 65_536;

const Cases = Schema.Literals([
  "claude-accept",
  "claude-cancel",
  "codex-accept",
  "codex-cancel",
  "claude-headless",
  "codex-headless",
]);

type HostCase = typeof Cases.Type;

const Reset = Schema.Struct({ budgetId: Schema.String.check(Schema.isUUID()) });

const Trace = Schema.Struct({
  method: Schema.String,
  tool: Schema.String,
  action: Schema.String,
  continuation: Schema.Boolean,
  advertisedForm: Schema.Boolean,
  declaredClient: Schema.String,
  offeredProtocol: Schema.String,
  protocolHeader: Schema.String,
  negotiatedProtocol: Schema.String,
  httpStatus: Schema.Int,
});

const Status = Schema.Struct({
  budgetId: Reset.fields.budgetId,
  remaining: Schema.Int,
  accepted: Schema.Int,
  trace: Schema.Array(Trace),
});

type Arguments = Readonly<{
  claude: string;
  codex: string;
  output: string;
  cases: ReadonlyArray<HostCase>;
}>;

type CaseResult = Readonly<{
  host: NativeHost;
  decision: NativeMode;
  formAnswered: boolean;
  remaining: number;
  acceptedAudit: number;
  trace: ReadonlyArray<typeof Trace.Type>;
  actualToolCalled: boolean;
  passed: boolean;
}>;

const requireCheck = (
  passed: boolean,
  message: string
): Effect.Effect<void, never, never> | Effect.Effect<never, LocalProofFailure, never> =>
  passed ? Effect.void : Effect.fail(new LocalProofFailure({ message, cause: Option.none() }));

export const requestLocalConfirmationBridge = <A>({
  path,
  codec,
}: Readonly<{
  path: "/reset" | "/status" | "/finish";
  codec: Schema.Codec<A>;
}>): Effect.Effect<A, LocalProofFailure, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* HttpClient.withScope(client).get(bridgeUrl + path);
    yield* requireCheck(response.status === httpOk, "Local fixture bridge refused");
    yield* requireCheck(
      Number(response.headers["content-length"] ?? 0) <= bridgeResponseLimit,
      "Local fixture bridge response exceeded limit"
    );
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    yield* Stream.runForEach(response.stream, (chunk) => {
      size += chunk.byteLength;

      if (size > bridgeResponseLimit) {
        return Effect.fail(
          new LocalProofFailure({
            message: "Local fixture bridge response exceeded limit",
            cause: Option.none(),
          })
        );
      }

      text += decoder.decode(chunk, { stream: true });

      return Effect.void;
    });

    return yield* Schema.decodeEffect(Schema.fromJsonString(codec))(text + decoder.decode());
  }).pipe(
    Effect.scoped,
    Effect.timeout(requestTimeout),
    Effect.mapError(
      (cause) =>
        new LocalProofFailure({
          message: "Local fixture bridge unavailable",
          cause: cause.pipe(Redacted.make, Option.some),
        })
    ),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true)
  );

const writeJson = (
  path: string,
  value: unknown
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.writeFileString(path, stringify(value) + "\n", { mode: privateFileMode })
  );

const decodeArguments = Schema.decodeUnknownSync(
  Schema.Struct({
    claude: Schema.NonEmptyString,
    codex: Schema.NonEmptyString,
    output: Schema.NonEmptyString,
  })
);

const decodeCases = Schema.decodeUnknownSync(Schema.Array(Cases));

const readArguments = Effect.try({
  try: (): Arguments => {
    const parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        claude: {
          type: "string",
        },
        codex: {
          type: "string",
        },
        output: {
          type: "string",
          default: "/tmp/fidy-988-core/hosts",
        },
        cases: {
          type: "string",
          multiple: true,
        },
      },
    });

    const { claude, codex, output } = decodeArguments(parsed.values);

    const requested =
      parsed.values.cases !== undefined
        ? [...parsed.values.cases, ...parsed.positionals]
        : [...Cases.literals];

    if (parsed.values.cases === undefined && parsed.positionals.length > 0) {
      throw new Error("unexpected arguments");
    }

    if (requested.length === 0 || new Set(requested).size !== requested.length) {
      throw new Error("duplicate cases");
    }

    return {
      claude: resolve(claude),
      codex: resolve(codex),
      output: resolve(output),
      cases: decodeCases(requested),
    };
  },
  catch: (cause) =>
    new LocalProofFailure({
      message: "Expected --claude PATH --codex PATH [--output DIR] [--cases CASE ...]",
      cause: Option.some(Redacted.make(cause)),
    }),
});

const prepareCase = Effect.fn(function* (
  input: Readonly<{
    host: NativeHost;
    root: string;
    budgetId: string;
  }>
) {
  const { host, root, budgetId } = input;
  const profile = join(root, `${host}-profile`);
  const filesystem = yield* FileSystem.FileSystem;
  yield* filesystem.makeDirectory(root, { mode: privateDirectoryMode });
  yield* filesystem.makeDirectory(profile, { mode: privateDirectoryMode });
  yield* filesystem.chmod(root, privateDirectoryMode);
  yield* writeJson(join(root, `${host}-budget-private.json`), {
    id: budgetId,
  });

  if (host === "claude") {
    yield* writeJson(join(profile, ".claude.json"), {
      hasCompletedOnboarding: true,
      theme: "dark",
      mcpServers: {
        fidy: {
          type: "http",
          url: `${bridgeUrl}/mcp`,
        },
      },
      projects: {
        [root]: {
          hasTrustDialogAccepted: true,
          allowedTools: ["mcp__fidy__*"],
        },
      },
    });
  }
});

const decisionFor = (name: HostCase): NativeMode => {
  if (name.endsWith("-headless")) return "headless";

  if (name.endsWith("-cancel")) return "cancel";

  return "accept";
};

const runCase = Effect.fn(function* (args: Arguments, name: HostCase) {
  const host: NativeHost = name.startsWith("claude-") ? "claude" : "codex";
  const decision = decisionFor(name);
  const root = join(args.output, name);

  const reset = yield* requestLocalConfirmationBridge({
    path: "/reset",
    codec: Reset,
  });

  yield* prepareCase({
    host,
    root,
    budgetId: reset.budgetId,
  });

  const native = yield* nativeTools({
    host,
    binary: args[host],
    root,
    mode: decision,
    namespace: "local-native-confirmation",
    mcpUrl: Option.some(`${bridgeUrl}/mcp`),
  });

  const observed = yield* requestLocalConfirmationBridge({ path: "/status", codec: Status });
  const accepted = decision === "accept";

  const actualToolCalled = observed.trace.some(
    (event) => event.method === "tools/call" && event.tool === "budgets.deleteBudget"
  );

  const passed = [
    native.passed,
    actualToolCalled,
    observed.budgetId === reset.budgetId,
    observed.remaining === (accepted ? 0 : 1),
    observed.accepted === (accepted ? 1 : 0),
  ].every(Boolean);

  const result: CaseResult = {
    host,
    decision,
    formAnswered: native.nativeFormAnswered,
    remaining: observed.remaining,
    acceptedAudit: observed.accepted,
    trace: observed.trace,
    actualToolCalled,
    passed,
  };

  yield* writeJson(join(root, "result.json"), result);
  yield* Effect.sync(() => {
    process.stdout.write(stringify(result) + "\n");
  });
  yield* requireCheck(passed, `Local native ${name} proof failed`);

  return result;
});

const cleanupCase = (
  root: string
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    Effect.forEach(
      ["claude", "codex"],
      (host) =>
        Effect.forEach(
          [
            host + "-profile",
            host + "-budget-private.json",
            host + "-catalog-private.json",
            host + "-outputs-private.json",
            ...["accept", "cancel", "headless"].map(
              (mode) => host + "-" + mode + "-outputs-private.json"
            ),
          ],
          (name) => fs.remove(join(root, name), { force: true, recursive: true }),
          { discard: true }
        ),
      { discard: true }
    )
  );

const execute = Effect.gen(function* () {
  const args = yield* readArguments;
  yield* Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.makeDirectory(args.output, { recursive: true, mode: privateDirectoryMode })
  );
  yield* Effect.addFinalizer(() =>
    requestLocalConfirmationBridge({
      path: "/finish",
      codec: Schema.Struct({
        finished: Schema.Literal(true),
      }),
    }).pipe(Effect.orDie)
  );

  const results = yield* Effect.forEach(args.cases, (name) =>
    runCase(args, name).pipe(
      Effect.ensuring(cleanupCase(join(args.output, name)).pipe(Effect.orDie))
    )
  );

  yield* writeJson(join(args.output, "evidence.json"), {
    trustBoundary:
      "OAuth-authorized client-native decision; no independent human-presence attestation",
    actualSeam:
      "Public ingress → Core → User coordinator → canonical mutation and Audit in native SQLite",
    fixture:
      "Disposable approved OAuth credential injected by local bridge; no per-operation browser decision; canned model; pinned native CLIs and PTYs. No Production or inference.",
    results,
  });
});

if (import.meta.main) {
  BunRuntime.runMain(
    Effect.scoped(execute).pipe(
      Effect.provide(
        Layer.mergeAll(
          BunFileSystem.layer,
          BunCrypto.layerSecureRandom,
          BunCrypto.layerDigest,
          VerificationHttpLive
        )
      ),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          const error = Cause.squash(cause);

          if (isLocalProofFailure(error)) process.stderr.write(error.message + "\n");

          if (isNativeProofError(error)) {
            process.stderr.write(
              `Native ${error.host} failed during ${error.phase}: ${error.reason}\n`
            );
          }

          process.stderr.write(
            "Local native confirmation proof failed; inspect metadata-only result files.\n"
          );
          process.exitCode = 1;
        })
      )
    )
  );
}
