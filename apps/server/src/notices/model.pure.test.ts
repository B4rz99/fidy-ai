import { expect, it } from "vitest";
import { Result, Schema } from "effect";
import { NoticeOutcome } from "./model.pure";

it("accepts every Notice outcome and rejects an unknown outcome", () => {
  for (const outcome of [
    "accepted",
    "rejected",
    "ambiguous",
    "window_closed",
    "withdrawn",
    "unreachable",
    "expired",
  ]) {
    expect(Result.isSuccess(Schema.decodeUnknownResult(NoticeOutcome)(outcome))).toBe(true);
  }

  expect(Result.isFailure(Schema.decodeUnknownResult(NoticeOutcome)("deferred"))).toBe(true);
});
