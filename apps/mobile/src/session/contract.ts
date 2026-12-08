import { Schema } from "effect";

export const FixtureName = Schema.Literals(["alice", "bob"]);

export type FixtureName = typeof FixtureName.Type;

export const SignedInUser = Schema.Struct({
  id: Schema.String,
  serviceMarket: Schema.String,
  locale: Schema.String,
  timeZone: Schema.String,
});

export const SignedOut = Schema.TaggedStruct("SignedOut", {});

export const SignedIn = Schema.TaggedStruct("SignedIn", { user: SignedInUser });

export const SessionState = Schema.Union([SignedOut, SignedIn]);

export type SessionState = typeof SessionState.Type;

export const signedOut: SessionState = SignedOut.make({});

export class SessionFailure extends Schema.TaggedError<
  SessionFailure,
  { readonly brand: unique symbol }
>()("SessionFailure", {
  reason: Schema.Literals([
    "AlreadySignedIn",
    "SignedOut",
    "PairingExpired",
    "PairingRefused",
    "ApprovalRefused",
    "Unavailable",
  ]),
}) {}
