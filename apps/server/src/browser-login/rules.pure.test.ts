import { expect, it } from "@effect/vitest";
import { DateTime, Option, Schema } from "effect";
import {
  BrowserLoginPairingLifecycle,
  BrowserLoginPublicCode,
  BrowserLoginPublicCodeInput,
  BrowserLoginPublicCodeSymbols,
  BrowserLoginRedemptionDecision,
  PendingBrowserLoginProofDecision,
  browserLoginPublicCodeAlphabet,
} from "./model.pure";
import {
  browserLoginPairingExpiry,
  decideApprovalTransition,
  decideBrowserLoginRedemption,
  decidePendingBrowserLoginProof,
  formatPublicCode,
  orderConfirmationNumbers,
  selectConfirmationNumberChallenge,
  selectPublicCodeSymbols,
} from "./decisions.pure";

const decode = Schema.decodeUnknownOption(BrowserLoginPublicCodeInput);

const decodeCode = Schema.decodeUnknownOption(BrowserLoginPublicCode);

const decodeSymbols = Schema.decodeUnknownOption(BrowserLoginPublicCodeSymbols);

const pendingProofAttemptedAt = DateTime.makeUnsafe("2026-01-01T00:00:00Z");

const pendingProofExpiresAt = DateTime.add(pendingProofAttemptedAt, { minutes: 10 });

it("accepts a matching verifier for a pending pairing", () => {
  expect(
    decidePendingBrowserLoginProof({
      lifecycle: "pending_approval",
      verifierMatches: true,
      wrongVerifierAttempts: 0,
      expiresAt: pendingProofExpiresAt,
      attemptedAt: pendingProofAttemptedAt,
    })
  ).toEqual(PendingBrowserLoginProofDecision.Accept());
});

it("invalidates a pending pairing after the fifth wrong verifier", () => {
  expect(
    decidePendingBrowserLoginProof({
      lifecycle: "pending_approval",
      verifierMatches: false,
      wrongVerifierAttempts: 4,
      expiresAt: pendingProofExpiresAt,
      attemptedAt: pendingProofAttemptedAt,
    })
  ).toEqual(
    PendingBrowserLoginProofDecision.WrongVerifier({
      wrongVerifierAttempts: 5,
      lifecycle: "invalidated",
    })
  );
});

it("rejects unavailable and expired pairings while retaining a live wrong-verifier attempt", () => {
  const input = {
    verifierMatches: false,
    wrongVerifierAttempts: 0,
    expiresAt: pendingProofExpiresAt,
    attemptedAt: pendingProofAttemptedAt,
  } as const;

  expect(decidePendingBrowserLoginProof({ ...input, lifecycle: "ready" })).toEqual(
    PendingBrowserLoginProofDecision.Invalid()
  );
  expect(
    decidePendingBrowserLoginProof({
      ...input,
      lifecycle: "pending_approval",
      attemptedAt: pendingProofExpiresAt,
    })
  ).toEqual(PendingBrowserLoginProofDecision.Expired());
  expect(decidePendingBrowserLoginProof({ ...input, lifecycle: "pending_approval" })).toEqual(
    PendingBrowserLoginProofDecision.WrongVerifier({
      wrongVerifierAttempts: 1,
      lifecycle: "pending_approval",
    })
  );
});

it("normalizes lowercase, surrounding ASCII whitespace, and an omitted display hyphen", () => {
  expect(Option.getOrThrow(decode("bcdfghjk"))).toBe("BCDF-GHJK");
  expect(Option.getOrThrow(decode("bcdf-ghjk"))).toBe("BCDF-GHJK");
  expect(Option.getOrThrow(decode(" \tBCDF-GHJK\r\n"))).toBe("BCDF-GHJK");
  expect(Option.isNone(decode("\u00a0BCDF-GHJK"))).toBe(true);
  expect(Option.isNone(decode("B-CDFGHJK"))).toBe(true);
  expect(Option.isNone(decode("BCDF‐GHJK"))).toBe(true);
});

it("does not remove ASCII whitespace from inside a public code", () => {
  expect(Option.isNone(decode("BCDF GHJK"))).toBe(true);
});

it("requires public codes and symbol sequences to use their exact lengths", () => {
  expect(Option.isNone(decodeCode("BCDF-GHJKL"))).toBe(true);
  expect(Option.isNone(decodeSymbols("BCDFGHJKL"))).toBe(true);
  expect(Option.isNone(decodeSymbols("BBCDFGHJK"))).toBe(true);
});

