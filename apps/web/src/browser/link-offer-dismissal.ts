import { reportBrowserDefect } from "@/transport/browser-defects";

const dismissalKey = "fidy-link-offer-dismissed-v1";

export const readLinkOfferDismissed = (): boolean => {
  try {
    return sessionStorage.getItem(dismissalKey) === "true";
  } catch {
    reportBrowserDefect("storage_failed");

    return false;
  }
};

export const rememberLinkOfferDismissed = (): void => {
  try {
    sessionStorage.setItem(dismissalKey, "true");
  } catch {
    reportBrowserDefect("storage_failed");
  }
};
