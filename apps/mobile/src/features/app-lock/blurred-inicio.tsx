import type { JSX } from "react";
import { Image, StyleSheet, useColorScheme } from "react-native";
import { decorative } from "@/ui/decorative";
import { inicioPicture } from "./inicio-picture";

export const BlurredInicio = (): JSX.Element => (
  <Image
    source={inicioPicture[useColorScheme() === "dark" ? "dark" : "light"]}
    {...decorative}
    fadeDuration={0}
    resizeMode="stretch"
    style={[StyleSheet.absoluteFill, { width: "100%", height: "100%" }]}
  />
);
