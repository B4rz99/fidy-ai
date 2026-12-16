import { expect, it } from "vitest";
import { Result, Schema } from "effect";
import {
  CategoryKeyword,
  CategoryTaxonomyRelease,
  CategoryTaxonomyRevision,
  CreateKeywordRuleInput,
  UpdateKeywordRuleInput,
} from "./model.pure";

it("accepts rule writes before persistence assigns identity and timestamps", () => {
  const value = { keyword: "cafeteria", categoryId: "10000000-0000-4000-8000-000000000001" };

  for (const codec of [CreateKeywordRuleInput, UpdateKeywordRuleInput]) {
    expect(Schema.encodeSync(codec)(Schema.decodeSync(codec)(value))).toEqual(value);
  }
});

it("bounds the normalized keyword length independently of its raw spelling", () => {
  expect(Result.isSuccess(Schema.decodeResult(CategoryKeyword)("آ".repeat(40)))).toBe(true);
  expect(Result.isFailure(Schema.decodeResult(CategoryKeyword)("آ".repeat(41)))).toBe(true);
});

it("rejects a trimmed keyword whose normalized spelling exposes surrounding whitespace", () => {
  expect(Result.isFailure(Schema.decodeResult(CategoryKeyword)("\u0301 a"))).toBe(true);
});

it("accepts only complete anchored revision identifiers", () => {
  const decode = Schema.decodeUnknownResult(CategoryTaxonomyRevision);

  const categories = [
    { id: "10000000-0000-4000-8000-000000000015", label: "Ingresos" },
    { id: "10000000-0000-4000-8000-000000000016", label: "Otros" },
  ];

  expect(Result.isSuccess(decode({ id: "co-12", categories }))).toBe(true);
  expect(Result.isFailure(decode({ id: "xco-1", categories }))).toBe(true);
  expect(Result.isFailure(decode({ id: "co-1x", categories }))).toBe(true);
});

it("rejects a release that defines the same revision identity twice", () => {
  const revision = {
    id: "co-1",
    categories: [
      { id: "10000000-0000-4000-8000-000000000015", label: "Ingresos" },
      { id: "10000000-0000-4000-8000-000000000016", label: "Otros" },
    ],
  };

  expect(
    Result.isFailure(
      Schema.decodeResult(CategoryTaxonomyRelease)({
        write: "co-1",
        revisions: [revision, revision],
      })
    )
  ).toBe(true);
});
