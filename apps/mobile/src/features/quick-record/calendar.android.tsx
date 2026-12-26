import { type JSX, useState } from "react";
import { View } from "react-native";
import { Control } from "@/ui/control";
import { decorative } from "@/ui/decorative";
import { ArrowLeftIcon, ArrowRightIcon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { usePalette } from "@/ui/theme";
import { control, fontFamily, rounded } from "@/ui/tokens";
import type { CalendarProps } from "./calendar";
import type { Day } from "./contract";
import { calendarMonth, fullDayLabel, monthFrom } from "./day";

const weekDays = ["DOM", "LUN", "MAR", "MIÉ", "JUE", "VIE", "SÁB"];

const cell = { width: "14.28%", alignItems: "center" } as const;

const unavailableOpacity = 0.45;

const largestCellScale = 1.3;

const arrowSize = 24;

const MonthButton = ({
  label,
  icon: Icon,
  disabled,
  onPress,
}: Readonly<{
  label: string;
  icon: typeof ArrowLeftIcon;
  disabled: boolean;
  onPress: () => void;
}>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: control.minimumHeight,
        height: control.minimumHeight,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: rounded.full,
        opacity: disabled ? unavailableOpacity : 1,
        backgroundColor: pressed ? palette.secondaryPressed : "transparent",
      })}
    >
      <Icon size={arrowSize} color={palette.text} />
    </Control>
  );
};

const DayButton = ({
  day,
  number,
  selected,
  isToday,
  disabled,
  onPress,
}: Readonly<{
  day: Day;
  number: number;
  selected: boolean;
  isToday: boolean;
  disabled: boolean;
  onPress: () => void;
}>): JSX.Element => {
  const palette = usePalette();

  const pressedFill = (pressed: boolean): string =>
    pressed ? palette.secondaryPressed : "transparent";

  return (
    <Control
      accessibilityRole="button"
      accessibilityLabel={isToday ? `Hoy, ${fullDayLabel(day)}` : fullDayLabel(day)}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: control.minimumHeight,
        maxWidth: "100%",
        height: control.minimumHeight,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: rounded.full,
        opacity: disabled ? unavailableOpacity : 1,
        backgroundColor: selected ? palette.primaryPressed : pressedFill(pressed),
      })}
    >
      <Text
        variant="body"
        tone="primary"
        maxFontSizeMultiplier={largestCellScale}
        style={[
          selected || isToday ? { fontFamily: fontFamily.semibold } : null,
          isToday ? { color: palette.successForeground } : null,
          selected ? { color: palette.onPrimary } : null,
        ]}
      >
        {number}
      </Text>
    </Control>
  );
};

export const Calendar = ({ day, today, onChoose }: CalendarProps): JSX.Element => {
  const [shown, setShown] = useState(day);
  const { title, blanks, days } = calendarMonth(shown);

  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Text
          variant="body"
          tone="primary"
          accessibilityLiveRegion="polite"
          style={{ flex: 1, fontFamily: fontFamily.semibold }}
        >
          {title}
        </Text>
        <MonthButton
          label="Mes anterior"
          icon={ArrowLeftIcon}
          disabled={false}
          onPress={() => setShown(monthFrom({ day: shown, months: -1 }))}
        />
        <MonthButton
          label="Mes siguiente"
          icon={ArrowRightIcon}
          disabled={monthFrom({ day: shown, months: 1 }) > today}
          onPress={() => setShown(monthFrom({ day: shown, months: 1 }))}
        />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 2 }}>
        {weekDays.map((name) => (
          <View key={name} style={cell} {...decorative}>
            <Text variant="caption" tone="secondary" maxFontSizeMultiplier={largestCellScale}>
              {name}
            </Text>
          </View>
        ))}
        {weekDays.slice(0, blanks).map((name) => (
          <View key={`blank-${name}`} style={cell} />
        ))}
        {days.map(({ day: each, number }) => (
          <View key={each} style={cell}>
            <DayButton
              day={each}
              number={number}
              selected={each === day}
              isToday={each === today}
              disabled={each > today}
              onPress={() => onChoose(each)}
            />
          </View>
        ))}
      </View>
    </View>
  );
};
