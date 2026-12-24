import { type Cause, Data, DateTime, Effect, Option, Schema } from "effect";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SubscriptionOffers, SubscriptionStatus } from "@fidy/server/client";
import type {
  EnrollmentGateway,
  PreparedEnrollment,
} from "@/features/subscription/enrollment-gateway";
import { BillingEmail, PaymentEnrollmentId } from "@/transport/client";
import { SubscriptionOffersView } from "@/features/subscription/feature";
import { StandingViewState } from "@/features/subscription/view-state";
import { rendered } from "../../support/transitions";

type EncodedOffer = (typeof SubscriptionOffers.Encoded)[number];

const offer = (id: string, billingPeriod: EncodedOffer["billingPeriod"]): EncodedOffer => ({
  id,
  money: { amount: "9900", currency: "COP" },
  billingPeriod,
  serviceMarket: "CO",
  taxTreatment: "not-taxable",
  renewalTerms: {
    automaticRenewal: true,
    renewalReminder: "none",
    cancellation: "future-renewals-only",
    paidAccessEnds: "paid-period-end",
  },
  paymentMethods: ["card", "nequi", "daviplata"],
});

const offers = Schema.decodeSync(SubscriptionOffers)([
  offer("23200000-0000-4000-8000-000000000001", "weekly"),
  offer("23200000-0000-4000-8000-000000000002", "monthly"),
  offer("23200000-0000-4000-8000-000000000003", "yearly"),
]);

const standing = Schema.decodeSync(SubscriptionStatus)({
  accessTier: "free",
  hasProGrant: false,
  trialPeriod: { startedAt: "2026-01-01T00:00:00.000Z", endsAt: "2026-01-08T00:00:00.000Z" },
  paidSubscription: null,
  cancellation: null,
  recentAttempts: [],
});

const disclosure = {
  permalink: new URL("https://wompi.co/synthetic"),
  displayedText: "Synthetic disclosure",
  contentSha256: "a".repeat(64),
  providerContentHash: "b".repeat(64),
  observedAt: DateTime.makeUnsafe(0),
};

const prepared: PreparedEnrollment = {
  status: "prepared",
  method: "card",
  enrollmentId: PaymentEnrollmentId.make("23200000-0000-4000-8000-000000000010"),
  price: offers[0],
  billingEmail: BillingEmail.make("synthetic@example.invalid"),
  contracts: {
    endUserPolicy: { ...disclosure, kind: "end-user-policy" },
    personalDataAuthorization: { ...disclosure, kind: "personal-data-authorization" },
  },
  recurringDisclosure: {
    revision: "wompi-card-enrollment-v1",
    displayedText: "Synthetic recurring disclosure",
    contentSha256: "c".repeat(64),
  },
  wompiPublicKey: "pub_test_synthetic",
  paymentSourceMode: "create",
  expiresAt: DateTime.makeUnsafe(Date.UTC(2100, 0, 1)),
};

const OffersState =
  Data.taggedEnum<Data.TaggedEnum<{ Ready: Readonly<{ offers: SubscriptionOffers }> }>>();

const unused = (): Promise<never> => Promise.withResolvers<never>().promise;

const gateway: EnrollmentGateway = {
  availability: () => Promise.resolve({ enabledMethods: ["card"] }),
  startDaviplata: unused,
  prepare: () => Promise.resolve(prepared),
  submit: unused,
  continue: unused,
  observeBillingAttempt: unused,
  status: unused,
  resume: unused,
};

const flushReact = (work: () => void): Effect.Effect<void, Cause.UnknownError> =>
  Effect.tryPromise(() => Promise.resolve(act(work)));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const button = (container: HTMLElement, label: string): Effect.Effect<HTMLButtonElement> =>
  rendered(() => {
    const found = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent.trim() === label && !candidate.disabled
    );

    if (found === undefined) throw new Error(`missing button: ${label}`);

    return found;
  });

const click = (element: Element): Effect.Effect<void, Cause.UnknownError> =>
  flushReact(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));

it("moves focus to the period heading only after the User changes a checkout selection", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      const rootRoute = createRootRoute();

      const indexRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: () =>
          createElement(SubscriptionOffersView, {
            state: OffersState.Ready({ offers }),
            gateway: Option.some(gateway),
            standing: {
              state: StandingViewState.Ready({ standing }),
              refresh: () => undefined,
              management: createElement("div"),
            },
          }),
      });

      const router = createRouter({
        routeTree: rootRoute.addChildren([indexRoute]),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      });

      yield* flushReact(() => root.render(createElement(RouterProvider, { router })));

      const heading = (): HTMLElement =>
        Option.fromNullishOr(document.getElementById("subscription-period-title")).pipe(
          Option.getOrThrow
        );

      expect(document.activeElement).not.toBe(yield* rendered(heading));
      yield* click(
        yield* rendered(() => {
          const found = container.querySelector('[aria-pressed="false"]');

          if (found === null) throw new Error("missing offer");

          return found;
        })
      );
      yield* click(yield* button(container, "Continuar con tarjeta"));
      yield* click(yield* button(container, "Cambiar selección"));

      expect(document.activeElement).toBe(heading());
      yield* flushReact(() => root.unmount());
    })
  ));
