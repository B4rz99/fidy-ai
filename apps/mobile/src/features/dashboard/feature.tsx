import { useAtomValue } from "@effect/atom-react";
import type { CategoryId, DashboardPeriod } from "@fidy/server/client";
import { Effect } from "effect";
import { useFocusEffect } from "expo-router";
import { type JSX, useCallback, useState } from "react";
import { run } from "@/native/app-runtime";
import { DashboardModel, dashboardAtom, feedAtom } from "./model";
import { DashboardScreen } from "./screen";

const withModel = <A,>(
  use: (model: DashboardModel["Service"]) => Effect.Effect<A>
): Effect.Effect<A, never, DashboardModel> =>
  DashboardModel.pipe(Effect.service, Effect.flatMap(use));

const reload = withModel((model) => model.reload);

const loadOnFocus = (): void => run(withModel((model) => model.ensureLoaded));

const loadMore = (): void => run(withModel((model) => model.loadMore));

const openHistory = (): void => run(withModel((model) => model.openHistory));

const selectPeriod = (period: DashboardPeriod): void =>
  run(withModel((model) => model.selectPeriod(period)));

const openCategory = (category: CategoryId): void =>
  run(withModel((model) => model.openCategory(category)));

export const DashboardFeature = (): JSX.Element => {
  const state = useAtomValue(dashboardAtom);
  const feed = useAtomValue(feedAtom);
  const [refreshing, setRefreshing] = useState(false);

  useFocusEffect(loadOnFocus);

  const refresh = useCallback((): void => {
    setRefreshing(true);
    run(reload.pipe(Effect.ensuring(Effect.sync(() => setRefreshing(false)))));
  }, []);

  return (
    <DashboardScreen
      state={state}
      feed={feed}
      refreshing={refreshing}
      onRefresh={refresh}
      onRetryFeed={refresh}
      onLoadMore={loadMore}
      onSelectPeriod={selectPeriod}
      onOpenCategory={openCategory}
      onOpenHistory={openHistory}
    />
  );
};
