import { Deferred, Effect, Match, Option, Schema, type Scope } from "effect";
import type { HttpClient } from "effect/http";
import type { AppCommand, AppState } from "../src/commands/catalog";
import { LoginApproval } from "../src/commands/login-approval";
import { Approval, type BridgeReply, FromAppFrame, Run, ToAppFrame } from "../src/bridge/protocol";
import { HostFailure } from "./host";

const connectionDeadline = "30 seconds";

const upgradeRequired = 426;

const decodeFrame = Schema.decodeUnknownOption(FromAppFrame);

const encodeFrame = Schema.encodeSync(ToAppFrame);

export type RemoteTarget = Readonly<{ fixtureOrigin: string; port: number }>;

export const sendRemoteCommand = Effect.fn(function* (
  command: AppCommand,
  { fixtureOrigin, port }: RemoteTarget
): Effect.fn.Return<AppState, HostFailure, HttpClient.HttpClient | Scope.Scope> {
  const approval = yield* LoginApproval.make(fixtureOrigin);
  const run = Effect.runForkWith(yield* Effect.context<never>());
  const replied = yield* Deferred.make<BridgeReply>();
  const claim = { claimed: false };

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port,
        fetch: (request, bun) =>
          bun.upgrade(request) ? undefined : new Response(null, { status: upgradeRequired }),
        websocket: {
          open: (socket) => {
            if (claim.claimed) return socket.close();

            claim.claimed = true;
            socket.send(encodeFrame(Run.make({ command })));
          },
          message: (socket, data) => {
            Option.match(decodeFrame(String(data)), {
              onNone: () => socket.close(),
              onSome: (frame) =>
                run(
                  Match.value(frame).pipe(
                    Match.tagsExhaustive({
                      Reply: ({ reply }) => Deferred.succeed(replied, reply),
                      Approve: ({ publicCode, as }) =>
                        approval.approve(publicCode, as).pipe(
                          Effect.isSuccess,
                          Effect.map((approved) =>
                            socket.send(encodeFrame(Approval.make({ approved })))
                          )
                        ),
                    })
                  )
                ),
            });
          },
        },
      })
    ),
    (server) =>
      Effect.tryPromise(() => server.stop(true)).pipe(
        Effect.catch((cause) => Effect.logWarning("The remote bridge did not stop cleanly", cause))
      )
  );

  const reply = yield* Deferred.await(replied).pipe(
    Effect.timeoutOrElse({
      duration: connectionDeadline,
      orElse: () => Effect.fail(HostFailure.make({ reason: "HostUnavailable" })),
    })
  );

  if (!reply.ok) return yield* HostFailure.make({ reason: reply.error });

  return reply.state;
}, Effect.scoped);
