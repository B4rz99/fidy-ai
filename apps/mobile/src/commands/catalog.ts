import { Effect, Match, Predicate, Schema } from "effect";
import {
  AuthenticationCommand,
  AuthenticationState,
  Provider,
} from "@/features/authentication/contract";
import { AuthenticationModel } from "@/features/authentication/model";
import { DashboardCommand, DashboardState, FeedState } from "@/features/dashboard/contract";
import { DashboardModel } from "@/features/dashboard/model";
import { Navigator } from "@/navigation/navigator";
import { AppRoute } from "@/navigation/routes";
import { type SessionFailure, SessionState } from "@/session/contract";
import { WebSessionOwner } from "@/session/owner";

import { FixtureName, LoginApproval } from "./login-approval.fixture";
import { AppleSignIns } from "./apple-sign-in.fixture";
import { ProviderSheets } from "./provider-sheet.fixture";
import { continueWithWhatsAppAs } from "./whatsapp.fixture";

export const Login = Schema.TaggedStruct("login", { as: FixtureName });

export const Logout = Schema.TaggedStruct("logout", {});

export const State = Schema.TaggedStruct("state", {});

export const Open = Schema.TaggedStruct("open", { route: AppRoute });

export const Continue = Schema.TaggedStruct("continue", { provider: Provider, as: FixtureName });

export const ContinueWithWhatsApp = Schema.TaggedStruct("whatsapp", { as: FixtureName });

export const RecoveryCodeSaved = Schema.TaggedStruct("saved", {});

export const AppCommand = Schema.Union([
  Login,
  Logout,
  State,
  Open,
  ...AuthenticationCommand.members,
  Continue,
  ContinueWithWhatsApp,
  RecoveryCodeSaved,
  ...DashboardCommand.members,
]);

export type AppCommand = typeof AppCommand.Type;

export const AppState = Schema.Struct({
  session: SessionState,
  authentication: AuthenticationState,
  route: AppRoute,
  dashboard: DashboardState,
  feed: FeedState,
});

export type AppState = typeof AppState.Type;

export type AppServices =
  | WebSessionOwner
  | LoginApproval
  | ProviderSheets
  | AppleSignIns
  | Navigator
  | DashboardModel
  | AuthenticationModel;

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
  const authentication = yield* AuthenticationModel;
  const sheets = yield* ProviderSheets;
  const apples = yield* AppleSignIns;

  yield* Match.value(command).pipe(
    Match.tagsExhaustive({
      login: ({ as }) =>
        Effect.andThen(
          owner.login(({ publicCode }) => approval.approve(publicCode, as), "failFast"),
          dashboard.reload
        ),
      logout: () => owner.logout,
      intent: ({ intent }) => authentication.chooseIntent(intent),
      consent: ({ accepted }) => authentication.acceptConsent(accepted),
      continue: ({ provider, as }) =>
        Effect.andThen(
          authentication.continueWith(provider, { sheet: sheets.as(as), apple: apples.as(as) }),
          dashboard.reload
        ),
      whatsapp: ({ as }) => Effect.andThen(continueWithWhatsAppAs(as), dashboard.reload),
      cancel: () => authentication.cancel,
      saved: () => authentication.acknowledgeRecoveryCode,
      state: () => owner.state,
      open: ({ route }) => navigator.open(route),
      period: ({ period }) => dashboard.selectPeriod(period),
      category: ({ category }) => dashboard.openCategory(category),
      more: () => dashboard.loadMore,
    })
  );

  return {
    session: yield* owner.state,
    authentication: yield* authentication.state,
    ...(yield* settle),
    route: yield* navigator.current,
  };
});
