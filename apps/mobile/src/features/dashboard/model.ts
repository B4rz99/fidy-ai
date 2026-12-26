import {
  type CanonicalSuccess,
  type Category,
  type CategoryId,
  type Currency,
  type DashboardPeriod,
  FidyApi,
  TokenAuthorizationClientAnonymousLive,
  TransactionQueryValues,
} from "@fidy/server/client";
import {
  Array as Arr,
  Context,
  DateTime,
  Effect,
  Layer,
  Match,
  Option,
  Predicate,
  Schema,
  Semaphore,
} from "effect";
import { HttpApiClient } from "effect/http-api";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { Ajustes, Movimientos } from "@/navigation/routes";
import { Navigator } from "@/navigation/navigator";
import type { SignedInUser } from "@/session/contract";
import { ApiOrigin, WebSessionOwner, isUnauthenticatedError, sessionAtom } from "@/session/owner";
import { failureDiagnostic } from "@/transport/diagnostics";
import { BearerTransport } from "@/transport/http";
import { retryLimited } from "@/transport/limits";
import {
  type CurrencySummary,
  DashboardFailed,
  DashboardLoading,
  DashboardReady,
  DashboardSignedOut,
  type DashboardState,
  FeedFailed,
  FeedLoading,
  FeedReady,
  FeedSignedOut,
  type FeedState,
  type FocusedBar,
  type FocusedBars,
  type InicioSummary,
  type SpendingBar,
  currentPeriod,
  drawnBars,
} from "./contract";
import { presentFeedRows, presentSummary } from "./presentation";

export const dashboardAtom = Atom.make<DashboardState>(DashboardSignedOut.make({})).pipe(
  Atom.keepAlive
);

export const feedAtom = Atom.make<FeedState>(FeedSignedOut.make({})).pipe(Atom.keepAlive);

export const focusedBarsAtom = Atom.make<FocusedBars>({}).pipe(Atom.keepAlive);

export const feedPageSize = 50;

const selectedPeriod = (state: DashboardState): DashboardPeriod =>
  Match.value(state).pipe(
    Match.tag("SignedOut", () => currentPeriod),
    Match.orElse(({ period }) => period)
  );

const loadedSummary = (state: DashboardState): Option.Option<InicioSummary> =>
  Match.value(state).pipe(
    Match.tag("Ready", ({ summary }) => Option.some(summary)),
    Match.tag("Loading", ({ previous }) => previous),
    Match.orElse(() => Option.none())
  );

const barsDrawn = (state: DashboardState, currency: Currency): ReadonlyArray<SpendingBar> =>
  loadedSummary(state).pipe(
    Option.flatMap(({ currencies }) =>
      Arr.findFirst(currencies, (card) => card.currency === currency)
    ),
    Option.match({ onNone: () => [], onSome: drawnBars })
  );

const toggleBar =
  ({ currency, category }: FocusedBar) =>
  (focused: FocusedBars, state: DashboardState): FocusedBars => {
    if (!barsDrawn(state, currency).some((bar) => bar.category.id === category)) return focused;

    const { [currency]: current, ...others } = focused;

    return current === category ? others : { ...others, [currency]: category };
  };

const keepDrawnCards = (focused: FocusedBars, state: DashboardState): FocusedBars =>
  loadedSummary(state).pipe(
    Option.map(({ currencies }) => currencies.filter((card) => card.bars.length > 0)),
    Option.getOrElse(() => []),
    Arr.reduce<FocusedBars, CurrencySummary>({}, (kept, { currency }) => {
      const category = focused[currency];

      return category === undefined ? kept : Object.assign(kept, { [currency]: category });
    })
  );

const changeFocus = (
  owner: WebSessionOwner["Service"],
  change: (focused: FocusedBars, state: DashboardState) => FocusedBars
): Effect.Effect<void> =>
  Effect.flatMap(owner.registry, (registry) =>
    owner.writeIfCurrent(
      registry,
      focusedBarsAtom,
      change(registry.get(focusedBarsAtom), registry.get(dashboardAtom))
    )
  );

const hasStarted = (state: DashboardState | FeedState): boolean =>
  !Predicate.isTagged(state, "SignedOut");

