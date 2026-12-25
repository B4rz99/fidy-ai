import type { JSX } from "react";
import { BackHandler, Modal, StyleSheet, View } from "react-native";
import { useSafeAreaFrame } from "react-native-safe-area-context";
import { Mascot, Screen } from "./brand-screen";
import type { OverScreensProps } from "./over-screens";

export const OverScreens = ({ children }: OverScreensProps): JSX.Element => (
  <>
    <View style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants">
      <Screen id="under-overlay">
        <Mascot />
      </Screen>
    </View>
    <Modal
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => BackHandler.exitApp()}
    >
      <View style={{ flex: 1, minHeight: useSafeAreaFrame().height }}>{children}</View>
    </Modal>
  </>
);
