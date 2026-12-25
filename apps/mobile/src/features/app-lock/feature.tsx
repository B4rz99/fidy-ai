import { useAtomValue } from "@effect/atom-react";
import { Effect } from "effect";
import type { JSX, ReactNode } from "react";
import { View } from "react-native";
import { run } from "@/native/app-runtime";
import { OverScreens } from "@/ui/over-screens";
import { AppLockModel, appLockAtom } from "./model";
import { Cover, EntryScreen, SettingsScreen } from "./screen";

const withModel = <A, E>(
  use: (model: AppLockModel["Service"]) => Effect.Effect<A, E>
): Effect.Effect<A, E, AppLockModel> => AppLockModel.pipe(Effect.service, Effect.flatMap(use));

const unlock = (): void => run(withModel((model) => model.unlock));

const declineOffer = (): void => run(withModel((model) => model.declineOffer));

const changeProtection = (enabled: boolean): void =>
  run(withModel((model) => model.setProtection(enabled)));

const logout = (): void => run(withModel((model) => model.logout).pipe(Effect.ignore));

export const AppLockFeature = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element => {
  const state = useAtomValue(appLockAtom);

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }} accessibilityElementsHidden={state.covered}>
        {state.screen === "App" ? (
          children
        ) : (
          <EntryScreen
            screen={state.screen}
            state={state}
            onAccept={() => changeProtection(true)}
            onDecline={declineOffer}
            onUnlock={unlock}
            onLogout={logout}
          />
        )}
      </View>
      <OverScreens visible={state.covered}>
        <Cover />
      </OverScreens>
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
