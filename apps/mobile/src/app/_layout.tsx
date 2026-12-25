import { useAtomValue } from "@effect/atom-react";
import { Poppins_400Regular } from "@expo-google-fonts/poppins/400Regular";
import { Poppins_600SemiBold } from "@expo-google-fonts/poppins/600SemiBold";
import { useFonts } from "expo-font";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { Effect } from "effect";
import type { JSX } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { AppLockFeature } from "@/features/app-lock/feature";
import { observeRoute, run } from "@/native/app-runtime";
import { signedInAtom } from "@/features/authentication/model";
import { AppProvider } from "@/native/provider";
import { Ajustes } from "@/navigation/routes";
import { startedByLoginAtom } from "@/session/owner";
import { usePalette } from "@/ui/theme";

const observeSettings = (): void => observeRoute(Ajustes.make({}));

const splash = <A,>(step: () => Promise<A>): Effect.Effect<void> =>
  Effect.tryPromise(step).pipe(
    Effect.catch((cause) => Effect.logWarning("The splash screen did not respond", cause)),
    Effect.asVoid
  );

run(splash(() => SplashScreen.preventAutoHideAsync()));

const revealApp = (): void => run(splash(() => SplashScreen.hideAsync()));

const AppStack = (): JSX.Element => {
  const signedIn = useAtomValue(signedInAtom);
  const startedByLogin = useAtomValue(startedByLoginAtom);
  const palette = usePalette();

  return (
    <Stack
      screenOptions={{ headerShown: false, contentStyle: { backgroundColor: palette.canvas } }}
    >
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" options={{ animation: startedByLogin ? "default" : "none" }} />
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
        <Stack.Screen name="login" />
      </Stack.Protected>
    </Stack>
  );
};

export default function RootLayout(): JSX.Element {
  const [loaded] = useFonts({ Poppins_400Regular, Poppins_600SemiBold });
  const palette = usePalette();

  return loaded ? (
    <GestureHandlerRootView
      style={{ flex: 1, backgroundColor: palette.canvas }}
      onLayout={revealApp}
    >
      <AppProvider>
        <StatusBar style="auto" />
        <AppLockFeature>
          <AppStack />
        </AppLockFeature>
      </AppProvider>
    </GestureHandlerRootView>
  ) : (
    <></>
  );
}
