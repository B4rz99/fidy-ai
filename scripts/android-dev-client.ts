#!/usr/bin/env bun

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

const buildInputsDigestLength = 16;

const RunnerOs = Schema.String.check(Schema.isPattern(/^[A-Za-z]+$/u));

export const devClientCacheKey = (
  input: Readonly<{
    recipe: BuildRecipe;
    runnerOs: string;
    fingerprintJson: string;
    appConfigSource: string;
  }>
): string => {
  const { hash } = Schema.decodeSync(Schema.fromJsonString(NativeFingerprint))(
    input.fingerprintJson
  );

  const runnerOs = Schema.decodeSync(RunnerOs)(input.runnerOs);

  const buildInputsDigest = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([input.recipe, input.appConfigSource]))
    .digest("hex")
    .slice(0, buildInputsDigestLength);

  return `${runnerOs}-android-dev-client-${buildInputsDigest}-${hash}`;
};

const mobileRoot = new URL("../apps/mobile/", import.meta.url).pathname;

const failed = (command: ReadonlyArray<string>, exitCode: Bun.SyncSubprocess["exitCode"]): Error =>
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

const fingerprintCli = (): string => {
  const expoManifest = Bun.pathToFileURL(Bun.resolveSync("expo/package.json", mobileRoot));

  return new URL("bin/fingerprint", expoManifest).pathname;
};

const nativeFingerprint = (): string =>
  capture(
    [
      process.execPath,
      fingerprintCli(),
      "fingerprint:generate",
      "--platform",
      "android",
      "--preset",
      "strict",
    ],
    mobileRoot
  );

const cacheKey = (): Promise<string> =>
  Bun.file(`${mobileRoot}app.config.ts`)
    .text()
    .then((appConfigSource) =>
      devClientCacheKey({
        recipe: developmentBuild,
        runnerOs: Bun.env.RUNNER_OS ?? "",
        fingerprintJson: nativeFingerprint(),
        appConfigSource,
      })
    );

const build = (): void => {
  const javaHome = Bun.env[developmentBuild.javaHome];

  if (javaHome === undefined || javaHome.length === 0) {
    throw new Error(`${developmentBuild.javaHome} is required`);
  }

  const env = { ...Bun.env, JAVA_HOME: javaHome };
  run(["bunx", ...developmentBuild.prebuild], mobileRoot, env);
  run(["./gradlew", ...developmentBuild.gradle], `${mobileRoot}android`, env);
};

const writeKeyOutput = (): Promise<number> => {
  const output = Bun.env.GITHUB_OUTPUT ?? "";

  if (output.length === 0) throw new Error("GITHUB_OUTPUT is required");

  const file = Bun.file(output);

  const existing = file.exists().then((exists) => (exists ? file.text() : ""));

  return Promise.all([cacheKey(), existing]).then(([key, previous]) => {
    process.stdout.write(`key=${key}\n`);

    return Bun.write(output, `${previous}key=${key}\n`);
  });
};

if (import.meta.main) {
  const command = Bun.argv[2];

  if (command === "build") build();
  else if (command === "key") await writeKeyOutput();
  else throw new Error("Use key or build");
}
