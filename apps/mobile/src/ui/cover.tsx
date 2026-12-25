import type { JSX } from "react";
import { StyleSheet, View } from "react-native";
import { Mascot, Screen } from "./brand-screen";

export type CoverProps = Readonly<{ visible: boolean }>;

export const Cover = ({ visible }: CoverProps): JSX.Element => (
  <View
    style={[StyleSheet.absoluteFill, { opacity: visible ? 1 : 0 }]}
    pointerEvents={visible ? "auto" : "none"}
    accessibilityElementsHidden={!visible}
  >
    <Screen id="cover">
      <Mascot />
    </Screen>
  </View>
);
