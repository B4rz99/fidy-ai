import { browserRuntime } from "@/transport/browser-runtime";
import { reportBrowserDefect } from "@/transport/browser-defects";
import { TransactionCaptureFeature, TransactionSearch } from "@/features/transactions/feature";
import { Effect, Option, Schema } from "effect";
import { BudgetRoute, RecurringRoute } from "./destination-components";
import { retainPreparedWorkspaceMetadata } from "@/transport/workspace-query";
import { RecurringWorkspace, ReviewWorkspace } from "./workspace-components";
import { NeedsReviewRoute } from "@/features/needs-review/feature";
import { loadPrivacyRoute } from "@/features/privacy/code";
import { loadSubscriptionOffersRoute } from "@/features/subscription/code";
import { LoginSearch } from "@/session/login-destination";
import type { WebRouterContext } from "./router-context";
import {
  BudgetMonth,
  OAuthConnectionListQuery,
  PATPairingPublicCode,
  RecurringMonth,
} from "@/transport/client";
import {
  type RouterHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from "@tanstack/react-router";
import { RouteFailure } from "./route-failure";
import { TransactionsRouteFailure } from "./transactions-route-failure";

type WebRouterOptions = WebRouterContext &
  Readonly<{
    history: Option.Option<RouterHistory>;
  }>;

const ProviderReturnFeature = lazyRouteComponent(
  () => import("@/features/provider-authentication/feature"),
  "ProviderReturnFeature"
);

const RecurringDigestFeature = lazyRouteComponent(
  () => import("@/features/recurring-digest/feature"),
  "RecurringDigestFeature"
);

const ConnectionContinuationFeature = lazyRouteComponent(
  () => import("@/features/connections/feature"),
  "ConnectionContinuationFeature"
);

const OAuthReviewFeature = lazyRouteComponent(
  () => import("@/features/oauth-connections/feature"),
  "OAuthReviewFeature"
);

const CLIConnectionFeature = lazyRouteComponent(
  () => import("@/features/pats/feature"),
  "CLIConnectionFeature"
);

const AccessManagementPage = lazyRouteComponent(
  () => import("./access-page"),
  "AccessManagementPage"
);

const SubscriptionOffersComponent = lazyRouteComponent(
  loadSubscriptionOffersRoute,
  "SubscriptionOffersRoute"
);

const PrivacyComponent = lazyRouteComponent(loadPrivacyRoute, "PrivacyRoute");

const TransactionListFeature = lazyRouteComponent(
  () => import("./transactions-page"),
  "TransactionsPage"
);

const DashboardRoute = lazyRouteComponent(() => import("./dashboard-page"), "DashboardPage");

const ApplicationFrame = lazyRouteComponent(
  () => import("./application-frame"),
  "ApplicationFrame"
);

const PageNotFound = lazyRouteComponent(() => import("./not-found"), "PageNotFound");

const rootRoute = createRootRouteWithContext<WebRouterContext>()({
  notFoundComponent: PageNotFound,
});

const applicationRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "application",
  component: ApplicationFrame,
});

const AuthenticatedRoute = lazyRouteComponent(
  () => import("./authenticated-route"),
  "AuthenticatedRoute"
);

const authenticatedRoute = createRoute({
  getParentRoute: () => applicationRoute,
  id: "authenticated",
  component: AuthenticatedRoute,
});

const signedInRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/app",
  notFoundComponent: PageNotFound,
});

const signedInIndexRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/",
  beforeLoad: () => redirect({ to: "/app/dashboard" }),
});

const dashboardRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/dashboard",
  validateSearch: (search) =>
    Schema.decodeSync(
      Schema.Struct({
        data: Schema.optionalKey(Schema.Literals(["demo", "worst", "empty"])),
      })
    )(search),
  component: DashboardRoute,
});

const budgetsRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/budgets",
  preload: false,
  validateSearch: (search) =>
    Schema.decodeSync(
      Schema.Struct({
        month: Schema.optionalKey(BudgetMonth),
        data: Schema.optionalKey(
          Schema.Literals(["demo", "worst", "empty", "one", "full", "many"])
        ),
      })
    )(search),
  loaderDeps: ({ search }) => ({ month: search.month }),
  loader: ({ context, deps, preload, abortController }) =>
    browserRuntime.runPromise(
      Effect.gen(function* () {
        const { BudgetsFeature } = yield* Effect.tryPromise(
          () => import("@/features/budgets/feature")
        );

        yield* Effect.tryPromise(() =>
          Promise.all([
            BudgetsFeature.preload(),
            preload
              ? Promise.resolve()
              : BudgetsFeature.preloadData({
                  apiClient: context.apiClient,
                  registry: context.registry,
                  month: Option.fromUndefinedOr(deps.month),
                  signal: Option.some(abortController.signal),
                }),
          ])
        );
      })
    ),
  component: BudgetRoute,
});

const needsReviewRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/needs-review",
  validateSearch: (search) =>
    Schema.decodeSync(
      Schema.Struct({
        status: Schema.optionalKey(
          Schema.Literals(["pending", "history", "created", "skipped", "expired"])
        ),
        offset: Schema.optionalKey(
          Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10000 }))
        ),
        data: Schema.optionalKey(Schema.Literals(["demo", "worst", "empty", "one", "many"])),
      })
    )(search),
  preloadStaleTime: 0,
  loaderDeps: ({ search }) => ({ filter: search.status ?? "pending", page: search.offset ?? 0 }),
  loader: {
    staleReloadMode: "background",
    handler: ({ context, deps, preload, abortController }) =>
      browserRuntime.runPromise(
        Effect.gen(function* () {
          if (!preload) {
            retainPreparedWorkspaceMetadata({
              client: context.apiClient,
              registry: context.registry,
            });
          }

          const preparation = preload
            ? Promise.resolve()
            : ReviewWorkspace.preloadData({
                apiClient: context.apiClient,
                registry: context.registry,
                filter: deps.filter,
                page: deps.page,
                signal: abortController.signal,
              }).catch(() => reportBrowserDefect("preparation_failed"));

          yield* Effect.tryPromise(() => ReviewWorkspace.preload());

          return { preparation };
        })
      ),
  },
  component: NeedsReviewRoute,
});

const recurringPlansRoute = createRoute({
  getParentRoute: () => signedInRoute,
  path: "/recurring",
  preload: false,
  validateSearch: (search) =>
    Schema.decodeSync(
      Schema.Struct({
        month: Schema.optionalKey(RecurringMonth),
        recurringData: Schema.optionalKey(
          Schema.Literals(["demo", "worst", "empty", "one", "many", "stale"])
        ),
      })
    )(search),
  loaderDeps: ({ search }) => ({ month: search.month }),
  preloadStaleTime: 0,
  loader: ({ context, deps, preload, abortController }) =>
    browserRuntime.runPromise(
      Effect.gen(function* () {
        yield* Effect.tryPromise(() =>
          Promise.all([RecurringWorkspace.preload?.(), TransactionCaptureFeature.preload()])
        );

        if (preload) return;

        const { RecurringRoute } = yield* Effect.tryPromise(
          () => import("@/features/recurring/feature")
        );

        yield* RecurringRoute.preloadData({
          apiClient: context.apiClient,
          registry: context.registry,
          month: Option.fromUndefinedOr(deps.month),
          signal: abortController.signal,
          intent: false,
        });
      })
    ),
  component: RecurringRoute,
});

const recurringDigestRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/insights/recurring/$id",
  component: RecurringDigestFeature,
});

const cliConnectionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connect/cli",
  validateSearch: (search) =>
    Schema.decodeSync(Schema.Struct({ cliCode: Schema.optionalKey(PATPairingPublicCode) }))(search),
  component: CLIConnectionFeature,
});

const AccessManagementComponent = import.meta.env.DEV
  ? lazyRouteComponent(() => import("./access-page-dev-preview"), "AccessDataPreview")
  : AccessManagementPage;

const accessManagementRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/settings/access",
  validateSearch: (search) =>
    Schema.decodeSync(
      Schema.Struct({
        resume: Schema.optionalKey(Schema.Literal("pat")),
        after: OAuthConnectionListQuery.fields.after.from,
        data: Schema.optionalKey(Schema.Literals(["demo", "worst", "empty", "one", "many"])),
      })
    )(search),
  component: AccessManagementComponent,
});

const independentApplicationRoute = createRoute({
  getParentRoute: () => applicationRoute,
  id: "independent-application",
});

