import { Effect, Fiber, ManagedRuntime, Option, Stream } from "effect";
import type { AtomRegistry } from "effect/reactivity";
import { AppLockModel } from "@/features/app-lock/model";
import { followPresence } from "@/features/app-lock/presence.adapter";
import { Navigator } from "@/navigation/navigator";
import type { AppRoute } from "@/navigation/routes";
import { WebSessionOwner } from "@/session/owner";
import { type NativeApp, nativeApp } from "./runtime";

const runtime = ManagedRuntime.make(nativeApp);

export const run = <A>(effect: Effect.Effect<A, never, NativeApp>): void => {
  runtime.runFork(effect);
};

export const observeRoute = (route: AppRoute): void =>
  Navigator.pipe(
    Effect.service,
    Effect.flatMap((navigator) => navigator.observe(route)),
    run
  );

const latest = { registry: Option.none<AtomRegistry.AtomRegistry>() };

const followRegistries = (changed: () => void): Effect.Effect<void, never, NativeApp> =>
  Effect.gen(function* () {
    const owner = yield* WebSessionOwner;
    const lock = yield* AppLockModel;

    const publish = (registry: AtomRegistry.AtomRegistry): Effect.Effect<void> =>
      Effect.sync(() => {
        latest.registry = Option.some(registry);
        changed();
      });

    yield* owner.state;
    yield* lock.refresh;
    yield* publish(yield* owner.registry);
    yield* Effect.forkChild(followPresence);
    yield* Stream.runForEach(owner.registries, (registry) =>
      Effect.andThen(publish(registry), lock.refresh)
    );
  });

export const subscribeRegistry = (changed: () => void): (() => void) => {
  const following = runtime.runFork(followRegistries(changed));

  return () => {
    runtime.runFork(Fiber.interrupt(following));
  };
};

export const currentRegistry = (): Option.Option<AtomRegistry.AtomRegistry> => latest.registry;
