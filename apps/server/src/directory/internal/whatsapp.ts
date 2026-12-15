import { Clock, Effect, Option, Schema } from "effect";
import { withStoreCapacity } from "../../../cloudflare/runtime/sqlite/operations";
import { drainBootstrapExpiry } from "./expiry";
import { CallerAnswer, CallerInbound } from "../../../cloudflare/onboarding/contract";
import { admitDirectoryCaller } from "../../../cloudflare/onboarding/operations";
import { approveChannelPairing } from "./channel";

const unavailableStatus = 500;

const approvalCode = (inbound: CallerInbound): Option.Option<string> =>
  CallerInbound.fields.content.match(inbound.content, {
    Text: ({ text }) =>
      Option.fromNullishOr(
        /^Aprueba el código de inicio de sesión ([BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4})$/u.exec(
          text.trim()
        )?.[1]
      ),
    Accept: () => Option.none(),
    Other: () => Option.none(),
  });

export const whatsappCallerRequest = Effect.fn(function* (
  request: Request,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  const inbound = yield* Schema.decodeEffect(Schema.fromJsonString(CallerInbound))(
    yield* Effect.tryPromise(() => request.text())
  );

  const code = approvalCode(inbound);

  if (Option.isSome(code)) {
    const approval = yield* approveChannelPairing(inbound, code.value, users);

    if (approval.status >= unavailableStatus) return approval;

    return Response.json(
      yield* Schema.encodeEffect(CallerAnswer)(
        CallerAnswer.cases.Answered.make({ outcome: approval.ok ? "settled" : "conflict" })
      )
    );
  }

  yield* drainBootstrapExpiry(yield* Clock.currentTimeMillis).pipe(withStoreCapacity("required"));

  return yield* admitDirectoryCaller(inbound, users);
});
