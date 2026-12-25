import type { JSX, RefCallback } from "react";
import { BackHandler, View, type ViewProps } from "react-native";

const leaveOnBack: RefCallback<unknown> = () => {
  const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
    BackHandler.exitApp();

    return true;
  });

  return () => subscription.remove();
};

export const LeavesOnBack = (props: Readonly<Omit<ViewProps, "ref">>): JSX.Element => (
  <View {...props} ref={leaveOnBack} />
);
