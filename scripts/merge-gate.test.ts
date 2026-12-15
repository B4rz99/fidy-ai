import { Option } from "effect";
import { describe, expect, it } from "vitest";
import type { selectChecks } from "./ci-changes";
import { type CiJob, evaluateMergeGate, publishedCliStep } from "./merge-gate";

type Plan = ReturnType<typeof selectChecks>;

const plan = (overrides: Partial<Plan> = {}): Plan => ({
  builds: false,
  unit: false,
  "cloudflare-adapters": false,
  "cloudflare-infra": false,
  "security-sast": false,
  "security-sca": false,
  ...overrides,
});

const job = (name: string, conclusion = "success"): CiJob => ({ name, conclusion, steps: [] });

const always = [job("Select affected checks"), job("Workspace Gate"), job("Secrets")];

describe("merge gate", () => {
  it("accepts selected successes and explicitly skipped unselected jobs", () => {
    const verdict = evaluateMergeGate({
      plan: plan({ unit: true }),
      native: false,
      nativeHarness: false,
      mobile: false,
      jobs: [...always, job("Unit and artifact tests"), job("Builds", "skipped")],
    });

    expect(verdict.passed).toBe(true);
  });

  it("rejects a selected job that did not succeed", () => {
    for (const conclusion of ["failure", "cancelled", "skipped"]) {
      const verdict = evaluateMergeGate({
        plan: plan({ builds: true }),
        native: false,
        nativeHarness: false,
        mobile: false,
        jobs: [...always, job("Builds", conclusion)],
      });

      expect(verdict.passed).toBe(false);
    }
  });

  it("rejects an unselected job that ran", () => {
    const verdict = evaluateMergeGate({
      plan: plan(),
      native: false,
      nativeHarness: false,
      mobile: false,
      jobs: [...always, job("Builds")],
    });

    expect(verdict.passed).toBe(false);
  });

  it("counts every matrix instance of a selected group", () => {
    const shards = ["1/4", "2/4", "3/4", "4/4"].map((shard) =>
      job(`Cloudflare adapters (${shard})`)
    );

    expect(
      evaluateMergeGate({
        plan: plan({ "cloudflare-adapters": true }),
        native: false,
        nativeHarness: false,
        mobile: false,
        jobs: [...always, ...shards],
      }).passed
    ).toBe(true);
    expect(
      evaluateMergeGate({
        plan: plan({ "cloudflare-adapters": true }),
        native: false,
        nativeHarness: false,
        mobile: false,
        jobs: [
          ...always,
          ...shards.slice(0, 1),
          job("Cloudflare adapters (2/4)", "failure"),
          ...shards.slice(2),
        ],
      }).passed
    ).toBe(false);
  });

  it("requires the Android emulator only when mobile inputs changed", () => {
    const emulator = (conclusion: string, mobile: boolean): boolean =>
      evaluateMergeGate({
        plan: plan(),
        native: false,
        nativeHarness: false,
        mobile,
        jobs: [...always, job("Android emulator", conclusion)],
      }).passed;

    expect(emulator("success", true)).toBe(true);
    expect(emulator("failure", true)).toBe(false);
    expect(emulator("skipped", true)).toBe(false);
    expect(emulator("skipped", false)).toBe(true);
    expect(emulator("success", false)).toBe(false);
  });

  it("requires macOS and Windows native stores unless the CLI matches its published release", () => {
    const linux = (marker: string): CiJob => ({
      name: "Package CLI native conformance",
      conclusion: "success",
      steps: [{ name: publishedCliStep, conclusion: Option.some(marker) }],
    });

    const stores = (conclusion: string): ReadonlyArray<CiJob> => [
      job("CLI native store (macos-15-intel)", conclusion),
      job("CLI native store (windows-latest)", conclusion),
    ];

    const passes = (input: {
      readonly linux: CiJob;
      readonly stores: string;
      readonly nativeHarness: boolean;
    }): boolean =>
      evaluateMergeGate({
        plan: plan(),
        native: true,
        nativeHarness: input.nativeHarness,
        mobile: false,
        jobs: [...always, input.linux, ...stores(input.stores)],
      }).passed;

    expect(passes({ linux: linux("skipped"), stores: "success", nativeHarness: false })).toBe(true);
    expect(passes({ linux: linux("skipped"), stores: "skipped", nativeHarness: false })).toBe(
      false
    );
    expect(
      passes({
        linux: job("Package CLI native conformance"),
        stores: "skipped",
        nativeHarness: false,
      })
    ).toBe(false);
    expect(passes({ linux: linux("success"), stores: "skipped", nativeHarness: false })).toBe(true);
    expect(passes({ linux: linux("success"), stores: "success", nativeHarness: false })).toBe(
      false
    );
    expect(passes({ linux: linux("success"), stores: "skipped", nativeHarness: true })).toBe(false);
    expect(
      passes({
        linux: { ...linux("success"), conclusion: "failure" },
        stores: "skipped",
        nativeHarness: false,
      })
    ).toBe(false);
  });

  it("requires the always-on jobs and a successful run conclusion", () => {
    expect(
      evaluateMergeGate({
        plan: plan(),
        native: false,
        nativeHarness: false,
        mobile: false,
        jobs: [job("Select affected checks"), job("Workspace Gate")],
      }).passed
    ).toBe(false);
  });
});
