import { inspectGraph } from "./inspect.mts";

const { status, output } = await inspectGraph({
  directory: process.argv[2] ?? process.cwd(),
  roots: process.argv.slice(3),
});

(status === 0 ? console.log : console.error)(output);

process.exitCode = status;
