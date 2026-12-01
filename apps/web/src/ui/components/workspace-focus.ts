import { Option } from "effect";

export const focusWorkspaceHeading = (origin: Element): void => {
  const heading = Option.fromNullishOr(
    origin.closest(".application-workspace")?.querySelector("h1")
  );

  if (Option.isNone(heading)) return;
  heading.value.tabIndex = -1;
  heading.value.focus();
};
