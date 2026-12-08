import type { ExpoConfig } from "expo/config";

export default (): ExpoConfig => ({
  name: "Fidy",
  slug: "fidy",
  scheme: "fidy",
  version: "0.0.0",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  backgroundColor: "#FFFAF6",
  ios: { bundleIdentifier: "com.obarbozaa.Fidy", supportsTablet: false },
  android: { package: "com.obarbozaa.fidy" },
  plugins: ["expo-router", "expo-secure-store", "expo-font"],
  extra: { apiOrigin: "https://api.fidyapp.com" },
});