const signedIn = (registry: AtomRegistry.AtomRegistry): Option.Option<SignedInUser> =>
  Match.value(registry.get(sessionAtom)).pipe(
    Match.tag("SignedIn", ({ user }) => Option.some(user)),
    Match.orElse(() => Option.none())
  );

const isUserUnavailable = (registry: AtomRegistry.AtomRegistry): boolean =>
  Predicate.isTagged(registry.get(sessionAtom), "UserUnavailable");

const continuation = Schema.decodeUnknownOption(
  Schema.Struct({ query: Schema.Struct({ cursor: TransactionQueryValues.fields.cursor }) })
);

const makeClient = Effect.gen(function* () {
  const transport = yield* BearerTransport;
  const authorization = yield* Layer.build(TokenAuthorizationClientAnonymousLive);
  const baseUrl = yield* ApiOrigin;
  const options = { httpClient: transport.client, baseUrl } as const;

  return yield* Effect.all({
    transactions: HttpApiClient.group(FidyApi, { ...options, group: "transactions" }),
    categories: HttpApiClient.group(FidyApi, { ...options, group: "categories" }),
  }).pipe(Effect.provideContext(authorization));
});

type Client = Effect.Success<typeof makeClient>;

type TransactionPage = CanonicalSuccess<"transactions.listTransactions">;

type PageError = Effect.Error<ReturnType<Client["transactions"]["listTransactions"]>>;

type Deps = Readonly<{ owner: WebSessionOwner["Service"]; client: Client }>;

const nextCursor = (page: TransactionPage): Option.Option<string> =>
  Option.fromUndefinedOr(
    page.next.find((suggestion) => suggestion.tool === "transactions.listTransactions")
  ).pipe(
    Option.flatMap((suggestion) => ("args" in suggestion ? suggestion.args : Option.none())),
    Option.flatMap(continuation),
    Option.map(({ query }) => query.cursor)
  );

const retire =
  ({ owner }: Deps, registry: AtomRegistry.AtomRegistry) =>
  (): Effect.Effect<void> =>
    Effect.asVoid(owner.endIfCurrent(registry));

const loadSummary = (deps: Deps, period: DashboardPeriod): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    const project = (next: DashboardState): Effect.Effect<void> =>
      deps.owner.writeIfCurrent(registry, dashboardAtom, next);

    const user = signedIn(registry);

    if (Option.isNone(user)) {
      return yield* project(
        isUserUnavailable(registry) ? DashboardFailed.make({ period }) : DashboardSignedOut.make({})
      );
    }

    const previous = loadedSummary(registry.get(dashboardAtom));

    yield* project(DashboardLoading.make({ period, previous }));

    yield* retryLimited(deps.client.categories.listCategories()).pipe(
      Effect.flatMap(({ data: categories }) =>
        retryLimited(deps.client.transactions.summarizeTransactions({ query: { period } })).pipe(
          Effect.flatMap(({ data }) =>
            project(
              DashboardReady.make({
                period,
                summary: presentSummary({
                  currencies: data.currencies,
                  categories,
                  period: data.period,
                  locale: user.value.locale,
                }),
                refreshFailed: false,
              })
            )
          )
        )
      ),
      Effect.catchIf(isUnauthenticatedError, retire(deps, registry)),
      Effect.catch((failure) =>
        Effect.logWarning("Dashboard summary read failed", failureDiagnostic(failure)).pipe(
          Effect.andThen(
            previous.pipe(
              Option.match({
                onNone: () => DashboardFailed.make({ period }),
                onSome: (summary) =>
                  DashboardReady.make({ period: summary.requested, summary, refreshFailed: true }),
              }),
              project
            )
          )
        )
      )
    );
  }).pipe(
    Effect.andThen(changeFocus(deps.owner, keepDrawnCards)),
    Effect.withSpan("DashboardModel.summary")
  );

const loadMissingUser = ({ owner }: Deps, period: DashboardPeriod): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* owner.registry;

    if (!isUserUnavailable(registry)) return;

    yield* owner.writeIfCurrent(
      registry,
      dashboardAtom,
      DashboardLoading.make({ period, previous: Option.none() })
    );
    yield* owner.writeIfCurrent(registry, feedAtom, FeedLoading.make({}));
    yield* owner.state;
  });

