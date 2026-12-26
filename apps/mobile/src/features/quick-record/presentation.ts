import type { Category } from "@fidy/server/client";
import { Array as Arr, Option } from "effect";
import { categoryEmoji } from "@/ui/category-tone";
import type { Detail, Draft, PendingRecording, QuickRecordState } from "./contract";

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

export const latestFailed = ({
  pending,
  hiddenFailures,
}: Pick<QuickRecordState, "pending" | "hiddenFailures">): Option.Option<PendingRecording> =>
  Arr.findLast(
    pending,
    ({ status, retryKey }) => status === "Failed" && !hiddenFailures.includes(retryKey)
  );

export const amountShown = (amount: string): string => `COP ${amount === "" ? "0" : amount}`;
