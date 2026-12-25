import { useAtomValue } from "@effect/atom-react";
import { Effect, type Option } from "effect";
import { type JSX, type ReactNode, useState } from "react";
import { View } from "react-native";
import { signedInAtom } from "@/features/authentication/model";
import { run } from "@/native/app-runtime";
import { OverScreens } from "@/ui/over-screens";
import { ScreensOverlaid } from "@/ui/screens-overlaid";
import { type AppLockState, type RootScreen, holdCover, overlayOf } from "./contract";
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

const useHeldLock = (rootInView: Option.Option<RootScreen>): AppLockState => {
  const rootDue = useAtomValue(signedInAtom) ? "app" : "login";
  const [wasOverlaid, setWasOverlaid] = useState(false);

  const state = holdCover({
    state: useAtomValue(appLockAtom),
    wasOverlaid,
    rootInView,
    rootDue,
  });

  const overlaid = overlayOf(state) !== "None";

  if (overlaid !== wasOverlaid) setWasOverlaid(overlaid);

  return state;
};

export const AppLockFeature = ({
  rootInView,
  children,
}: Readonly<{ rootInView: Option.Option<RootScreen>; children: ReactNode }>): JSX.Element => {
  const state = useHeldLock(rootInView);
  const shown = overlayOf(state);
  const overlaid = shown !== "None";

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }} accessibilityElementsHidden={overlaid}>
        <ScreensOverlaid value={overlaid}>{children}</ScreensOverlaid>
      </View>
      {shown === "None" ? null : (
        <OverScreens>
          <Overlay
            shown={shown}
            state={state}
            onAnswer={answerOffer}
            onUnlock={unlock}
            onLogout={logout}
          />
        </OverScreens>
      )}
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
