import { expect, it } from "@effect/vitest";
import { joinOffset } from "@/native/offset-parts";

const midnight: ReadonlyArray<Intl.DateTimeFormatPart> = [
  { type: "hour", value: "00" },
  { type: "literal", value: " " },
];

it("joins the time zone offset that iOS splits into several parts", () => {
  expect(
    joinOffset([
      ...midnight,
      { type: "timeZoneName", value: "GMT" },
      { type: "literal", value: "-" },
      { type: "second", value: "05" },
      { type: "literal", value: ":" },
      { type: "fractionalSecond", value: "00" },
    ])
  ).toEqual([...midnight, { type: "timeZoneName", value: "GMT-05:00" }]);
});

it("leaves dates without a split offset unchanged", () => {
  const named = [...midnight, { type: "timeZoneName", value: "GMT-05:00" }] as const;

  expect(joinOffset(named)).toEqual(named);
  expect(joinOffset(midnight)).toEqual(midnight);
});