const transactionsRoute = createRoute({
  getParentRoute: () => independentApplicationRoute,
  path: "/app/transactions",
  validateSearch: (search) => Schema.decodeSync(TransactionSearch)(search),
  errorComponent: TransactionsRouteFailure,
  loaderDeps: ({ search }) => ({
    month: search.month,
    date: search.date,
    transaction: search.transaction,
  }),
  shouldReload: true,
  preload: false,
  preloadStaleTime: 0,
  loader: {
    staleReloadMode: "blocking",
    handler: ({ context, deps, preload, cause, abortController }) =>
      import("./transactions-page").then(({ TransactionsPage }) =>
        TransactionsPage.prepareEntry({
          context,
          search: deps,
          preload,
          cause,
          signal: abortController.signal,
        })
      ),
  },
  component: TransactionListFeature,
});

const privacyRoute = createRoute({
  getParentRoute: () => independentApplicationRoute,
  path: "/settings/privacy",
  validateSearch: (search) =>
    Schema.decodeSync(
      Schema.Struct({
        data: Schema.optionalKey(Schema.Literals(["demo", "granted", "missing", "revoked"])),
      })
    )(search),
  component: PrivacyComponent,
});

const subscriptionOffersRoute = createRoute({
  getParentRoute: () => independentApplicationRoute,
  path: "/upgrade",
  validateSearch: (search) =>
    Schema.decodeSync(
      Schema.Struct({
        data: Schema.optionalKey(Schema.Literals(["demo", "worst"])),
      })
    )(search),
  component: SubscriptionOffersComponent,
});

const oauthReviewRoute = createRoute({
  getParentRoute: () => independentApplicationRoute,
  path: "/oauth/review/$requestId",
  component: OAuthReviewFeature,
});

const connectionContinuationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connections/continue",
  validateSearch: (search) =>
    Schema.decodeSync(Schema.Struct({ attempt: Schema.optionalKey(Schema.Unknown) }))(search),
  component: ConnectionContinuationFeature,
});

const connectionResultRoute = createRoute({
  getParentRoute: () => independentApplicationRoute,
  path: "/connections/result",
  component: lazyRouteComponent(
    () => import("@/features/connections/feature"),
    "ConnectionResultFeature"
  ),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: (search) => Schema.decodeSync(LoginSearch)(search),
  component: lazyRouteComponent(() => import("./login-page"), "LoginPage"),
});

const accountRoute = createRoute({
  getParentRoute: () => authenticatedRoute,
  path: "/settings/account",
  component: lazyRouteComponent(() => import("./account-page"), "AccountPage"),
});

const googleReturnRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/google-return",
  component: ProviderReturnFeature,
});

const microsoftReturnRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/microsoft-return",
  component: ProviderReturnFeature,
});

const appleReturnRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/auth/apple-return",
  component: ProviderReturnFeature,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => redirect({ to: "/app/dashboard" }),
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  cliConnectionRoute,
  googleReturnRoute,
  microsoftReturnRoute,
  appleReturnRoute,
  connectionContinuationRoute,
  applicationRoute.addChildren([
    independentApplicationRoute.addChildren([
      connectionResultRoute,
      oauthReviewRoute,
      privacyRoute,
      transactionsRoute,
      subscriptionOffersRoute,
    ]),
    authenticatedRoute.addChildren([
      signedInRoute.addChildren([
        signedInIndexRoute,
        dashboardRoute,
        budgetsRoute,
        recurringPlansRoute,
        needsReviewRoute,
      ]),
      accessManagementRoute,
      accountRoute,
      recurringDigestRoute,
    ]),
  ]),
]);

export const createWebRouter = (options: WebRouterOptions) =>
  createRouter({
    scrollRestoration: ({ location }) => location.pathname === "/app/transactions",
    scrollRestorationBehavior: "instant",
    getScrollRestorationKey: (location) =>
      `${options.sessionBinding}:${location.state.__TSR_key ?? "entry"}`,
    defaultPreload: "intent",
    defaultPreloadDelay: 0,
    defaultErrorComponent: RouteFailure,
    routeTree,
    context: {
      registry: options.registry,
      sessionBinding: options.sessionBinding,
      apiClient: options.apiClient,
      webAuthClient: options.webAuthClient,
      hostedTurnClient: options.hostedTurnClient,
    },
    history: Option.getOrUndefined(options.history),
  });

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createWebRouter>;
  }
}
