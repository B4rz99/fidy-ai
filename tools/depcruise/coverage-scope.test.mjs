import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { files, header } from "../../apps/server/coverage-scope.generated.mjs";
import { UNIT_COVERAGE_INCLUDE } from "../../apps/server/source-scope.mjs";

const initialManifestEntries = 99;

const purePattern = /\.pure\.ts$/u;

const declarationsPattern = /(?:^|\/)declarations\.ts$/u;

await test("coverage manifest header states its origin, generation policy and enforcement probe", () => {
  for (const phrase of [
    "Shell-origin production files",
    "ADR 0070",
    "Generated once",
    "may only shrink",
    "tools/depcruise/coverage-scope.test.mjs",
  ]) {
    assert.ok(header.includes(phrase), phrase);
  }
});

await test("coverage manifest entries exist, are production sources and may only shrink", () => {
  assert.ok(files.length <= initialManifestEntries, `manifest grew to ${files.length} entries`);
  assert.equal(new Set(files).size, files.length);
  assert.deepEqual(files, [...files].sort());

  for (const file of files) {
    assert.equal(existsSync(new URL(`../../apps/server/${file}`, import.meta.url)), true, file);
    assert.match(file, /^src\//u);
    assert.ok(!purePattern.test(file), file);
    assert.ok(!declarationsPattern.test(file), file);
    assert.ok(!file.endsWith(".test.ts") && !file.endsWith(".test-fixture.ts"), file);
    assert.ok(!file.startsWith("src/test-support/"), file);
    assert.ok(UNIT_COVERAGE_INCLUDE.includes(file), file);
  }
});
