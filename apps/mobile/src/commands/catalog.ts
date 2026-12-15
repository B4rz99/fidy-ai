import { Effect, Match, Predicate, Schema } from "effect";
import { DashboardCommand, DashboardState, FeedState } from "../features/dashboard/contract";
import { DashboardModel } from "../features/dashboard/model";
import { Navigator } from "../navigation/navigator";
import { AppRoute } from "../navigation/routes";
import { type SessionFailure, SessionState } from "../session/contract";
import { WebSessionOwner } from "../session/owner";

import { FixtureName, LoginApproval } from "./login-approval.fixture";

export const Login = Schema.TaggedStruct("login", { as: FixtureName });

export const Logout = Schema.TaggedStruct("logout", {});

export const State = Schema.TaggedStruct("state", {});

export const Open = Schema.TaggedStruct("open", { route: AppRoute });

export const AppCommand = Schema.Union([Login, Logout, State, Open, ...DashboardCommand.members]);

export type AppCommand = typeof AppCommand.Type;

export const AppState = Schema.Struct({
  session: SessionState,
  route: AppRoute,
  dashboard: DashboardState,
  feed: FeedState,
});

export type AppState = typeof AppState.Type;

export type AppServices = WebSessionOwner | LoginApproval | Navigator | DashboardModel;

const settle = Effect.gen(function* () {
  const route = yield* (yield* Navigator).current;
  const dashboard = yield* DashboardModel;

  if (Predicate.isTagged(route, "inicio")) yield* dashboard.ensureLoaded;

  return { dashboard: yield* dashboard.state, feed: yield* dashboard.feed };
});

export const runCommand = Effect.fn("AppCommand.run")(function* (
  command: AppCommand
): Effect.fn.Return<AppState, SessionFailure, AppServices> {
  const owner = yield* WebSessionOwner;
  const approval = yield* LoginApproval;
  const navigator = yield* Navigator;
  const dashboard = yield* DashboardModel;

  yield* Match.value(command).pipe(
    Match.tagsExhaustive({
      login: ({ as }) =>
        Effect.andThen(
          owner.login((publicCode) => approval.approve(publicCode, as)),
          dashboard.reload
        ),
      logout: () => owner.logout,
      state: () => owner.state,
      open: ({ route }) => navigator.open(route),
      period: ({ period }) => dashboard.selectPeriod(period),
      category: ({ category }) => dashboard.openCategory(category),
      more: () => dashboard.loadMore,
    })
  );

  return {
    session: yield* owner.state,
    ...(yield* settle),
    route: yield* navigator.current,
  };
});
