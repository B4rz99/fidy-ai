import { User } from "@fidy/server/client";
import { Schema, Struct } from "effect";

export const SignedInUser = User.mapFields(
  Struct.pick(["id", "serviceMarket", "locale", "timeZone"])
);

export type SignedInUser = typeof SignedInUser.Type;

export const SignedOut = Schema.TaggedStruct("SignedOut", {});

export const SignedIn = Schema.TaggedStruct("SignedIn", { user: SignedInUser });

export const UserUnavailable = Schema.TaggedStruct("UserUnavailable", {});

export const SessionState = Schema.Union([SignedOut, UserUnavailable, SignedIn]);

export type SessionState = typeof SessionState.Type;

export const signedOut: SessionState = SignedOut.make({});

export const SessionFailureReason = Schema.Literals([
  "AlreadySignedIn",
  "SignedOut",
  "PairingExpired",
  "PairingRefused",
  "RefusedAfterLostAnswer",
  "ApprovalRefused",
  "ApprovalCancelled",
  "ApprovalUncertain",
  "Unavailable",
]);

export class SessionFailure extends Schema.TaggedError<
  SessionFailure,
  { readonly brand: unique symbol }
>()("SessionFailure", { reason: SessionFailureReason }) {}
