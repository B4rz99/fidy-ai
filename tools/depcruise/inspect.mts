import type { ICruiseResult } from "dependency-cruiser";
import { boundaryViolations } from "./boundaries.mts";
import { loadGraph } from "./graph.mjs";

type ForbiddenRules = Awaited<ReturnType<typeof loadGraph>>["forbiddenRules"];

const displayPath = (path: string): string =>
  path.replace(/^(?:\.\.\/)+node_modules\//u, "node_modules/");

const ruleDiagnostics = (
  report: ICruiseResult,
  forbiddenRules: ForbiddenRules
): ReadonlyArray<string> =>
  report.summary.violations.map((violation) => {
    const path = violation.cycle
      ? [
          displayPath(violation.from),
          ...violation.cycle.map((step) => displayPath(step.name)),
        ].join(" → ")
      : `${displayPath(violation.from)} → ${displayPath(violation.to)}`;

    const reason = forbiddenRules.find((rule) => rule.name === violation.rule.name)?.comment;

    if (!reason) {
      throw new Error(`Dependency rule ${violation.rule.name} has no explanatory comment`);
    }

    return `${violation.rule.severity} ${violation.rule.name}: ${path}\n  ${reason}\n`;
  });

export const inspectGraph = async ({
  directory,
  roots,
}: Readonly<{ directory: string; roots: Array<string> }>): Promise<
  Readonly<{ status: number; output: string }>
> => {
  const { forbiddenRules, packageRoot, report } = await loadGraph(directory, roots);

  const boundaries = packageRoot.endsWith("/apps/server")
    ? boundaryViolations(report, packageRoot)
    : [];

  const diagnostics = [
    ...boundaries.map(
      ({ name, from, to, reason }) =>
        `error ${name}: ${displayPath(from)} → ${displayPath(to)}\n  ${reason}\n`
    ),
    ...ruleDiagnostics(report, forbiddenRules),
  ];

  const { error, totalCruised, totalDependenciesCruised } = report.summary;

  if (error > 0) {
    diagnostics.push(
      `${error} module-graph violation(s). The rules and their reasoning are ` +
        `in .dependency-cruiser.mjs.`
    );
  }

  const status = error > 0 || boundaries.length > 0 ? 1 : 0;

  if (status === 0) {
    diagnostics.push(
      `module graph clean: ${totalCruised} modules, ${totalDependenciesCruised} dependencies.`
    );
  }

  return { status, output: diagnostics.join("\n") };
};
