import { expect, it } from "vitest";
import { Schema } from "effect";
import { SourceAttestationKind } from "./model.pure";

it("accepts every source attestation kind and rejects an unknown kind", () => {
  for (const kind of ["connection-movement", "manual", "statement-line", "notification-email"]) {
    expect(Schema.is(SourceAttestationKind)(kind)).toBe(true);
  }

  expect(Schema.is(SourceAttestationKind)("imported-file")).toBe(false);
});
