import {
  BigDecimal,
  Data,
  Effect,
  Order,
  Schema,
  SchemaGetter,
  SchemaTransformation,
} from "effect";

const currencyCodes = [
  "AED",
  "AFN",
  "ALL",
  "AMD",
  "AOA",
  "ARS",
  "AUD",
  "AWG",
  "AZN",
  "BAM",
  "BBD",
  "BDT",
  "BHD",
  "BIF",
  "BMD",
  "BND",
  "BOB",
  "BRL",
  "BSD",
  "BTN",
  "BWP",
  "BYN",
  "BZD",
  "CAD",
  "CDF",
  "CHF",
  "CLP",
  "CNY",
  "COP",
  "CRC",
  "CUP",
  "CVE",
  "CZK",
  "DJF",
  "DKK",
  "DOP",
  "DZD",
  "EGP",
  "ERN",
  "ETB",
  "EUR",
  "FJD",
  "FKP",
  "GBP",
  "GEL",
  "GHS",
  "GIP",
  "GMD",
  "GNF",
  "GTQ",
  "GYD",
  "HKD",
  "HNL",
  "HTG",
  "HUF",
  "IDR",
  "ILS",
  "INR",
  "IQD",
  "IRR",
  "ISK",
  "JMD",
  "JOD",
  "JPY",
  "KES",
  "KGS",
  "KHR",
  "KMF",
  "KPW",
  "KRW",
  "KWD",
  "KYD",
  "KZT",
  "LAK",
  "LBP",
  "LKR",
  "LRD",
  "LSL",
  "LYD",
  "MAD",
  "MDL",
  "MGA",
  "MKD",
  "MMK",
  "MNT",
  "MOP",
  "MRU",
  "MUR",
  "MVR",
  "MWK",
  "MXN",
  "MYR",
  "MZN",
  "NAD",
  "NGN",
  "NIO",
  "NOK",
  "NPR",
  "NZD",
  "OMR",
  "PAB",
  "PEN",
  "PGK",
  "PHP",
  "PKR",
  "PLN",
  "PYG",
  "QAR",
  "RON",
  "RSD",
  "RUB",
  "RWF",
  "SAR",
  "SBD",
  "SCR",
  "SDG",
  "SEK",
  "SGD",
  "SHP",
  "SLE",
  "SOS",
  "SRD",
  "SSP",
  "STN",
  "SVC",
  "SYP",
  "SZL",
  "THB",
  "TJS",
  "TMT",
  "TND",
  "TOP",
  "TRY",
  "TTD",
  "TWD",
  "TZS",
  "UAH",
  "UGX",
  "USD",
  "UYU",
  "UYW",
  "UZS",
  "VED",
  "VES",
  "VND",
  "VUV",
  "WST",
  "XAF",
  "XCD",
  "XCG",
  "XOF",
  "XPF",
  "YER",
  "ZAR",
  "ZMW",
  "ZWG",
] as const;

