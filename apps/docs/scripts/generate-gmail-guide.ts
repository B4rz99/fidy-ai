import { readFileSync, writeFileSync } from "node:fs";

import { gmailForwardingFilterCriteria } from "@fidy/server/ingestion-decisions";

const guide = new URL("../src/content/docs/correo/gmail.md", import.meta.url).pathname;

const source = readFileSync(guide, "utf8");

const filterBlock = /(^[ \t]*```text\n)([ \t]*)from:\([^)]+\)(\n[ \t]*```)/mu;

if (
  !filterBlock.test(source) ||
  source.match(new RegExp(filterBlock.source, "gmu"))?.length !== 1
) {
  throw new Error("The Gmail guide must contain exactly one filter block");
}

const generated = source.replace(filterBlock, `$1$2${gmailForwardingFilterCriteria}$3`);

if (generated !== source) {
  writeFileSync(guide, generated);
  process.stdout.write("Regenerated the Gmail guide filter from the supported senders.\n");
} else {
  process.stdout.write("The Gmail guide filter already matches the supported senders.\n");
}
