import { browserRuntime } from "@/transport/browser-runtime";
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { Clock, Data, type DateTime, Effect, Option, Predicate } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { type RefCallback, useCallback, useState } from "react";
import type {
  ConnectionAttemptReference,
  ConnectionContinuationReview,
  WebAuthClient,
} from "@/transport/client";
import { type CanonicalQueryState, presentCanonicalQuery } from "@/transport/canonical-query";

type Review = typeof ConnectionContinuationReview.Type;

type Attempt = typeof ConnectionAttemptReference.Type;

type Lifetime = Readonly<{
  attach: (dispose: () => void) => () => void;
  active: () => boolean;
  generation: () => number;
}>;

const makeLifetime = (): Lifetime => {
  let active = false;
  let generation = 0;

  return {
    active: () => active,
    generation: () => generation,
    attach: (dispose) => {
      active = true;

      return () => {
        active = false;
        generation += 1;
        dispose();
      };
    },
  };
};

export const continuationDeadline = (review: Review): DateTime.Utc =>
  review.authorization?.expiresAt ?? review.expiresAt;

const now = (): number => browserRuntime.runSync(Clock.currentTimeMillis);

const freshReview = (result: CanonicalQueryState<Review, unknown>): Option.Option<Review> =>
  Predicate.isTagged(result, "Ready") &&
  !result.waiting &&
  Option.isNone(result.refreshFailure) &&
  continuationDeadline(result.value).epochMilliseconds > now()
    ? Option.some(result.value)
    : Option.none();

const canRefresh = (result: CanonicalQueryState<Review, unknown>): boolean =>
  !result.waiting &&
  (!Predicate.isTagged(result, "Ready") ||
    continuationDeadline(result.value).epochMilliseconds > now());

type Submission = Readonly<{ generation: number; deadline: number }>;

class ContinuationUncertain extends Data.TaggedError("ContinuationUncertain")<{
  readonly cause: unknown;
}> {}

const prepareContinuation = (
  {
    client,
    attempt,
    lifetime,
    refresh,
  }: Readonly<{
    client: WebAuthClient;
    attempt: Attempt;
    lifetime: Lifetime;
    refresh: () => void;
  }>,
  submission: Submission
): Effect.Effect<void, ContinuationUncertain> => {
  const current = (): boolean =>
    lifetime.active() &&
    lifetime.generation() === submission.generation &&
    submission.deadline > now();

  return Effect.suspend(() =>
    current()
      ? client.pipe(
          Effect.flatMap((api) => api.connectionBrowser.begin({ payload: { attempt } })),
          Effect.tap(() =>
            Effect.sync(() => {
              if (current()) refresh();
            })
          ),
          Effect.asVoid,
          Effect.mapError((error) => new ContinuationUncertain({ cause: error }))
        )
      : Effect.void
  );
};

type Continuation = Readonly<{
  result: CanonicalQueryState<Review, unknown>;
  busy: boolean;
  uncertain: boolean;
  submitted: boolean;
  mounted: RefCallback<HTMLDivElement>;
  begin: () => void;
  refresh: () => void;
  canFollow: (review: Review) => boolean;
}>;

export const useContinuation = (attempt: Attempt): Continuation => {
  const { webAuthClient: client, registry } = useRouter().options.context;
  const [lifetime] = useState(makeLifetime);
  const [submitted] = useState(() => Atom.make(false));

  const [query] = useState(() =>
    client.query("connectionBrowser", "review", { query: { attempt }, timeToLive: "0 seconds" })
  );

  const [command] = useState(() =>
    client.runtime.fn<Submission>()(
      (submission) =>
        prepareContinuation(
          { client, attempt, lifetime, refresh: () => registry.refresh(query) },
          submission
        ),
      { concurrent: false }
    )
  );

  const execution = useAtomValue(command);

  const mounted = useCallback(
    (_node: HTMLDivElement): (() => void) =>
      lifetime.attach(() => registry.set(command, Atom.Interrupt)),
    [command, lifetime, registry]
  );

  return {
    result: useAtomValue(query).pipe(presentCanonicalQuery),
    busy: execution.waiting,
    uncertain: AsyncResult.isFailure(execution),
    submitted: useAtomValue(submitted),
    mounted,
    begin: (): void => {
      const fresh = registry.get(query).pipe(presentCanonicalQuery, freshReview);

      if (!lifetime.active() || registry.get(submitted)) return;

      if (Option.isNone(fresh) || fresh.value.phase !== "ready") {
        return;
      }

      registry.set(submitted, true);
      registry.set(command, {
        generation: lifetime.generation(),
        deadline: fresh.value.expiresAt.epochMilliseconds,
      });
    },
    refresh: (): void => {
      if (
        lifetime.active() &&
        !registry.get(command).waiting &&
        registry.get(query).pipe(presentCanonicalQuery, canRefresh)
      ) {
        registry.refresh(query);
      }
    },
    canFollow: (review) =>
      lifetime.active() &&
      !registry.get(command).waiting &&
      registry.get(query).pipe(
        presentCanonicalQuery,
        freshReview,
        Option.exists((fresh) => fresh === review)
      ),
  };
};
