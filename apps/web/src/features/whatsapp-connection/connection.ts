import { Effect, type Option, Redacted, Schedule } from "effect";
import { type WebAuthClient, connectCommand, fidyWhatsAppUrl } from "@/transport/client";

export type Refusal = "expired" | "cancelled" | "stale" | "refused";

export type Issued = Readonly<{ status: "issued"; link: string; message: string }>;

export type Standing =
  | Readonly<{ status: "confirming"; phoneSuffix: Option.Option<string> }>
  | Readonly<{ status: "connected" }>
  | Readonly<{ status: "refused"; refusal: Refusal }>;

type Settled = Exclude<Standing, Readonly<{ status: "confirming" }>>;

const pollInterval = "3 seconds";

const transportRetries = 5;

const refused = (refusal: Refusal): Settled => ({ status: "refused", refusal });

const messageUrl = (message: string): string => {
  const destination = new URL(fidyWhatsAppUrl);
  destination.searchParams.set("text", message);

  return destination.href;
};

const observeStanding = (
  client: Effect.Success<WebAuthClient>
): Effect.Effect<Standing | Readonly<{ status: "waiting" }>> =>
  client.whatsappConnection.standing().pipe(
    Effect.retry({ times: transportRetries, schedule: Schedule.spaced(pollInterval) }),
    Effect.map((standing): Standing | Readonly<{ status: "waiting" }> => {
      if (standing.status === "confirming") return standing;

      if (standing.status === "waiting" || standing.status === "connected") {
        return { status: standing.status };
      }

      return refused("expired");
    }),
    Effect.tapError(Effect.logDebug),
    Effect.orElseSucceed(() => refused("refused"))
  );

export const startConnection = Effect.fn("startWhatsAppConnection")(
  function* (
    webAuthClient: WebAuthClient,
    { onIssued }: Readonly<{ onIssued: (issued: Issued) => void }>
  ) {
    const client = yield* webAuthClient;

    const issued = yield* client.whatsappConnection.issue().pipe(
      Effect.map(({ code }): Issued | Settled => {
        const message = connectCommand(Redacted.value(code));

        return { status: "issued", link: messageUrl(message), message };
      }),
      Effect.catchTags({
        HttpClientError: () => Effect.succeed(refused("refused")),
        SchemaError: () => Effect.succeed(refused("refused")),
      }),
      Effect.catch((error) =>
        Effect.succeed<Settled>(
          error.status === "connected"
            ? { status: "connected" }
            : refused(error.status === "stale" ? "stale" : "refused")
        )
      )
    );

    if (issued.status !== "issued") return issued;
    yield* Effect.sync(() => onIssued(issued));

    return yield* observeStanding(client).pipe(
      Effect.repeat({
        until: (standing) => standing.status !== "waiting",
        schedule: Schedule.spaced(pollInterval),
      }),
      Effect.map((standing): Standing =>
        standing.status === "waiting" ? refused("expired") : standing
      )
    );
  },
  (effect) =>
    effect.pipe(
      Effect.tapCause(Effect.logDebug),
      Effect.catchCause(() => Effect.succeed<Standing>(refused("refused")))
    )
);

export const decideConnection = Effect.fn("decideWhatsAppConnection")(
  function* (webAuthClient: WebAuthClient, decision: "confirm" | "reject") {
    const client = yield* webAuthClient;

    return yield* client.whatsappConnection.decide({ payload: { decision } }).pipe(
      Effect.map(({ status }): Standing =>
        status === "connected" ? { status } : refused("cancelled")
      ),
      Effect.catchTags({
        HttpClientError: () => observeStanding(client),
        SchemaError: () => observeStanding(client),
      }),
      Effect.catch((error) =>
        Effect.succeed<Standing>(
          error.status === "connected"
            ? { status: "connected" }
            : refused(error.status === "expired" ? "expired" : "refused")
        )
      ),
      Effect.map((standing): Standing =>
        standing.status === "waiting" ? refused("refused") : standing
      )
    );
  },
  (effect) =>
    effect.pipe(
      Effect.tapCause(Effect.logDebug),
      Effect.catchCause(() => Effect.succeed<Standing>(refused("refused")))
    )
);
