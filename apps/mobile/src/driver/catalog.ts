import { Effect, Match, Schema } from "effect";
import { type SessionFailure, SessionState } from "../session/contract";
import { WebSessionOwner } from "../session/owner";
import { FixtureApproval, FixtureName } from "./fixture-approval";

export const Login = Schema.TaggedStruct("login", { as: FixtureName });

export const Logout = Schema.TaggedStruct("logout", {});

export const State = Schema.TaggedStruct("state", {});

export const AppCommand = Schema.Union([Login, Logout, State]);

export type AppCommand = typeof AppCommand.Type;

export const AppState = Schema.Struct({ session: SessionState });

export type AppState = typeof AppState.Type;

export const runCommand = Effect.fn(function* (
  command: AppCommand
): Effect.fn.Return<AppState, SessionFailure, WebSessionOwner | FixtureApproval> {
  const owner = yield* WebSessionOwner;
  const approval = yield* FixtureApproval;

  yield* Match.value(command).pipe(
    Match.tagsExhaustive({
      login: ({ as }) => owner.login((publicCode) => approval.approve(publicCode, as)),
      logout: () => owner.logout,
      state: () => owner.state,
    })
  );

  return { session: yield* owner.state };
});
