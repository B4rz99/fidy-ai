import type { JSX } from "react";

export const loadPrivacyRoute = (): Promise<Readonly<{ PrivacyRoute: () => JSX.Element }>> =>
  import.meta.env.DEV
    ? import("./dev-preview").then((module) => ({ PrivacyRoute: module.PrivacyDataPreview }))
    : import("./feature").then((module) => ({ PrivacyRoute: module.PrivacyFeature }));
