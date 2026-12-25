import type { JSX } from "react";
import { Image, useColorScheme } from "react-native";
import { useSafeAreaFrame } from "react-native-safe-area-context";
import { decorative } from "@/ui/decorative";
import { inicioPicture } from "./inicio-picture";

const { size } = inicioPicture;

export const BlurredInicio = (): JSX.Element => {
  const { width, height } = useSafeAreaFrame();

  return (
    <Image
      source={inicioPicture[useColorScheme() === "dark" ? "dark" : "light"]}
      {...decorative}
      fadeDuration={0}
      resizeMode="stretch"
      style={{
        position: "absolute",
        width,
        height: Math.max(height, (width * size.height) / size.width),
      }}
    />
  );
};
