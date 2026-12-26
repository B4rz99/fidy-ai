import { expect, it } from "@effect/vitest";
import { pressKey } from "@/features/quick-record/amount";

it.each([
  ["100", "0", "1.000"],
  ["1.000", "backspace", "100"],
  ["0", "7", "7"],
  ["", ",", "0,"],
  ["45,5", ",", "45,5"],
  ["45,50", "9", "45,50"],
  ["123.456.789.012", "3", "123.456.789.012"],
] as const)("turns %s into the right amount after pressing %s", (amount, key, next) => {
  expect(pressKey({ amount, key })).toBe(next);
});
