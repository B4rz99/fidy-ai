import { DateTime } from "effect";
import type { RecurringDocument } from "~/recurring-plans/model.pure";

export const displayDocument = ({
  document,
  compact,
  now,
}: Readonly<{
  document: RecurringDocument;
  compact: boolean;
  now: DateTime.Utc;
}>): RecurringDocument => {
  if (!compact) return document;
  const from = now.pipe(DateTime.subtract({ days: 1 }), DateTime.formatIsoDateUtc);
  const through = now.pipe(DateTime.add({ days: 1 }), DateTime.formatIsoDateUtc);

  return {
    ...document,
    plans: document.plans.map((plan) => {
      const preceding = plan.revisions.findLast((revision) => revision.from <= from);

      return {
        ...plan,
        revisions: [
          plan.revisions[0],
          ...plan.revisions
            .slice(1)
            .filter(
              (revision, index) =>
                index === plan.revisions.length - 2 ||
                revision === preceding ||
                (revision.from >= from && revision.from <= through)
            ),
        ],
      };
    }),
  };
};