const readPage = (
  { client }: Deps,
  cursor: Option.Option<string>
): Effect.Effect<TransactionPage, PageError> =>
  retryLimited(
    client.transactions.listTransactions({
      query: Option.match(cursor, {
        onNone: () => ({ limit: feedPageSize }),
        onSome: (value) => ({ limit: feedPageSize, cursor: value }),
      }),
    })
  );

const loadFeed = (deps: Deps): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;

    const project = (next: FeedState): Effect.Effect<void> =>
      deps.owner.writeIfCurrent(registry, feedAtom, next);

    const user = signedIn(registry);

    if (Option.isNone(user)) {
      return yield* project(
        isUserUnavailable(registry) ? FeedFailed.make({}) : FeedSignedOut.make({})
      );
    }

    const before = registry.get(feedAtom);

    if (!Predicate.isTagged(before, "Ready")) yield* project(FeedLoading.make({}));

    const failed = Predicate.isTagged(before, "Ready")
      ? project(
          FeedReady.make({
            rows: before.rows,
            cursor: before.cursor,
            categories: before.categories,
            refreshFailed: true,
          })
        )
      : project(FeedFailed.make({}));

    const now = yield* DateTime.now;

    yield* retryLimited(deps.client.categories.listCategories()).pipe(
      Effect.flatMap(({ data: categories }) =>
        Effect.flatMap(readPage(deps, Option.none()), (page) =>
          project(
            FeedReady.make({
              rows: presentFeedRows({
                transactions: page.data,
                categories,
                user: user.value,
                now,
              }),
              cursor: nextCursor(page),
              categories,
              refreshFailed: false,
            })
          )
        )
      ),
      Effect.catchIf(isUnauthenticatedError, retire(deps, registry)),
      Effect.catch((failure) =>
        Effect.logWarning("Transaction feed read failed", failureDiagnostic(failure)).pipe(
          Effect.andThen(failed)
        )
      )
    );
  }).pipe(Effect.withSpan("DashboardModel.loadFeed"));

type Continuation = Readonly<{
  registry: AtomRegistry.AtomRegistry;
  cursor: string;
  categories: ReadonlyArray<Category>;
  user: SignedInUser;
}>;

const continues = (state: FeedState, cursor: string): Option.Option<typeof FeedReady.Type> =>
  Match.value(state).pipe(
    Match.tag("Ready", (ready) =>
      Option.getOrUndefined(ready.cursor) === cursor ? Option.some(ready) : Option.none()
    ),
    Match.orElse(() => Option.none())
  );

const appendPage = (deps: Deps, next: Continuation): Effect.Effect<void> =>
  readPage(deps, Option.some(next.cursor)).pipe(
    Effect.flatMap((page) =>
      Effect.flatMap(DateTime.now, (now) =>
        Option.match(continues(next.registry.get(feedAtom), next.cursor), {
          onNone: () => Effect.void,
          onSome: (ready) =>
            deps.owner.writeIfCurrent(
              next.registry,
              feedAtom,
              FeedReady.make({
                rows: [
                  ...ready.rows,
                  ...presentFeedRows({
                    transactions: page.data,
                    categories: next.categories,
                    user: next.user,
                    now,
                  }),
                ],
                cursor: nextCursor(page),
                categories: next.categories,
                refreshFailed: ready.refreshFailed,
              })
            ),
        })
      )
    ),
    Effect.catchIf(isUnauthenticatedError, retire(deps, next.registry)),
    Effect.catch((failure) =>
      Effect.logWarning("Older transactions read failed", failureDiagnostic(failure))
    )
  );

const loadMore = (deps: Deps): Effect.Effect<void> =>
  Effect.gen(function* () {
    const registry = yield* deps.owner.registry;
    const current = registry.get(feedAtom);
    const user = signedIn(registry);

    if (Option.isNone(user) || !Predicate.isTagged(current, "Ready")) return;

    if (Option.isNone(current.cursor)) return;

    yield* appendPage(deps, {
      registry,
      cursor: current.cursor.value,
      categories: current.categories,
      user: user.value,
    });
  }).pipe(Effect.withSpan("DashboardModel.loadMore"));

type Loads = Readonly<{
  summary: (period: DashboardPeriod) => Effect.Effect<void>;
  feed: Effect.Effect<void>;
  inicio: (period: DashboardPeriod) => Effect.Effect<void>;
  more: Effect.Effect<void>;
}>;

