import {
  type CategoryTotal,
  type CurrencyTotals,
  type Direction,
  type DirectionTotal,
  IneligibleTransactionPair,
  InvalidTransactionPeriod,
  type LinkedTransactionDecision,
  type ReconciliationMember,
  SameTransactionPair,
  TransactionNotYetOccurred,
  type TransactionPair,
  type TransactionPairInput,
} from "./model.pure";
import type { Currency, ReadonlyMoney } from "~/kernel/money.pure";
import type { CategoryId } from "~/categories/model.pure";
import { Array as Arr, BigDecimal, DateTime, Effect, Equal, Option, Order } from "effect";

export const checkAlreadyOccurred = (
  occurrence: Readonly<{
    readonly occurredAt: DateTime.Utc;
    readonly now: DateTime.Utc;
  }>
): Effect.Effect<void, TransactionNotYetOccurred> =>
  DateTime.isGreaterThan(occurrence.occurredAt, occurrence.now)
    ? Effect.fail(new TransactionNotYetOccurred(occurrence))
    : Effect.void;

type TransactionPeriod = Readonly<{
  readonly from: Option.Option<DateTime.Utc>;
  readonly to: Option.Option<DateTime.Utc>;
}>;

type PeriodBounds = Readonly<{
  readonly from: DateTime.Utc;
  readonly to: DateTime.Utc;
}>;

const checkPeriodWidth = (
  bounds: PeriodBounds
): Effect.Effect<void> | Effect.Effect<never, InvalidTransactionPeriod> =>
  DateTime.isLessThan(bounds.from, bounds.to)
    ? Effect.void
    : Effect.fail(new InvalidTransactionPeriod(bounds));

export const checkTransactionPeriod = (
  period: TransactionPeriod
): Effect.Effect<void> | Effect.Effect<never, InvalidTransactionPeriod> =>
  Option.match(Option.all({ from: period.from, to: period.to }), {
    onNone: () => Effect.void,
    onSome: checkPeriodWidth,
  });

export const orderTransactionPair = (
  input: TransactionPairInput
): Effect.Effect<TransactionPair, SameTransactionPair> => {
  if (input.firstTransactionId === input.secondTransactionId) {
    return Effect.fail(new SameTransactionPair({ transactionId: input.firstTransactionId }));
  }

  return Effect.succeed(
    input.firstTransactionId.localeCompare(input.secondTransactionId) < 0
      ? input
      : {
          firstTransactionId: input.secondTransactionId,
          secondTransactionId: input.firstTransactionId,
        }
  );
};

const compareVisibleMembers = (first: ReconciliationMember, second: ReconciliationMember): number =>
  DateTime.Order(first.createdAt, second.createdAt) || first.id.localeCompare(second.id);

const selectVisibleMember = (
  first: ReconciliationMember,
  second: ReconciliationMember
): ReconciliationMember =>
  [second].reduce(
    (visible, candidate) => (compareVisibleMembers(visible, candidate) < 0 ? visible : candidate),
    first
  );

export const decideTransactionLink = Effect.fn(function* (
  first: ReconciliationMember,
  second: ReconciliationMember
) {
  if (first.money.currency !== second.money.currency) {
    return yield* new IneligibleTransactionPair({ reason: "different-currency" });
  }

  if (!Equal.equals(first.money.amount, second.money.amount)) {
    return yield* new IneligibleTransactionPair({ reason: "different-amount" });
  }

  if (first.direction !== second.direction) {
    return yield* new IneligibleTransactionPair({ reason: "incompatible-direction" });
  }

  const pair = yield* orderTransactionPair({
    firstTransactionId: first.id,
    secondTransactionId: second.id,
  });

  const visibleMember = selectVisibleMember(first, second);

  return {
    pair,
    visibleTransactionId: visibleMember.id,
  } satisfies LinkedTransactionDecision;
});

type AggregateView = Readonly<{
  categoryId: CategoryId;
  direction: Direction;
  sum: ReadonlyMoney;
}>;

const largestFirst = Order.combine(
  Order.mapInput(Order.flip(BigDecimal.Order), (aggregate: AggregateView) => aggregate.sum.amount),
  Order.mapInput(Order.String, (aggregate: AggregateView) => aggregate.categoryId)
);

const shareOf = (
  part: Readonly<BigDecimal.BigDecimal>,
  whole: Readonly<BigDecimal.BigDecimal>
): number =>
  BigDecimal.isPositive(whole) && BigDecimal.isPositive(part)
    ? Math.min(1, part.pipe(BigDecimal.divideUnsafe(whole), BigDecimal.toNumberUnsafe))
    : 0;

const totalDirection = (
  currency: Currency,
  direction: Direction,
  aggregates: ReadonlyArray<AggregateView>
): DirectionTotal => {
  const inDirection = aggregates.filter(
    (aggregate: AggregateView) =>
      aggregate.sum.currency === currency && aggregate.direction === direction
  );

  const amount = BigDecimal.sumAll(
    inDirection.map((aggregate: AggregateView) => aggregate.sum.amount)
  );

  return {
    sum: { currency, amount },
    categories: Arr.sort(inDirection, largestFirst).map(
      (aggregate: AggregateView): CategoryTotal => ({
        categoryId: aggregate.categoryId,
        sum: { currency, amount: aggregate.sum.amount },
        share: shareOf(aggregate.sum.amount, amount),
      })
    ),
  };
};

export const summarizeTransactionTotals = (
  aggregates: ReadonlyArray<AggregateView>
): ReadonlyArray<CurrencyTotals> =>
  Arr.sort(
    Arr.dedupe(aggregates.map((aggregate: AggregateView) => aggregate.sum.currency)),
    Order.String
  ).map((currency: Currency) => ({
    currency,
    outflow: totalDirection(currency, "outflow", aggregates),
    inflow: totalDirection(currency, "inflow", aggregates),
  }));
