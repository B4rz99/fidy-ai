import { Schema } from "effect";
import { IanaTimeZone, Locale, ServiceMarket } from "~/kernel/context.pure";

const maximumInterpretationRevisionLength = 80;

export const CapturedInterpretationContext = Schema.Struct({
  serviceMarket: ServiceMarket,
  locale: Locale,
  timeZone: IanaTimeZone,
}).annotate({ identifier: "CapturedInterpretationContext" });

export type CapturedInterpretationContext = typeof CapturedInterpretationContext.Type;

export const InterpretationRevision = Schema.NonEmptyString.check(
  Schema.isTrimmed(),
  Schema.isMaxLength(maximumInterpretationRevisionLength)
)
  .pipe(Schema.brand("InterpretationRevision"))
  .annotate({ identifier: "InterpretationRevision" });

export type InterpretationRevision = typeof InterpretationRevision.Type;
