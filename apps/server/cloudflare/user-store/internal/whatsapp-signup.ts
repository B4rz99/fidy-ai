import { Effect, Schema } from "effect";
import { SignupReservation } from "../../../src/onboarding/onboarding-contract";
import {
  isCurrentSignup,
  isSignupRecorded,
  registerWhatsAppUser,
} from "../../../src/onboarding/onboarding";
import { registerUserLifetime } from "./registration";

const created = (): Response =>
  Response.json({ status: "created" }, { headers: { "cache-control": "no-store" } });

const refused = (): Response => new Response(null, { status: 409 });

export const createWhatsAppUser = Effect.fn(function* (
  request: Request,
  {
    maintenance,
    storage,
  }: Readonly<{
    maintenance: Pick<DurableObjectNamespace, "getByName">;
    storage: DurableObjectStorage;
  }>,
  owns: (user: string) => boolean
) {
  const reservation = yield* Schema.decodeEffect(Schema.fromJsonString(SignupReservation))(
    yield* Effect.tryPromise(() => request.text())
  );

  if (!owns(reservation.user)) return refused();

  if (yield* isSignupRecorded(reservation)) return created();

  if (!(yield* isCurrentSignup(reservation))) return refused();
  yield* registerUserLifetime(maintenance, reservation.user);

  return (yield* registerWhatsAppUser(reservation, storage)) === "created" ? created() : refused();
});
