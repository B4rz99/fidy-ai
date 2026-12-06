import { expect, it } from "vitest";
import { focusWorkspaceHeading } from "@/ui/components/workspace-focus";

type MountedWorkspace = Readonly<{ origin: HTMLButtonElement; workspace: HTMLElement }>;

const mountWorkspace = (content: string): MountedWorkspace => {
  document.body.innerHTML = `<div class="application-workspace">${content}</div>`;
  const workspace = document.querySelector<HTMLElement>(".application-workspace");

  if (workspace === null) throw new Error("Missing workspace");

  const origin = document.createElement("button");
  workspace.append(origin);

  return { origin, workspace };
};

it("focuses the workspace itself when it has neither a heading nor main content", () => {
  const { origin, workspace } = mountWorkspace("<div>Cargando</div>");

  focusWorkspaceHeading(origin);

  expect(workspace.tabIndex).toBe(-1);
  expect(document.activeElement).toBe(workspace);
});
