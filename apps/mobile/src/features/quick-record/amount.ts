import { Transaction } from "@fidy/server/client";
import { formatMoneyWithCode } from "@fidy/server/money";
import { BigDecimal, Option, Schema } from "effect";
import type { Draft } from "./contract";

const integerDigits = 12;

const fractionDigits = 2;

export const groupAmount = (text: string): string => {
  const [integer = "", ...fraction] = text.replaceAll(/[^\d,]/gu, "").split(",");

  const whole = integer
    .replace(/^0+(?=\d)/u, "")
    .slice(0, integerDigits)
    .replaceAll(/\B(?=(?:\d{3})+$)/gu, ".");

  return fraction.length === 0
    ? whole
    : `${whole === "" ? "0" : whole},${fraction.join("").slice(0, fractionDigits)}`;
};

const decodeMoney = Schema.decodeUnknownOption(Transaction.fields.money);

export const draftMoney = ({ amount }: Draft): Option.Option<Transaction["money"]> =>
  decodeMoney({
    amount: amount.replaceAll(".", "").replace(/,$/u, "").replace(",", "."),
    currency: "COP",
  }).pipe(Option.filter((money) => BigDecimal.isPositive(money.amount)));

export const signedMoney = ({
  transaction: { direction, money },
  locale,
}: Readonly<{ transaction: Pick<Transaction, "direction" | "money">; locale: string }>): string =>
  `${direction === "inflow" ? "+" : "−"}${formatMoneyWithCode({ money, locale })}`;

export const amountKeys = [
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  ",",
  "0",
  "backspace",
] as const;

export type AmountKey = (typeof amountKeys)[number];

export const pressKey = ({ amount, key }: Readonly<{ amount: string; key: AmountKey }>): string =>
  groupAmount(key === "backspace" ? amount.slice(0, -1) : `${amount}${key}`);
