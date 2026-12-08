import { useAtomValue } from "@effect/atom-react";
import type { CategoryId, DashboardPeriod } from "@fidy/server/client";
import { Effect } from "effect";
import { useFocusEffect } from "expo-router";
import { type JSX, useCallback, useState } from "react";
import { run } from "../../native/app-runtime";
import { DashboardModel, dashboardAtom } from "./model";
import { DashboardScreen } from "./screen";

const ensureLoaded = Effect.flatMap(Effect.service(DashboardModel), (model) => model.ensureLoaded);

const reload = Effect.flatMap(Effect.service(DashboardModel), (model) => model.reload);

const selectPeriod = (period: DashboardPeriod): void =>
  run(Effect.flatMap(Effect.service(DashboardModel), (model) => model.selectPeriod(period)));

const openCategory = (category: CategoryId): void =>
  run(Effect.flatMap(Effect.service(DashboardModel), (model) => model.openCategory(category)));

const loadOnFocus = (): void => run(ensureLoaded);

export const DashboardFeature = (): JSX.Element => {
  const state = useAtomValue(dashboardAtom);
  const [refreshing, setRefreshing] = useState(false);

  useFocusEffect(loadOnFocus);

  const refresh = useCallback((): void => {
    setRefreshing(true);
    run(reload.pipe(Effect.ensuring(Effect.sync(() => setRefreshing(false)))));
  }, []);

  return (
    <DashboardScreen
      state={state}
      refreshing={refreshing}
      onRefresh={refresh}
      onSelectPeriod={selectPeriod}
      onOpenCategory={openCategory}
    />
  );
};
