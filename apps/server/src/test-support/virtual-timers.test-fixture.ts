import { Option, Schema } from "effect";
import { recording } from "./recording.test-fixture";

const virtualTimersUrl = "https://fixture.invalid/virtual-timers";

type VirtualTimer = Readonly<{ due: number; delay: number; run: () => void }>;

type TimerHandle = Parameters<typeof globalThis.clearTimeout>[0];

type TimerHandler = (...args: ReadonlyArray<unknown>) => void;

const runtimeSetTimeout = globalThis.setTimeout.bind(globalThis);

const runtimeClearTimeout = globalThis.clearTimeout.bind(globalThis);

const timers = new Map<TimerHandle, VirtualTimer>();

const changes = recording<number>();

const pendingDelays = (): ReadonlyArray<number> =>
  Array.from(timers.values(), (timer) => timer.delay);

const state = { installed: false, elapsed: 0, nextId: -1 };

const VirtualTimersEnvironment = Schema.Struct({
  FIXTURE_VIRTUAL_TIMERS: Schema.FiniteFromString,
});

export const virtualTimersMinDelay = (env: unknown): Option.Option<number> =>
  Schema.decodeUnknownOption(VirtualTimersEnvironment)(env).pipe(
    Option.map((decoded) => decoded.FIXTURE_VIRTUAL_TIMERS)
  );

export const installVirtualTimers = (minDelay: number): void => {
  if (state.installed) return;
  state.installed = true;

  Object.assign(globalThis, {
    setTimeout: (
      handler: TimerHandler,
      delay = 0,
      ...args: ReadonlyArray<unknown>
    ): TimerHandle => {
      if (delay < minDelay) return runtimeSetTimeout(handler, delay, ...args);
      const id = state.nextId;
      state.nextId -= 1;
      timers.set(id, { due: state.elapsed + delay, delay, run: () => handler(...args) });
      changes.push(delay);

      return id;
    },
    clearTimeout: (id: TimerHandle): void => {
      if (!timers.delete(id)) return runtimeClearTimeout(id);
      changes.push(0);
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
  const exactly = url.searchParams.get("exactly") === "1";

  const matching = (delays: ReadonlyArray<number>): ReadonlyArray<number> =>
    delays.filter((delay) => delay >= minDelay && delay <= maxDelay);

  return Option.some(
    changes
      .until(() => {
        const pending = matching(pendingDelays()).length;

        return exactly ? pending === count : pending >= count;
      })
      .then(() => Response.json(matching(pendingDelays())))
  );
};
