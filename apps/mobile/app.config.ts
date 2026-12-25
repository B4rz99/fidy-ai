import type { ExpoConfig } from "expo/config";
import { CodeGenerator, withAppBuildGradle, withMainActivity } from "expo/config-plugins";

export const appIds = { ios: "com.obarbozaa.Fidy", android: "com.obarbozaa.fidy" } as const;

const hideRecentsPreviewKotlin = `    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      setRecentsScreenshotEnabled(false)
    } else {
      window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
    }`;

const reportFrontKotlin = `  private var isTopResumed = true

  private fun reportFront() {
    reactHost?.currentReactContext?.takeIf { it.hasActiveReactInstance() }
      ?.emitDeviceEvent("activityFrontChanged", isTopResumed || isInMultiWindowMode)
  }

  override fun onTopResumedActivityChanged(isTopResumedActivity: Boolean) {
    super.onTopResumedActivityChanged(isTopResumedActivity)
    isTopResumed = isTopResumedActivity
    reportFront()
  }

  override fun onMultiWindowModeChanged(
    isInMultiWindowMode: Boolean,
    newConfig: android.content.res.Configuration
  ) {
    super.onMultiWindowModeChanged(isInMultiWindowMode, newConfig)
    reportFront()
  }`;

const insertAfter =
  (tag: string, anchor: RegExp, newSrc: string) =>
  (src: string): string =>
    CodeGenerator.mergeContents({ tag, src, newSrc, anchor, offset: 1, comment: "//" }).contents;

const insertHideRecentsPreview = insertAfter(
  "hide-recents-preview",
  /super\.onCreate\(/u,
  hideRecentsPreviewKotlin
);

const insertReportFront = insertAfter("report-front", /class MainActivity/u, reportFrontKotlin);

const withFidyActivity = (config: ExpoConfig): ExpoConfig =>
  withMainActivity(config, (activity) => ({
    ...activity,
    modResults: {
      ...activity.modResults,
      contents: insertReportFront(insertHideRecentsPreview(activity.modResults.contents)),
    },
  }));

const insertBiometricLibrary = insertAfter(
  "biometric-library",
  /^dependencies \{/mu,
  '    implementation("androidx.biometric:biometric:1.4.0")'
);

const withBiometricLibrary = (config: ExpoConfig): ExpoConfig =>
  withAppBuildGradle(config, (gradle) => ({
    ...gradle,
    modResults: {
      ...gradle.modResults,
      contents: insertBiometricLibrary(gradle.modResults.contents),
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
    [
      "expo-local-authentication",
      { faceIDPermission: "Fidy usa Face ID para desbloquear la app." },
    ],
  ],
  extra: { apiOrigin: "https://api.fidyapp.com" },
};

export default (): ExpoConfig => withBiometricLibrary(withFidyActivity(config));
