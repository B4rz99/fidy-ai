import { Data, DateTime, Effect, Option, Predicate, Schema } from "effect";
import { HttpClientError } from "effect/http";
import { type AsyncResult, Atom } from "effect/reactivity";
import {
  type CanonicalInput,
  type CanonicalSuccess,
  type FidyClient,
  TransactionQueryValues,
} from "@/transport/client";
import {
  type CanonicalQueryFailure,
  type CanonicalQueryState,
  presentCanonicalQuery,
} from "@/transport/canonical-query";

type TransactionPage = CanonicalSuccess<"transactions.listTransactions">;

type HistoryInput = Required<
  Pick<CanonicalInput<"transactions.listTransactions">["query"], "from" | "to">
>;

type PageAtom = Atom.Atom<AsyncResult.AsyncResult<TransactionPage, unknown>>;

class PageKey extends Data.Class<{ generation: number; cursor: string }> {}

type HistoryNavigation = Readonly<{ generation: number; pages: number }>;

type Retry = Readonly<{ retry: () => boolean }>;

type More = Readonly<{ more: () => boolean }>;

export type HistoryState = Readonly<{
  query: CanonicalQueryState<Pick<TransactionPage, "data">, unknown>;
  generation: number;
  more: More;
  retry: Retry;
  loadedPages: number;
  continuation: "complete" | "available" | "loading" | "failure";
  location:
    | "None"
    | "Locating"
    | "Located"
    | "BoundReached"
    | "NotFound"
    | "LookupFailed"
    | "ContinuationFailed";
}>;

type ReadCommand = More | Retry | Readonly<{ restorePages: number }>;

export type HistoryCommand =
  | ReadCommand
  | "reset"
  | "refresh"
  | "refresh-pages"
  | Readonly<{ refreshPages: number }>;

type History = Readonly<{
  state: Atom.Atom<HistoryState>;
  action: Atom.Writable<Option.Option<void>, HistoryCommand>;
}>;

const queryFailure = Data.taggedEnum<CanonicalQueryFailure<unknown>>();

type ReadyPage = Data.TaggedEnum.Value<CanonicalQueryState<TransactionPage, unknown>, "Ready">;

const continuationInput = Schema.Struct({
  query: Schema.Struct({
    from: TransactionQueryValues.fields.from,
    to: TransactionQueryValues.fields.to,
    cursor: TransactionQueryValues.fields.cursor,
  }),
});

const nextCursor = (page: TransactionPage, period: HistoryInput): Option.Option<string> => {
  const next = page.next.find(
    (suggestion) => "tool" in suggestion && suggestion.tool === "transactions.listTransactions"
  );

  if (next === undefined) return Option.none();

  const input =
    "args" in next && Option.isSome(next.args)
      ? Schema.decodeUnknownSync(Schema.toType(continuationInput))(next.args.value)
      : undefined;

  if (
    input === undefined ||
    DateTime.toEpochMillis(input.query.from) !== DateTime.toEpochMillis(period.from) ||
    DateTime.toEpochMillis(input.query.to) !== DateTime.toEpochMillis(period.to)
  ) {
    throw new Error("Invalid Transaction continuation");
  }

  return Option.some(input.query.cursor);
};

const pendingContinuation = (
  current: CanonicalQueryState<TransactionPage, unknown>
): HistoryState["continuation"] => {
  if (Predicate.isTagged(current, "Failure")) return "failure";

  if (!Predicate.isTagged(current, "Ready")) return "loading";

  if (Option.isSome(current.refreshFailure)) return "failure";

  return current.waiting ? "loading" : "complete";
};

type BrowsedHistory = Omit<HistoryState, "location" | "more" | "retry"> &
  Readonly<{ retryPage: Option.Option<PageAtom> }>;

type Browse = Readonly<{
  first: ReadyPage;
  navigation: HistoryNavigation;
  period: HistoryInput;
  locate: Option.Option<string>;
  read: (
    cursor: string
  ) => Readonly<{ atom: PageAtom; query: CanonicalQueryState<TransactionPage, unknown> }>;
}>;

