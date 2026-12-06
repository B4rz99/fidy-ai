import { Array as Arr, Option } from "effect";

const isShown = (element: HTMLElement): boolean => element.closest("[hidden],[inert]") === null;

const firstShown = (workspace: Element, selectors: string): Option.Option<HTMLElement> =>
  Arr.findFirst(Array.from(workspace.querySelectorAll<HTMLElement>(selectors)), isShown);

const focusTarget = (workspace: HTMLElement): HTMLElement =>
  Option.getOrElse(
    Option.orElse(firstShown(workspace, "h1"), () => firstShown(workspace, "main,[role='main']")),
    () => workspace
  );

export const focusWorkspaceHeading = (origin: Element): void => {
  const workspace = Option.fromNullishOr(origin.closest<HTMLElement>(".application-workspace"));
  const target = Option.map(workspace, focusTarget);

  if (Option.isNone(target)) return;
  target.value.tabIndex = -1;
  target.value.focus();
};
