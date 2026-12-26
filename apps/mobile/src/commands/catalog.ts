import { Effect, Match, Option, Predicate, Schema } from "effect";
import { AppLockCommand, AppLockState } from "@/features/app-lock/contract";
import { AppLockModel } from "@/features/app-lock/model";
import {
  type AcceptConsent,
  AuthenticationCommand,
  AuthenticationState,
  type ChooseIntent,
  Provider,
} from "@/features/authentication/contract";
import { AuthenticationModel } from "@/features/authentication/model";
import { WhatsApp } from "@/features/authentication/whatsapp";
import {
  DashboardCommand,
  DashboardState,
  FeedState,
  FocusedBars,
} from "@/features/dashboard/contract";
import { DashboardModel } from "@/features/dashboard/model";
import { QuickRecordCommand, QuickRecordState } from "@/features/quick-record/contract";
import { QuickRecordModel } from "@/features/quick-record/model";
import { Navigator } from "@/navigation/navigator";
import { AppRoute } from "@/navigation/routes";
import { type SessionFailure, SessionState } from "@/session/contract";
import { WebSessionOwner } from "@/session/owner";

import { FixtureName, LoginApproval } from "./login-approval.fixture";
import { AppleSignIns } from "./apple-sign-in.fixture";
import { Sensor, SensorAnswer } from "./biometrics.fixture";
import { OpenedPage } from "./opened-page.fixture";
import { ProviderSheets } from "./provider-sheet.fixture";
import { continueWithWhatsAppAs } from "./whatsapp.fixture";

export const Login = Schema.TaggedStruct("login", { as: FixtureName });

export const Logout = Schema.TaggedStruct("logout", {});

export const State = Schema.TaggedStruct("state", {});

export const Open = Schema.TaggedStruct("open", { route: AppRoute });

export const Continue = Schema.TaggedStruct("continue", { provider: Provider, as: FixtureName });

export const ContinueWithWhatsApp = Schema.TaggedStruct("whatsapp", { as: FixtureName });

export const SensorAnswers = Schema.TaggedStruct("sensor", { answer: SensorAnswer });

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
  SensorAnswers,
  ...AppLockCommand.members,
  ...DashboardCommand.members,
  ...QuickRecordCommand.members,
]);

export type AppCommand = typeof AppCommand.Type;

export const AppState = Schema.Struct({
  session: SessionState,
  authentication: AuthenticationState,
  lock: AppLockState,
  route: AppRoute,
  dashboard: DashboardState,
  feed: FeedState,
  focusedBars: FocusedBars,
  quickRecord: QuickRecordState,
  openedPage: Schema.OptionFromNullOr(Schema.String),
});

export type AppState = typeof AppState.Type;

export type AppServices =
  | WebSessionOwner
  | LoginApproval
  | ProviderSheets
  | AppleSignIns
  | Sensor
  | OpenedPage
  | WhatsApp
  | AppLockModel
  | Navigator
  | DashboardModel
  | QuickRecordModel
  | AuthenticationModel;

const settle = Effect.gen(function* () {
  const route = yield* (yield* Navigator).current;
  const dashboard = yield* DashboardModel;
  const quickRecord = yield* QuickRecordModel;

  if (Predicate.isTagged(route, "inicio")) yield* dashboard.ensureLoaded;

  if (Predicate.isTagged(route, "registrar")) yield* quickRecord.loadCategories;

  return {
    dashboard: yield* dashboard.state,
    feed: yield* dashboard.feed,
    focusedBars: yield* dashboard.focusedBars,
    quickRecord: yield* quickRecord.state,
  };
});

const authenticationActions = Effect.gen(function* () {
  const authentication = yield* AuthenticationModel;
  const dashboard = yield* DashboardModel;
  const whatsapp = yield* WhatsApp;
  const sheets = yield* ProviderSheets;
  const apples = yield* AppleSignIns;

  return {
    intent: ({ intent }: typeof ChooseIntent.Type): Effect.Effect<void> =>
      authentication.chooseIntent(intent),
    consent: ({ accepted }: typeof AcceptConsent.Type): Effect.Effect<void> =>
      authentication.acceptConsent(accepted),
    continue: ({ provider, as }: typeof Continue.Type): Effect.Effect<void> =>
      Effect.andThen(
        authentication.continueWith(provider, { sheet: sheets.as(as), apple: apples.as(as) }),
        dashboard.reload
      ),
    whatsapp: ({
      as,
    }: typeof ContinueWithWhatsApp.Type): Effect.Effect<
      void,
      never,
      LoginApproval | AuthenticationModel | OpenedPage
    > => Effect.andThen(continueWithWhatsAppAs(as), dashboard.reload),
    cancel: (): Effect.Effect<void> => authentication.cancel,
    saved: (): Effect.Effect<void> => authentication.acknowledgeRecoveryCode,
    "retry-disclosure": (): Effect.Effect<void> => authentication.loadDisclosure,
    "privacy-policy": (): Effect.Effect<void> => authentication.openPolicy,
    recover: (): Effect.Effect<void> => authentication.openRecovery,
    "copy-recovery-code": (): Effect.Effect<void> => authentication.copyRecoveryCode,
    "reopen-whatsapp": (): Effect.Effect<void> => authentication.reopenWhatsApp(whatsapp),
  };
});

export const runCommand = Effect.fn("AppCommand.run")(function* (
  command: AppCommand
): Effect.fn.Return<AppState, SessionFailure, AppServices> {
  const owner = yield* WebSessionOwner;
  const approval = yield* LoginApproval;
  const navigator = yield* Navigator;
  const dashboard = yield* DashboardModel;
  const authentication = yield* AuthenticationModel;
  const sensor = yield* Sensor;
  const lock = yield* AppLockModel;
  const quickRecord = yield* QuickRecordModel;

  yield* Match.value(command).pipe(
    Match.tagsExhaustive({
      login: ({ as }) =>
        Effect.andThen(
          owner.login(({ publicCode }) => approval.approve(publicCode, as), "final"),
          dashboard.reload
        ),
      logout: () => lock.logout,
      ...(yield* authenticationActions),
      state: () => Effect.andThen(lock.refresh, owner.state),
      sensor: ({ answer }) => Effect.andThen(sensor.answerWith(answer), lock.refresh),
      unlock: () => lock.unlock,
      protection: ({ enabled }) => lock.setProtection(enabled),
      offer: ({ accepted }) => (accepted ? lock.setProtection(true) : lock.declineOffer),
      presence: ({ presence }) => lock.changePresence(presence),
      open: ({ route }) =>
        quickRecord
          .openDetail(Option.none())
          .pipe(Effect.andThen(navigator.open(route)), Effect.andThen(lock.followRoute(route))),
      period: ({ period }) => dashboard.selectPeriod(period),
      focus: ({ bar }) => dashboard.focusBar(bar),
      category: ({ category }) => dashboard.openCategory(category),
      more: () => dashboard.loadMore,
      refresh: () => dashboard.reload,
      draft: ({ changes }) => quickRecord.edit(changes),
      detail: ({ detail }) => quickRecord.openDetail(detail),
      record: () => quickRecord.record,
      "retry-recording": () => quickRecord.retry,
      "hide-failure": ({ retryKey }) => quickRecord.hideFailure(retryKey),
    })
  );

  return {
    session: yield* owner.state,
    authentication: yield* authentication.state,
    lock: yield* lock.state,
    ...(yield* settle),
    route: yield* navigator.current,
    openedPage: yield* (yield* OpenedPage).latest,
  };
});