it("stops selecting symbols at the requested maximum", () => {
  expect(selectPublicCodeSymbols({ bytes: [0, 1, 2], maximum: 2 })).toBe("BC");
});

it("formats exactly four symbols on each side of a public code", () => {
  expect(formatPublicCode(BrowserLoginPublicCodeSymbols.make("BCDFGHJK"))).toBe("BCDF-GHJK");
});

it("expires a browser login pairing ten minutes after creation", () => {
  const createdAt = DateTime.makeUnsafe("2026-03-01T12:00:00.000Z");
  const expectedExpiry = DateTime.makeUnsafe("2026-03-01T12:10:00.000Z");

  expect(DateTime.toEpochMillis(browserLoginPairingExpiry(createdAt))).toBe(
    DateTime.toEpochMillis(expectedExpiry)
  );
});

it("accepts each persisted browser-login pairing lifecycle value", () => {
  for (const lifecycle of [
    "pending_approval",
    "ready",
    "expired",
    "superseded",
    "consumed",
    "invalidated",
  ] as const) {
    expect(Schema.is(BrowserLoginPairingLifecycle)(lifecycle)).toBe(true);
  }

  expect(Schema.is(BrowserLoginPairingLifecycle)("unknown")).toBe(false);
});

it("maps equal byte ranges to every symbol and rejects the biased tail", () => {
  const oneOfEach = Array.from({ length: 20 }, (_, index) => index);
  expect(selectPublicCodeSymbols({ bytes: oneOfEach, maximum: 20 })).toBe(
    browserLoginPublicCodeAlphabet
  );
  expect(
    selectPublicCodeSymbols({
      bytes: [239, 240, 255, 0],
      maximum: 3,
    })
  ).toBe("ZB");
});

it("binds only when no newer or equal Ready challenge exists", () => {
  expect(decideApprovalTransition({ candidateOrdinal: 2n, readyOrdinal: Option.none() })).toBe(
    "bind"
  );
  expect(decideApprovalTransition({ candidateOrdinal: 2n, readyOrdinal: Option.some(1n) })).toBe(
    "bind"
  );
  expect(decideApprovalTransition({ candidateOrdinal: 2n, readyOrdinal: Option.some(2n) })).toBe(
    "reject"
  );
});

it("owns the wrong-verifier attempt and lifecycle transition", () => {
  const base = {
    lifecycle: "ready",
    verifierMatches: false,
    minimumPollIntervalSeconds: 5,
    lastAcceptedPollAt: Option.none(),
    expiresAt: DateTime.makeUnsafe("2026-03-01T12:10:00.000Z"),
    attemptedAt: DateTime.makeUnsafe("2026-03-01T12:00:05.000Z"),
  } as const;

  expect(decideBrowserLoginRedemption({ ...base, wrongVerifierAttempts: 3 })).toEqual(
    BrowserLoginRedemptionDecision.WrongVerifier({
      wrongVerifierAttempts: 4,
      lifecycle: "ready",
    })
  );
  expect(decideBrowserLoginRedemption({ ...base, wrongVerifierAttempts: 4 })).toEqual(
    BrowserLoginRedemptionDecision.WrongVerifier({
      wrongVerifierAttempts: 5,
      lifecycle: "invalidated",
    })
  );
});

it("expires an active pairing before evaluating its verifier", () => {
  const expiresAt = DateTime.makeUnsafe("2026-03-01T12:10:00.000Z");

  expect(
    decideBrowserLoginRedemption({
      lifecycle: "ready",
      verifierMatches: false,
      wrongVerifierAttempts: 4,
      minimumPollIntervalSeconds: 5,
      lastAcceptedPollAt: Option.none(),
      expiresAt,
      attemptedAt: expiresAt,
    })
  ).toEqual(BrowserLoginRedemptionDecision.Expired());
});

it("rejects every non-active pairing lifecycle before redemption", () => {
  const expiresAt = DateTime.makeUnsafe("2026-03-01T12:10:00.000Z");

  const base = {
    verifierMatches: true,
    wrongVerifierAttempts: 0,
    minimumPollIntervalSeconds: 5,
    lastAcceptedPollAt: Option.none(),
    expiresAt,
    attemptedAt: DateTime.makeUnsafe("2026-03-01T12:00:00.000Z"),
  } as const;

  for (const lifecycle of ["expired", "superseded", "consumed", "invalidated"] as const) {
    expect(decideBrowserLoginRedemption({ ...base, lifecycle })).toEqual(
      BrowserLoginRedemptionDecision.Invalid()
    );
  }
});

