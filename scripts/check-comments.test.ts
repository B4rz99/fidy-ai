import { expect, test } from "bun:test";
import { checkBaselineShrinks, compareComments, readBaseline } from "./check-comments";
import { commentsIn } from "./comment-syntax";

test.each([
  [
    "sample.tsx",
    'const label = "https://fidy.app";\nconst pattern = /\\/\\//;\n<div>{/* JSX */}</div>;',
    ["/* JSX */"],
  ],
  [
    "sample.astro",
    "---\n// Setup\n---\n<p>ó😀<!-- Markup --></p><script>// Script\n</script><style>a { color: /* CSS */ red; }</style>",
    ["// Setup", "<!-- Markup -->", "// Script", "/* CSS */"],
  ],
  [
    "sample.html",
    '<template><!-- Template --></template><script type="application/json">{"value":"// text"}</script><script>// JS\n</script>',
    ["<!-- Template -->", "// JS"],
  ],
  ["sample.css", 'a::before { content: "/* text */"; color: /* Value */ red; }', ["/* Value */"]],
  ["sample.jsonc", '{"url":"https://fidy.app","text":"/* text */"} // Config', ["// Config"]],
  [
    "sample.yaml",
    'body: | # Header\n  # Literal body\nvalue: "abc # quoted" # Inline\n',
    ["# Header", "# Inline"],
  ],
  [
    "sample.sh",
    "#!/bin/bash\necho '# literal ó😀' # Inline\ncat <<'END'\n# Literal body\nEND\n",
    ["# Inline"],
  ],
  ["sample.toml", 'value = "# literal" # Inline', ["# Inline"]],
  [
    "sample.sql",
    "SELECT '-- literal', [-- identifier]; /* SQL */ -- Inline",
    ["/* SQL */", "-- Inline"],
  ],
])("recognizes comment syntax in %s without flagging literals", (file, source, expected) => {
  expect(commentsIn({ file, source }).map(({ text }) => text)).toEqual(expected);
});

test("only the original occurrences at their original paths count against the baseline", () => {
  const text = "// Existing";
  const hash = new Bun.CryptoHasher("sha256").update(text).digest("base64url");
  const baseline = readBaseline(`"old.ts"\t${hash}\n"deleted.ts"\t${hash}\n`);
  const old = { file: "old.ts", line: 27, text };
  const duplicate = { ...old, line: 28 };
  const edited = { ...old, line: 29, text: "// Edited" };
  const copied = { ...old, file: "new.ts" };
  const reported = compareComments({ comments: [old, duplicate, edited, copied], baseline });

  expect(reported.added).toEqual([duplicate, edited, copied]);
  expect(reported.removed).toBe(1);
  expect([...reported.retained]).toEqual([["old.ts", [hash]]]);
});

test("a moved file keeps the comments it had at its old path", () => {
  const hash = new Bun.CryptoHasher("sha256").update("// Existing").digest("base64url");
  const previous = readBaseline(`"old.ts"\t${hash}\n`);
  const baseline = readBaseline(`"new.ts"\t${hash}\n`);

  expect(() =>
    checkBaselineShrinks({
      baseline,
      previous,
      renames: [{ from: "old.ts", to: "new.ts" }],
    })
  ).not.toThrow();
});

test("a comment added to a moved file fails", () => {
  const existing = new Bun.CryptoHasher("sha256").update("// Existing").digest("base64url");
  const added = new Bun.CryptoHasher("sha256").update("// Added").digest("base64url");
  const previous = readBaseline(`"old.ts"\t${existing}\n`);
  const baseline = readBaseline(`"new.ts"\t${existing}\t${added}\n`);

  expect(() =>
    checkBaselineShrinks({
      baseline,
      previous,
      renames: [{ from: "old.ts", to: "new.ts" }],
    })
  ).toThrow("new.ts: comment baseline can only shrink.");
});

test("an unrelated new comment still fails", () => {
  const existing = new Bun.CryptoHasher("sha256").update("// Existing").digest("base64url");
  const added = new Bun.CryptoHasher("sha256").update("// New").digest("base64url");
  const previous = readBaseline(`"old.ts"\t${existing}\n`);
  const baseline = readBaseline(`"new.ts"\t${existing}\n"other.ts"\t${added}\n`);

  expect(() =>
    checkBaselineShrinks({
      baseline,
      previous,
      renames: [{ from: "old.ts", to: "new.ts" }],
    })
  ).toThrow("other.ts: comment baseline can only shrink.");
});
