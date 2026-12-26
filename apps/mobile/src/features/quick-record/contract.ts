import {
  Category,
  CategoryId,
  Direction,
  maximumCounterpartyLength,
  maximumTransactionNotesLength,
} from "@fidy/server/client";
import { DateTime, Option, Schema, Struct } from "effect";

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
  notes: Schema.String.check(Schema.isMaxLength(maximumTransactionNotesLength)),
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

export const Confirmed = Schema.TaggedStruct("Confirmed", {});

export const Progress = Schema.Union([Editing, MissingAmount, Confirmed]);

export type Progress = typeof Progress.Type;

export const Detail = Schema.Literals(["day", "category", "counterparty", "notes"]);

export type Detail = typeof Detail.Type;

export const PendingRecording = Schema.Struct({
  retryKey: Schema.String,
  occurredAt: Schema.DateTimeUtcFromString,
  draft: Draft,
  status: Schema.Literals(["Sending", "Failed"]),
});

export type PendingRecording = typeof PendingRecording.Type;

export const QuickRecordState = Schema.Struct({
  draft: Draft,
  opened: Schema.OptionFromNullOr(Detail),
  progress: Progress,
  confirmations: Schema.Int,
  pending: Schema.Array(PendingRecording),
  hiddenFailures: Schema.Array(Schema.String),
  categories: Schema.Array(Category),
  categoriesFailed: Schema.Boolean,
});

export type QuickRecordState = typeof QuickRecordState.Type;

export const DraftChanges = Draft.mapFields(Struct.map(Schema.optionalKey));

export type DraftChanges = typeof DraftChanges.Type;

export const EditDraft = Schema.TaggedStruct("draft", { changes: DraftChanges });

export const RecordDraft = Schema.TaggedStruct("record", {});

export const RetryRecording = Schema.TaggedStruct("retry-recording", {});

export const HideFailure = Schema.TaggedStruct("hide-failure", { retryKey: Schema.String });

export const OpenDetail = Schema.TaggedStruct("detail", {
  detail: Schema.OptionFromNullOr(Detail),
});

export const QuickRecordCommand = Schema.Union([
  EditDraft,
  OpenDetail,
  RecordDraft,
  RetryRecording,
  HideFailure,
]);
