import { type JSX, useState } from "react";
import { Pressable, type PressableProps, type ViewStyle } from "react-native";
import { usePalette } from "./theme";

const focusRing = 2;

export const Control = ({
  style,
  ...props
}: Readonly<
  Omit<PressableProps, "style" | "onFocus" | "onBlur"> & {
    style: (state: Readonly<{ pressed: boolean }>) => ViewStyle;
  }
>): JSX.Element => {
  const palette = usePalette();
  const [focused, setFocused] = useState(false);

  return (
    <Pressable
      {...props}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={({ pressed }) => [
        style({ pressed }),
        focused
          ? {
              outlineColor: palette.focus,
              outlineStyle: "solid",
              outlineWidth: focusRing,
              outlineOffset: focusRing,
            }
          : null,
      ]}
    />
  );
};