it("consumes a ready pairing after a matching verifier", () => {
  const expiresAt = DateTime.makeUnsafe("2026-03-01T12:10:00.000Z");

  expect(
    decideBrowserLoginRedemption({
      lifecycle: "ready",
      verifierMatches: true,
      wrongVerifierAttempts: 0,
      minimumPollIntervalSeconds: 5,
      lastAcceptedPollAt: Option.none(),
      expiresAt,
      attemptedAt: DateTime.makeUnsafe("2026-03-01T12:00:00.000Z"),
    })
  ).toEqual(BrowserLoginRedemptionDecision.Consume());
});

it("accepts a correct pending poll at the exact minimum interval", () => {
  const expiresAt = DateTime.makeUnsafe("2026-03-01T12:10:00.000Z");
  const firstPollAt = DateTime.makeUnsafe("2026-03-01T12:00:05.000Z");
  const exactIntervalPollAt = DateTime.makeUnsafe("2026-03-01T12:00:10.000Z");

  expect(
    decideBrowserLoginRedemption({
      lifecycle: "pending_approval",
      verifierMatches: true,
      wrongVerifierAttempts: 0,
      minimumPollIntervalSeconds: 5,
      lastAcceptedPollAt: Option.some(firstPollAt),
      expiresAt,
      attemptedAt: exactIntervalPollAt,
    })
  ).toEqual(
    BrowserLoginRedemptionDecision.Pending({
      acceptedAt: exactIntervalPollAt,
      minimumPollIntervalSeconds: 5,
    })
  );
});

it("accepts the first correct pending poll and slows every repeated too-fast poll by five seconds", () => {
  const expiresAt = DateTime.makeUnsafe("2026-03-01T12:10:00.000Z");
  const firstPollAt = DateTime.makeUnsafe("2026-03-01T12:00:05.000Z");

  expect(
    decideBrowserLoginRedemption({
      lifecycle: "pending_approval",
      verifierMatches: true,
      wrongVerifierAttempts: 0,
      minimumPollIntervalSeconds: 5,
      lastAcceptedPollAt: Option.none(),
      expiresAt,
      attemptedAt: firstPollAt,
    })
  ).toEqual(
    BrowserLoginRedemptionDecision.Pending({
      acceptedAt: firstPollAt,
      minimumPollIntervalSeconds: 5,
    })
  );

  expect(
    decideBrowserLoginRedemption({
      lifecycle: "pending_approval",
      verifierMatches: true,
      wrongVerifierAttempts: 0,
      minimumPollIntervalSeconds: 5,
      lastAcceptedPollAt: Option.some(firstPollAt),
      expiresAt,
      attemptedAt: DateTime.addDuration(firstPollAt, "2 seconds"),
    })
  ).toEqual(
    BrowserLoginRedemptionDecision.SlowDown({
      minimumPollIntervalSeconds: 10,
      retryAfterSeconds: 8,
    })
  );
});

it("encodes a decoded public code back to its canonical wire spelling", () => {
  const decoded = Option.getOrThrow(decode("bcdfghjk"));

  expect(Schema.encodeSync(BrowserLoginPublicCodeInput)(decoded)).toBe("BCDF-GHJK");
});

it("draws three distinct confirmation numbers and matches the first one drawn", () => {
  expect(selectConfirmationNumberChallenge([255, 180, 179, 89, 0, 45])).toEqual(
    Option.some({ matching: 99, offered: [99, 10, 55] })
  );
  expect(selectConfirmationNumberChallenge([0, 90, 1])).toEqual(Option.none());
});

it("can offer the confirmation numbers in each of their six orders and drops biased bytes", () => {
  const orders = [252, 253, 254, 255].map((byte) =>
    orderConfirmationNumbers({ numbers: [83, 12, 47], bytes: [byte] })
  );

  expect(orders).toEqual(Array.from({ length: 4 }, () => Option.none()));
  expect(
    new Set(
      Array.from({ length: 6 }, (_, byte) =>
        Option.getOrThrow(
          orderConfirmationNumbers({ numbers: [83, 12, 47], bytes: [255, byte] })
        ).join(" ")
      )
    )
  ).toEqual(new Set(["83 12 47", "83 47 12", "12 83 47", "12 47 83", "47 83 12", "47 12 83"]));
});
