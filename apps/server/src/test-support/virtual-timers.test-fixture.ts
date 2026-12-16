import { Option, Schema } from "effect";
import { recording } from "./recording.test-fixture";

/**
 * Fake timers for a Worker isolate. Once installed, every timer of at least `thresholdMs` is
 * held in a virtual queue instead of the runtime's clock and fires only when a test advances
 * virtual time. Shorter timers, such as scheduler yields, still run on the runtime clock.
 * Tests wait on pending timers, never on timers that already fired or were cleared.
 */
const thresholdMs = 1000;

const virtualTimersUrl = "https://fixture.invalid/virtual-timers";

type VirtualTimer = Readonly<{ due: number; delay: number; run: () => void }>;

type TimerHandle = Parameters<typeof globalThis.clearTimeout>[0];

type TimerHandler = (...args: ReadonlyArray<unknown>) => void;

const runtimeSetTimeout = globalThis.setTimeout.bind(globalThis);

const runtimeClearTimeout = globalThis.clearTimeout.bind(globalThis);

const timers = new Map<TimerHandle, VirtualTimer>();

const scheduled = recording<number>();

const pendingDelays = (): ReadonlyArray<number> =>
  Array.from(timers.values(), (timer) => timer.delay);

const state = { installed: false, elapsed: 0, nextId: -1 };

const VirtualTimersEnvironment = Schema.Struct({ FIXTURE_VIRTUAL_TIMERS: Schema.Literal("1") });

export const virtualTimersEnabled = (env: unknown): boolean =>
  Schema.is(VirtualTimersEnvironment)(env);

export const installVirtualTimers = (): void => {
  if (state.installed) return;
  state.installed = true;

  Object.assign(globalThis, {
    setTimeout: (
      handler: TimerHandler,
      delay = 0,
      ...args: ReadonlyArray<unknown>
    ): TimerHandle => {
      if (delay < thresholdMs) return runtimeSetTimeout(handler, delay, ...args);
      const id = state.nextId;
      state.nextId -= 1;
      timers.set(id, { due: state.elapsed + delay, delay, run: () => handler(...args) });
      scheduled.push(delay);

      return id;
    },
    clearTimeout: (id: TimerHandle): void => {
      if (timers.delete(id)) return;
      runtimeClearTimeout(id);
    },
  });
};

const advance = (milliseconds: number): void => {
  state.elapsed += milliseconds;

  const due = Array.from(timers.entries())
    .filter(([, timer]) => timer.due <= state.elapsed)
    .toSorted(([, left], [, right]) => left.due - right.due);

  for (const [id, timer] of due) {
    timers.delete(id);
    timer.run();
  }
};

/**
 * `?scheduled=N&minDelay=A&maxDelay=B` waits until N pending virtual timers have a delay in
 * [A, B]; `?advance=MS` moves virtual time forward and fires every timer that became due.
 */
export const answerVirtualTimers = (request: Request): Option.Option<Promise<Response>> => {
  const url = new URL(request.url);

  if (url.origin + url.pathname !== virtualTimersUrl) return Option.none();
  const advanceBy = url.searchParams.get("advance");

  if (advanceBy !== null) {
    advance(Number(advanceBy));

    return Option.some(Promise.resolve(new Response(null, { status: 204 })));
  }

  const minDelay = Number(url.searchParams.get("minDelay") ?? "0");
  const maxDelay = Number(url.searchParams.get("maxDelay") ?? String(Number.MAX_SAFE_INTEGER));
  const count = Number(url.searchParams.get("scheduled") ?? "0");

  const matching = (delays: ReadonlyArray<number>): ReadonlyArray<number> =>
    delays.filter((delay) => delay >= minDelay && delay <= maxDelay);

  return Option.some(
    scheduled
      .until(() => matching(pendingDelays()).length >= count)
      .then(() => Response.json(matching(pendingDelays())))
  );
};
