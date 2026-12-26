#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Path, type PlatformError, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { appIds } from "../app.config";

const Platform = Schema.Literals(["ios", "android"]);

type Platform = typeof Platform.Type;

const devServer = "http%3A%2F%2F127.0.0.1%3A8081";

type SmokeServices = ChildProcessSpawner.ChildProcessSpawner | Path.Path;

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

type Command = readonly [command: string, ...args: ReadonlyArray<string>];

type PhoneSensor = Readonly<{
  forget: ReadonlyArray<Command>;
  enroll: ReadonlyArray<Command>;
  mismatch: ReadonlyArray<Command>;
  match: ReadonlyArray<Command>;
}>;

const notify = (...args: ReadonlyArray<string>): Command => [
  "xcrun",
  "simctl",
  "spawn",
  "booted",
  "notifyutil",
  ...args,
];

const enrollment = (state: "0" | "1"): ReadonlyArray<Command> => [
  notify("-s", "com.apple.BiometricKit.enrollmentChanged", state),
  notify("-p", "com.apple.BiometricKit.enrollmentChanged"),
];

const devicePin = "1111";

const touch = (finger: "1" | "2"): ReadonlyArray<Command> => [
  ["adb", "emu", "finger", "touch", finger],
  ["adb", "emu", "finger", "remove"],
];

const touchUntilEnrolled: Command = [
  "sh",
  "-c",
  [
    "for touch in $(seq 20); do",
    `adb shell dumpsys fingerprint | grep -qE '"count":[1-9]' && exit 0;`,
    "adb emu finger touch 1 && adb emu finger remove;",
    "done; exit 1",
  ].join(" "),
];

const flowRun = (
  platform: Platform,
  variables: ReadonlyArray<string>,
  flow: string
): ReadonlyArray<string> => [
  "test",
  "--platform",
  platform,
  ...variables.flatMap((variable) => ["-e", variable]),
  "--test-output-dir",
  "test-results/maestro",
  flow,
];

const systemSettings = (flow: string): Command => [
  "maestro",
  ...flowRun("android", [`PIN=${devicePin}`], flow),
];

const sensors: Readonly<Record<Platform, PhoneSensor>> = {
  ios: {
    forget: [["xcrun", "simctl", "keychain", "booted", "reset"], ...enrollment("0")],
    enroll: enrollment("1"),
    mismatch: [notify("-p", "com.apple.BiometricKit_Sim.pearl.nomatch")],
    match: [notify("-p", "com.apple.BiometricKit_Sim.pearl.match")],
  },
  android: {
    forget: [["adb", "shell", `locksettings clear --old ${devicePin} || true`]],
    enroll: [
      ["adb", "shell", "svc", "power", "stayon", "true"],
      ["adb", "shell", "locksettings", "set-pin", devicePin],
      ["adb", "shell", "am", "start", "-a", "android.settings.FINGERPRINT_ENROLL"],
      systemSettings("maestro/fingerprint-start.yaml"),
      touchUntilEnrolled,
      ["adb", "shell", "am", "force-stop", "com.android.settings"],
      ["adb", "shell", "am", "start", "-n", `${appIds.android}/.MainActivity`],
    ],
    mismatch: touch("2"),
    match: touch("1"),
  },
};

const smoke = Effect.fn("smoke")(function* (platform: Platform) {
  const appId = appIds[platform];

  const maestro = (flow: string): ReadonlyArray<string> =>
    flowRun(platform, [`APP_ID=${appId}`, `DEV_SERVER=${devServer}`], flow);

  const app = (args: ReadonlyArray<string>): ReadonlyArray<string> => ["cli/main.ts", ...args];

  const sense = (
    answer: keyof PhoneSensor
  ): Effect.Effect<void, SmokeFailure | PlatformError.PlatformError, SmokeServices> =>
    Effect.forEach(sensors[platform][answer], ([command, ...args]) =>
      step(`sensor ${answer}`, command, args)
    ).pipe(Effect.asVoid);

  yield* sense("forget");
  yield* step("seed", process.execPath, app(["seed", "--as", "alice", "--ledger", "full"]));

  if (platform === "android") {
    yield* step("launch and session", "maestro", maestro("maestro/android.yaml"));
  } else {
    yield* step("launch", "maestro", maestro("maestro/launch.yaml"));
    yield* step("logout", process.execPath, app(["--remote", "logout"]));
    yield* step("session", "maestro", maestro("maestro/session.yaml"));
  }

  yield* step("state", process.execPath, app(["--remote", "state"]));
  yield* step("open Ajustes", process.execPath, app(["--remote", "open", "ajustes"]));
  yield* step("leave Ajustes", process.execPath, app(["--remote", "open", "inicio"]));
  yield* step("left Ajustes", "maestro", maestro("maestro/left-settings.yaml"));
  yield* step("quick record", "maestro", maestro("maestro/quick-record.yaml"));
  yield* step("logout again", process.execPath, app(["--remote", "logout"]));
  yield* step("WhatsApp login", "maestro", maestro("maestro/login-whatsapp.yaml"));
  yield* step("WhatsApp logout", process.execPath, app(["--remote", "logout"]));
  yield* step("signup", "maestro", maestro("maestro/signup.yaml"));
  yield* sense("enroll");
  yield* step("signup logout", process.execPath, app(["--remote", "logout"]));
  yield* step("unlock offer", "maestro", maestro("maestro/unlock-offer.yaml"));
  yield* sense("match");
  yield* step("unlock setting", "maestro", maestro("maestro/unlock-reopen.yaml"));
  yield* step("locked state", process.execPath, app(["--remote", "state"]));
  yield* sense("mismatch");
  yield* step("locked", "maestro", maestro("maestro/unlock-locked.yaml"));
  yield* sense("match");
  yield* step("unlocked", "maestro", maestro("maestro/unlock-opened.yaml"));
  yield* step("unlock logout", process.execPath, app(["--remote", "logout"]));
  yield* sense("forget");
});

Schema.decodeUnknownEffect(Platform)(Bun.argv[2] ?? "ios").pipe(
  Effect.flatMap(smoke),
  Effect.provide(BunServices.layer),
  BunRuntime.runMain
);
