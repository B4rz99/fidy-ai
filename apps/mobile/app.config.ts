import type { ExpoConfig } from "expo/config";

export const appIds = { ios: "com.obarbozaa.Fidy", android: "com.obarbozaa.fidy" } as const;

export default (): ExpoConfig => ({
  name: "Fidy",
  slug: "fidy",
  scheme: "fidy",
  version: "0.0.0",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  backgroundColor: "#FFFAF6",
  ios: { bundleIdentifier: appIds.ios, supportsTablet: false, usesAppleSignIn: true },
  android: { package: appIds.android },
  plugins: ["expo-router", "expo-secure-store", "expo-font", "expo-apple-authentication"],
  extra: { apiOrigin: "https://api.fidyapp.com" },
});
