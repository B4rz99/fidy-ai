import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { Effect, Match } from "effect";
import { Atom } from "effect/reactivity";
import type { JSX, ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { run } from "@/native/app-runtime";
import type { AppLockState } from "./contract";
import { AppLockModel, appLockAtom } from "./model";
import { Cover, LockScreen, OfferScreen, SettingsScreen } from "./screen";

const withModel = <A, E>(
  use: (model: AppLockModel["Service"]) => Effect.Effect<A, E>
): Effect.Effect<A, E, AppLockModel> => AppLockModel.pipe(Effect.service, Effect.flatMap(use));

const unlock = (): void => run(withModel((model) => model.unlock));

const answerOffer = (accepted: boolean): void =>
  run(withModel((model) => model.answerOffer(accepted)));

const changeProtection = (enabled: boolean): void =>
  run(withModel((model) => model.setProtection(enabled)));

const logout = (): void => run(withModel((model) => model.logout).pipe(Effect.ignore));

const settingsAtom = Atom.make((get): void => {
  get.addFinalizer(() => run(withModel((model) => model.dismissNotice)));
});

const Overlay = ({ state }: Readonly<{ state: AppLockState }>): JSX.Element => {
  if (state.cover !== "None") return <Cover opening={state.cover === "Opening"} />;

  return Match.value(state.screen).pipe(
    Match.when("Lock", () => <LockScreen state={state} onUnlock={unlock} onLogout={logout} />),
    Match.when("Offer", () => <OfferScreen state={state} onAnswer={answerOffer} />),
    Match.when("None", () => <></>),
    Match.exhaustive
  );
};

export const AppLockFeature = ({ children }: Readonly<{ children: ReactNode }>): JSX.Element => {
  const state = useAtomValue(appLockAtom);
  const hidden = state.cover !== "None" || state.screen !== "None";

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
          <Overlay state={state} />
        </View>
      ) : null}
    </View>
  );
};

export const SettingsFeature = (): JSX.Element => {
  useAtomMount(settingsAtom);

  return (
    <SettingsScreen
      state={useAtomValue(appLockAtom)}
      onChangeProtection={changeProtection}
      onLogout={logout}
    />
  );
};
