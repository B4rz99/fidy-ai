import type { JSX, ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import Animated, { Easing, FadeIn, Keyframe, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { screenPadding } from "./brand-screen";
import { Link } from "./button";
import { Cover } from "./cover";
import { Text } from "./text";
import { usePalette } from "./theme";
import { rounded, spacing } from "./tokens";

const fadeDuration = 150;

const popDuration = 200;

const popStartScale = 0.96;

const popCurveStart = 0.23;

const popCurveEnd = 0.32;

const fadeIn = FadeIn.duration(fadeDuration);

const popIn = new Keyframe({
  0: { opacity: 0, transform: [{ scale: popStartScale }] },
  100: {
    opacity: 1,
    transform: [{ scale: 1 }],
    easing: Easing.bezier(popCurveStart, 1, popCurveEnd, 1),
  },
})
  .duration(popDuration)
  .reduceMotion(ReduceMotion.System);

const scrim = "rgba(0, 0, 0, 0.45)";

type PopupProps = Readonly<{ title: string; onClose: () => void; children: ReactNode }>;

const Dialog = ({ title, onClose, children }: PopupProps): JSX.Element => {
  const palette = usePalette();
  const insets = useSafeAreaInsets();

  return (
    <Animated.View
      entering={popIn}
      accessibilityViewIsModal
      onAccessibilityEscape={onClose}
      style={{
        flexShrink: 1,
        gap: spacing.md,
        marginTop: insets.top + spacing.md,
        marginBottom: insets.bottom + spacing.md,
        padding: screenPadding,
        borderRadius: rounded.card,
        backgroundColor: palette.surface,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
        <Text variant="sectionTitle" tone="primary" accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </Text>
        <Link accessibilityRole="button" onPress={onClose}>
          Listo
        </Link>
      </View>
      <ScrollView
        style={{ flexGrow: 0, margin: -spacing.xs }}
        contentContainerStyle={{ padding: spacing.xs }}
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical={false}
      >
        {children}
      </ScrollView>
    </Animated.View>
  );
};

export const Popup = ({
  covered,
  ...dialog
}: PopupProps & Readonly<{ covered: boolean }>): JSX.Element => (
  <Modal transparent statusBarTranslucent navigationBarTranslucent onRequestClose={dialog.onClose}>
    <Animated.View
      entering={fadeIn}
      style={[StyleSheet.absoluteFill, { backgroundColor: scrim }]}
    />
    <KeyboardAvoidingView
      behavior="padding"
      style={{ flex: 1, justifyContent: "center", paddingHorizontal: screenPadding }}
    >
      <Pressable accessible={false} onPress={dialog.onClose} style={StyleSheet.absoluteFill} />
      <Dialog {...dialog} />
    </KeyboardAvoidingView>
    {Platform.OS === "ios" ? <Cover visible={covered} /> : null}
  </Modal>
);
