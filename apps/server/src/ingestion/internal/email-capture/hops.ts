import { Effect, Option, Schema } from "effect";
import PostalMime from "postal-mime";
import {
  maximumEmailHtmlCharacters,
  maximumEmailSubjectCharacters,
  maximumEmailTextCharacters,
} from "~/ingestion/model.pure";
import { CanonicalAdmissionUnavailable } from "~/canonical-admission/canonical-admission-contract";
import {
  maximumHeadersSize,
  maximumMimeDepth,
  maximumNestedMessageDepth,
} from "~/ingestion/internal/email-envelope";

export const arrivalUrl = "https://user.invalid/ingestion/email";

export const workUrl = "https://coordinator.internal/forwarded-email-work";

export const emailStageRetryMs = 60000;

export const accepted = 204,
  rejected = 422,
  unknownUser = 404;

export const isResponse = Schema.is(Schema.instanceOf(Response));

export const fail = (): CanonicalAdmissionUnavailable =>
  new CanonicalAdmissionUnavailable({ cause: "email_unavailable" });

export const refused = (): Response => new Response(null, { status: rejected });

export const nothing = (): Response => new Response(null, { status: accepted });

export type ReadableEmail = Readonly<{
  subject: Option.Option<string>;
  text: Option.Option<string>;
  html: Option.Option<string>;
}>;

const fits = (text: Option.Option<string>, limit: number): boolean =>
  Option.match(text, { onNone: () => true, onSome: (value) => value.length <= limit });

const readable = (email: ReadableEmail): boolean =>
  (Option.isSome(email.text) || Option.isSome(email.html)) &&
  fits(email.subject, maximumEmailSubjectCharacters) &&
  fits(email.text, maximumEmailTextCharacters) &&
  fits(email.html, maximumEmailHtmlCharacters);

export const parseReadableEmail = (
  bytes: ArrayBuffer | Uint8Array
): Effect.Effect<Option.Option<ReadableEmail>> =>
  Effect.tryPromise(() =>
    PostalMime.parse(bytes, {
      maxHeadersSize: maximumHeadersSize,
      maxNestingDepth: maximumMimeDepth,
      maxRfc822NestingDepth: maximumNestedMessageDepth,
    })
  ).pipe(
    Effect.tapError(Effect.logDebug),
    Effect.option,
    Effect.map((parsed) =>
      parsed.pipe(
        Option.map((mime) => ({
          subject: Option.fromUndefinedOr(mime.subject),
          text: Option.fromUndefinedOr(mime.text),
          html: Option.fromUndefinedOr(mime.html),
        })),
        Option.filter(readable)
      )
    )
  );
