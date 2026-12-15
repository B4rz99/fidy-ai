import { Host, Picker } from "@expo/ui";
import { Array as Arr, Option } from "effect";
import type { JSX } from "react";

export type MenuChoice<A extends string> = Readonly<{ value: A; label: string }>;

export type MenuPickerProps<A extends string> = Readonly<{
  value: A;
  choices: ReadonlyArray<MenuChoice<A>>;
  accessibilityLabel: string;
  testID: string;
  onSelect: (value: A) => void;
}>;

export const MenuPicker = <A extends string>({
  value,
  choices,
  accessibilityLabel,
  testID,
  onSelect,
}: MenuPickerProps<A>): JSX.Element => (
  <Host matchContents>
    <Picker
      appearance="menu"
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      selectedValue={value}
      onValueChange={(picked) =>
        Option.map(
          Arr.findFirst(choices, (choice) => choice.value === picked),
          (choice) => onSelect(choice.value)
        )
      }
    >
      {choices.map((choice) => (
        <Picker.Item key={choice.value} label={choice.label} value={choice.value} />
      ))}
    </Picker>
  </Host>
);
