import { type JSX, type RefCallback, useCallback } from "react";
import { AccessibilityInfo, Platform, View, type ViewProps } from "react-native";

export const AnnouncedOnIos = ({
  message,
  ...props
}: Readonly<Omit<ViewProps, "ref"> & { message: string }>): JSX.Element => {
  const announce = useCallback<RefCallback<unknown>>(
    (view) => {
      if (view !== null && Platform.OS === "ios") {
        AccessibilityInfo.announceForAccessibilityWithOptions(message, { queue: true });
      }
    },
    [message]
  );

  return <View {...props} ref={announce} />;
};
