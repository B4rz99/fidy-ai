#!/usr/bin/env bun

import { dirname, join } from "node:path";
import { Schema } from "effect";

export type BuildRecipe = Readonly<{
  prebuild: ReadonlyArray<string>;
  gradle: ReadonlyArray<string>;
  javaHome: string;
}>;

export const developmentBuild: BuildRecipe = {
  prebuild: ["expo", "prebuild", "--platform", "android", "--no-install"],
  gradle: ["assembleDebug", "-PreactNativeArchitectures=x86_64", "--no-daemon"],
  javaHome: "JAVA_HOME_17_X64",
};

const NativeFingerprint = Schema.Struct({
  hash: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u)),
});

const recipeDigestLength = 16;

const RunnerOs = Schema.String.check(Schema.isPattern(/^[A-Za-z]+$/u));

export const devClientCacheKey = (
  input: Readonly<{ recipe: BuildRecipe; runnerOs: string; fingerprintJson: string }>
): string => {
  const { hash } = Schema.decodeUnknownSync(Schema.fromJsonString(NativeFingerprint))(
    input.fingerprintJson
  );

  const runnerOs = Schema.decodeUnknownSync(RunnerOs)(input.runnerOs);

  const recipe = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(input.recipe))
    .digest("hex")
    .slice(0, recipeDigestLength);

  return `${runnerOs}-android-dev-client-${recipe}-${hash}`;
};

const mobileRoot = join(import.meta.dirname, "..", "apps", "mobile");

const failed = (command: ReadonlyArray<string>, exitCode: number): Error =>
  new Error(`${command.join(" ")} exited ${exitCode}`);

const capture = (command: ReadonlyArray<string>, cwd: string): string => {
  const result = Bun.spawnSync([...command], { cwd, stdout: "pipe", stderr: "inherit" });

  if (result.exitCode !== 0) throw failed(command, result.exitCode);

  return new TextDecoder().decode(result.stdout);
};

const run = (command: ReadonlyArray<string>, cwd: string, env: typeof Bun.env): void => {
  const result = Bun.spawnSync([...command], { cwd, env, stdout: "inherit", stderr: "inherit" });

  if (result.exitCode !== 0) throw failed(command, result.exitCode);
};

const nativeFingerprint = (): string =>
  capture(
    [
      process.execPath,
      join(dirname(Bun.resolveSync("expo/package.json", mobileRoot)), "bin", "fingerprint"),
      "fingerprint:generate",
      "--platform",
      "android",
      "--preset",
      "strict",
    ],
    mobileRoot
  );

const writeKey = async (): Promise<void> => {
  const output = Bun.env.GITHUB_OUTPUT;

  if (output === undefined || output.length === 0) throw new Error("GITHUB_OUTPUT is required");

  const key = devClientCacheKey({
    recipe: developmentBuild,
    runnerOs: Bun.env.RUNNER_OS ?? "",
    fingerprintJson: nativeFingerprint(),
  });

  const file = Bun.file(output);
  await Bun.write(output, `${(await file.exists()) ? await file.text() : ""}key=${key}\n`);
  process.stdout.write(`key=${key}\n`);
};

const build = (): void => {
  const javaHome = Bun.env[developmentBuild.javaHome];

  if (javaHome === undefined || javaHome.length === 0) {
    throw new Error(`${developmentBuild.javaHome} is required`);
  }

  const env = { ...Bun.env, JAVA_HOME: javaHome };
  run(["bunx", ...developmentBuild.prebuild], mobileRoot, env);
  run(["./gradlew", ...developmentBuild.gradle], join(mobileRoot, "android"), env);
};

if (import.meta.main) {
  const command = Bun.argv[2];

  if (command === "key") await writeKey();
  else if (command === "build") build();
  else throw new Error("Use key or build");
}
