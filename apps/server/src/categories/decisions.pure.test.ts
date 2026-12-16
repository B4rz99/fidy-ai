import { normalizeSearchText as normalizeCategoryKeyword } from "~/search/decisions.pure";
import { deepStrictEqual } from "node:assert";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, Option, Result, Schema } from "effect";
import {
  CategoryId,
  CategoryKeyword,
  KeywordRule,
  KeywordRuleAlreadyExists,
  KeywordRuleId,
  KeywordRuleLimitReached,
  KeywordRuleNotFound,
} from "./model.pure";
import {
  categorizeCapture,
  currentCategoryRelease,
  listLaunchCategories,
  validateKeywordRuleChange,
} from "./decisions.pure";

const domicilios = CategoryId.make("10000000-0000-4000-8000-000000000002");

const mercado = CategoryId.make("10000000-0000-4000-8000-000000000003");

const first = KeywordRuleId.make("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");

const second = KeywordRuleId.make("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");

const rule = (
  id: KeywordRuleId,
  keyword: string,
  categoryId: CategoryId = domicilios
): KeywordRule =>
  Schema.decodeSync(KeywordRule)({
    id,
    keyword,
    categoryId,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
  });

it("normalizes accents without silently trimming surrounding keyword content", () => {
  expect(normalizeCategoryKeyword("  RÁPPI Ñ  ")).toBe("  rappi n  ");
  expect(Result.isFailure(Schema.decodeResult(CategoryKeyword)("́"))).toBe(true);
});

it.effect(
  "prefers explicit Categories before specific, accent-insensitive keyword instructions",
  () =>
    Effect.gen(function* () {
      const rules = [rule(first, "rappi"), rule(second, "Rappi Turbo", mercado)];

      const input = {
        caller: Option.none<CategoryId>(),
        counterparty: Option.some("RÁPPI Turbo Bogotá"),
        direction: "outflow" as const,
        rules,
      };

      expect(yield* categorizeCapture(input)).toBe(mercado);
      expect(yield* categorizeCapture({ ...input, rules: rules.toReversed() })).toBe(mercado);
      expect(yield* categorizeCapture({ ...input, caller: Option.some(domicilios) })).toBe(
        domicilios
      );
    })
);

it.effect(
  "breaks equal keyword matches by stable rule identity and preserves direction fallbacks",
  () =>
    Effect.gen(function* () {
      const input = {
        caller: Option.none<CategoryId>(),
        counterparty: Option.some("ab tienda cd"),
        direction: "outflow" as const,
        rules: [rule(second, "cd", mercado), rule(first, "ab")],
      };

      expect(yield* categorizeCapture(input)).toBe(domicilios);
      expect(
        yield* categorizeCapture({ ...input, counterparty: Option.some("sin coincidencia") })
      ).toBe("10000000-0000-4000-8000-000000000016");
      expect(
        yield* categorizeCapture({ ...input, counterparty: Option.none(), direction: "inflow" })
      ).toBe("10000000-0000-4000-8000-000000000015");
    })
);

it.effect("rejects equivalent keywords while excluding exactly the updated rule", () =>
  Effect.gen(function* () {
    const rules = [rule(first, "Éxito"), rule(second, "Rappi")];
    const keyword = CategoryKeyword.make("exito");
    deepStrictEqual(
      yield* Effect.exit(
        validateKeywordRuleChange({
          rules,
          change: { operation: "categories.createKeywordRule", ruleId: second, keyword },
        })
      ),
      new KeywordRuleAlreadyExists({ keyword }).pipe(Option.some, Exit.succeed)
    );
    expect(
      yield* validateKeywordRuleChange({
        rules,
        change: { operation: "categories.updateKeywordRule", ruleId: first, keyword },
      })
    ).toEqual(Option.none());
    deepStrictEqual(
      yield* Effect.exit(
        validateKeywordRuleChange({
          rules,
          change: { operation: "categories.updateKeywordRule", ruleId: second, keyword },
        })
      ),
      new KeywordRuleAlreadyExists({ keyword }).pipe(Option.some, Exit.succeed)
    );
    deepStrictEqual(
      yield* Effect.exit(
        validateKeywordRuleChange({
          rules: [],
          change: { operation: "categories.deleteKeywordRule", ruleId: first },
        })
      ),
      new KeywordRuleNotFound({ keywordRuleId: first }).pipe(Option.some, Exit.succeed)
    );
  })
);

it.effect("allows the hundredth keyword instruction and refuses the hundred-and-first", () =>
  Effect.gen(function* () {
    const rules = Array.from({ length: 100 }, (_, index) =>
      rule(
        KeywordRuleId.make(`30000000-0000-4000-8000-${String(index).padStart(12, "0")}`),
        `rule-${index}`
      )
    );

    const change = {
      operation: "categories.createKeywordRule" as const,
      ruleId: second,
      keyword: CategoryKeyword.make("new"),
    };

    expect(yield* validateKeywordRuleChange({ rules: rules.slice(0, -1), change })).toEqual(
      Option.none()
    );
    deepStrictEqual(
      yield* Effect.exit(validateKeywordRuleChange({ rules, change })),
      new KeywordRuleLimitReached({ maximum: 100 }).pipe(Option.some, Exit.succeed)
    );
  })
);

it("keeps existing keyword rules editable and removable when creation capacity is exhausted", () => {
  const rules = [
    rule(first, "original"),
    ...Array.from({ length: 99 }, (_, index) =>
      rule(
        KeywordRuleId.make(`30000000-0000-4000-8000-${String(index).padStart(12, "0")}`),
        `rule-${index}`
      )
    ),
  ];

  expect(
    Effect.runSync(
      validateKeywordRuleChange({
        rules,
        change: {
          operation: "categories.updateKeywordRule",
          ruleId: first,
          keyword: CategoryKeyword.make("renamed"),
        },
      })
    )
  ).toEqual(Option.none());
  expect(
    Effect.runSync(
      validateKeywordRuleChange({
        rules,
        change: { operation: "categories.deleteKeywordRule", ruleId: first },
      })
    )
  ).toEqual(Option.none());
  deepStrictEqual(
    Effect.runSyncExit(
      validateKeywordRuleChange({
        rules,
        change: {
          operation: "categories.updateKeywordRule",
          ruleId: second,
          keyword: CategoryKeyword.make("new"),
        },
      })
    ),
    new KeywordRuleNotFound({ keywordRuleId: second }).pipe(Option.some, Exit.succeed)
  );
});

it("publishes the stable Spanish Category identity used by capture and keyword instructions", () => {
  expect(listLaunchCategories()).toContainEqual({ id: mercado, label: "Mercado" });
});

it("exposes a deeply frozen launch taxonomy so callers cannot mutate shared revisions", () => {
  const revision = currentCategoryRelease.revisions[0];

  expect(Object.isFrozen(currentCategoryRelease)).toBe(true);
  expect(Object.isFrozen(currentCategoryRelease.revisions)).toBe(true);
  expect(revision).toBeDefined();
  expect(Object.isFrozen(revision)).toBe(true);
  expect(Object.isFrozen(revision?.categories)).toBe(true);
  expect(revision?.categories.every((category) => Object.isFrozen(category))).toBe(true);
});
