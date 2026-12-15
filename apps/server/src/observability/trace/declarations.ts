import { Schema } from "effect";
import { telemetryTraceIdPatternSource } from "~/browser-transport/declarations";

export const TelemetryTraceId = Schema.String.check(
  Schema.isPattern(new RegExp(telemetryTraceIdPatternSource, "u"))
).pipe(Schema.brand("TelemetryTraceId"));
