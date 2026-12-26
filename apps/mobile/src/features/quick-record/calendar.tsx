import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import { DateTime } from "effect";
import type { JSX } from "react";
import { usePalette } from "@/ui/theme";
import type { Day } from "./contract";
import { dayAt, phoneTimeZone, startOfDay } from "./day";

export type CalendarProps = Readonly<{
  day: Day;
  today: Day;
  onChoose: (day: Day) => void;
}>;

export const Calendar = ({ day, today, onChoose }: CalendarProps): JSX.Element => {
  const timeZone = phoneTimeZone();

  return (
    <DateTimePicker
      value={DateTime.toDateUtc(startOfDay({ day, timeZone }))}
      maximumDate={DateTime.toDateUtc(startOfDay({ day: today, timeZone }))}
      display="inline"
      locale="es_CO"
      accentColor={usePalette().primaryPressed}
      onValueChange={(_event, picked) =>
        onChoose(dayAt({ instant: DateTime.fromDateUnsafe(picked), timeZone }))
      }
    />
  );
};
