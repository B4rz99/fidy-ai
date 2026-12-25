import type { JSX } from "react";
import { BackHandler, Modal, StyleSheet, View } from "react-native";
import type { OverScreensProps } from "./over-screens";

export const OverScreens = ({ children }: OverScreensProps): JSX.Element => (
  <>
    <View style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants">
      {children}
    </View>
    <Modal
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => BackHandler.exitApp()}
    >
      {children}
    </Modal>
  </>
);
