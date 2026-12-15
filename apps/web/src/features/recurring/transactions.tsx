import { PendingRead } from "@/ui/components/pending-read";

import { RefreshButton } from "@/ui/components/refresh-button";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Option, Predicate, Schema } from "effect";
import { type JSX, type ReactNode, useState } from "react";
import { type CanonicalSuccess, TransactionQueryValues } from "@/transport/client";
import { presentCanonicalQuery } from "@/transport/canonical-query";
import { revalidateWorkspaceQuery, workspaceQueryRetention } from "@/transport/workspace-query";
import { Button } from "@/ui/components/button";
import { TransactionCandidate } from "@/ui/components/transaction-candidate";
import { TransactionSearchForm } from "./transaction-search-form";
import {
  type TransactionBrowserControl,
  type TransactionBrowserState,
  type TransactionFilters,
  type TransactionSearch,
  emptyTransactionFilters,
  transactionDate,
  transactionScope,
  transactionSearch,
} from "./transaction-filters";
import { money } from "./model";
import { collisionContexts } from "./transaction-distinction";

type Transaction = CanonicalSuccess<"transactions.listTransactions">["data"][number];

type BrowserView = Readonly<{
  filters: ReactNode;
  results: ReactNode;
  selected: Option.Option<Transaction>;
  blocked: boolean;
  clear: () => void;
}>;

type BrowserProps = Readonly<{
  disabled: boolean;
  timeZone: string;
  initial: TransactionFilters;
  children: (view: BrowserView) => ReactNode;
  navigation: Option.Option<TransactionBrowserControl>;
}>;

const continuation = (
  page: CanonicalSuccess<"transactions.listTransactions">
): Option.Option<string> => {
  const suggestion = page.next.find(
    (entry) =>
      "tool" in entry &&
      (entry.tool === "transactions.listTransactions" ||
        entry.tool === "transactions.searchTransactions")
  );

  if (suggestion === undefined || !("args" in suggestion) || Option.isNone(suggestion.args)) {
    return Option.none();
  }

  return Schema.decodeUnknownOption(
    Schema.Struct({ query: Schema.Struct({ cursor: TransactionQueryValues.fields.cursor }) })
  )(suggestion.args.value).pipe(Option.map((value) => value.query.cursor));
};

export const TransactionBrowser = (props: BrowserProps): JSX.Element => {
  const [local, setLocal] = useState<TransactionBrowserState>(() => ({
    draft: props.initial,
    applied: props.initial,
    cursors: [],
  }));

  const control = Option.getOrElse(props.navigation, () => ({
    state: local,
    change: setLocal,
    select: (selectedId: Transaction["id"]): void => setLocal({ ...local, selectedId }),
    clear: (): void => setLocal({ ...local, selectedId: undefined }),
  }));

  const current = control.state;
  const change = control.change;

  const filters = (
    <TransactionSearchForm
      draft={current.draft}
      setDraft={(draft) => change({ ...current, draft })}
      timeZone={props.timeZone}
      apply={(_query, applied) =>
        change({ ...current, draft: applied, applied, cursors: [], selectedId: undefined })
      }
    />
  );

  return Option.match(transactionSearch({ draft: current.applied, timeZone: props.timeZone }), {
    onNone: () => filters,
    onSome: (query) => (
      <TransactionPage
        key={JSON.stringify(query)}
        {...props}
        query={query}
        cursor={Option.fromUndefinedOr(current.cursors.at(-1))}
        filters={filters}
        selectedId={Option.fromUndefinedOr(current.selectedId)}
        choose={control.select}
        clear={control.clear}
        next={(cursor) =>
          change({ ...current, cursors: [...current.cursors, cursor], selectedId: undefined })
        }
        previous={
          current.cursors.length === 0
            ? Option.none()
            : Option.some(() =>
                change({ ...current, cursors: current.cursors.slice(0, -1), selectedId: undefined })
              )
        }
      />
    ),
  });
};

type PageProps = BrowserProps &
  Readonly<{
    selectedId: Option.Option<Transaction["id"]>;
    choose: (id: Transaction["id"]) => void;
    clear: () => void;
    query: TransactionSearch;
    cursor: Option.Option<string>;
    filters: ReactNode;
    next: (cursor: string) => void;
    previous: Option.Option<() => void>;
  }>;

const TransactionPage = (props: PageProps): JSX.Element => (
  <TransactionRequest key={Option.getOrElse(props.cursor, () => "first")} {...props} />
);

const TransactionRequest = (props: PageProps): JSX.Element => {
  const client = useRouter().options.context.apiClient;

  const [resource] = useState(() => {
    const { text, filters } = props.query;

    const query = {
      ...filters,
      ...Option.match(props.cursor, { onNone: () => ({}), onSome: (cursor) => ({ cursor }) }),
    };

    return (
      Option.isNone(text)
        ? client.query("transactions", "listTransactions", { query, ...workspaceQueryRetention })
        : client.query("transactions", "searchTransactions", {
            query: { ...query, q: text.value },
            ...workspaceQueryRetention,
          })
    ).pipe(revalidateWorkspaceQuery);
  });

  const state = useAtomValue(resource).pipe(presentCanonicalQuery);
  const refresh = useAtomRefresh(resource);

  const blocked =
    props.disabled ||
    !Predicate.isTagged(state, "Ready") ||
    state.waiting ||
    Option.isSome(state.refreshFailure);

  const selected = Predicate.isTagged(state, "Ready")
    ? Option.flatMap(props.selectedId, (id) =>
        Option.fromUndefinedOr(state.value.data.find((transaction) => transaction.id === id))
      )
    : Option.none();

  const results = (
    <SearchResults
      {...props}
      state={state}
      refresh={refresh}
      blocked={blocked}
      selected={props.selectedId}
      choose={(transaction) => props.choose(transaction.id)}
    />
  );

  return (
    <>
      {props.children({
        filters: props.filters,
        results,
        selected,
        blocked,
        clear: props.clear,
      })}
    </>
  );
};

