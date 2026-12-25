import type { JSX } from "react";
import { Control } from "./control";
import { Text } from "./text";
import { usePalette } from "./theme";
import { control, rounded, spacing } from "./tokens";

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
  onPress,
}: Readonly<{ label: string; kind: ButtonKind; onPress: () => void }>): JSX.Element => {
  const palette = usePalette();

  return (
    <Control
      accessibilityRole="button"
      onPress={onPress}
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
  accessibilityRole,
  onPress,
}: Readonly<{
  children: string;
  accessibilityRole: "link" | "button";
  onPress: () => void;
}>): JSX.Element => (
  <Control
    accessibilityRole={accessibilityRole}
    onPress={onPress}
    hitSlop={linkHitSlop}
    style={({ pressed }) => ({ justifyContent: "center", opacity: pressed ? pressedOpacity : 1 })}
  >
    <Text
      variant="label"
      tone="primary"
      style={{ textAlign: "center", textDecorationLine: "underline" }}
    >
      {children}
    </Text>
  </Control>
);
