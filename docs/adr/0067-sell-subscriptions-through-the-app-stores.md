# Sell Subscriptions through the App Store and Google Play

- **Status:** Accepted
- **Date:** 2026-12-08
- **Amends:** [ADR 0059](0059-browser-only-payment-credential-enrollment.md): Wompi enrollment stays
  browser-only, but it is no longer the only way to buy a Subscription.

A User who only uses the iOS or Android app must be able to subscribe without visiting the web.
Apple guideline 3.1.1 requires In-App Purchase for digital subscriptions, and 3.1.3(b) lets web-bought
Pro work in the app only when Pro is also sold in-app. Google Play's Payments policy requires Play
Billing for financial management software, and Colombia is in no Play alternative-billing program.

## Decision

- **Three billing sources.** The web sells through Wompi, the iOS app through StoreKit 2 and the
  Android app through Google Play Billing. Each Subscription records exactly one source. No billing
  aggregator is used.
- **Verified settlement still grants Pro.** The server verifies every store purchase and renewal
  with the App Store Server API and the Google Play Developer API, and follows App Store Server
  Notifications and Play real-time developer notifications. Each verified purchase or renewal is a
  BillingAttempt. A store refund or revocation ends the paid access it granted. A client receipt
  alone never grants Pro.
- **Purchases bind to one User.** The app passes an opaque per-User account token with each purchase.
  The first verified binding of a store original transaction to a User is permanent; another User
  presenting it is refused.
- **One active Subscription per User.** The app offers purchase only when the User has no active
  Subscription. A web subscriber sees status only in the app, with no purchase button and no link
  out. A store subscriber sees status on the web with directions to manage it in that store.
  Management and cancellation happen where the Subscription was sold.
- **Pro is the same everywhere.** A store-sold Subscription unlocks the web, WhatsApp, MCP, the
  hosted agent and both apps.
- **Prices match.** Weekly, monthly and yearly Pro are offered in both stores at the Wompi COP
  amounts, the nearest store tier where an exact amount is unavailable. Fidy absorbs the commission.
  Store Prices are separate Price versions because the store is the merchant of record and the tax
  treatment differs.
- **The TrialPeriod stays server-granted.** Store free trials and introductory offers are off. Store
  billing grace is set to 3 days to match renewal grace.
- **Erasure does not cancel store billing silently.** Google Play subscriptions are revoked through
  the Developer API; App Store subscriptions cannot be cancelled by Fidy, so the erasure flow tells
  the User to cancel in Settings first.

## Consequences

- Billing has three provider integrations to reconcile, and store notifications become another
  provider ingress.
- Store sales earn less per Subscription than Wompi sales.
- Upgrade and paywall surfaces must know the client so they never show Wompi in the apps or a store
  purchase on the web.
