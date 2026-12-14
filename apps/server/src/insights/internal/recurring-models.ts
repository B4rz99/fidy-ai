import { Schema } from "effect";
import { RecurringDigestReport } from "~/insights/model.pure";

export const maximumItems = 128;

export const ReportJson = Schema.fromJsonString(Schema.toCodecJson(RecurringDigestReport));
