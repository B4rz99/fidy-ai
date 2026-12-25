#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Option, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const bridgeMarkers = [
  "RemoteBridge.connection",
  "AppCommand.run",
  "LoginApproval.approve",
  "The fixture provider sheet failed",
  "The fixture Apple sign-in failed",
  "The fixture WhatsApp message was not approved",
];

const containsBridge = (line: string): boolean =>
  bridgeMarkers.some((marker) => line.includes(marker));

const Platform = Schema.Literals(["ios", "android"]);

type Platform = typeof Platform.Type;

const Build = Schema.Literals(["store", "development"]);

type Build = typeof Build.Type;

const buildFlags: Readonly<Record<Build, ReadonlyArray<string>>> = {
  store: [],
  development: ["--dev"],
};

class StoreBundleViolation extends Schema.TaggedError<
  StoreBundleViolation,
  { readonly brand: unique symbol }
>()("StoreBundleViolation", {
  platform: Platform,
  build: Build,
  message: Schema.String,
}) {}

const exportBundle = Effect.fn("exportBundle")(function* (platform: Platform, build: Build) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const appRoot = path.resolve(import.meta.dirname, "..");
  const outputDir = yield* fs.makeTempDirectoryScoped({ prefix: `fidy-${build}-${platform}-` });

  const child = yield* spawner.spawn(
    ChildProcess.make(
      process.execPath,
      [
        "x",
        "expo",
        "export",
        "--platform",
        platform,
        "--no-bytecode",
        "--output-dir",
        outputDir,
        ...buildFlags[build],
      ],
      {
        cwd: appRoot,
        env: { CI: "1" },
        extendEnv: true,
        stdout: "inherit",
        stderr: "inherit",
        forceKillAfter: "5 seconds",
      }
    )
  );

  if ((yield* child.exitCode) !== 0) {
    return yield* StoreBundleViolation.make({ platform, build, message: "expo export failed" });
  }

  const bundleDir = path.join(outputDir, "_expo", "static", "js", platform);
  const bundles = yield* fs.readDirectory(bundleDir);

  const matches = yield* Effect.forEach(bundles, (bundle) =>
    fs
      .stream(path.join(bundleDir, bundle))
      .pipe(Stream.decodeText(), Stream.splitLines, Stream.filter(containsBridge), Stream.runHead)
  );

  return matches.some(Option.isSome);
}, Effect.scoped);

const checkPlatform = Effect.fn("checkPlatform")(function* (platform: Platform) {
  const [development, store] = yield* Effect.all(
    [exportBundle(platform, "development"), exportBundle(platform, "store")],
    { concurrency: 2 }
  );

  if (!development) {
    return yield* StoreBundleViolation.make({
      platform,
      build: "development",
      message: `the development bundle lacks the bridge markers, so the store check proves nothing`,
    });
  }

  if (store) {
    return yield* StoreBundleViolation.make({
      platform,
      build: "store",
      message: "the store bundle contains the remote bridge",
    });
  }

  yield* Console.log(`${platform}: the store bundle excludes the remote bridge`);
});

Effect.forEach(Platform.literals, checkPlatform, { discard: true }).pipe(
  Effect.provide(BunServices.layer),
  BunRuntime.runMain
);
