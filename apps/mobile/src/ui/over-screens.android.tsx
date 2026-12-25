import type { JSX } from "react";
import { BackHandler, Modal } from "react-native";
import type { OverScreensProps } from "./over-screens";

export const OverScreens = ({ children }: OverScreensProps): JSX.Element => (
  <Modal
    transparent
    statusBarTranslucent
    navigationBarTranslucent
    onRequestClose={() => BackHandler.exitApp()}
  >
    {children}
  </Modal>
);
