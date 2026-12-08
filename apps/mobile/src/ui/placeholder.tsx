import type { JSX } from "react";
import { View } from "react-native";
import { Text } from "./text";
import { usePalette } from "./theme";
import { spacing } from "./tokens";

export const Placeholder = ({
  title,
  detail,
}: Readonly<{ title: string; detail: string }>): JSX.Element => {
  const palette = usePalette();

  return (
    <View
      style={{
        flex: 1,
        justifyContent: "center",
        gap: spacing.sm,
        padding: spacing.md,
        backgroundColor: palette.canvas,
      }}
    >
      <Text variant="screenTitle" tone="primary" accessibilityRole="header">
        {title}
      </Text>
      <Text variant="body" tone="secondary">
        {detail}
      </Text>
    </View>
  );
};
