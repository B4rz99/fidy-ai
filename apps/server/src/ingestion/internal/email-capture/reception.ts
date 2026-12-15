import { Effect, Option } from "effect";
import {
  EmailForwardingLocalPart,
  forwardingDomain,
  maximumEmailAddressCharacters,
} from "~/ingestion/model.pure";
import { CanonicalAdmissionUnavailable } from "../../../../cloudflare/canonical-admission/contract";
import { lookupExternalEventRoute } from "../../../../cloudflare/directory/operations";
import type { ForwardedEmailMessage, NativeEmailEnvironment } from "~/ingestion/ingestion-contract";
import { maximumRawBytes, recipientPattern } from "~/ingestion/internal/email-envelope";
import { accepted, arrivalUrl, fail, rejected, unknownUser } from "./hops";

const invalidEnvelope = (message: ForwardedEmailMessage): boolean =>
  !recipientPattern.test(message.to) ||
  message.from.length > maximumEmailAddressCharacters ||
  !Number.isSafeInteger(message.rawSize) ||
  message.rawSize < 1 ||
  message.rawSize > maximumRawBytes;

export const receiveEmail = Effect.fn(
  function* (message: ForwardedEmailMessage, env: NativeEmailEnvironment) {
    const reject = (): void => message.setReject("Mailbox unavailable");

    if (invalidEnvelope(message)) {
      return reject();
    }

    const lookup = EmailForwardingLocalPart.make(message.to.slice(0, message.to.indexOf("@")));

    const route = yield* lookupExternalEventRoute(env.DIRECTORY, {
      kind: "forwarding",
      endpoint: forwardingDomain,
      lookup,
    });

    if (Option.isNone(route) || route.value.family !== "forwarding") return reject();
    const target = route.value;

    const response = yield* Effect.tryPromise((signal) =>
      env.USER_STORE.getByName(target.userId).fetch(arrivalUrl, {
        method: "POST",
        signal,
        headers: {
          "fidy-email-route": target.operationId,
          "fidy-email-size": String(message.rawSize),
          "fidy-email-recipient": lookup,
          "fidy-user-id": target.userId,
        },
        body: message.raw,
      })
    );

    if (response.status === rejected || response.status === unknownUser) return reject();

    if (response.status !== accepted) return yield* fail();
  },
  Effect.mapError((cause) => new CanonicalAdmissionUnavailable({ cause }))
);
