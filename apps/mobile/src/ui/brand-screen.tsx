import { Predicate } from "effect";
import type { JSX, ReactNode } from "react";
import {
  AccessibilityInfo,
  Image,
  type LayoutChangeEvent,
  Platform,
  ScrollView,
  View,
} from "react-native";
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
        accessible={Platform.OS === "ios"}
        accessibilityRole="image"
        accessibilityLabel="Fidy"
        style={{ ...logoSize, borderRadius: rounded.control }}
      />
      {children}
    </ScrollView>
  );
};

const descenderRoom = { paddingBottom: spacing.xs, marginBottom: -spacing.xs } as const;

const heading = {
  variant: "screenTitle",
  tone: "primary",
  accessibilityRole: "header",
  style: descenderRoom,
} as const;

export const Heading = ({ title }: Readonly<{ title: string }>): JSX.Element => (
  <Text {...heading}>{title}</Text>
);

const takeReaderFocus = ({ currentTarget }: LayoutChangeEvent): void => {
  if (!Predicate.isNumber(currentTarget)) {
    AccessibilityInfo.sendAccessibilityEvent(currentTarget, "focus");
  }
};

export const EntryHeading = ({ title }: Readonly<{ title: string }>): JSX.Element => (
  <Text {...heading} onLayout={takeReaderFocus}>
    {title}
  </Text>
);

export const Footer = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element => (
  <View style={{ marginTop: "auto", alignItems: "center", paddingTop: spacing.lg }}>
    {children}
  </View>
);

export const Mascot = (): JSX.Element => (
  <View style={{ alignItems: "center", paddingVertical: spacing.sm }}>
    <Image source={mascot} {...decorative} style={{ width: mascotSize, height: mascotSize }} />
  </View>
);
