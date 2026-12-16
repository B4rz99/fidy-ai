import { BigDecimal } from "effect";
import { describe, expect, it } from "vitest";
import {
  formatCurrencyAmount,
  formatMoney,
  formatMoneyWithCode,
  formatMoneyWithCompactCode,
} from "./money.pure";

describe("Money formatter cache", () => {
  it("reuses formatters and clears the cache before storing a thirty-third key", () => {
    const original = Intl.NumberFormat;
    let constructions = 0;

    const counted = function (
      ...args: ConstructorParameters<typeof Intl.NumberFormat>
    ): Intl.NumberFormat {
      constructions += 1;

      return new original(...args);
    };

    Object.defineProperty(Intl, "NumberFormat", {
      value: counted,
      configurable: true,
      writable: true,
    });

    try {
      const yen = (locale: string): string =>
        formatMoney({
          locale,
          money: { currency: "JPY", amount: BigDecimal.fromStringUnsafe("1") },
        });

      yen("ja-JP");
      yen("ja-JP");
      expect(constructions).toBe(1);

      for (let index = 0; index < 31; index += 1) {
        yen(`en-US-x-${index.toString(36)}`);
      }

      expect(constructions).toBe(32);

      yen("en-US-x-v");
      expect(constructions).toBe(33);

      yen("ja-JP");
      expect(constructions).toBe(34);
      yen("en-US-x-v");
      expect(constructions).toBe(34);
    } finally {
      Object.defineProperty(Intl, "NumberFormat", {
        value: original,
        configurable: true,
        writable: true,
      });
    }
  });
});

describe("Explicit currency Money", () => {
  it.each([
    ["COP", "12345678901.99", "COP 12.345.678.901,99"],
    ["USD", "12345678901.99", "USD 12.345.678.901,99"],
    ["KWD", "0.001", "KWD 0,001"],
    ["JPY", "1", "JPY 1"],
    ["USD", "9007199254740993.12", "USD 9.007.199.254.740.993,12"],
    ["COP", "-524000", "COP -524.000,00"],
    ["USD", "-12.50", "USD -12,50"],
    ["USD", "-0.01", "USD -0,01"],
  ])("identifies %s once while preserving exact precision", (currency, amount, expected) => {
    expect(
      formatMoneyWithCode({
        locale: "es-CO",
        money: { currency, amount: BigDecimal.fromStringUnsafe(amount) },
      })
    ).toBe(expected);
  });
  it.each([
    ["USD", "12.34", "$ 12,34"],
    ["USD", "9007199254740993.12", "$ 9.007.199.254.740.993,12"],
    ["COP", "25000", "$ 25.000,00"],
    ["UYW", "1.2345", "UYW 1,2345"],
  ])("preserves exact %s %s in symbol presentation", (currency, amount, expected) => {
    expect(
      formatMoney({
        locale: "es-CO",
        money: { currency, amount: BigDecimal.fromStringUnsafe(amount) },
      })
    ).toBe(expected);
  });

  it("removes only literal whitespace around an explicit currency code", () => {
    expect(
      formatMoneyWithCode({
        locale: "fr-FR",
        money: { currency: "EUR", amount: BigDecimal.fromStringUnsafe("1234.56") },
      })
    ).toBe("EUR 1 234,56");
  });

  it("formats exact decimal text without applying compact integer omission", () => {
    expect(formatCurrencyAmount({ locale: "es-CO", currency: "USD", amount: "25000" })).toBe(
      "$ 25.000,00"
    );
    expect(formatCurrencyAmount({ locale: "es-CO", currency: "USD", amount: "1234.56" })).toBe(
      "$ 1.234,56"
    );
  });
});

describe("Compact explicit-currency Money", () => {
  it.each([
    ["COP", "28900", "$ 28.900 COP"],
    ["COP", "28900.00", "$ 28.900 COP"],
    ["COP", "28900.50", "$ 28.900,50 COP"],
    ["COP", "9007199254740993", "$ 9.007.199.254.740.993 COP"],
    ["USD", "9007199254740993.12", "$ 9.007.199.254.740.993,12 USD"],
  ])("keeps %s %s exact while omitting only empty fractions", (currency, amount, expected) => {
    expect(
      formatMoneyWithCompactCode({
        locale: "es-CO",
        money: { currency, amount: BigDecimal.fromStringUnsafe(amount) },
      })
    ).toBe(expected);
  });
});
