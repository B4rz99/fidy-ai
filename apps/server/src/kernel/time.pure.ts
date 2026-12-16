import { DateTime, Schema, SchemaTransformation } from "effect";
import { IanaTimeZone } from "./context.pure";

const hoursPerDay = 24;

export const hourMs = 3_600_000;

export const dayMs = hoursPerDay * hourMs;

const rfc3339 =
  /^(?:[0-9]{3}[1-9]|[0-9]{2}[1-9][0-9]|[0-9][1-9][0-9]{2}|[1-9][0-9]{3})-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]+)?(?:Z|[+-](?:0[0-9]|1[0-5]):[0-5][0-9])$/u;

const monthStart = 5;

const monthEnd = 7;

const dayStart = 8;

const dayEnd = 10;

const gregorianLeapCycle = 400;

const longMonthDays = 31;

const shortMonthDays = 30;

const leapFebruaryDays = 29;

const commonFebruaryDays = 28;

const existingCalendarDate = Schema.makeFilter<string>(
  (value) => {
    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(monthStart, monthEnd));
    const day = Number(value.slice(dayStart, dayEnd));
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % gregorianLeapCycle === 0);

    const days = [
      longMonthDays,
      leapYear ? leapFebruaryDays : commonFebruaryDays,
      longMonthDays,
      shortMonthDays,
      longMonthDays,
      shortMonthDays,
      longMonthDays,
      longMonthDays,
      shortMonthDays,
      longMonthDays,
      shortMonthDays,
      longMonthDays,
    ];

    return day <= (days[month - 1] ?? 0) || "Expected an existing calendar date";
  },
  {
    toJsonSchema: () => [{}, true],
  }
);

const canonicalUtcDateTime = Schema.DateTimeUtc.check(
  Schema.makeIsBetween({ order: DateTime.Order })({
    minimum: DateTime.makeUnsafe("0001-01-01T00:00:00.000Z"),
    maximum: DateTime.makeUnsafe("9999-12-31T23:59:59.999Z"),
  })
);

export type DeliveryWindow =
  | Readonly<{ status: "ready" }>
  | Readonly<{ status: "deferred"; until: number }>
  | Readonly<{ status: "expired" }>;

export const UtcTimestamp = Schema.String.annotate({ format: "date-time" })
  .check(Schema.isPattern(rfc3339), existingCalendarDate)
  .annotate({ identifier: "UtcTimestamp" })
  .pipe(Schema.decodeTo(canonicalUtcDateTime, SchemaTransformation.dateTimeUtcFromString))
  .annotate({ identifier: "UtcTimestamp" });

export type UtcTimestamp = typeof UtcTimestamp.Type;

export const DashboardPeriod = Schema.Literals([
  "this-week",
  "this-month",
  "last-week",
  "last-month",
  "last-7-days",
  "last-30-days",
]);

export type DashboardPeriod = typeof DashboardPeriod.Type;

const UncheckedAppliedDashboardPeriod = Schema.Struct({
  requested: DashboardPeriod,
  from: UtcTimestamp,
  toExclusive: UtcTimestamp,
  timeZone: IanaTimeZone,
});

const validAppliedPeriod = Schema.makeFilter<typeof UncheckedAppliedDashboardPeriod.Type>(
  (period) =>
    DateTime.Order(period.from, period.toExclusive) < 0
      ? undefined
      : { path: ["toExclusive"], issue: "Expected an instant after from" }
);

export const AppliedDashboardPeriod = UncheckedAppliedDashboardPeriod.check(
  validAppliedPeriod
).annotate({ identifier: "AppliedDashboardPeriod" });

export type AppliedDashboardPeriod = typeof AppliedDashboardPeriod.Type;

const rollingWeekPreviousDays = 6;

const rollingMonthPreviousDays = 29;

export type PeriodInput = Readonly<{
  now: DateTime.Utc;
  period: DashboardPeriod;
  timeZone: IanaTimeZone;
}>;

const periodUnits = {
  "this-week": "week",
  "last-week": "week",
  "this-month": "month",
  "last-month": "month",
  "last-7-days": "day",
  "last-30-days": "day",
} as const satisfies Readonly<Record<DashboardPeriod, "day" | "week" | "month">>;

const calculatePeriod = ({ now, period, timeZone }: PeriodInput): AppliedDashboardPeriod => {
  const zonedNow = DateTime.setZone(now, DateTime.zoneMakeNamedUnsafe(timeZone));
  const periodStart = DateTime.startOf(zonedNow, periodUnits[period], { weekStartsOn: 1 });

  switch (period) {
    case "this-week":
      return {
        requested: period,
        timeZone,
        from: DateTime.toUtc(periodStart),
        toExclusive: periodStart.pipe(DateTime.add({ weeks: 1 }), DateTime.toUtc),
      };
    case "this-month":
      return {
        requested: period,
        timeZone,
        from: DateTime.toUtc(periodStart),
        toExclusive: periodStart.pipe(DateTime.add({ months: 1 }), DateTime.toUtc),
      };
    case "last-week":
      return {
        requested: period,
        timeZone,
        from: periodStart.pipe(DateTime.subtract({ weeks: 1 }), DateTime.toUtc),
        toExclusive: DateTime.toUtc(periodStart),
      };
    case "last-month":
      return {
        requested: period,
        timeZone,
        from: periodStart.pipe(DateTime.subtract({ months: 1 }), DateTime.toUtc),
        toExclusive: DateTime.toUtc(periodStart),
      };
    case "last-7-days":
      return {
        requested: period,
        timeZone,
        from: periodStart.pipe(
          DateTime.subtract({ days: rollingWeekPreviousDays }),
          DateTime.toUtc
        ),
        toExclusive: periodStart.pipe(DateTime.add({ days: 1 }), DateTime.toUtc),
      };
    case "last-30-days":
      return {
        requested: period,
        timeZone,
        from: periodStart.pipe(
          DateTime.subtract({ days: rollingMonthPreviousDays }),
          DateTime.toUtc
        ),
        toExclusive: periodStart.pipe(DateTime.add({ days: 1 }), DateTime.toUtc),
      };
  }
};

const periodCache = new WeakMap<
  DateTime.Utc,
  Map<IanaTimeZone, Map<DashboardPeriod, AppliedDashboardPeriod>>
>();

export const resolveDashboardPeriod = (input: PeriodInput): AppliedDashboardPeriod => {
  let zones = periodCache.get(input.now);

  if (zones === undefined) {
    zones = new Map();
    periodCache.set(input.now, zones);
  }

  let periods = zones.get(input.timeZone);

  if (periods === undefined) {
    periods = new Map();
    zones.set(input.timeZone, periods);
  }

  let period = periods.get(input.period);

  if (period === undefined) {
    period = calculatePeriod(input);
    periods.set(input.period, period);
  }

  return { ...period };
};
