import { Effect, Match, Schema } from "effect";
import { FixtureName, type SessionFailure, SessionState } from "../session/contract";
import { WebSessionOwner } from "../session/owner";

export const Login = Schema.TaggedStruct("login", { as: FixtureName });

export const Logout = Schema.TaggedStruct("logout", {});

export const State = Schema.TaggedStruct("state", {});

export const AppCommand = Schema.Union([Login, Logout, State]);

export type AppCommand = typeof AppCommand.Type;

export const AppState = Schema.Struct({ session: SessionState });

export type AppState = typeof AppState.Type;

export const runCommand = Effect.fn(function* (
  command: AppCommand
): Effect.fn.Return<AppState, SessionFailure, WebSessionOwner> {
  const owner = yield* WebSessionOwner;

  yield* Match.value(command).pipe(
    Match.tagsExhaustive({
      login: ({ as }) => owner.login(as),
      logout: () => owner.logout,
      state: () => owner.state,
    })
  );

  return { session: yield* owner.state };
});
