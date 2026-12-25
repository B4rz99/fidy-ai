import { Predicate } from "effect";
import { AccessibilityInfo, type LayoutChangeEvent } from "react-native";

export const takeReaderFocus = ({ currentTarget }: LayoutChangeEvent): void => {
  if (!Predicate.isNumber(currentTarget)) {
    AccessibilityInfo.sendAccessibilityEvent(currentTarget, "focus");
  }
};
