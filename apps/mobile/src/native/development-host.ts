import { Platform } from "react-native";

export const developmentHost = Platform.OS === "android" ? "10.0.2.2" : "127.0.0.1";
