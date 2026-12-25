import type { JSX } from "react";

export const loadSubscriptionOffersRoute = (): Promise<
  Readonly<{ SubscriptionOffersRoute: () => JSX.Element }>
> =>
  import.meta.env.DEV
    ? import("./dev-preview").then((module) => ({
        SubscriptionOffersRoute: module.SubscriptionDataPreview,
      }))
    : import("./feature").then((module) => ({
        SubscriptionOffersRoute: module.SubscriptionOffersFeature,
      }));

export const preloadSubscriptionScreen = (): Promise<void> =>
  Promise.all([
    import("./feature").then((module) => module.SubscriptionOffersFeature.preloadInteractions()),
    import("./payment-details"),
  ]).then(() => undefined);
