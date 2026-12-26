import { DateTime, Option } from "effect";
import type { Day } from "./contract";

export const dayAt = ({
  instant,
  timeZone,
}: Readonly<{ instant: DateTime.DateTime; timeZone: string }>): Day =>
  instant.pipe(DateTime.setZoneNamedUnsafe(timeZone), DateTime.formatIsoDate);

export const startOfDay = ({
  day,
  timeZone,
}: Readonly<{ day: Day; timeZone: string }>): DateTime.Zoned =>
  DateTime.makeZonedUnsafe(`${day}T00:00:00.000Z`, { timeZone, adjustForTimeZone: true });

export const phoneTimeZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

const calendarDate = (day: Day): DateTime.Utc => DateTime.toUtc(DateTime.makeUnsafe(day));

const locale = "es-CO";

const formatted = (day: Day, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(
    DateTime.toEpochMillis(calendarDate(day))
  );

const yearOf = (day: Day): string => day.slice(0, "YYYY".length);

const dayBefore = (day: Day): Day =>
  calendarDate(day).pipe(DateTime.subtract({ days: 1 }), DateTime.formatIsoDateUtc);

export const dayLabel = ({
  chosen,
  today,
}: Readonly<{ chosen: Option.Option<Day>; today: Day }>): string => {
  const day = Option.getOrElse(chosen, () => today);

  if (day === today) return "Hoy";

  if (day === dayBefore(today)) return "Ayer";

  return formatted(
    day,
    yearOf(day) === yearOf(today)
      ? { day: "numeric", month: "short" }
      : { day: "numeric", month: "short", year: "numeric" }
  );
};

export const fullDayLabel = (day: Day): string =>
  formatted(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

const firstOfMonth = (day: Day): Day => `${day.slice(0, "YYYY-MM".length)}-01`;

export const monthFrom = ({ day, months }: Readonly<{ day: Day; months: number }>): Day =>
  calendarDate(firstOfMonth(day)).pipe(DateTime.add({ months }), DateTime.formatIsoDateUtc);

export type CalendarMonth = Readonly<{
  title: string;
  blanks: number;
  days: ReadonlyArray<Readonly<{ day: Day; number: number }>>;
}>;

export const calendarMonth = (shown: Day): CalendarMonth => {
  const first = firstOfMonth(shown);
  const title = formatted(first, { month: "long", year: "numeric" });

  const length = calendarDate(first).pipe(DateTime.endOf("month"), DateTime.getPartUtc("day"));

  return {
    title: `${title.slice(0, 1).toLocaleUpperCase(locale)}${title.slice(1)}`,
    blanks: DateTime.getPartUtc(calendarDate(first), "weekDay"),
    days: Array.from({ length }, (_, index) => ({
      day: calendarDate(first).pipe(DateTime.add({ days: index }), DateTime.formatIsoDateUtc),
      number: index + 1,
    })),
  };
};
