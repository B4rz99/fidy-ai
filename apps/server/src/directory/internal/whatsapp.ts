import { Clock, Effect, Option, Predicate, Schema } from "effect";
import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import { drainBootstrapExpiry } from "./expiry";
import { BrowserLoginPublicCode } from "~/browser-login/model.pure";
import { CallerInbound } from "~/onboarding/onboarding-contract";
import { admitDirectoryCaller } from "~/onboarding/onboarding";
import { answerChannelConfirmation, requestChannelConfirmation } from "./channel";

const approvalMessage = /^Aprueba el código de inicio de sesión (\S+)$/u;

const approvalCode = ({ content }: CallerInbound): ReturnType<typeof decodePublicCode> =>
  Predicate.isTagged(content, "Text")
    ? decodePublicCode(approvalMessage.exec(content.text.trim())?.[1])
    : Option.none();

const decodePublicCode = Schema.decodeUnknownOption(BrowserLoginPublicCode);

export const whatsappCallerRequest = Effect.fn(function* (
  request: Request,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  const inbound = yield* Schema.decodeEffect(Schema.fromJsonString(CallerInbound))(
    yield* Effect.tryPromise(() => request.text())
  );

  if (Predicate.isTagged(inbound.content, "LoginNumber")) {
    return yield* answerChannelConfirmation(inbound, inbound.content, users);
  }

  const code = approvalCode(inbound);

  if (Option.isSome(code)) return yield* requestChannelConfirmation(inbound, code.value);

  yield* drainBootstrapExpiry(yield* Clock.currentTimeMillis).pipe(withStoreCapacity("required"));

  return yield* admitDirectoryCaller(inbound, users);
});
