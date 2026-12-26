import { Category, CategoryId, Direction, TransactionId } from "@fidy/server/client";
import { DateTime, Option, Schema, Struct } from "effect";

export const maximumCounterpartyLength = 120;

export const maximumNotesLength = 500;

const TypedAmount = Schema.String.check(
  Schema.isPattern(/^(?:\d{0,12}|\d{1,3}(?:\.\d{3}){1,3})(?:,\d{0,2})?$/u)
);

export const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)).check(
  Schema.makeFilter((day) =>
    Option.exists(DateTime.make(day), (date) => DateTime.formatIsoDateUtc(date) === day)
      ? undefined
      : "Expected a calendar day"
  )
);

export type Day = typeof Day.Type;

export const Draft = Schema.Struct({
  direction: Direction,
  amount: TypedAmount,
  day: Schema.OptionFromNullOr(Day),
  category: Schema.OptionFromNullOr(CategoryId),
  counterparty: Schema.String.check(Schema.isMaxLength(maximumCounterpartyLength)),
  notes: Schema.String.check(Schema.isMaxLength(maximumNotesLength)),
});

export type Draft = typeof Draft.Type;

export const emptyDraft: Draft = {
  direction: "outflow",
  amount: "",
  day: Option.none(),
  category: Option.none(),
  counterparty: "",
  notes: "",
};

export const Editing = Schema.TaggedStruct("Editing", {});

export const MissingAmount = Schema.TaggedStruct("MissingAmount", {});

export const Recording = Schema.TaggedStruct("Recording", {});

export const Refused = Schema.TaggedStruct("Refused", {});

export const Uncertain = Schema.TaggedStruct("Uncertain", {});

export const Recorded = Schema.TaggedStruct("Recorded", {
  id: TransactionId,
  amount: Schema.String,
});

export const Progress = Schema.Union([
  Editing,
  MissingAmount,
  Recording,
  Refused,
  Uncertain,
  Recorded,
]);

export type Progress = typeof Progress.Type;

export const QuickRecordState = Schema.Struct({
  draft: Draft,
  progress: Progress,
  categories: Schema.Array(Category),
});

export type QuickRecordState = typeof QuickRecordState.Type;

export const DraftChanges = Draft.mapFields(Struct.map(Schema.optionalKey));

export type DraftChanges = typeof DraftChanges.Type;

export const EditDraft = Schema.TaggedStruct("draft", { changes: DraftChanges });

export const RecordDraft = Schema.TaggedStruct("record", {});

export const QuickRecordCommand = Schema.Union([EditDraft, RecordDraft]);
