import { Array as Arr, Option } from "effect";

const isShown = (heading: HTMLElement): boolean => heading.closest("[hidden],[inert]") === null;

export const focusWorkspaceHeading = (origin: Element): void => {
  const workspace = Option.fromNullishOr(origin.closest(".application-workspace"));

  const heading = Option.flatMap(workspace, (shown) =>
    Arr.findFirst(Array.from(shown.querySelectorAll("h1")), isShown)
  );

  if (Option.isNone(heading)) return;
  heading.value.tabIndex = -1;
  heading.value.focus();
};
