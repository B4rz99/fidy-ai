import { describe, expect, it } from "vitest";

const repositoryRoot = `${process.cwd()}/../..`;

const checksWorkflow = await Bun.file(`${repositoryRoot}/.github/workflows/ci.yml`).text();

describe("pull-request checks workflow policy", () => {
  it("leaves the required merge context to the default-branch workflow", () =>
    Bun.file(`${repositoryRoot}/.github/workflows/merge-gate.yml`)
      .text()
      .then((mergeGate) => {
        expect(checksWorkflow).not.toContain("required-checks:");
        expect(checksWorkflow).not.toContain("check-ci-results.sh");
        expect(checksWorkflow).not.toContain("REQUIRED_CHECK_SCRIPT");
        expect(mergeGate).toContain('workflows: ["Checks"]');
        expect(mergeGate).toContain("types: [completed]");
        expect(mergeGate).toContain("statuses: write");
        expect(mergeGate).toContain("run: bun scripts/merge-gate.ts");
        expect(mergeGate).toContain(
          "PR_NUMBER: ${{ github.event.workflow_run.pull_requests[0].number }}"
        );
      }));

  it("pins every external Action to a complete commit SHA", () => {
    const externalActions = Array.from(
      checksWorkflow.matchAll(/^\s+(?:- )?uses: ([^./][^@\s]+)@([^\s#]+)/gmu)
    );

    expect(externalActions.length).toBeGreaterThan(0);

    for (const action of externalActions) {
      expect(action[2]).toMatch(/^[0-9a-f]{40}$/u);
    }
  });
});
