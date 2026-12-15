import { expect, it, vi } from "vitest";
import { closeProviderPopup } from "@/features/provider-sign-in/popup";

it("closes an app-opened popup without reading its cross-origin location", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const target = frame.contentWindow;

  if (target === null) throw new Error("Missing popup window");

  const close = vi.fn();

  const popup = new Proxy(target, {
    get: (window, property): boolean | (() => void) => {
      if (property === "location") {
        throw new DOMException("Cross-origin access", "SecurityError");
      }

      if (property === "close") return close;

      if (property === "closed") return window.closed;

      throw new Error("Unexpected window property " + String(property));
    },
  });

  closeProviderPopup(popup);

  expect(close).toHaveBeenCalledTimes(1);
  frame.remove();
});
