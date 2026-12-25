import { BigDecimal, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { jsonStringSchema } from "./declarations";

describe("Schema Codecs contract", () => {
  it("derives JSON-string boundaries from the schema JSON codec", () => {
    const Boundary = jsonStringSchema(
      Schema.Struct({ money: Schema.Struct({ amount: Schema.BigDecimal }) })
    );

    const decoded = Schema.decodeSync(Boundary)('{"money":{"amount":"25000.50"}}');

    expect(BigDecimal.equals(decoded.money.amount, BigDecimal.fromStringUnsafe("25000.50"))).toBe(
      true
    );
    expect(Schema.encodeUnknownSync(Boundary)(decoded)).toBe('{"money":{"amount":"25000.5"}}');
  });
});
