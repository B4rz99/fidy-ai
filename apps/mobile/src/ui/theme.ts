import { useColorScheme } from "react-native";
import { type Palette, palettes } from "./tokens";

export const usePalette = (): Palette => palettes[useColorScheme() === "dark" ? "dark" : "light"];
