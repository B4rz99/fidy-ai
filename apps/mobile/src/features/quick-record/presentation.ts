import type { Category } from "@fidy/server/client";
import { Option } from "effect";
import { categoryEmoji } from "@/ui/category-tone";
import type { Draft } from "./contract";

export type Detail = "day" | "category" | "counterparty" | "notes";

export const detailLabels: Readonly<Record<Detail, string>> = {
  day: "Fecha",
  category: "Categoría",
  counterparty: "Contraparte",
  notes: "Notas",
};

export const automatic = "✨ Automática";

export const categoryText = ({
  chosen,
  categories,
}: Readonly<{ chosen: Draft["category"]; categories: ReadonlyArray<Category> }>): string =>
  chosen.pipe(
    Option.flatMap((id) => Option.fromUndefinedOr(categories.find((each) => each.id === id))),
    Option.match({
      onNone: () => automatic,
      onSome: ({ id, label }) => `${categoryEmoji(id)} ${label}`,
    })
  );
