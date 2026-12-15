import { expect, it } from "vitest";
import { Schema } from "effect";
import { NormalizedSearchText } from "./model.pure";

it("decodes normalized search text and encodes the same text without losing it", () => {
  const decoded = Schema.decodeSync(NormalizedSearchText)("ÉXITO Bogotá");

  expect(decoded).toBe("exito bogota");
  expect(Schema.encodeSync(NormalizedSearchText)(decoded)).toBe("exito bogota");
});
