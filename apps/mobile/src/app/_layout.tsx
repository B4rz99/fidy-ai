import { useAtomValue } from "@effect/atom-react";
import { Poppins_400Regular } from "@expo-google-fonts/poppins/400Regular";
import { Poppins_600SemiBold } from "@expo-google-fonts/poppins/600SemiBold";
import { useFonts } from "expo-font";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { Effect, Option } from "effect";
import { type JSX, useState } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import type { RootScreen } from "@/features/app-lock/contract";
import { AppLockFeature } from "@/features/app-lock/feature";
import { observeRoute, run } from "@/native/app-runtime";
import { loggedInThisRunAtom, signedInAtom } from "@/features/authentication/model";
import { AppProvider } from "@/native/provider";
import { Ajustes } from "@/navigation/routes";
import { usePalette } from "@/ui/theme";

const observeSettings = (): void => observeRoute(Ajustes.make({}));

const splash = <A,>(step: () => Promise<A>): Effect.Effect<void> =>
  Effect.tryPromise(step).pipe(
    Effect.catch((cause) => Effect.logWarning("The splash screen did not respond", cause)),
    Effect.asVoid
  );

run(splash(() => SplashScreen.preventAutoHideAsync()));

const revealApp = (): void => run(splash(() => SplashScreen.hideAsync()));

type StackListeners = Readonly<{
  transitionEnd: (event: Readonly<{ data: Readonly<{ closing: boolean }> }>) => void;
}>;

const AppStack = ({
  onRootInView,
}: Readonly<{ onRootInView: (root: RootScreen) => void }>): JSX.Element => {
  const signedIn = useAtomValue(signedInAtom);
  const loggedInThisRun = useAtomValue(loggedInThisRunAtom);
  const palette = usePalette();

  const reports = (root: RootScreen): StackListeners => ({
    transitionEnd: ({ data }): void => {
      if (!data.closing) onRootInView(root);
    },
  });

  return (
    <Stack
      screenOptions={{ headerShown: false, contentStyle: { backgroundColor: palette.canvas } }}
    >
      <Stack.Protected guard={signedIn}>
        <Stack.Screen
          name="(tabs)"
          listeners={reports("app")}
          options={{ animation: loggedInThisRun ? "default" : "none" }}
        />
        <Stack.Screen
          name="ajustes"
          listeners={{ focus: observeSettings }}
          options={{
            headerShown: true,
            title: "",
            headerBackTitle: "Inicio",
            headerBackButtonDisplayMode: "minimal",
            headerShadowVisible: false,
            headerTintColor: palette.text,
            headerStyle: { backgroundColor: palette.canvas },
          }}
        />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="login" listeners={reports("login")} />
      </Stack.Protected>
    </Stack>
  );
};

export default function RootLayout(): JSX.Element {
  const [loaded] = useFonts({ Poppins_400Regular, Poppins_600SemiBold });
  const palette = usePalette();
  const [rootInView, setRootInView] = useState(Option.none<RootScreen>());

  return loaded ? (
    <GestureHandlerRootView
      style={{ flex: 1, backgroundColor: palette.canvas }}
      onLayout={revealApp}
    >
      <AppProvider>
        <StatusBar style="auto" />
        <AppLockFeature rootInView={rootInView}>
          <AppStack onRootInView={(root) => setRootInView(Option.some(root))} />
        </AppLockFeature>
      </AppProvider>
    </GestureHandlerRootView>
  ) : (
    <></>
  );
}
