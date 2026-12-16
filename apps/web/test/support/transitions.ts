import {
  type Cause,
  Effect,
  Function,
  Option,
  type Predicate,
  Result,
  Stream,
  SubscriptionRef,
} from "effect";
import { type Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { expect } from "vitest";

export const atomReaches: {
  <A>(
    atom: Atom.Atom<A>,
    reached: Predicate.Predicate<A>
  ): (registry: AtomRegistry.AtomRegistry) => Effect.Effect<A>;
  <A>(
    registry: AtomRegistry.AtomRegistry,
    atom: Atom.Atom<A>,
    reached: Predicate.Predicate<A>
  ): Effect.Effect<A>;
} = Function.dual(
  3,
  <A>(
    registry: AtomRegistry.AtomRegistry,
    atom: Atom.Atom<A>,
    reached: Predicate.Predicate<A>
  ): Effect.Effect<A> =>
    AtomRegistry.toStream(registry, atom).pipe(
      Stream.filter(reached),
      Stream.runHead,
      Effect.map(Option.getOrThrow)
    )
);

export const scheduledAtomWork = (registry: AtomRegistry.AtomRegistry): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    registry.schedulerAsync.makeDispatcher().scheduleTask(() => resume(Effect.void), 0);
  });

export type Tally = Readonly<{
  add: Effect.Effect<number>;
  addNow: () => number;
  current: () => number;
  reaches: (count: number) => Effect.Effect<void>;
}>;

export const makeTally: Effect.Effect<Tally> = Effect.map(SubscriptionRef.make(0), (ref) => {
  const add = SubscriptionRef.updateAndGet(ref, (count) => count + 1);
  const current = (): number => SubscriptionRef.getUnsafe(ref);

  return {
    add,
    addNow: () => Effect.runSync(add),
    current,
    reaches: (count) =>
      SubscriptionRef.changes(ref).pipe(
        Stream.filter((seen) => seen >= count),
        Stream.runHead,
        Effect.andThen(
          Effect.sync(() => {
            expect(current()).toBe(count);
          })
        )
      ),
  };
});

const testDoubleChanges = new EventTarget();

export const signalChange = (): void => {
  testDoubleChanges.dispatchEvent(new Event("change"));
};

export const rendered = <A>(observe: () => A): Effect.Effect<A> =>
  Effect.callback<A>((resume) => {
    const first = Result.try(observe);

    if (Result.isSuccess(first)) {
      resume(Effect.succeed(first.success));

      return;
    }

    const stopped = new AbortController();

    const recheck = (): void => {
      const next = Result.try(observe);

      if (Result.isFailure(next)) return;
      stopped.abort();
      resume(Effect.succeed(next.success));
    };

    const observer = new MutationObserver(recheck);
    stopped.signal.addEventListener("abort", () => observer.disconnect());
    observer.observe(document, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    document.addEventListener("focusin", recheck, { capture: true, signal: stopped.signal });
    testDoubleChanges.addEventListener("change", recheck, { signal: stopped.signal });

    return Effect.sync(() => stopped.abort());
  });

export const flushReact: Effect.Effect<void, Cause.UnknownError> = Effect.tryPromise(() =>
  Promise.resolve(act(() => Promise.resolve()))
);

export const reactRendered = <A>(observe: () => A): Effect.Effect<A, Cause.UnknownError> =>
  rendered(observe).pipe(Effect.tap(() => flushReact));
