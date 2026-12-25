import { Context, Effect, Layer, Ref, Schema } from "effect";
import { Biometrics, Unconfirmed } from "@/features/app-lock/contract";

export const SensorAnswer = Schema.Literals(["match", "mismatch", "cancel", "wait", "unenrolled"]);

export type SensorAnswer = typeof SensorAnswer.Type;

const answeringWith = (answer: Effect.Effect<SensorAnswer>): Biometrics["Service"] =>
  Biometrics.of({
    kind: Effect.succeed("face-id"),
    enrolled: answer.pipe(Effect.map((given) => given !== "unenrolled")),
    confirm: answer.pipe(
      Effect.flatMap((given) => {
        if (given === "match") return Effect.void;

        if (given === "wait") return Effect.never;

        return Effect.fail(
          Unconfirmed.make({ reason: given === "cancel" ? "Cancelled" : "Failed" })
        );
      })
    ),
  });

export class Sensor extends Context.Service<
  Sensor,
  { readonly answerWith: (answer: SensorAnswer) => Effect.Effect<void> }
>()("@fidy/mobile/commands/biometrics.fixture/Sensor") {
  static readonly fixture: Layer.Layer<Sensor | Biometrics> = Layer.unwrap(
    Ref.make<SensorAnswer>("unenrolled").pipe(
      Effect.map((next) =>
        Layer.merge(
          Layer.succeed(this, this.of({ answerWith: (answer) => Ref.set(next, answer) })),
          Layer.succeed(Biometrics, next.pipe(Ref.get, answeringWith))
        )
      )
    )
  );
}
