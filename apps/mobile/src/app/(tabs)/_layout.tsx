import { Effect, Option, Schema } from "effect";
import { NativeTabs, type NativeTabsProps } from "expo-router/native-tabs";
import type { JSX } from "react";
import { Navigator } from "../../navigation/navigator";
import { type AppRoute, routeAt, tabs } from "../../navigation/routes";
import { run } from "../../native/app-runtime";
import { usePalette } from "../../ui/theme";
import { fontFamily } from "../../ui/tokens";

const segmentOf = (pathname: string): string => (pathname === "/" ? "index" : pathname.slice(1));

const pathnameOf = (segment: string): string => (segment === "index" ? "/" : `/${segment}`);

const TabParams = Schema.Struct({ category: Schema.String });

const decodeCategory = Schema.decodeUnknownOption(TabParams);

const observeRoute = (route: AppRoute): void =>
  run(Effect.flatMap(Effect.service(Navigator), (navigator) => navigator.observe(route)));

const observeFocus: NonNullable<NativeTabsProps["screenListeners"]> = ({ route }) => ({
  focus: () =>
    Option.map(
      routeAt({
        pathname: pathnameOf(route.name),
        category: Option.map(decodeCategory(route.params), ({ category }) => category),
      }),
      observeRoute
    ),
});

export default function TabsLayout(): JSX.Element {
  const palette = usePalette();

  return (
    <NativeTabs
      tintColor={palette.text}
      labelStyle={{ fontFamily: fontFamily.regular }}
      backgroundColor={palette.canvas}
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
