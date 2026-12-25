import { describe, expect, it } from "vitest";
import { devClientCacheKey, developmentBuild } from "./android-dev-client";

const fingerprint = (hash: string): string => JSON.stringify({ sources: [], hash });

const nativeHash = "6f02b027b8fd52c246d264e6fc7915f57bd6f8f3";

const key = (overrides: Partial<Parameters<typeof devClientCacheKey>[0]> = {}): string =>
  devClientCacheKey({
    recipe: developmentBuild,
    runnerOs: "Linux",
    fingerprintJson: fingerprint(nativeHash),
    appConfigSource: "export default config;",
    ...overrides,
  });

describe("Android development client cache key", () => {
  it("names the runner and the exact native fingerprint", () => {
    expect(key()).toMatch(
      /^Linux-android-dev-client-[0-9a-f]{16}-6f02b027b8fd52c246d264e6fc7915f57bd6f8f3$/u
    );
  });

  it("separates clients built with different flags from the same native inputs", () => {
    expect(
      key({
        recipe: {
          ...developmentBuild,
          gradle: ["assembleDebug", "-PreactNativeArchitectures=arm64-v8a", "--no-daemon"],
        },
      })
    ).not.toBe(key());
  });

  it("separates clients when the source of the app config changes", () => {
    expect(key({ appConfigSource: "export default withMainActivity(config, edit);" })).not.toBe(
      key()
    );
  });

  it("refuses to form a shared key when the fingerprint or runner is missing", () => {
    for (const fingerprintJson of ["", "{}", fingerprint(""), fingerprint("not-a-hash")]) {
      expect(() => key({ fingerprintJson }), fingerprintJson).toThrow();
    }

    expect(() => key({ runnerOs: "" })).toThrow();
  });
});
