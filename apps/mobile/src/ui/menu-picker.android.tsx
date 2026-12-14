import { DropdownMenu, DropdownMenuItem, Host, Text, TextButton } from "@expo/ui/jetpack-compose";
import { Array as Arr, Option } from "effect";
import { semantics, testID as testTag } from "@expo/ui/jetpack-compose/modifiers";
import { type JSX, useState } from "react";
import type { MenuPickerProps } from "./menu-picker";

export const MenuPicker = <A extends string>({
  value,
  choices,
  accessibilityLabel,
  testID,
  onSelect,
}: MenuPickerProps<A>): JSX.Element => {
  const [expanded, setExpanded] = useState(false);

  const label = Option.match(
    Arr.findFirst(choices, (choice) => choice.value === value),
    { onNone: () => "", onSome: (choice) => choice.label }
  );

  return (
    <Host matchContents>
      <DropdownMenu expanded={expanded} onDismissRequest={() => setExpanded(false)}>
        <DropdownMenu.Trigger>
          <TextButton
            onClick={() => setExpanded(true)}
            modifiers={[
              testTag(testID),
              semantics({ contentDescription: `${accessibilityLabel}: ${label}` }),
            ]}
          >
            <Text>{`${label} ▾`}</Text>
          </TextButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Items>
          {choices.map((choice) => (
            <DropdownMenuItem
              key={choice.value}
              onClick={() => {
                setExpanded(false);
                onSelect(choice.value);
              }}
            >
              <DropdownMenuItem.Text>
                <Text>{choice.label}</Text>
              </DropdownMenuItem.Text>
            </DropdownMenuItem>
          ))}
        </DropdownMenu.Items>
      </DropdownMenu>
    </Host>
  );
};
