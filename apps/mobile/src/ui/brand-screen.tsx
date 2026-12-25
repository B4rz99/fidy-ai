import type { JSX, ReactNode, RefCallback } from "react";
import { AccessibilityInfo, type HostInstance, Image, ScrollView, View } from "react-native";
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

const heading = { variant: "screenTitle", tone: "primary", accessibilityRole: "header" } as const;

export const Heading = ({ title }: Readonly<{ title: string }>): JSX.Element => (
  <Text {...heading}>{title}</Text>
);

const takeReaderFocus: RefCallback<HostInstance> = (appeared) => {
  if (appeared !== null) AccessibilityInfo.sendAccessibilityEvent(appeared, "focus");
};

export const EntryHeading = ({ title }: Readonly<{ title: string }>): JSX.Element => (
  <Text {...heading} ref={takeReaderFocus}>
    {title}
  </Text>
);

export const Mascot = (): JSX.Element => (
  <View style={{ alignItems: "center", paddingVertical: spacing.sm }}>
    <Image source={mascot} {...decorative} style={{ width: mascotSize, height: mascotSize }} />
  </View>
);
