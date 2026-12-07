import { DateTime, Option } from "effect";
import type { CanonicalSuccess } from "@/transport/client";
import { money } from "./model";
import { transactionDate } from "./transaction-filters";

type Transaction = CanonicalSuccess<"transactions.listTransactions">["data"][number];

const timeInZone = (instant: DateTime.Utc, timeZone: string): string =>
  DateTime.format(instant, {
    locale: "es-CO",
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

export const captureLabel = ({
  instant,
  timeZone,
}: Readonly<{ instant: DateTime.Utc; timeZone: string }>): string =>
  `${DateTime.format(instant, {
    locale: "es-CO",
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  })}, ${timeInZone(instant, timeZone)}`;

export const occurrenceTime = ({
  instant,
  timeZone,
}: Readonly<{ instant: DateTime.Utc; timeZone: string }>): string => timeInZone(instant, timeZone);

const counterpartyName = (transaction: Transaction): string =>
  Option.getOrElse(transaction.counterparty, () => "Contraparte no identificada");

const noteText = (transaction: Transaction): string =>
  Option.getOrElse(transaction.notes, () => "");

const visibleKey = (transaction: Transaction, timeZone: string): string =>
  [
    counterpartyName(transaction),
    transactionDate({ transaction, timeZone }),
    money(transaction.money),
    transaction.direction,
    noteText(transaction),
  ].join(" ");

const distinctInstants = (
  group: ReadonlyArray<Transaction>,
  read: (transaction: Transaction) => DateTime.Utc
): boolean =>
  new Set(group.map((transaction) => DateTime.toEpochMillis(read(transaction)))).size > 1;

const memberContext = ({
  transaction,
  occurredDiffer,
  capturedDiffer,
  timeZone,
}: Readonly<{
  transaction: Transaction;
  occurredDiffer: boolean;
  capturedDiffer: boolean;
  timeZone: string;
}>): string => {
  const parts: Array<string> = [];

  if (occurredDiffer) parts.push(`Ocurrió ${timeInZone(transaction.occurredAt, timeZone)}`);

  if (capturedDiffer) {
    parts.push(`Registrada el ${captureLabel({ instant: transaction.createdAt, timeZone })}`);
  }

  return parts.length === 0 ? "Sin más datos para distinguirla" : parts.join(" · ");
};

const groupByVisibleIdentity = (
  transactions: ReadonlyArray<Transaction>,
  timeZone: string
): ReadonlyMap<string, Array<Transaction>> => {
  const groups = new Map<string, Array<Transaction>>();

  for (const transaction of transactions) {
    const key = visibleKey(transaction, timeZone);
    const group = groups.get(key) ?? [];
    group.push(transaction);
    groups.set(key, group);
  }

  return groups;
};

export const collisionContexts = ({
  transactions,
  timeZone,
}: Readonly<{
  transactions: ReadonlyArray<Transaction>;
  timeZone: string;
}>): ReadonlyMap<string, string> => {
  const contexts = new Map<string, string>();

  for (const group of groupByVisibleIdentity(transactions, timeZone).values()) {
    if (group.length < 2) continue;

    const occurredDiffer = distinctInstants(group, (transaction) => transaction.occurredAt);
    const capturedDiffer = distinctInstants(group, (transaction) => transaction.createdAt);

    for (const transaction of group) {
      contexts.set(
        transaction.id,
        memberContext({ transaction, occurredDiffer, capturedDiffer, timeZone })
      );
    }
  }

  return contexts;
};
