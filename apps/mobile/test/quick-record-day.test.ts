import { expect, it } from "@effect/vitest";
import { DateTime, Option } from "effect";
import { calendarMonth, dayAt, dayLabel, monthFrom, startOfDay } from "@/features/quick-record/day";

const timeZone = "America/Bogota";

it("uses the day of the User's time zone when UTC is already on the next one", () => {
  const instant = DateTime.makeUnsafe("2027-01-01T04:59:00.000Z");

  expect(dayAt({ instant, timeZone })).toBe("2026-12-31");
  expect(DateTime.formatIso(startOfDay({ day: "2026-12-31", timeZone }))).toBe(
    "2026-12-31T05:00:00.000Z"
  );
});

it.each([
  [Option.none(), "2027-01-01", "Hoy"],
  [Option.some("2027-01-01"), "2027-01-01", "Hoy"],
  [Option.some("2026-12-31"), "2027-01-01", "Ayer"],
  [Option.some("2026-12-30"), "2027-01-01", "30 de dic de 2026"],
  [Option.some("2026-12-20"), "2026-12-26", "20 de dic"],
])("names the chosen day %o on %s as %s", (chosen, today, label) => {
  expect(dayLabel({ chosen, today })).toBe(label);
});

it("lays out a leap February from its first weekday", () => {
  const february = calendarMonth("2028-02-17");

  expect(february).toMatchObject({ title: "Febrero de 2028", blanks: 2 });
  expect(february.days).toHaveLength(29);
  expect(february.days.at(-1)).toEqual({ day: "2028-02-29", number: 29 });
  expect(monthFrom({ day: "2028-03-31", months: -1 })).toBe("2028-02-01");
});
