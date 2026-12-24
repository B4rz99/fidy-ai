#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { appIds } from "../app.config";

const Platform = Schema.Literals(["ios", "android"]);

type Platform = typeof Platform.Type;

const devices: Readonly<Record<Platform, Readonly<{ appId: string; devServer: string }>>> = {
  ios: { appId: appIds.ios, devServer: "http%3A%2F%2F127.0.0.1%3A8081" },
  android: { appId: appIds.android, devServer: "http%3A%2F%2F10.0.2.2%3A8081" },
};

class SmokeFailure extends Schema.TaggedError<SmokeFailure, { readonly brand: unique symbol }>()(
  "SmokeFailure",
  { step: Schema.String }
) {}

const step = Effect.fn("smokeStep")(function* (
  name: string,
  command: string,
  args: ReadonlyArray<string>
) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      cwd: path.resolve(import.meta.dirname, ".."),
      extendEnv: true,
      stdout: "inherit",
      stderr: "inherit",
      forceKillAfter: "5 seconds",
    })
  );

  if ((yield* child.exitCode) !== 0) return yield* SmokeFailure.make({ step: name });
}, Effect.scoped);

const smoke = Effect.fn("smoke")(function* (platform: Platform) {
  const { appId, devServer } = devices[platform];

  const maestro = (flow: string): ReadonlyArray<string> => [
    "test",
    "--platform",
    platform,
    "-e",
    `APP_ID=${appId}`,
    "-e",
    `DEV_SERVER=${devServer}`,
    "--test-output-dir",
    "test-results/maestro",
    flow,
  ];

  const app = (args: ReadonlyArray<string>): ReadonlyArray<string> => ["cli/main.ts", ...args];

  yield* step("launch", "maestro", maestro("maestro/launch.yaml"));
  yield* step("logout", process.execPath, app(["--remote", "logout"]));
  yield* step("refused login", "maestro", maestro("maestro/login-refused.yaml"));
  yield* step("seed", process.execPath, app(["seed", "--as", "alice", "--ledger", "full"]));
  yield* step("login", "maestro", maestro("maestro/login.yaml"));
  yield* step("state", process.execPath, app(["--remote", "state"]));
  yield* step("inicio", "maestro", maestro("maestro/inicio.yaml"));
  yield* step("logout again", process.execPath, app(["--remote", "logout"]));
  yield* step("WhatsApp login", "maestro", maestro("maestro/login-whatsapp.yaml"));
  yield* step("WhatsApp logout", process.execPath, app(["--remote", "logout"]));
  yield* step("signup", "maestro", maestro("maestro/signup.yaml"));
});

Schema.decodeUnknownEffect(Platform)(Bun.argv[2] ?? "ios").pipe(
  Effect.flatMap(smoke),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain
);