const makeLoads = (deps: Deps): Effect.Effect<Loads> =>
  Effect.gen(function* () {
    const summarySerial = Semaphore.withPermits(yield* Semaphore.make(1), 1);
    const feedSerial = Semaphore.withPermits(yield* Semaphore.make(1), 1);

    const summary = (period: DashboardPeriod): Effect.Effect<void> =>
      summarySerial(loadSummary(deps, period));

    const chosenSummary = deps.owner.registry.pipe(
      Effect.flatMap((registry) => loadSummary(deps, selectedPeriod(registry.get(dashboardAtom)))),
      summarySerial
    );

    const feed = feedSerial(loadFeed(deps));

    return {
      summary,
      feed,
      inicio: (period) =>
        Effect.andThen(
          loadMissingUser(deps, period),
          Effect.all([chosenSummary, feed], { concurrency: "unbounded", discard: true })
        ),
      more: feedSerial(loadMore(deps)),
    };
  });

export class DashboardModel extends Context.Service<
  DashboardModel,
  {
    readonly state: Effect.Effect<DashboardState>;
    readonly feed: Effect.Effect<FeedState>;
    readonly focusedBars: Effect.Effect<FocusedBars>;
    readonly ensureLoaded: Effect.Effect<void>;
    readonly reload: Effect.Effect<void>;
    readonly selectPeriod: (period: DashboardPeriod) => Effect.Effect<void>;
    readonly focusBar: (bar: FocusedBar) => Effect.Effect<void>;
    readonly clearFocus: Effect.Effect<void>;
    readonly loadMore: Effect.Effect<void>;
    readonly openCategory: (category: CategoryId) => Effect.Effect<void>;
    readonly openHistory: Effect.Effect<void>;
    readonly openSettings: Effect.Effect<void>;
  }
>()("@fidy/mobile/features/dashboard/model/DashboardModel") {
  static readonly make = Effect.gen(function* () {
    const owner = yield* WebSessionOwner;
    const navigator = yield* Navigator;
    const { summary, feed, inicio, more } = yield* makeLoads({ owner, client: yield* makeClient });

    const read = <A>(atom: Atom.Atom<A>): Effect.Effect<A> =>
      Effect.map(owner.registry, (registry) => registry.get(atom));

    const state = read(dashboardAtom);

    return DashboardModel.of({
      state,
      feed: read(feedAtom),
      focusedBars: read(focusedBarsAtom),
      ensureLoaded: Effect.gen(function* () {
        const current = yield* state;
        const transactions = yield* read(feedAtom);

        yield* Effect.all(
          [
            hasStarted(current) ? Effect.void : summary(selectedPeriod(current)),
            hasStarted(transactions) ? Effect.void : feed,
          ],
          { concurrency: "unbounded", discard: true }
        );
      }).pipe(Effect.withSpan("DashboardModel.ensureLoaded")),
      reload: Effect.flatMap(state, (current) => inicio(selectedPeriod(current))).pipe(
        Effect.withSpan("DashboardModel.reload")
      ),
      selectPeriod: Effect.fn("DashboardModel.selectPeriod")(function* (period) {
        yield* isUserUnavailable(yield* owner.registry) ? inicio(period) : summary(period);
      }),
      focusBar: (bar) =>
        changeFocus(owner, toggleBar(bar)).pipe(Effect.withSpan("DashboardModel.focusBar")),
      clearFocus: changeFocus(owner, () => ({})),
      loadMore: more,
      openCategory: (category) =>
        Effect.flatMap(state, (current) =>
          navigator.open(
            Movimientos.make({
              category,
              period: Option.match(loadedSummary(current), {
                onNone: () => selectedPeriod(current),
                onSome: ({ requested }) => requested,
              }),
            })
          )
        ).pipe(Effect.withSpan("DashboardModel.openCategory")),
      openHistory: navigator
        .open(Movimientos.make({}))
        .pipe(Effect.withSpan("DashboardModel.openHistory")),
      openSettings: navigator
        .open(Ajustes.make({}))
        .pipe(Effect.withSpan("DashboardModel.openSettings")),
    });
  });

  static readonly layer = Layer.effect(this, this.make);
}
