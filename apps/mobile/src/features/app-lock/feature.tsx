import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { Effect, Option } from "effect";
import { Atom } from "effect/reactivity";
import type { JSX, ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { run } from "@/native/app-runtime";
import type { AppLockState } from "./contract";
import { AppLockModel, appLockAtom, lockedAtAtom } from "./model";
import { Cover, LockScreen, OfferScreen, SettingsScreen } from "./screen";

const withModel = <A, E>(
  use: (model: AppLockModel["Service"]) => Effect.Effect<A, E>
): Effect.Effect<A, E, AppLockModel> => AppLockModel.pipe(Effect.service, Effect.flatMap(use));

const unlock = (): void => run(withModel((model) => model.unlock));

const answerOffer = (accepted: boolean): void =>
  run(withModel((model) => model.answerOffer(accepted)));

const changeUnlock = (enabled: boolean): void =>
  run(withModel((model) => model.setUnlock(enabled)));

const logout = (): void => run(withModel((model) => model.logout).pipe(Effect.ignore));

const unlockOnLockAtom = Atom.make((get): void => {
  if (Option.isSome(get(lockedAtAtom))) unlock();
});

const settingsNoticeAtom = Atom.make((get): void => {
  get.addFinalizer(() => run(withModel((model) => model.dismissNotice)));
});

const Front = ({ state }: Readonly<{ state: AppLockState }>): JSX.Element => {
  if (state.covered) return <Cover />;

  if (state.screen === "Lock") {
    return <LockScreen state={state} onUnlock={unlock} onLogout={logout} />;
  }

  return <OfferScreen state={state} onAnswer={answerOffer} />;
};

export const AppLockFeature = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element => {
  const state = useAtomValue(appLockAtom);
  const hidden = state.covered || state.screen !== "None";

  useAtomMount(unlockOnLockAtom);

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{ flex: 1 }}
        accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      >
        {children}
      </View>
      {hidden ? (
        <View style={StyleSheet.absoluteFill}>
          <Front state={state} />
        </View>
      ) : null}
    </View>
  );
};

export const SettingsFeature = (): JSX.Element => {
  const state = useAtomValue(appLockAtom);

  useAtomMount(settingsNoticeAtom);

  return <SettingsScreen state={state} onChangeUnlock={changeUnlock} onLogout={logout} />;
};
