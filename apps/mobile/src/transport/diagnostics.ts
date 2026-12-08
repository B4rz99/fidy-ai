import { Cause, Predicate } from "effect";

const tagOf = (value: unknown): string =>
  Predicate.hasProperty(value, "_tag") && Predicate.isString(value._tag) ? value._tag : "Unknown";

export type FailureDiagnostic = Readonly<{ failure: string; reason: string }>;

export const failureDiagnostic = (failure: unknown): FailureDiagnostic => ({
  failure: tagOf(failure),
  reason: Predicate.hasProperty(failure, "reason") ? tagOf(failure.reason) : "None",
});

export const causeDiagnostic = (cause: Cause.Cause<unknown>): FailureDiagnostic =>
  failureDiagnostic(Cause.squash(cause));
