import { Effect, Option, Predicate } from "effect";
import { NativeTabs, type NativeTabsProps } from "expo-router/native-tabs";
import type { JSX } from "react";
import { Platform } from "react-native";
import { DashboardModel } from "@/features/dashboard/model";
import { Navigator } from "@/navigation/navigator";
import { type AppRoute, routeAt, tabs } from "@/navigation/routes";
import { run } from "@/native/app-runtime";
import { usePalette } from "@/ui/theme";
import { fontFamily } from "@/ui/tokens";

const segmentOf = (pathname: string): string => (pathname === "/" ? "index" : pathname.slice(1));

const pathnameOf = (segment: string): string => (segment === "index" ? "/" : `/${segment}`);

const observeRoute = (route: AppRoute): void =>
  Navigator.pipe(
    Effect.service,
    Effect.flatMap((navigator) => navigator.observe(route)),
    run
  );

const loadInicio = (): void =>
  DashboardModel.pipe(
    Effect.service,
    Effect.flatMap((dashboard) => dashboard.ensureLoaded),
    run
  );

const focusRoute = (route: AppRoute): void => {
  observeRoute(route);

  if (Predicate.isTagged(route, "inicio")) loadInicio();
};

const observeFocus: NonNullable<NativeTabsProps["screenListeners"]> = ({ route }) => ({
  focus: () =>
    Option.map(routeAt({ pathname: pathnameOf(route.name), params: route.params }), focusRoute),
});

export default function TabsLayout(): JSX.Element {
  const palette = usePalette();

  return (
    <NativeTabs
      tintColor={palette.text}
      labelStyle={{
        fontFamily: fontFamily.regular,
        ...Platform.select({ android: { fontSize: 10 } }),
      }}
      backgroundColor={palette.canvas}
      indicatorColor={palette.secondaryPressed}
      labelVisibilityMode="labeled"
      screenListeners={observeFocus}
    >
      {tabs.map((tab) => (
        <NativeTabs.Trigger key={tab.name} name={segmentOf(tab.pathname)}>
          <NativeTabs.Trigger.Label hidden={tab.hiddenLabel}>{tab.label}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={tab.symbol} md={tab.material} />
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
}
