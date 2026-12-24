import { Clock, Effect, Option, Predicate, Schema } from "effect";
import { withStoreCapacity } from "~/runtime/sqlite/sqlite";
import { drainBootstrapExpiry } from "./expiry";
import type { BrowserLoginPublicCode } from "~/browser-login/model.pure";
import { readBrowserLoginApprovalMessage } from "~/browser-login/declarations";
import { CallerInbound } from "~/onboarding/onboarding-contract";
import { admitDirectoryCaller } from "~/onboarding/onboarding";
import { answerChannelConfirmation, requestChannelConfirmation } from "./channel";

const approvalCode = ({ content }: CallerInbound): Option.Option<BrowserLoginPublicCode> =>
  Predicate.isTagged(content, "Text")
    ? readBrowserLoginApprovalMessage(content.text)
    : Option.none();

export const whatsappCallerRequest = Effect.fn(function* (
  request: Request,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  const inbound = yield* Schema.decodeEffect(Schema.fromJsonString(CallerInbound))(
    yield* Effect.tryPromise(() => request.text())
  );

  if (Predicate.isTagged(inbound.content, "ConfirmationNumberTap")) {
    return yield* answerChannelConfirmation(inbound, inbound.content, users);
  }

  const code = approvalCode(inbound);

  if (Option.isSome(code)) return yield* requestChannelConfirmation(inbound, code.value);

  yield* drainBootstrapExpiry(yield* Clock.currentTimeMillis).pipe(withStoreCapacity("required"));

  return yield* admitDirectoryCaller(inbound, users);
});