type ResultsProps = Omit<PageProps, "choose"> &
  Readonly<{
    state: ReturnType<
      typeof presentCanonicalQuery<CanonicalSuccess<"transactions.listTransactions">, unknown>
    >;
    refresh: () => void;
    blocked: boolean;
    selected: Option.Option<Transaction["id"]>;
    choose: (transaction: Transaction) => void;
  }>;

const CandidateRow = ({
  timeZone,
  blocked,
  selected,
  choose,
  contexts,
  transaction,
}: Readonly<{
  timeZone: string;
  blocked: boolean;
  selected: Option.Option<Transaction["id"]>;
  choose: (transaction: Transaction) => void;
  contexts: ReadonlyMap<string, string>;
  transaction: Transaction;
}>): JSX.Element => (
  <TransactionCandidate
    name={Option.getOrElse(transaction.counterparty, () => "Contraparte no identificada")}
    date={transactionDate({ transaction, timeZone })}
    notes={Option.getOrElse(transaction.notes, () => "")}
    amount={money(transaction.money)}
    inflow={transaction.direction === "inflow"}
    selected={Option.contains(selected, transaction.id)}
    disabled={blocked}
    onSelect={() => choose(transaction)}
    context={Option.fromNullishOr(contexts.get(transaction.id))}
  />
);

const SearchResults = (props: ResultsProps): JSX.Element => {
  const { state, refresh } = props;

  if (Predicate.isTagged(state, "Failure")) {
    return (
      <div className="grid gap-3 py-6">
        <p>No pudimos cargar las transacciones. Tus filtros se conservaron.</p>
        <Button contentLayout="wrap" variant="outline" onClick={refresh}>
          Reintentar transacciones
        </Button>
      </div>
    );
  }

  if (!Predicate.isTagged(state, "Ready")) return <PendingRead label="Cargando transacciones" />;

  const contexts = collisionContexts({
    transactions: state.value.data,
    timeZone: props.timeZone,
  });

  return (
    <section
      aria-label="Resultados de transacciones"
      className="mt-6 grid min-w-0 gap-3 [overflow-wrap:anywhere]"
    >
      <h2 className="text-lg font-semibold">Transacciones</h2>
      <p aria-live="polite" className="min-w-0 text-xs text-muted-foreground">
        {state.value.data.length} en esta página ·{" "}
        {transactionScope({ query: props.query, timeZone: props.timeZone })} · Más recientes primero
      </p>
      {Option.isSome(state.refreshFailure) ? (
        <RefreshButton variant="outline" onClick={refresh} label="Actualizar transacciones" />
      ) : null}
      {contexts.size > 0 ? (
        <p className="text-xs text-muted-foreground">
          Hay resultados que se ven idénticos. La hora de cada cargo y cuándo se registró pueden
          diferenciarlos.
        </p>
      ) : null}
      <ul className="list-none p-0">
        {state.value.data.map((transaction) => (
          <li key={transaction.id}>
            <CandidateRow {...props} {...{ contexts, transaction }} />
          </li>
        ))}
      </ul>
      {state.value.data.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">
          Sin coincidencias. Prueba otra contraparte o amplía las fechas.
        </p>
      ) : null}
      <PageNavigation {...props} page={state.value} />
    </section>
  );
};

const PageNavigation = ({
  page,
  blocked,
  next,
  previous,
}: Pick<ResultsProps, "blocked" | "next" | "previous"> &
  Readonly<{ page: CanonicalSuccess<"transactions.listTransactions"> }>): JSX.Element => {
  const more = continuation(page);

  return (
    <div className="flex flex-wrap items-center gap-3 py-4">
      {Option.isSome(previous) ? (
        <Button contentLayout="wrap" variant="outline" disabled={blocked} onClick={previous.value}>
          Página anterior
        </Button>
      ) : null}
      {Option.isSome(more) ? (
        <>
          <Button
            contentLayout="wrap"
            variant="outline"
            disabled={blocked}
            onClick={() => next(more.value)}
          >
            Ver más transacciones
          </Button>
          <span className="text-xs text-muted-foreground">
            Hay más resultados para estos filtros.
          </span>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">Fin de los resultados para estos filtros.</p>
      )}
    </div>
  );
};

export const TransactionPicker = ({
  choose,
  disabled,
  timeZone,
}: Readonly<{
  choose: (transaction: Transaction) => void;
  disabled: boolean;
  timeZone: string;
}>): JSX.Element => (
  <TransactionBrowser
    disabled={disabled}
    initial={emptyTransactionFilters}
    timeZone={timeZone}
    navigation={Option.none()}
  >
    {(view) => (
      <div className="grid gap-4">
        {view.filters}
        {view.results}
        {Option.isSome(view.selected) ? (
          <Button
            contentLayout="wrap"
            disabled={view.blocked}
            onClick={() => {
              if (Option.isSome(view.selected)) choose(view.selected.value);
            }}
          >
            Usar esta transacción
          </Button>
        ) : null}
      </div>
    )}
  </TransactionBrowser>
);
