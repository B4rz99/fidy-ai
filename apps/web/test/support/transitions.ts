import {
  type Cause,
  Effect,
  Function,
  Option,
  type Predicate,
  Result,
  type Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { type Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { type Mock, expect, vi } from "vitest";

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

type TimeoutWatch = Readonly<{
  previous: Option.Option<PropertyDescriptor>;
  forwarded: Mock<typeof setTimeout>;
  read: EventTarget;
}>;

const installTimeoutWatch = (): TimeoutWatch => {
  const previous = Option.fromUndefinedOr(
    Object.getOwnPropertyDescriptor(globalThis, "setTimeout")
  );

  const faked = globalThis.setTimeout;
  const forwarded = vi.fn(faked);
  const reinstalled: typeof setTimeout = forwarded;
  const read = new EventTarget();
  let current = faked;

  Object.defineProperty(globalThis, "setTimeout", {
    configurable: true,
    get: () => {
      if (current !== faked) return current;
      read.dispatchEvent(new Event("read"));

      return forwarded;
    },
    set: (assigned: typeof setTimeout) => {
      current = assigned === reinstalled ? faked : assigned;
    },
  });

  return { previous, forwarded, read };
};

const removeTimeoutWatch = ({ previous }: TimeoutWatch): Effect.Effect<void> =>
  Effect.sync(() => {
    if (Option.isSome(previous)) {
      Object.defineProperty(globalThis, "setTimeout", previous.value);

      return;
    }

    Reflect.deleteProperty(globalThis, "setTimeout");
  });

const timeoutScheduledWith =
  ({ forwarded, read }: TimeoutWatch) =>
  (delay: number): Effect.Effect<void> =>
    Effect.callback<void>((resume) => {
      const stopped = new AbortController();

      const recheck = (): void => {
        if (stopped.signal.aborted) return;

        if (!forwarded.mock.calls.some(([, scheduledDelay]) => scheduledDelay === delay)) return;
        stopped.abort();
        resume(Effect.void);
      };

      recheck();
      read.addEventListener("read", () => queueMicrotask(recheck), { signal: stopped.signal });

      return Effect.sync(() => stopped.abort());
    });

export const timeoutScheduling: Effect.Effect<
  (delay: number) => Effect.Effect<void>,
  never,
  Scope.Scope
> = Effect.acquireRelease(Effect.sync(installTimeoutWatch), removeTimeoutWatch).pipe(
  Effect.map(timeoutScheduledWith)
);

export const flushReact: Effect.Effect<void, Cause.UnknownError> = Effect.tryPromise(() =>
  Promise.resolve(act(() => Promise.resolve()))
);

export const reactRendered = <A>(observe: () => A): Effect.Effect<A, Cause.UnknownError> =>
  rendered(observe).pipe(Effect.tap(() => flushReact));
