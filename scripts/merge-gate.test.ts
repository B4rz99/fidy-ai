import { Option } from "effect";
import { describe, expect, it } from "vitest";
import type { selectChecks } from "./ci-changes";
import {
  type CiJob,
  type MergeGateVerdict,
  evaluateMergeGate,
  publishedCandidatesStep,
  publishedCliStep,
} from "./merge-gate";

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

const recorded = (name: string, step: string, marker: string): CiJob => ({
  name,
  conclusion: "success",
  steps: [{ name: step, conclusion: Option.some(marker) }],
});

const candidatePlan = (marker: string): CiJob =>
  recorded("Plan CLI candidates", publishedCandidatesStep, marker);

const conformance = (marker: string): CiJob =>
  recorded("Package CLI native conformance", publishedCliStep, marker);

const nativeStores = (conclusion: string): ReadonlyArray<CiJob> => [
  job("CLI native store (macos-15-intel)", conclusion),
  job("CLI native store (windows-latest)", conclusion),
];

const candidates = (conclusion: string): ReadonlyArray<CiJob> =>
  ["ubuntu-latest", "macos-latest", "windows-latest"].map((os) =>
    job(`Package CLI candidate (${os})`, conclusion)
  );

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
    const emulator = (name: string, conclusion: string, mobile: boolean): boolean =>
      evaluateMergeGate({
        plan: plan(),
        native: false,
        nativeHarness: false,
        mobile,
        jobs: [...always, job(name, conclusion)],
      }).passed;

    const called = "Android emulator / Inicio smoke";

    expect(emulator(called, "success", true)).toBe(true);
    expect(emulator(called, "failure", true)).toBe(false);
    expect(emulator(called, "success", false)).toBe(false);
    expect(emulator("Android emulator", "skipped", true)).toBe(false);
    expect(emulator("Android emulator", "skipped", false)).toBe(true);
    expect(emulator("Android emulator smoke", "success", true)).toBe(false);
  });

  it("requires macOS and Windows native stores unless the CLI matches its published release", () => {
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
        jobs: [...always, candidatePlan("success"), input.linux, ...nativeStores(input.stores)],
      }).passed;

    expect(passes({ linux: conformance("skipped"), stores: "success", nativeHarness: false })).toBe(
      true
    );
    expect(passes({ linux: conformance("skipped"), stores: "skipped", nativeHarness: false })).toBe(
      false
    );
    expect(
      passes({
        linux: job("Package CLI native conformance"),
        stores: "skipped",
        nativeHarness: false,
      })
    ).toBe(false);
    expect(passes({ linux: conformance("success"), stores: "skipped", nativeHarness: false })).toBe(
      true
    );
    expect(passes({ linux: conformance("success"), stores: "success", nativeHarness: false })).toBe(
      false
    );
    expect(passes({ linux: conformance("success"), stores: "skipped", nativeHarness: true })).toBe(
      false
    );
    expect(
      passes({
        linux: { ...conformance("success"), conclusion: "failure" },
        stores: "skipped",
        nativeHarness: false,
      })
    ).toBe(false);
  });

  it("requires every CLI candidate package unless its plan recorded the published CLI", () => {
    const unchangedHarness = { nativeHarness: false, stores: [conformance("success")] };

    const changedHarness = {
      nativeHarness: true,
      stores: [job("Package CLI native conformance"), ...nativeStores("success")],
    };

    const verdict = (
      planJobs: ReadonlyArray<CiJob>,
      packages: ReadonlyArray<CiJob>,
      harness = unchangedHarness
    ): MergeGateVerdict =>
      evaluateMergeGate({
        plan: plan(),
        native: true,
        nativeHarness: harness.nativeHarness,
        mobile: false,
        jobs: [...always, ...harness.stores, ...planJobs, ...packages],
      });

    expect(verdict([candidatePlan("skipped")], candidates("success")).passed).toBe(true);
    expect(verdict([candidatePlan("success")], candidates("skipped")).passed).toBe(true);
    expect(verdict([candidatePlan("skipped")], candidates("skipped")).reasons).toContain(
      "Package CLI candidate (ubuntu-latest) concluded skipped"
    );
    expect(verdict([candidatePlan("success")], candidates("success")).reasons).toContain(
      "Package CLI candidate (macos-latest) was not selected but ran"
    );
    expect(
      verdict(
        [candidatePlan("skipped")],
        [
          job("Package CLI candidate (ubuntu-latest)"),
          job("Package CLI candidate (macos-latest)", "failure"),
          job("Package CLI candidate (windows-latest)"),
        ]
      ).reasons
    ).toEqual(["Package CLI candidate (macos-latest) concluded failure"]);
    expect(verdict([], []).reasons).toEqual([
      "Plan CLI candidates was selected but did not report",
      "Package CLI candidate was selected but did not report",
    ]);
    expect(
      verdict([job("Plan CLI candidates", "failure")], candidates("skipped")).reasons
    ).toContain("Plan CLI candidates concluded failure");
    expect(
      verdict([job("Plan CLI candidates")], candidates("success"), changedHarness).passed
    ).toBe(true);
    expect(verdict([candidatePlan("success")], candidates("skipped"), changedHarness).passed).toBe(
      false
    );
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
