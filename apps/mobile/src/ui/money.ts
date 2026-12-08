import { BigDecimal } from "effect";

export const moneyShare = ({
  part,
  whole,
}: Readonly<{ part: BigDecimal.BigDecimal; whole: BigDecimal.BigDecimal }>): number =>
  BigDecimal.isPositive(whole) && BigDecimal.isPositive(part)
    ? Math.min(1, BigDecimal.toNumberUnsafe(BigDecimal.divideUnsafe(part, whole)))
    : 0;
