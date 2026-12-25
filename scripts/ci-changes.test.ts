import { afterEach, describe, expect, it } from "vitest";
import {
  selectCandidateSystems,
  selectChecks,
  selectMobileChecks,
  selectNativeChecks,
  selectNativeHarness,
  selectStackPlans,
} from "./ci-changes";

const root = process.cwd();

const fixtures: Array<string> = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) Bun.spawnSync(["rm", "-rf", fixture]);
});

const selectedJobs = (paths: ReadonlyArray<string>): ReadonlyArray<string> =>
  Object.entries(selectChecks(paths))
    .filter(([, selected]) => selected)
    .map(([job]) => job);

const allJobs = [
  "builds",
  "unit",
  "cloudflare-adapters",
  "cloudflare-infra",
  "security-sast",
  "security-sca",
];

describe("PR check selection", () => {
  it("avoids native CLI work for known unrelated owners while retaining every build input and unknown owner", () => {
    for (const path of [
      "apps/web/src/main.tsx",
      "apps/web/tsconfig.app.json",
      "apps/site/src/pages/index.astro",
      "apps/docs/src/content/docs/start.mdx",
      "infra/cloudflare/worker.ts",
      "apps/server/src/kernel/money.pure.test.ts",
      "apps/server/src/session-clock.adapter.test.ts",
      "tools/mutation/bun.lock",
      "docs/guide.md",
      ".fluidattacks/sast.yaml",
      ".oxlintrc.json",
    ]) {
      expect(selectNativeChecks([path]), path).toBe(false);
    }

    for (const path of [
      "apps/cli/src/main.ts",
      "apps/server/src/api.ts",
      "scripts/cli-release/build.sh",
      "scripts/cli-release/BUN-NOTICES.md",
      "scripts/install-bun.sh",
      "scripts/install-workspace.sh",
      ".github/actions/packaged-cli-check/action.yml",
      ".github/workflows/cli-release.yml",
      "bun.lock",
      "package.json",
      "apps/web/package.json",
      "tsconfig.base.json",
      "patches/runtime.patch",
      "future-owner/runtime.ts",
    ]) {
      expect(selectNativeChecks([path]), path).toBe(true);
    }

    expect(selectNativeChecks([])).toBe(false);
    expect(
      selectNativeChecks([
        ...Array.from({ length: 350 }, (_, index) => `docs/guide-${index}.md`),
        "apps/cli/src/main.ts",
      ])
    ).toBe(true);
  });
  it("runs the Android emulator only for the app, the server contract it bundles, or its job", () => {
    for (const path of [
      "apps/mobile/src/features/dashboard/screen.tsx",
      "apps/mobile/app.config.ts",
      "apps/mobile/maestro/inicio.yaml",
      "apps/server/src/api.ts",
      "apps/server/src/client.ts",
      "apps/server/src/transactions/declarations.ts",
      "apps/server/src/kernel/money.pure.ts",
      "scripts/dev-app-api.ts",
      "scripts/dev-browser-api.ts",
      "scripts/android-dev-client.ts",
      "scripts/install-workspace.sh",
      ".github/actions/bun-install/action.yml",
      ".github/actions/android-dev-client/action.yml",
      ".github/workflows/android-emulator.yml",
      "bun.lock",
      "package.json",
      "patches/runtime.patch",
    ]) {
      expect(selectMobileChecks([path]), path).toBe(true);
    }

    for (const path of [
      "apps/mobile/src/features/dashboard/FEATURE.md",
      "apps/mobile/test/transport.test.ts",
      "apps/server/src/kernel/money.pure.test.ts",
      "apps/server/src/transactions/user-store.ts",
      "apps/server/src/web-session/app-login.test-fixture.ts",
      "apps/web/src/main.tsx",
      "apps/web/package.json",
      "tools/mcp-inspector/bun.lock",
      ".github/actions/alchemy-stack/action.yml",
      ".github/workflows/ci.yml",
      "scripts/ci-changes.ts",
      "docs/guide.md",
    ]) {
      expect(selectMobileChecks([path]), path).toBe(false);
    }
  });

  it("forces native verification when its harness changes, which the CLI release identity excludes", () => {
    for (const path of [
      "apps/cli/test/native-store.ts",
      "apps/cli/test/windows-persistence.ps1",
      "scripts/cli-release/test-install.py",
      "scripts/cli-release/test-install.ps1",
      ".github/actions/packaged-cli-check/action.yml",
      ".github/workflows/ci.yml",
    ]) {
      expect(selectNativeHarness([path]), path).toBe(true);
    }

    for (const path of [
      "apps/cli/src/main.ts",
      "apps/server/src/api.ts",
      "scripts/cli-release/release.py",
      ".github/workflows/cli-release.yml",
      ".github/workflows/merge-gate.yml",
      "apps/cli/test/FEATURE.md",
    ]) {
      expect(selectNativeHarness([path]), path).toBe(false);
    }
  });

  it("packages the macOS candidate only when its packaging or native credentials can differ", () => {
    for (const path of [
      "apps/cli/src/credential/runtime.ts",
      "scripts/cli-release/build.sh",
      "scripts/install-bun.sh",
      "apps/cli/test/native-store.ts",
      ".github/workflows/ci.yml",
    ]) {
      expect(selectCandidateSystems([path]), path).toContain("macos-latest");
    }

    for (const path of ["apps/server/src/api.ts", "apps/cli/src/main.ts", "bun.lock"]) {
      expect(selectCandidateSystems([path]), path).toEqual(["ubuntu-latest", "windows-latest"]);
    }
  });

  it("leaves prose and agent guidance to the workspace and secret gates", () => {
    expect(
      selectedJobs([
        "README.md",
        "docs/adr/decision.md",
        "apps/web/ARCHITECTURE.md",
        ".agents/skills/demo/SKILL.md",
      ])
    ).toEqual([]);
    expect(selectedJobs([])).toEqual([]);
  });

  it("checks web changes without starting unrelated server adapters or dependency scans", () => {
    for (const path of ["apps/web/src/main.tsx", "apps/site/src/pages/index.astro"]) {
      expect(selectedJobs([path])).toEqual(["builds", "unit", "cloudflare-infra", "security-sast"]);
    }
  });

  it("checks Worker adapters and infrastructure when server behavior changes", () => {
    expect(selectedJobs(["apps/server/src/kernel/money.pure.ts"])).toEqual([
      "builds",
      "unit",
      "cloudflare-adapters",
      "cloudflare-infra",
      "security-sast",
    ]);
    expect(selectedJobs(["infra/cloudflare/edge-security.ts"])).toEqual([
      "builds",
      "unit",
      "cloudflare-adapters",
      "cloudflare-infra",
      "security-sast",
    ]);
  });

  it("runs only the suites that read a client, documentation, standalone tool, or server test", () => {
    const client = ["builds", "unit", "security-sast"];

    for (const [path, jobs] of [
      ["apps/cli/src/main.ts", client],
      [
        "apps/mobile/src/user-clock.test-fixture.ts",
        ["builds", "unit", "cloudflare-infra", "security-sast"],
      ],
      ["apps/docs/src/content/docs/start.mdx", ["builds", "security-sast"]],
      ["tools/mutation/bun.lock", ["security-sast", "security-sca"]],
      ["tools/mcp-inspector/package.json", ["security-sast", "security-sca"]],
      ["apps/server/src/kernel/money.pure.test.ts", ["unit", "security-sast"]],
      ["apps/server/src/session-clock.adapter.test.ts", ["cloudflare-adapters", "security-sast"]],
      [".oxlintrc.json", ["unit"]],
      [".oxlintrc.ui.json", []],
      [".oxfmtrc.json", []],
      ["lefthook.yml", []],
      ["dependency-policy.json", ["unit"]],
      ["scripts/comment-baseline.txt", []],
    ] as const) {
      expect(selectedJobs([path]), path).toEqual(jobs);
    }

    expect(selectedJobs(["apps/server/src/user-store.test-fixture.ts", ".oxlintrc.json"])).toEqual([
      "builds",
      "unit",
      "cloudflare-adapters",
      "cloudflare-infra",
      "security-sast",
    ]);
  });

  it("invalidates every check for shared dependencies, executable evidence, and unfamiliar owners", () => {
    for (const path of [
      "bun.lock",
      "apps/web/package.json",
      "tools/depcruise/bun.lock",
      ".agents/skills/demo/package.json",
      "apps/server/requirements.txt",
      "apps/web/pnpm-lock.yaml",
      "apps/web/package-lock.json",
      "tools/astro/bun.lockb",
      "vendor/gradle.lockfile",
      "vendor/packages.lock.json",
      "tools/astro/index.ts",
      "research/prototype.ts",
      "bunfig.toml",
      "tsconfig.base.json",
      "scripts/verify.ts",
      ".github/workflows/ci.yml",
      "docs/operations/kapso-launch-evidence.json",
      "apps/new-worker/index.ts",
    ]) {
      expect(selectedJobs([path]), path).toEqual(allJobs);
    }

    expect(selectedJobs(["apps/server/tools/fixtures/message.md"])).toContain("unit");
  });

  it("runs the owning security scanner when only its configuration changes", () => {
    expect(selectedJobs([".fluidattacks/sca.yaml"])).toEqual(["security-sca"]);
    expect(selectedJobs([".fluidattacks/sast.yaml"])).toEqual(["security-sast"]);
    expect(selectedJobs([".gitleaks.toml", ".fluidattacks/secrets.yaml"])).toEqual([]);
  });

  it("uses the merge base, includes both sides of moves, and does not truncate large diffs", () => {
    const temporary = Bun.spawnSync(["mktemp", "-d"]);
    expect(temporary.exitCode).toBe(0);
    const cwd = new TextDecoder().decode(temporary.stdout).trim();
    fixtures.push(cwd);

    const writeFixture = (path: string, content: string): void => {
      const result = Bun.spawnSync([
        "sh",
        "-c",
        'mkdir -p "$(dirname "$2")" && printf %s "$1" > "$2"',
        "fixture",
        content,
        `${cwd}/${path}`,
      ]);

      expect(result.exitCode).toBe(0);
    };

    const git = (...args: ReadonlyArray<string>): string => {
      const result = Bun.spawnSync(["git", ...args], {
        cwd,
        env: {
          ...Bun.env,
          GIT_AUTHOR_NAME: "CI test",
          GIT_AUTHOR_EMAIL: "ci@example.test",
          GIT_COMMITTER_NAME: "CI test",
          GIT_COMMITTER_EMAIL: "ci@example.test",
        },
      });

      expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);

      return new TextDecoder().decode(result.stdout).trim();
    };

    git("init", "--initial-branch=trunk");
    writeFixture("apps/server/original.ts", "export const fixture = true;\n");
    git("add", ".");
    git("commit", "-m", "initial");
    git("checkout", "-b", "topic");
    writeFixture("docs/moved.md", "export const fixture = true;\n");
    expect(Bun.spawnSync(["rm", `${cwd}/apps/server/original.ts`]).exitCode).toBe(0);

    const documents = Bun.spawnSync([
      "bash",
      "-c",
      'for index in {0..349}; do printf prose > "$1/docs/change-$index.md"; done',
      "fixture",
      cwd,
    ]);

    expect(documents.exitCode).toBe(0);
    git("add", ".");
    git("commit", "-m", "move server fixture to docs");
    const head = git("rev-parse", "HEAD");
    git("checkout", "trunk");
    writeFixture("package.json", "{}\n");
    git("add", ".");
    git("commit", "-m", "unrelated base change");
    const base = git("rev-parse", "HEAD");
    const output = `${cwd}/outputs`;

    const result = Bun.spawnSync(["bun", `${root}/scripts/ci-changes.ts`], {
      cwd,
      env: { ...Bun.env, PR_BASE_SHA: base, PR_HEAD_SHA: head, GITHUB_OUTPUT: output },
    });

    expect(result.exitCode, new TextDecoder().decode(result.stderr)).toBe(0);

    const invalid = Bun.spawnSync(["bun", `${root}/scripts/ci-changes.ts`], {
      cwd,
      env: { ...Bun.env, PR_BASE_SHA: "0".repeat(40), PR_HEAD_SHA: head, GITHUB_OUTPUT: output },
    });

    expect(invalid.exitCode).not.toBe(0);

    return Bun.file(output)
      .text()
      .then((plan) => {
        expect(plan).toContain("cloudflare-adapters=true\n");
        expect(plan).toContain("security-sca=false\n");
        expect(plan).toContain("cli-native=true\n");
        expect(plan).toContain("cli-native-harness=false\n");
        expect(plan).toContain("mobile-android=false\n");
        expect(plan).toContain('plan-stacks=["app","site"]\n');
      });
  });

  it("plans only the deployed stacks whose inputs changed", () => {
    expect(selectStackPlans(["apps/site/src/pages/index.astro"])).toEqual({
      app: false,
      site: true,
      docs: false,
    });
    expect(selectStackPlans(["apps/server/src/kernel/money.pure.ts"])).toEqual({
      app: true,
      site: true,
      docs: false,
    });
    expect(selectStackPlans(["apps/docs/src/content/index.md"])).toEqual({
      app: false,
      site: false,
      docs: true,
    });
    expect(selectStackPlans(["bun.lock"])).toEqual({ app: true, site: true, docs: true });
    expect(selectStackPlans(["apps/web/package.json"])).toEqual({
      app: true,
      site: true,
      docs: true,
    });
    expect(selectStackPlans(["apps/web/src/clock.ts", "apps/server/unit.test.ts"])).toEqual({
      app: true,
      site: false,
      docs: false,
    });
    expect(
      selectStackPlans([
        "docs/operations/production-releases.md",
        "apps/cli/main.ts",
        "apps/site/src/page.test.tsx",
        "apps/server/src/test-support/user-store.test-fixture.ts",
        "tools/depcruise/bun.lock",
        "tools/mcp-inspector/package.json",
      ])
    ).toEqual({ app: false, site: false, docs: false });
  });
});
