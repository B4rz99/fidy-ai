import { Effect, Predicate, Redacted, Schedule } from "effect";
import {
  type WhatsAppConnectionStanding as ServerStanding,
  type WebAuthClient,
  type WhatsAppConnectionSetback,
  connectCommand,
  fidyWhatsAppUrl,
} from "@/transport/client";

type Client = Effect.Success<WebAuthClient>;

export type Refusal =
  | "expired"
  | "cancelled"
  | "withdrawn"
  | "stale"
  | "refused"
  | "uncertain"
  | WhatsAppConnectionSetback;

export type Issued = Readonly<{ status: "issued"; link: string; message: string }>;

export type Standing =
  | Readonly<{ status: "confirming"; phoneSuffix: string }>
  | Readonly<{ status: "connected" }>
  | Readonly<{ status: "refused"; refusal: Refusal }>;

type Settled = Exclude<Standing, Readonly<{ status: "confirming" }>>;

type Observed = Standing | Readonly<{ status: "waiting" }>;

const pollInterval = "3 seconds";

const transportRetries = 5;

const refused = (refusal: Refusal): Settled => ({ status: "refused", refusal });

const messageUrl = (message: string): string => {
  const destination = new URL(fidyWhatsAppUrl);
  destination.searchParams.set("text", message);

  return destination.href;
};

const observedOf = (standing: ServerStanding): Observed => {
  if (standing.status === "confirming") return standing;

  if (standing.status === "waiting" || standing.status === "connected") {
    return { status: standing.status };
  }

  return refused(standing.status);
};

const observeStanding = (client: Client): Effect.Effect<Observed> =>
  client.whatsappConnection.standing().pipe(
    Effect.retry({
      times: transportRetries,
      schedule: Schedule.spaced(pollInterval),
      while: (error) => !Predicate.isTagged(error, "SchemaError"),
    }),
    Effect.map(observedOf),
    Effect.tapError(Effect.logDebug),
    Effect.orElseSucceed(() => refused("uncertain"))
  );

export const startConnection = Effect.fn("startWhatsAppConnection")(
  function* (
    webAuthClient: WebAuthClient,
    { onIssued }: Readonly<{ onIssued: (issued: Issued) => void }>
  ) {
    const client = yield* webAuthClient;

    const issued = yield* client.whatsappConnection.issue().pipe(
      Effect.map(({ code }): Issued | Settled => {
        const message = code.pipe(Redacted.value, connectCommand);

        return { status: "issued", link: messageUrl(message), message };
      }),
      Effect.catchTags({
        HttpClientError: () => Effect.succeed(refused("uncertain")),
        SchemaError: () => Effect.succeed(refused("uncertain")),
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
      Effect.catchCause(() => Effect.succeed<Standing>(refused("uncertain")))
    )
);

export type Decision = "confirm" | "reject" | "withdraw";

const decidedOf = (
  decision: Decision,
  status: "connected" | "cancelled" | "withdrawn"
): Standing => {
  if (status === "connected") return { status };

  return refused(decision === "withdraw" ? "withdrawn" : "cancelled");
};

export const decideConnection = Effect.fn("decideWhatsAppConnection")(
  function* (webAuthClient: WebAuthClient, decision: Decision) {
    const client = yield* webAuthClient;

    return yield* client.whatsappConnection.decide({ payload: { decision } }).pipe(
      Effect.map(({ status }) => decidedOf(decision, status)),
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
      Effect.catchCause(() => Effect.succeed<Standing>(refused("uncertain")))
    )
);
