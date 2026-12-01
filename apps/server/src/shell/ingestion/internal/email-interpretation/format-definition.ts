import { Data, type DateTime, Option } from "effect";
import type {
  CapturedInterpretationContext,
  InterpretationRevision,
} from "~/core/interpretation-evidence/contract";
import type { Currency } from "~/core/_shared/money";
import type {
  AccountHints,
  Counterparty,
  NotificationCurrencyBasis,
  NotificationFormatId,
} from "~/core/transactions/contract";
import type { EmailDocument } from "./document";

export type FormatInterpretation = Readonly<{
  amount: string;
  currency: Currency;
  currencyBasis: NotificationCurrencyBasis;
  occurredAt: DateTime.Utc;
  accountHints: AccountHints;
  counterparty: Option.Option<Counterparty>;
}>;

export type FormatReading = Data.TaggedEnum<{
  NotMine: {};
  Malformed: {};
  Read: { readonly interpretation: FormatInterpretation };
}>;

export const FormatReading = Data.taggedEnum<FormatReading>();

export const readClaimed = ({
  claimed,
  interpret,
}: Readonly<{
  claimed: boolean;
  interpret: () => Option.Option<FormatInterpretation>;
}>): FormatReading =>
  claimed
    ? Option.match(interpret(), {
        onNone: () => FormatReading.Malformed(),
        onSome: (interpretation) => FormatReading.Read({ interpretation }),
      })
    : FormatReading.NotMine();

export type NotificationEmailFormat = Readonly<{
  id: NotificationFormatId;
  revision: InterpretationRevision;
  routingAnchors: readonly [string, ...ReadonlyArray<string>];
  read: (document: EmailDocument, context: CapturedInterpretationContext) => FormatReading;
}>;
