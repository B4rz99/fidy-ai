import type { RefCallback } from "react";

export const focusAlert: RefCallback<HTMLDivElement> = (alert) => {
  alert?.focus();
};
