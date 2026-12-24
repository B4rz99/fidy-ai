import type { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { DateTime, Option, Predicate } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import type { CanonicalSuccess, FidyApiGroups, FidyClient } from "@/transport/client";
import { presentCanonicalQuery } from "@/transport/canonical-query";
import { useReviewPageExpiry } from "./expiry";
import { originalDeadlineQuery } from "./original-deadline";
import { reviewContextKey } from "./query-keys";
import { type Item, received } from "./model";
import type { Filter } from "./view-navigation";

export type SourceContext =
  CanonicalSuccess<"ingestion.getReviewPageContext">["data"]["items"][number];

export type PageContexts = ReadonlyMap<string, SourceContext>;

type ContextEndpoint = HttpApiEndpoint.WithIdentifier<
  HttpApiGroup.Endpoints<HttpApiGroup.WithIdentifier<FidyApiGroups, "ingestion">>,
  "getReviewPageContext"
>;

type ContextQuery = Atom.Atom<
  AsyncResult.AsyncResult<
    CanonicalSuccess<"ingestion.getReviewPageContext">,
    HttpApiEndpoint.Errors<ContextEndpoint>
  >
>;

type PageContextState = Readonly<{
  contexts: PageContexts;
  deadlines: ReadonlyMap<string, Item["expiresAt"]>;
  loading: boolean;
  failed: boolean;
  refresh: () => void;
}>;

const emptyContext: ContextQuery = Atom.make(
  AsyncResult.success<CanonicalSuccess<"ingestion.getReviewPageContext">>({
    data: { items: [] },
    next: [],
  })
);

export const reviewPageContextQuery = ({
  client,
  filter,
  page,
  ids,
}: Readonly<{
  client: FidyClient;
  filter: Filter;
  page: number;
  ids: ReadonlyArray<string>;
}>): ContextQuery => {
  if (ids.length === 0) return emptyContext;

  return client.query("ingestion", "getReviewPageContext", {
    query: {
      status: Option.some(filter),
      offset: page === 0 ? Option.none() : Option.some(page),
    },
    reactivityKeys: ["ingestion-review", reviewContextKey, `review-page:${ids.join(",")}`],
    timeToLive: "400 millis",
  });
};

const evidenceProjection = Atom.family((query: ContextQuery) =>
  Atom.make((get) => {
    const state = get(query).pipe(presentCanonicalQuery);
    const deadlines = new Map<string, Item["expiresAt"]>();

    if (Predicate.isTagged(state, "Ready")) {
      for (const entry of state.value.data.items) {
        deadlines.set(entry.id, get(originalDeadlineQuery(entry)));
      }
    }

    return { state, deadlines };
  })
);

export const useReviewPageContext = ({
  filter,
  page,
  items,
}: Readonly<{
  filter: Filter;
  page: number;
  items: ReadonlyArray<Item>;
}>): PageContextState => {
  const client = useRouter().options.context.apiClient;
  const query = reviewPageContextQuery({ client, filter, page, ids: items.map((item) => item.id) });
  const projectionQuery = evidenceProjection(query);
  const projection = useAtomValue(projectionQuery);
  const state = projection.state;
  const refresh = useAtomRefresh(query);
  const entries = Predicate.isTagged(state, "Ready") ? state.value.data.items : [];
  const deadlines = projection.deadlines;
  useReviewPageExpiry([...items, ...[...deadlines.values()].map((expiresAt) => ({ expiresAt }))]);
  const current = DateTime.toEpochMillis(DateTime.nowUnsafe());

  return {
    deadlines,
    contexts: new Map(
      entries.flatMap((entry) =>
        items.some((item) => item.id === entry.id)
          ? [
              [
                entry.id,
                {
                  ...entry,
                  expiresAt: deadlines.get(entry.id) ?? entry.expiresAt,
                  excerpt:
                    DateTime.toEpochMillis(deadlines.get(entry.id) ?? entry.expiresAt) > current
                      ? entry.excerpt
                      : Option.none(),
                },
              ] as const,
            ]
          : []
      )
    ),
    loading: Predicate.isTagged(state, "Initial"),
    failed:
      Predicate.isTagged(state, "Failure") ||
      (Predicate.isTagged(state, "Ready") && Option.isSome(state.refreshFailure)),
    refresh,
  };
};

export const sourceExcerpt = ({
  item,
  context,
}: Readonly<{ item: Item; context: Option.Option<SourceContext> }>): Option.Option<string> =>
  Option.filter(
    context,
    (entry) =>
      entry.id === item.id &&
      DateTime.toEpochMillis(item.expiresAt) > DateTime.toEpochMillis(DateTime.nowUnsafe()) &&
      DateTime.toEpochMillis(entry.expiresAt) > DateTime.toEpochMillis(DateTime.nowUnsafe())
  ).pipe(
    Option.flatMap((entry) => entry.excerpt),
    Option.filter((text) => text.trim() !== "")
  );

export const sourceReference = ({
  item,
  context,
  position,
}: Readonly<{
  item: Item;
  context: Option.Option<SourceContext>;
  position: number;
}>): string => {
  const reference = Option.match(context, {
    onNone: () => `Elemento ${position}`,
    onSome: (entry) => entry.reference,
  });

  if (item.source !== "email") return reference;

  return context.pipe(
    Option.flatMap((entry) => entry.receivedAt),
    Option.match({
      onNone: () => reference,
      onSome: (time) => `${reference} · Recibido ${received({ item, time })}`,
    })
  );
};
