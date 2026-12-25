import type { ExpoConfig } from "expo/config";
import { CodeGenerator, withMainActivity } from "expo/config-plugins";

export const appIds = { ios: "com.obarbozaa.Fidy", android: "com.obarbozaa.fidy" } as const;

const hideRecentsPreview = `    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      setRecentsScreenshotEnabled(false)
    } else {
      window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
    }`;

const withoutRecentsPreview = (config: ExpoConfig): ExpoConfig =>
  withMainActivity(config, (activity) => ({
    ...activity,
    modResults: {
      ...activity.modResults,
      contents: CodeGenerator.mergeContents({
        tag: "hide-recents-preview",
        src: activity.modResults.contents,
        newSrc: hideRecentsPreview,
        anchor: /super\.onCreate\(/u,
        offset: 1,
        comment: "//",
      }).contents,
    },
  }));

const config: ExpoConfig = {
  name: "Fidy",
  slug: "fidy",
  scheme: "fidy",
  version: "0.0.0",
  orientation: "portrait",
  userInterfaceStyle: "automatic",
  backgroundColor: "#FFFAF6",
  ios: {
    bundleIdentifier: appIds.ios,
    supportsTablet: false,
    usesAppleSignIn: true,
    infoPlist: { CFBundleDevelopmentRegion: "es", CFBundleLocalizations: ["es"] },
  },
  android: { package: appIds.android },
  plugins: [
    "expo-router",
    "expo-secure-store",
    "expo-font",
    "expo-apple-authentication",
    ["expo-local-authentication", { faceIDPermission: "Fidy usa Face ID para abrir tu cuenta." }],
  ],
  extra: { apiOrigin: "https://api.fidyapp.com" },
};

export default (): ExpoConfig => withoutRecentsPreview(config);
