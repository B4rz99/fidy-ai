import type { ComponentProps, JSX } from "react";
import type { TextProps } from "react-native";
import { Control } from "./control";
import { Text } from "./text";
import { usePalette } from "./theme";
import { control, largestFontScale, rounded, spacing } from "./tokens";

export const pressedOpacity = 0.6;

const linkHitSlop = {
  top: spacing.sm + spacing.xs,
  bottom: spacing.sm + spacing.xs,
  left: spacing.sm,
  right: spacing.sm,
} as const;

type ButtonKind = "primary" | "outline";

const buttonFill = (
  palette: ReturnType<typeof usePalette>,
  kind: ButtonKind,
  pressed: boolean
): string => {
  if (kind === "primary") return pressed ? palette.primaryPressed : palette.primary;

  return pressed ? palette.secondaryPressed : "transparent";
};

const buttonBorder = (
  palette: ReturnType<typeof usePalette>,
  kind: ButtonKind,
  pressed: boolean
): string => {
  if (kind === "outline") return palette.borderControl;

  return pressed ? palette.primaryPressedBorder : palette.primaryBorder;
};

export const Button = ({
  label,
  kind,
  ...props
}: Readonly<
  { label: string; kind: ButtonKind } & Pick<
    ComponentProps<typeof Control>,
    "testID" | "onPress" | "onLayout"
  >
>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      {...props}
      accessibilityRole="button"
      style={({ pressed }) => ({
        minHeight: control.minimumHeight + spacing.xs,
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.sm,
        borderRadius: rounded.control,
        borderWidth: 1,
        borderColor: buttonBorder(palette, kind, pressed),
        backgroundColor: buttonFill(palette, kind, pressed),
      })}
    >
      <Text
        variant="label"
        tone="primary"
        style={[{ textAlign: "center" }, kind === "primary" ? { color: palette.onPrimary } : null]}
      >
        {label}
      </Text>
    </Control>
  );
};

export const Link = ({
  children,
  maxFontSizeMultiplier = largestFontScale.label,
  ...props
}: Readonly<
  Omit<ComponentProps<typeof Control>, "style" | "hitSlop" | "accessibilityRole"> &
    Pick<TextProps, "maxFontSizeMultiplier"> & {
      children: string;
      accessibilityRole: "link" | "button";
    }
>): JSX.Element => (
  <Control
    {...props}
    hitSlop={linkHitSlop}
    style={({ pressed }) => ({ justifyContent: "center", opacity: pressed ? pressedOpacity : 1 })}
  >
    <Text
      variant="label"
      tone="primary"
      maxFontSizeMultiplier={maxFontSizeMultiplier}
      style={{ textAlign: "center", textDecorationLine: "underline" }}
    >
      {children}
    </Text>
  </Control>
);
