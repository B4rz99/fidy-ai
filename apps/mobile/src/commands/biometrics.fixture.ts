import { Context, Effect, Layer, Option, Schema, Stream, SubscriptionRef } from "effect";
import { Biometrics, type Confirmation } from "@/features/app-lock/contract";

export const SensorAnswer = Schema.Literals(["match", "mismatch", "cancel", "wait", "unenrolled"]);

export type SensorAnswer = typeof SensorAnswer.Type;

const confirmations: Readonly<Record<Exclude<SensorAnswer, "wait">, Confirmation>> = {
  match: "Confirmed",
  mismatch: "Failed",
  cancel: "Cancelled",
  unenrolled: "Failed",
};

const answeringWith = (
  answers: SubscriptionRef.SubscriptionRef<SensorAnswer>
): Biometrics["Service"] =>
  Biometrics.of({
    kind: Effect.succeed("face-id"),
    enrolled: answers.pipe(
      SubscriptionRef.get,
      Effect.map((given) => given !== "unenrolled")
    ),
    confirm: () =>
      answers.pipe(
        SubscriptionRef.changes,
        Stream.filter((given) => given !== "wait"),
        Stream.runHead,
        Effect.map(
          Option.match({ onNone: () => "Cancelled", onSome: (given) => confirmations[given] })
        )
      ),
  });

export class Sensor extends Context.Service<
  Sensor,
  { readonly answerWith: (answer: SensorAnswer) => Effect.Effect<void> }
>()("@fidy/mobile/commands/biometrics.fixture/Sensor") {
  static readonly fixture: Layer.Layer<Sensor | Biometrics> = Layer.unwrap(
    SubscriptionRef.make<SensorAnswer>("unenrolled").pipe(
      Effect.map((answers) =>
        Layer.merge(
          Layer.succeed(
            this,
            this.of({ answerWith: (answer) => SubscriptionRef.set(answers, answer) })
          ),
          answers.pipe(answeringWith, Layer.succeed(Biometrics))
        )
      )
    )
  );
}
