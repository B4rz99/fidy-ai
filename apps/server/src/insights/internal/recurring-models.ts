import { Schema } from "effect";
import { RecurringDigestReport } from "~/insights/model.pure";

export const maximumItems = 128;

export const ReportJson = RecurringDigestReport.pipe(Schema.toCodecJson, Schema.fromJsonString);
