import type { JSX, ReactNode } from "react";
import { StyleSheet, View } from "react-native";

export type OverScreensProps = Readonly<{ children: ReactNode }>;

export const OverScreens = ({ children }: OverScreensProps): JSX.Element => (
  <View style={StyleSheet.absoluteFill}>{children}</View>
);
