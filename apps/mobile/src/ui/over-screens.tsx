import type { JSX, ReactNode } from "react";
import { StyleSheet, View } from "react-native";

export type OverScreensProps = Readonly<{ visible: boolean; children: ReactNode }>;

export const OverScreens = ({ visible, children }: OverScreensProps): JSX.Element => (
  <View
    style={[StyleSheet.absoluteFill, { opacity: visible ? 1 : 0 }]}
    pointerEvents={visible ? "auto" : "none"}
    accessibilityElementsHidden={!visible}
  >
    {children}
  </View>
);
