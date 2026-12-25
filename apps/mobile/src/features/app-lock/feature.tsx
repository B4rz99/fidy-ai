import { useAtomValue } from "@effect/atom-react";
import { Effect } from "effect";
import type { JSX, ReactNode, RefCallback } from "react";
import { BackHandler, Platform, StyleSheet, View } from "react-native";
import { run } from "@/native/app-runtime";
import { AppLockModel, appLockAtom } from "./model";
import { Overlay, SettingsScreen } from "./screen";

const withModel = <A, E>(
  use: (model: AppLockModel["Service"]) => Effect.Effect<A, E>
): Effect.Effect<A, E, AppLockModel> => AppLockModel.pipe(Effect.service, Effect.flatMap(use));

const unlock = (): void => run(withModel((model) => model.unlock));

const answerOffer = (accepted: boolean): void =>
  run(withModel((model) => model.answerOffer(accepted)));

const changeProtection = (enabled: boolean): void =>
  run(withModel((model) => model.setProtection(enabled)));

const logout = (): void => run(withModel((model) => model.logout).pipe(Effect.ignore));

const leaveOnBack: RefCallback<unknown> = () => {
  const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
    BackHandler.exitApp();

    return true;
  });

  return () => subscription.remove();
};

export const AppLockFeature = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element => {
  const state = useAtomValue(appLockAtom);
  const covered = state.cover !== "None" || state.screen !== "None";
  const withinKeyboardReach = Platform.OS === "android" && covered && state.cover !== "Away";

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{ flex: 1, display: withinKeyboardReach ? "none" : "flex" }}
        accessibilityElementsHidden={covered}
        importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
      >
        {children}
      </View>
      {covered ? (
        <View ref={leaveOnBack} style={StyleSheet.absoluteFill}>
          <Overlay state={state} onAnswer={answerOffer} onUnlock={unlock} onLogout={logout} />
        </View>
      ) : null}
    </View>
  );
};

export const SettingsFeature = (): JSX.Element => (
  <SettingsScreen
    state={useAtomValue(appLockAtom)}
    onChangeProtection={changeProtection}
    onLogout={logout}
  />
);
