import { Context, Effect, Layer, Ref } from "effect";
import { type AppRoute, Inicio } from "./routes";

export type RouteFollower = (route: AppRoute) => Effect.Effect<void>;

export class Navigator extends Context.Service<
  Navigator,
  {
    readonly open: (route: AppRoute) => Effect.Effect<void>;
    readonly observe: (route: AppRoute) => Effect.Effect<void>;
    readonly current: Effect.Effect<AppRoute>;
  }
>()("@fidy/mobile/navigation/navigator") {
  static readonly make = (follow: RouteFollower): Effect.Effect<Navigator["Service"]> =>
    Effect.map(Ref.make<AppRoute>(Inicio.make({})), (location) =>
      Navigator.of({
        open: (route) => Effect.andThen(follow(route), Ref.set(location, route)),
        observe: (route) => Ref.set(location, route),
        current: Ref.get(location),
      })
    );

  static readonly layer = (follow: RouteFollower): Layer.Layer<Navigator> =>
    Layer.effect(this, this.make(follow));

  static readonly memory: Layer.Layer<Navigator> = this.layer(() => Effect.void);
}
