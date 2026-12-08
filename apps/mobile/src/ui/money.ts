import { Currency, currencyMetadata } from "@fidy/server/client";
import { BigDecimal, Schema } from "effect";

export type ExactMoney = Readonly<{ amount: Readonly<BigDecimal.BigDecimal>; currency: string }>;

const decodeCurrency = Schema.decodeUnknownSync(Currency);

const fractionDigits = (currency: string): number =>
  currencyMetadata(decodeCurrency(currency)).fractionalDigits;

export const formatMoney = ({
  money,
  locale,
}: Readonly<{ money: ExactMoney; locale: string }>): string => {
  const digits = fractionDigits(money.currency);

  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: money.currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

  const scaled = BigDecimal.scale(BigDecimal.round(money.amount, { scale: digits }), digits).value;
  const unit = 10n ** BigInt(digits);
  const whole = scaled / unit;
  const remainder = scaled < 0n ? -(scaled % unit) : scaled % unit;
  const fraction = digits === 0 ? "" : remainder.toString().padStart(digits, "0");

  return formatter
    .formatToParts(whole === 0n && BigDecimal.isNegative(money.amount) ? -0 : whole)
    .map((part) => (part.type === "fraction" ? fraction : part.value))
    .join("");
};

export const moneyShare = ({
  part,
  whole,
}: Readonly<{ part: BigDecimal.BigDecimal; whole: BigDecimal.BigDecimal }>): number =>
  BigDecimal.isPositive(whole) && BigDecimal.isPositive(part)
    ? Math.min(1, BigDecimal.toNumberUnsafe(BigDecimal.divideUnsafe(part, whole)))
    : 0;
