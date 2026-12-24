import { StartedBrowserLoginPairing, browserLoginApprovalMessage } from "@fidy/server/client";
import { Deferred, Effect, Option, Schema } from "effect";
import { AuthenticationModel } from "@/features/authentication/model";
import { WhatsApp } from "@/features/authentication/whatsapp";
import { failureDiagnostic } from "@/transport/diagnostics";
import { type FixtureName, LoginApproval, dismissedIdentity } from "./login-approval.fixture";

const decodeCode = Schema.decodeUnknownOption(StartedBrowserLoginPairing.fields.publicCode);

const approvedCode = (url: string): ReturnType<typeof decodeCode> => {
  const message = new URL(url).searchParams.get("text") ?? "";

  return Option.filter(
    decodeCode(message.split(" ").at(-1)),
    (publicCode) => message === browserLoginApprovalMessage(publicCode)
  );
};

export const continueWithWhatsAppAs = Effect.fn("continueWithWhatsAppAs")(function* (
  identity: FixtureName
) {
  const approval = yield* LoginApproval;
  const model = yield* AuthenticationModel;
  const unanswered = yield* Deferred.make<void>();

  const whatsapp = WhatsApp.of({
    open: (url) =>
      Option.match(identity === dismissedIdentity ? Option.none() : approvedCode(url), {
        onNone: () => Deferred.succeed(unanswered, undefined),
        onSome: (publicCode) =>
          approval
            .approve(publicCode, identity)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "The fixture WhatsApp message was not approved",
                  failureDiagnostic(cause)
                ).pipe(Effect.andThen(Deferred.succeed(unanswered, undefined)))
              )
            ),
      }).pipe(Effect.asVoid),
  });

  yield* Effect.raceFirst(model.continueWithWhatsApp(whatsapp), Deferred.await(unanswered));
});
