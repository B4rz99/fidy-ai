import type { JSX, ReactNode } from "react";
import { Image, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import logo from "../../assets/login/fidy-logo.png";
import mascot from "../../assets/login/mascot.png";
import { decorative } from "./decorative";
import { Text } from "./text";
import { usePalette } from "./theme";
import { rounded, spacing } from "./tokens";

const logoSize = { width: 76, height: 48 } as const;

const mascotSize = 168;

export const screenPadding = 20;

export const Screen = ({
  id,
  children,
}: Readonly<{ id: string; children: ReactNode }>): JSX.Element => {
  const palette = usePalette();
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      testID={id}
      style={{ flex: 1, backgroundColor: palette.canvas }}
      contentContainerStyle={{
        flexGrow: 1,
        gap: spacing.md,
        paddingTop: insets.top + spacing.md,
        paddingBottom: insets.bottom + spacing.lg,
        paddingHorizontal: screenPadding,
      }}
    >
      <Image
        source={logo}
        accessible
        accessibilityRole="image"
        accessibilityLabel="Fidy"
        style={{ ...logoSize, borderRadius: rounded.control }}
      />
      {children}
    </ScrollView>
  );
};

export const Heading = ({ title }: Readonly<{ title: string }>): JSX.Element => (
  <Text variant="screenTitle" tone="primary" accessibilityRole="header">
    {title}
  </Text>
);

export const Mascot = (): JSX.Element => (
  <View style={{ alignItems: "center", paddingVertical: spacing.sm }}>
    <Image source={mascot} {...decorative} style={{ width: mascotSize, height: mascotSize }} />
  </View>
);