const stopBrowsing = (index: number, navigation: HistoryNavigation, first: ReadyPage): boolean =>
  index >= navigation.pages || first.waiting || Option.isSome(first.refreshFailure);

const rememberCursor = (cursors: Set<string>, cursor: string): void => {
  if (cursors.has(cursor)) throw new Error("Repeated Transaction continuation");
  cursors.add(cursor);
};

const maximumLocatePages = 20;

const browse = ({ first, navigation, period, locate, read }: Browse): BrowsedHistory => {
  const base = { generation: navigation.generation, retryPage: Option.none<PageAtom>() };
  let page = first.value;
  const data = [...page.data];
  const ids = new Set<string>(data.map((transaction) => transaction.id));
  let loadedPages = 1;
  const cursors = new Set<string>();

  const result = (continuation: HistoryState["continuation"]): BrowsedHistory => ({
    loadedPages,
    ...base,
    continuation,
    query: { ...first, value: { data } },
  });

  try {
    for (let index = 1; ; index += 1) {
      const cursor = nextCursor(page, period);

      if (Option.isNone(cursor)) return result("complete");

      const pages = Option.exists(locate, (id) => !ids.has(id))
        ? Math.max(navigation.pages, maximumLocatePages)
        : navigation.pages;

      if (stopBrowsing(index, { ...navigation, pages }, first)) return result("available");
      rememberCursor(cursors, cursor.value);
      const current = read(cursor.value);
      const continuation = pendingContinuation(current.query);

      if (continuation !== "complete") {
        return { ...result(continuation), retryPage: Option.some(current.atom) };
      }

      if (!Predicate.isTagged(current.query, "Ready")) throw new Error("Missing Transaction page");
      current.query.value.data.forEach((transaction) => {
        if (ids.has(transaction.id)) return;
        ids.add(transaction.id);
        data.push(transaction);
      });
      loadedPages = index + 1;
      page = current.query.value;
    }
  } catch {
    return {
      ...result("failure"),
      query: {
        ...first,
        value: { data },
        refreshFailure: Option.some(queryFailure.BoundaryFailure()),
      },
    };
  }
};

const pageQuery = (apiClient: FidyClient, period: HistoryInput, cursor: string): PageAtom =>
  apiClient.runtime.atom(
    Effect.gen(function* () {
      const client = yield* apiClient;

      return yield* client.transactions.listTransactions({ query: { ...period, cursor } });
    }).pipe(
      Effect.catchIf(
        (error) => Schema.isSchemaError(error) || HttpClientError.isHttpClientError(error),
        Effect.die
      )
    )
  );

const isHistoryFailed = (current: BrowsedHistory): boolean =>
  current.continuation === "failure" ||
  (Predicate.isTagged(current.query, "Ready") && Option.isSome(current.query.refreshFailure));

const isHistoryPending = (current: BrowsedHistory): boolean =>
  current.continuation === "loading" ||
  isHistoryFailed(current) ||
  (Predicate.isTagged(current.query, "Ready") && current.query.waiting);

const retainLoadedHistory = (
  current: BrowsedHistory,
  previous: Option.Option<BrowsedHistory>,
  requestedPages: number
): BrowsedHistory => {
  if (
    !Predicate.isTagged(current.query, "Ready") ||
    Option.isNone(previous) ||
    !Predicate.isTagged(previous.value.query, "Ready") ||
    Math.min(requestedPages, previous.value.loadedPages) <= current.loadedPages ||
    !isHistoryPending(current)
  ) {
    return current;
  }

  const failed = isHistoryFailed(current);

  return {
    ...current,
    loadedPages: previous.value.loadedPages,
    continuation: failed ? current.continuation : "loading",
    query: {
      ...current.query,
      value: previous.value.query.value,
      waiting: !failed,
      refreshFailure: failed
        ? Option.some(queryFailure.BoundaryFailure())
        : current.query.refreshFailure,
    },
  };
};

const locationState = (
  current: Omit<HistoryState, "location" | "more" | "retry">,
  locate: Option.Option<string>
): HistoryState["location"] => {
  if (Option.isNone(locate)) return "None";

  if (Predicate.isTagged(current.query, "Failure")) {
    return "ContinuationFailed";
  }

  if (!Predicate.isTagged(current.query, "Ready")) return "Locating";

  return readyLocation(current.query, current.continuation, locate.value);
};

