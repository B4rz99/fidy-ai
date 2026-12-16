import { expect, it } from "vitest";
import { Result, Schema } from "effect";
import { CallerRefusal } from "./model.pure";

it("accepts every Caller refusal reply and rejects an unknown reply", () => {
  for (const reply of [
    "code_refused",
    "phone_missing",
    "connection_expired",
    "already_connected",
  ]) {
    expect(Result.isSuccess(Schema.decodeUnknownResult(CallerRefusal)(reply))).toBe(true);
  }

  expect(Result.isFailure(Schema.decodeUnknownResult(CallerRefusal)("rate_limited"))).toBe(true);
});
