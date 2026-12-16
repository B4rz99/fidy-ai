import { expect, it } from "vitest";
import { Option, Schema } from "effect";
import {
  CategoryTaxonomyRelease,
  CategoryTaxonomyRevision,
  categoryIds,
} from "~/categories/model.pure";
import { canOverlap, interpretReference } from "./taxonomy.pure";

const extraId = "20000000-0000-4000-8000-000000000101";

const revision = (
  id: string,
  categories: ReadonlyArray<Readonly<{ id: string; label: string }>>
): CategoryTaxonomyRevision => Schema.decodeSync(CategoryTaxonomyRevision)({ id, categories });

const release = (
  write: string,
  revisions: ReadonlyArray<CategoryTaxonomyRevision>
): CategoryTaxonomyRelease => Schema.decodeSync(CategoryTaxonomyRelease)({ write, revisions });

const market: ReadonlyArray<Readonly<{ id: string; label: string }>> = [
  { id: categoryIds.ingresos, label: "Ingresos" },
  { id: categoryIds.otros, label: "Otros" },
];

it("returns absence when a reference names a missing revision or category", () => {
  const current = release("co-1", [revision("co-1", market)]);

  expect(
    interpretReference({
      release: current,
      reference: { revision: "co-2", categoryId: categoryIds.ingresos },
    })
  ).toEqual(Option.none());
  expect(
    interpretReference({
      release: current,
      reference: { revision: "co-1", categoryId: categoryIds.restaurantes },
    })
  ).toEqual(Option.none());
});

it("refuses a candidate that truncates a non-writing serving revision", () => {
  const serving = release("co-1", [
    revision("co-1", market),
    revision("co-2", [...market, { id: extraId, label: "Extra" }]),
  ]);

  const candidate = release("co-1", [revision("co-1", market), revision("co-2", market)]);

  expect(canOverlap({ serving, candidate })).toBe(false);
});

it("refuses releases whose category labels differ at the same revision", () => {
  const serving = release("co-1", [revision("co-1", market)]);

  const candidate = release("co-1", [
    revision("co-1", [
      { id: categoryIds.ingresos, label: "Ingresos" },
      { id: categoryIds.otros, label: "Gastos" },
    ]),
  ]);

  expect(canOverlap({ serving, candidate })).toBe(false);
});

it("refuses releases whose category identities differ even when labels match by position", () => {
  const serving = release("co-1", [
    revision("co-1", [
      { id: categoryIds.ingresos, label: "A" },
      { id: categoryIds.otros, label: "B" },
      { id: extraId, label: "C" },
    ]),
  ]);

  const candidate = release("co-1", [
    revision("co-1", [
      { id: categoryIds.ingresos, label: "A" },
      { id: extraId, label: "B" },
      { id: categoryIds.otros, label: "C" },
    ]),
  ]);

  expect(canOverlap({ serving, candidate })).toBe(false);
});

it("requires understanding every serving revision rather than any one", () => {
  const serving = release("co-1", [
    revision("co-1", market),
    revision("co-2", [
      { id: categoryIds.ingresos, label: "Ingresos" },
      { id: categoryIds.otros, label: "Otras" },
    ]),
  ]);

  const candidate = release("co-1", [revision("co-1", market)]);

  expect(canOverlap({ serving, candidate })).toBe(false);
});