const readyLocation = (
  query: ReadyPage | Data.TaggedEnum.Value<HistoryState["query"], "Ready">,
  continuation: HistoryState["continuation"],
  locate: string
): HistoryState["location"] => {
  if (query.waiting) return "Locating";

  if (query.value.data.some(({ id }) => id === locate)) return "Located";

  if (Option.isSome(query.refreshFailure) || continuation === "failure") {
    return "ContinuationFailed";
  }

  if (continuation === "loading") return "Locating";

  return continuation === "complete" ? "NotFound" : "BoundReached";
};

const oneUse = (): (() => boolean) => {
  let available = true;

  return () => {
    if (!available) return false;
    available = false;

    return true;
  };
};

type HistoryActionInput = Readonly<{
  navigation: Atom.Writable<HistoryNavigation>;
  state: Atom.Atom<HistoryState>;
  internal: Atom.Atom<BrowsedHistory>;
  firstPage: PageAtom;
}>;

const readAction = (
  command: ReadCommand,
  get: Atom.FnContext,
  { navigation, state, internal, firstPage }: HistoryActionInput
): void => {
  const changePages = (pages: number): void => get.set(navigation, { ...get(navigation), pages });

  if ("restorePages" in command) return changePages(command.restorePages);

  if ("retry" in command) {
    if (command.retry !== get(state).retry.retry || !command.retry()) return;
    Option.match(get(internal).retryPage, {
      onNone: () => get.refresh(firstPage),
      onSome: (atom) => get.refresh(atom),
    });

    return;
  }

  const current = get(state);

  if (
    current.continuation === "available" &&
    current.more.more === command.more &&
    command.more()
  ) {
    changePages(current.loadedPages + 1);
  }
};

const historyActions = (input: HistoryActionInput): History["action"] =>
  Atom.fnSync<HistoryCommand>()((command, get): void => {
    if (!Predicate.isString(command)) {
      if ("refreshPages" in command) {
        get.set(input.navigation, {
          generation: get(input.navigation).generation + 1,
          pages: command.refreshPages,
        });

        return;
      }

      return readAction(command, get, input);
    }

    get.set(input.navigation, {
      generation: get(input.navigation).generation + 1,
      pages: command === "reset" ? 1 : Math.max(1, get(input.state).loadedPages),
    });

    if (command !== "refresh-pages") get.refresh(input.firstPage);
  });

export const transactionHistory = ({
  apiClient,
  firstPage,
  period,
  locate,
  initialPages,
}: Readonly<{
  apiClient: FidyClient;
  firstPage: PageAtom;
  period: HistoryInput;
  locate: Option.Option<string>;
  initialPages: number;
}>): History => {
  const navigation = Atom.make<HistoryNavigation>({ generation: 0, pages: initialPages });
  const pages = Atom.family((key: PageKey) => pageQuery(apiClient, period, key.cursor));

  const internal = Atom.make((get): BrowsedHistory => {
    const current = get(navigation);
    const first = presentCanonicalQuery(get(firstPage));

    if (!Predicate.isTagged(first, "Ready")) {
      return {
        generation: current.generation,
        loadedPages: 0,
        continuation: "complete",
        retryPage: Option.none(),
        query: first,
      };
    }

    const browsed = browse({
      first,
      navigation: current,
      period,
      locate,
      read: (cursor) => {
        const atom = pages(new PageKey({ generation: current.generation, cursor }));

        return { atom, query: presentCanonicalQuery(get(atom)) };
      },
    });

    return retainLoadedHistory(browsed, get.self<BrowsedHistory>(), current.pages);
  });

  const state = Atom.make((get): HistoryState => {
    const { retryPage: _retryPage, ...publicState } = get(internal);

    return {
      ...publicState,
      location: locationState(publicState, locate),
      more: { more: oneUse() },
      retry: { retry: oneUse() },
    };
  });

  const action = historyActions({ navigation, state, internal, firstPage });

  return { state, action };
};
