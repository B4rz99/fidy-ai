import { it } from "@effect/vitest";
import { Duration, Effect, Ref } from "effect";
import { expect } from "vitest";
import { recoverUserWork } from "./operations";

type Attempts = Readonly<{ attempted: number; failed: number }>;

const family = (
  record: (event: string) => Effect.Effect<void>,
  name: string,
  millis: number = 0
): Effect.Effect<Attempts> =>
  Effect.sleep(Duration.millis(millis)).pipe(
    Effect.andThen(record(name)),
    Effect.as({ attempted: 1, failed: 0 })
  );

it.live("delivers Notices after every staging family of the alarm run settles", () =>
  Effect.gen(function* () {
    const events = yield* Ref.make<ReadonlyArray<string>>([]);

    const record = (event: string): Effect.Effect<void> =>
      Ref.update(events, (settled) => [...settled, event]);

    const observed = yield* Ref.make<ReadonlyArray<string>>([]);

    const notices = Effect.gen(function* () {
      yield* Ref.set(observed, yield* Ref.get(events));
      yield* record("notices");

      return { attempted: 1, failed: 0 };
    });

    const result = yield* recoverUserWork({
      families: [
        family(record, "first", 30),
        family(record, "second"),
        family(record, "third"),
        family(record, "fourth"),
        family(record, "fifth"),
        family(record, "last-staging", 60),
      ],
      notices,
      hosted: family(record, "hosted", 45),
      timeoutMs: 5000,
    });

    expect(result).toEqual({ failedFamilies: 0, attempted: 8, failedOffers: 0 });
    expect([...(yield* Ref.get(observed))].sort()).toEqual([
      "fifth",
      "first",
      "fourth",
      "hosted",
      "last-staging",
      "second",
      "third",
    ]);
    expect((yield* Ref.get(events)).at(-1)).toBe("notices");
  })
);

it.live("delivers Notices even when a staging family of the alarm run fails", () =>
  Effect.gen(function* () {
    const events = yield* Ref.make<ReadonlyArray<string>>([]);

    const record = (event: string): Effect.Effect<void> =>
      Ref.update(events, (settled) => [...settled, event]);

    const notices = record("notices").pipe(Effect.as({ attempted: 1, failed: 0 }));

    const result = yield* recoverUserWork({
      families: [
        family(record, "settled", 20),
        Effect.sleep(Duration.millis(10)).pipe(
          Effect.andThen(Effect.fail("unavailable" as const)),
          Effect.as({ attempted: 0, failed: 0 })
        ),
      ],
      notices,
      hosted: family(record, "hosted"),
      timeoutMs: 5000,
    });

    expect(result.failedFamilies).toBe(1);
    expect(yield* Ref.get(events)).toContain("settled");
    expect((yield* Ref.get(events)).at(-1)).toBe("notices");
  })
);