const zeroFractionCurrencies = new Set<(typeof currencyCodes)[number]>([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);

const threeFractionCurrencies = new Set<(typeof currencyCodes)[number]>([
  "BHD",
  "IQD",
  "JOD",
  "KWD",
  "LYD",
  "OMR",
  "TND",
]);

export const Currency = Schema.Literals(currencyCodes).annotate({
  identifier: "Currency",
  description:
    "A recognized monetary ISO 4217 alphabetic code. It determines the maximum fractional precision of Money and does not imply that fidy operates in that currency's markets.",
});

export type Currency = typeof Currency.Type;

export type CurrencyMetadata = {
  readonly alphabeticCode: Currency;
  readonly fractionalDigits: 0 | 2 | 3 | 4;
};

const fractionalDigits = (currency: Currency): CurrencyMetadata["fractionalDigits"] => {
  if (zeroFractionCurrencies.has(currency)) {
    return 0;
  }

  if (threeFractionCurrencies.has(currency)) {
    return 3;
  }

  return currency === "UYW" ? 4 : 2;
};

export const currencyMetadata = (alphabeticCode: Currency): CurrencyMetadata => ({
  alphabeticCode,
  fractionalDigits: fractionalDigits(alphabeticCode),
});

const plainDecimalPattern = /^(?:0|[1-9]\d*)(?:\.\d+)?$/u;

const zero = BigDecimal.make(0n, 0);

type ReadonlyBigDecimal = Readonly<BigDecimal.BigDecimal>;

export type ReadonlyMoney = {
  readonly amount: ReadonlyBigDecimal;
  readonly currency: Currency;
};

const formatPlainDecimal = (amount: ReadonlyBigDecimal): string => {
  const normalized = BigDecimal.normalize(amount);
  const digits = normalized.value.toString();

  if (normalized.scale <= 0) {
    return digits + "0".repeat(-normalized.scale);
  }

  if (normalized.scale >= digits.length) {
    return `0.${"0".repeat(normalized.scale - digits.length)}${digits}`;
  }

  const decimalAt = digits.length - normalized.scale;

  return `${digits.slice(0, decimalAt)}.${digits.slice(decimalAt)}`;
};

export const encodeMoneyAmount = formatPlainDecimal;

const MoneyAmount = Schema.String.check(
  Schema.isPattern(plainDecimalPattern, {
    expected: "non-negative plain decimal text without a sign, exponent, or locale formatting",
  })
).pipe(
  Schema.decodeTo(
    Schema.BigDecimal.check(Schema.isGreaterThanOrEqualToBigDecimal(zero)),
    new SchemaTransformation.Transformation(
      SchemaTransformation.bigDecimalFromString.decode,
      SchemaGetter.transform(formatPlainDecimal)
    )
  )
);

const UncheckedMoney = Schema.Struct({
  amount: MoneyAmount.pipe(
    Schema.annotateEncoded({
      description:
        "A non-negative exact amount as plain decimal text. Responses remove insignificant trailing zeros and never use exponent or locale notation.",
    })
  ),
  currency: Currency,
}).annotate({
  description:
    "A non-negative exact decimal amount together with its ISO 4217 Currency. Currency precision is enforced and no conversion is implied.",
});

export const Money = UncheckedMoney.check(
  Schema.makeFilter<ReadonlyMoney>((money) => {
    const usedDigits = Math.max(0, BigDecimal.normalize(money.amount).scale);
    const allowedDigits = currencyMetadata(money.currency).fractionalDigits;

    return usedDigits <= allowedDigits
      ? undefined
      : {
          path: ["amount"],
          issue: `${money.currency} Money permits at most ${allowedDigits} fractional digits`,
        };
  })
).annotate({ identifier: "Money" });

export type Money = typeof Money.Type;

export class CurrencyMismatch extends Data.TaggedError("CurrencyMismatch")<{
  readonly left: Currency;
  readonly right: Currency;
}> {}

const requireSameCurrency = (
  left: ReadonlyMoney,
  right: ReadonlyMoney
): Effect.Effect<void, CurrencyMismatch> =>
  left.currency === right.currency
    ? Effect.void
    : Effect.fail(new CurrencyMismatch({ left: left.currency, right: right.currency }));

export const addMoney = (operands: {
  readonly left: ReadonlyMoney;
  readonly right: ReadonlyMoney;
}): Effect.Effect<Money, CurrencyMismatch> =>
  requireSameCurrency(operands.left, operands.right).pipe(
    Effect.map(() =>
      Money.make({
        amount: BigDecimal.sum(operands.left.amount, operands.right.amount),
        currency: operands.left.currency,
      })
    )
  );

export const compareMoney = (operands: {
  readonly left: ReadonlyMoney;
  readonly right: ReadonlyMoney;
}): Effect.Effect<-1 | 0 | 1, CurrencyMismatch> =>
  requireSameCurrency(operands.left, operands.right).pipe(
    Effect.as(BigDecimal.Order(operands.left.amount, operands.right.amount))
  );

const groupCurrenciesMatch = Schema.makeFilter<
  Readonly<{ currency: Currency; inflow: ReadonlyMoney; outflow: ReadonlyMoney }>
>((group) => {
  if (group.inflow.currency !== group.currency) {
    return { path: ["inflow", "currency"], issue: "Expected the group Currency" };
  }

  if (group.outflow.currency !== group.currency) {
    return { path: ["outflow", "currency"], issue: "Expected the group Currency" };
  }

  return BigDecimal.isZero(group.inflow.amount) && BigDecimal.isZero(group.outflow.amount)
    ? "Expected at least one non-zero Money value"
    : undefined;
});

export const MoneyGroup = Schema.Struct({
  currency: Currency,
  inflow: Money,
  outflow: Money,
})
  .check(groupCurrenciesMatch)
  .annotate({ identifier: "MoneyGroup" });

export type MoneyGroup = typeof MoneyGroup.Type;

export type ReadonlyMoneyGroup = {
  readonly currency: Currency;
  readonly inflow: ReadonlyMoney;
  readonly outflow: ReadonlyMoney;
};

const deterministicCurrencyOrder = Schema.makeFilter<
  ReadonlyArray<Readonly<{ currency: Currency }>>
>((groups) => {
  for (const [index, current] of groups.entries()) {
    const previous = groups[index - 1];

    if (previous !== undefined && previous.currency >= current.currency) {
      return {
        path: [index, "currency"],
        issue: "Expected unique Currency groups in alphabetic order",
      };
    }
  }

  return undefined;
});

export const MoneyGroups = Schema.Array(MoneyGroup)
  .check(deterministicCurrencyOrder)
  .annotate({ identifier: "MoneyGroups" });

export type MoneyGroups = typeof MoneyGroups.Type;

export const groupMoney = (movements: {
  readonly inflows: ReadonlyArray<ReadonlyMoney>;
  readonly outflows: ReadonlyArray<ReadonlyMoney>;
}): Effect.Effect<ReadonlyArray<ReadonlyMoneyGroup>> => {
  const groups = new Map<
    Currency,
    { readonly inflow: ReadonlyBigDecimal; readonly outflow: ReadonlyBigDecimal }
  >();

  for (const inflow of movements.inflows) {
    const current = groups.get(inflow.currency) ?? { inflow: zero, outflow: zero };
    groups.set(inflow.currency, {
      ...current,
      inflow: BigDecimal.sum(current.inflow, inflow.amount),
    });
  }

  for (const outflow of movements.outflows) {
    const current = groups.get(outflow.currency) ?? { inflow: zero, outflow: zero };
    groups.set(outflow.currency, {
      ...current,
      outflow: BigDecimal.sum(current.outflow, outflow.amount),
    });
  }

  type GroupEntry = readonly [
    Currency,
    { readonly inflow: ReadonlyBigDecimal; readonly outflow: ReadonlyBigDecimal },
  ];

  return Effect.succeed(
    [...groups.entries()]
      .filter(
        ([, totals]: GroupEntry) =>
          !BigDecimal.isZero(totals.inflow) || !BigDecimal.isZero(totals.outflow)
      )
      .sort(([left]: GroupEntry, [right]: GroupEntry) => Order.String(left, right))
      .map(([currency, totals]: GroupEntry) => ({
        currency,
        inflow: Money.make({ amount: totals.inflow, currency }),
        outflow: Money.make({ amount: totals.outflow, currency }),
      }))
  );
};

const ExactDecimal = Schema.NonEmptyString.pipe(Schema.decodeTo(Schema.BigDecimalFromString));

const maximumFormatters = 32;

const formatters = new Map<string, Intl.NumberFormat>();

const numberFormatter = ({
  locale,
  currency,
  currencyDisplay,
  minimumDigits,
  maximumDigits,
}: Readonly<{
  locale: string;
  currency: string;
  currencyDisplay: "narrowSymbol" | "code";
  minimumDigits: number;
  maximumDigits: number;
}>): Intl.NumberFormat => {
  const key = [locale, currency, currencyDisplay, minimumDigits, maximumDigits].join("|");
  const previous = formatters.get(key);

  if (previous !== undefined) return previous;

  const formatter = new Intl.NumberFormat(
    locale,
    currency === ""
      ? {
          minimumIntegerDigits: minimumDigits,
          useGrouping: false,
        }
      : {
          currency,
          currencyDisplay,
          style: "currency",
          minimumFractionDigits: minimumDigits,
          maximumFractionDigits: maximumDigits,
        }
  );

  if (formatters.size >= maximumFormatters) formatters.clear();
  formatters.set(key, formatter);

  return formatter;
};

const currencyAmount = ({
  amount,
  currency,
  locale,
  currencyDisplay,
  compact,
}: Readonly<{
  amount: Readonly<BigDecimal.BigDecimal>;
  currency: string;
  locale: string;
  currencyDisplay: "narrowSymbol" | "code";
  compact: boolean;
}>): string => {
  const decimal = amount;
  const digits = currencyMetadata(Schema.decodeUnknownSync(Currency)(currency)).fractionalDigits;

  const formatter = numberFormatter({
    locale,
    currency,
    currencyDisplay,
    minimumDigits: compact && BigDecimal.isInteger(decimal) ? 0 : digits,
    maximumDigits: digits,
  });

  const scaled = BigDecimal.scale(BigDecimal.round(decimal, { scale: digits }), digits).value;
  const unit = 10n ** BigInt(digits);
  const whole = scaled / unit;
  const remainder = scaled % unit;

  const fraction =
    digits === 0
      ? ""
      : numberFormatter({
          locale,
          currency: "",
          currencyDisplay: "code",
          minimumDigits: digits,
          maximumDigits: digits,
        }).format(remainder < 0n ? -remainder : remainder);

  const parts = formatter.formatToParts(
    whole === 0n && BigDecimal.isNegative(decimal) ? -0 : whole
  );

  const formatted = parts
    .map((part: Readonly<Intl.NumberFormatPart>) => {
      if (currencyDisplay === "code" && part.type === "currency") return "";

      if (part.type === "fraction") return fraction;

      return currencyDisplay === "code" && part.type === "literal"
        ? part.value.replaceAll(/\s/gu, "")
        : part.value;
    })
    .join("");

  return currencyDisplay === "code" ? `${currency} ${formatted}` : formatted;
};

type MoneyOptions = Readonly<{
  locale: string;
  money: Readonly<{ amount: Readonly<BigDecimal.BigDecimal>; currency: string }>;
}>;

export const formatCurrencyAmount = (
  options: Readonly<{ amount: string; currency: string; locale: string }>
): string =>
  currencyAmount({
    ...options,
    amount: Schema.decodeSync(ExactDecimal)(options.amount),
    currencyDisplay: "narrowSymbol",
    compact: false,
  });

export const formatMoney = ({ locale, money }: MoneyOptions): string =>
  currencyAmount({
    amount: money.amount,
    currency: money.currency,
    locale,
    currencyDisplay: "narrowSymbol",
    compact: false,
  });

export const formatMoneyWithCode = ({ locale, money }: MoneyOptions): string =>
  currencyAmount({
    amount: money.amount,
    currency: money.currency,
    locale,
    currencyDisplay: "code",
    compact: false,
  });

export const formatMoneyWithCompactCode = ({ locale, money }: MoneyOptions): string =>
  `${currencyAmount({
    amount: money.amount,
    currency: money.currency,
    locale,
    currencyDisplay: "narrowSymbol",
    compact: true,
  }).replaceAll("\u00a0", " ")} ${money.currency}`;
