import { Effect, FiberSet, Match, Option, Queue, Schedule, Schema } from "effect";
import { type AppCommand, type AppServices, runCommand } from "@/commands/catalog";
import {
  AppleSignIns,
  appleThroughSheet,
  developmentFixtureOrigin,
} from "@/commands/apple-sign-in.fixture";
import { Sensor } from "@/commands/biometrics.fixture";
import { LoginApproval } from "@/commands/login-approval.fixture";
import { OpenedPage } from "@/commands/opened-page.fixture";
import { ProviderSheets } from "@/commands/provider-sheet.fixture";
import { ProviderSheet } from "@/features/authentication/contract";
import { SessionFailure } from "@/session/contract";
import { Approve, type FromApp, FromAppFrame, Reply, ToAppFrame, bridgePort } from "./protocol";

export type BridgeServices =
  | Exclude<AppServices, LoginApproval | ProviderSheets | AppleSignIns | Sensor | OpenedPage>
  | ProviderSheet;

const decodeFrame = Schema.decodeUnknownOption(ToAppFrame);

const encodeFrame = Schema.encodeSync(FromAppFrame);

const replyTo = (command: AppCommand): Effect.Effect<FromApp, never, AppServices> =>
  runCommand(command).pipe(
    Effect.match({
      onFailure: (failure) => Reply.make({ reply: { ok: false, error: failure.reason } }),
      onSuccess: (state) => Reply.make({ reply: { ok: true, state } }),
    })
  );

const refused = (): SessionFailure => SessionFailure.make({ reason: "ApprovalRefused" });

const phoneSensor = Sensor.of({ answerWith: () => Effect.void });

const phoneBrowser = OpenedPage.of({ record: () => Effect.void, latest: Effect.succeedNone });

type BridgeTarget = Readonly<{ origin: string; fixtureOrigin: string }>;

const connection = Effect.fn("RemoteBridge.connection")(function* ({
  origin,
  fixtureOrigin,
}: BridgeTarget) {
  const approvals = yield* Effect.acquireRelease(
    Queue.unbounded<boolean, SessionFailure>(),
    Queue.fail(SessionFailure.make({ reason: "Unavailable" }))
  );

  const run = yield* FiberSet.makeRuntime<BridgeServices>();
  const sheet = yield* ProviderSheet;
  const sheets = ProviderSheets.of({ as: () => sheet });
  const apples = AppleSignIns.of({ as: () => appleThroughSheet({ sheet, fixtureOrigin }) });

  yield* Effect.callback<void>((resume) => {
    const socket = new WebSocket(origin);
    const send = (frame: FromApp): void => socket.send(encodeFrame(frame));

    const approval = LoginApproval.of({
      approve: (publicCode, as) =>
        Effect.sync(() => send(Approve.make({ publicCode, as }))).pipe(
          Effect.andThen(Queue.take(approvals)),
          Effect.filterOrFail((approved) => approved, refused),
          Effect.asVoid
        ),
    });

    const receive = (data: unknown): void =>
      Option.match(decodeFrame(data), {
        onNone: () => socket.close(),
        onSome: (message) => {
          run(
            Match.value(message).pipe(
              Match.tagsExhaustive({
                Run: ({ command }) =>
                  replyTo(command).pipe(
                    Effect.provideService(LoginApproval, approval),
                    Effect.provideService(ProviderSheets, sheets),
                    Effect.provideService(AppleSignIns, apples),
                    Effect.provideService(Sensor, phoneSensor),
                    Effect.provideService(OpenedPage, phoneBrowser),
                    Effect.map(send)
                  ),
                Approval: ({ approved }) => Queue.offer(approvals, approved),
              })
            )
          );
        },
      });

    socket.onmessage = (event): void => receive(event.data);

    socket.onclose = (): void => resume(Effect.void);

    return Effect.sync(() => socket.close());
  });
}, Effect.scoped);

export const runBridge = ({
  host,
  port,
  fixtureOrigin,
}: Readonly<{ host: string; port: number; fixtureOrigin: string }>): Effect.Effect<
  never,
  never,
  BridgeServices
> =>
  connection({ origin: `ws://${host}:${port}`, fixtureOrigin }).pipe(
    Effect.repeat(Schedule.spaced("1 second")),
    Effect.andThen(Effect.never)
  );

export const runDevelopmentBridge = (host: string): Effect.Effect<never, never, BridgeServices> =>
  runBridge({ host, port: bridgePort, fixtureOrigin: developmentFixtureOrigin(host) });
