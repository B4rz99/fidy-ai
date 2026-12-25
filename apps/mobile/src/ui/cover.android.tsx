import type { JSX } from "react";
import { BackHandler, Modal, StyleSheet, View } from "react-native";
import { useSafeAreaFrame } from "react-native-safe-area-context";
import { Mascot, Screen } from "./brand-screen";
import type { CoverProps } from "./cover";

const LogoAndMascot = (): JSX.Element => (
  <Screen id="cover">
    <Mascot />
  </Screen>
);

export const Cover = ({ visible }: CoverProps): JSX.Element => (
  <>
    {visible ? (
      <View style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants">
        <LogoAndMascot />
      </View>
    ) : null}
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => BackHandler.exitApp()}
    >
      <View style={{ flex: 1, minHeight: useSafeAreaFrame().height }}>
        <LogoAndMascot />
      </View>
    </Modal>
  </>
);
