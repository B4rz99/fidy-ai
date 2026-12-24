import { expect, it } from "vitest";
import { makeHostedToolParameters } from "./operations";

it("gives every hosted operation a distinct provider tool name", () => {
  const names = makeHostedToolParameters().map(({ wireName }) => wireName);

  expect(names.length).toBeGreaterThan(0);
  expect(new Set(names).size).toBe(names.length);
});
