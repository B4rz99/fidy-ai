import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type { CategoryId, DashboardPeriod } from "@fidy/server/client";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { type JSX, useCallback, useState } from "react";
import { run } from "@/native/app-runtime";
import { sessionAtom } from "@/session/owner";
import type { FocusedBar } from "./contract";
import { DashboardModel, dashboardAtom, feedAtom, focusedBarsAtom } from "./model";
import { DashboardScreen } from "./screen";

const withModel = <A,>(
  use: (model: DashboardModel["Service"]) => Effect.Effect<A>
): Effect.Effect<A, never, DashboardModel> =>
  DashboardModel.pipe(Effect.service, Effect.flatMap(use));

const reload = withModel((model) => model.reload);

const sessionLoadAtom = Atom.make((get): void => {
  get(sessionAtom);
  run(withModel((model) => model.ensureLoaded));
});

const loadMore = (): void => run(withModel((model) => model.loadMore));

const openHistory = (): void => run(withModel((model) => model.openHistory));

const selectPeriod = (period: DashboardPeriod): void =>
  run(withModel((model) => model.selectPeriod(period)));

const focusBar = (bar: FocusedBar): void => run(withModel((model) => model.focusBar(bar)));

const openCategory = (category: CategoryId): void =>
  run(withModel((model) => model.openCategory(category)));

const openSettings = (): void => run(withModel((model) => model.openSettings));

export const DashboardFeature = (): JSX.Element => {
  const state = useAtomValue(dashboardAtom);
  const feed = useAtomValue(feedAtom);
  const focusedBars = useAtomValue(focusedBarsAtom);
  const [refreshing, setRefreshing] = useState(false);

  useAtomMount(sessionLoadAtom);

  const refresh = useCallback((): void => {
    setRefreshing(true);
    run(reload.pipe(Effect.ensuring(Effect.sync(() => setRefreshing(false)))));
  }, []);

  return (
    <DashboardScreen
      state={state}
      feed={feed}
      focusedBars={focusedBars}
      refreshing={refreshing}
      onRefresh={refresh}
      onRetryFeed={refresh}
      onLoadMore={loadMore}
      onSelectPeriod={selectPeriod}
      onFocusBar={focusBar}
      onOpenCategory={openCategory}
      onOpenHistory={openHistory}
      onOpenSettings={openSettings}
    />
  );
};
