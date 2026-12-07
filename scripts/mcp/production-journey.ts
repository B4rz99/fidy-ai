#!/usr/bin/env bun
import { type SecureRandom } from "effect/crypto";
import { BunCrypto, BunFileSystem, BunRuntime } from "@effect/platform-bun";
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
} from "effect";
import { validateCatalog } from "./production-catalog";
import { encodeJson } from "./production-fixture";
import {
  type NativeHost,
  type NativeMode,
  NativeProofError,
  type NativeSummary,
  nativeLogin,
  nativeLogout,
  nativeTools,
} from "./production-native";

class JourneyArgumentsFailure extends Data.TaggedError("JourneyArgumentsFailure")<{
  message: string;
  cause: Option.Option<Redacted.Redacted<unknown>>;
}> {}

const privateDirectoryMode = 0o700;

const privateFileMode = 0o600;

const Hosts = Schema.Literals(["claude", "codex"]);

const journeyModes: ReadonlyArray<NativeMode> = ["journey", "cancel", "headless", "accept"];

type Arguments = Readonly<{
  claude: string;
  codex: string;
  output: string;
  namespace: string;
  hosts: ReadonlyArray<NativeHost>;
}>;

const decodeArguments = Schema.decodeUnknownSync(
  Schema.Struct({
    claude: Schema.NonEmptyString,
    codex: Schema.NonEmptyString,
    output: Schema.NonEmptyString,
    namespace: Schema.NonEmptyString,
  })
);

const decodeHosts = Schema.decodeUnknownSync(Schema.Array(Hosts));

const readArguments = Effect.try({
  try: (): Arguments => {
    const parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: false,
      options: {
        claude: { type: "string" },
        codex: { type: "string" },
        output: { type: "string" },
        namespace: { type: "string" },
        hosts: { type: "string" },
      },
    });

    const values = decodeArguments(parsed.values);

    const hosts =
      parsed.values.hosts === undefined
        ? [...Hosts.literals]
        : decodeHosts(parsed.values.hosts.split(","));

    if (hosts.length === 0 || new Set(hosts).size !== hosts.length) {
      throw new Error("duplicate hosts");
    }

    return {
      claude: resolve(values.claude),
      codex: resolve(values.codex),
      output: resolve(values.output),
      namespace: values.namespace,
      hosts,
    };
  },
  catch: (cause) =>
    new JourneyArgumentsFailure({
      message:
        "Expected --claude PATH --codex PATH --output DIR --namespace NAME [--hosts claude,codex]",
      cause: Option.some(Redacted.make(cause)),
    }),
});

const writeEvidence = (
  path: string,
  value: unknown
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.writeFileString(path, encodeJson(value) + "\n", { mode: privateFileMode })
  );

const runHost = Effect.fn(function* (args: Arguments, host: NativeHost) {
  const root = join(args.output, host);
  const binary = args[host];

  yield* writeEvidence(join(root, "login-safe.json"), yield* nativeLogin({ host, binary, root }));

  const summaries = yield* Effect.forEach(
    journeyModes,
    (
      mode
    ): Effect.Effect<
      NativeSummary,
      NativeProofError,
      FileSystem.FileSystem | SecureRandom.SecureRandom
    > =>
      nativeTools({
        host,
        binary,
        root,
        mode,
        namespace: args.namespace,
        mcpUrl: Option.none(),
      })
  );

  yield* validateCatalog(root, host).pipe(
    Effect.mapError(
      (cause) =>
        new NativeProofError({
          cause: Redacted.make(Cause.fail(cause)),
          reason: "catalog_failure",
          host,
          phase: "journey",
          diagnostics: Option.none(),
        })
    )
  );

  yield* writeEvidence(join(root, "logout-safe.json"), yield* nativeLogout({ host, binary, root }));

  const evidence = {
    host,
    namespace: args.namespace,
    trustBoundary:
      "Operator-completed signup in the OAuth review; canned loopback model; pinned native client. No independent human-presence attestation.",
    journeys: summaries,
    catalog: "read write",
  };

  yield* writeEvidence(join(root, "evidence-safe.json"), evidence);

  return evidence;
});

const execute = Effect.gen(function* () {
  const args = yield* readArguments;
  yield* Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.makeDirectory(args.output, { recursive: true, mode: privateDirectoryMode })
  );

  const results = yield* Effect.forEach(args.hosts, (host) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = join(args.output, host);
        yield* fs.makeDirectory(root, { recursive: true, mode: privateDirectoryMode });

        return yield* runHost(args, host);
      })
    )
  );

  yield* writeEvidence(join(args.output, "evidence-safe.json"), {
    namespace: args.namespace,
    results,
  });
});

if (import.meta.main) {
  BunRuntime.runMain(
    Effect.scoped(execute).pipe(
      Effect.provide(
        Layer.mergeAll(BunFileSystem.layer, BunCrypto.layerSecureRandom, BunCrypto.layerDigest)
      ),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          const error = Cause.squash(cause);

          if (Schema.is(Schema.instanceOf(JourneyArgumentsFailure))(error)) {
            process.stderr.write(error.message + "\n");
          }

          if (Schema.is(Schema.instanceOf(NativeProofError))(error)) {
            process.stderr.write(
              `Native ${error.host} failed during ${error.phase}: ${error.reason}\n`
            );
          }

          process.stderr.write(
            "Production native journey failed; inspect metadata-only evidence files.\n"
          );
          process.exitCode = 1;
        })
      )
    )
  );
}
