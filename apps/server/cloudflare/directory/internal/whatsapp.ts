import { drainBootstrapExpiry } from "./expiry";
import { approveChannelPairing } from "./channel";
import { welcomeOrRoute, whatsappSignup } from "./whatsapp-signup";
import { WhatsAppBootstrapMessage, WhatsAppSignupReply, localCallerUrl } from "../contract";
import { Clock, Effect, Option, Predicate, Schema } from "effect";
import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { UserId } from "../../../src/core/identity/contract";
import { withStoreCapacity } from "../../runtime/sqlite/operations";

const isResponse = Schema.is(Schema.instanceOf(Response));

const noAction = (): Response => new Response(null, { status: 204 });

const knownCaller = Effect.fn(function* (event: typeof WhatsAppBootstrapMessage.Type) {
  const sql = yield* SqliteClient;

  return yield* Effect.gen(function* () {
    yield* drainBootstrapExpiry(yield* Clock.currentTimeMillis);

    const held =
      yield* sql`SELECT 1 FROM whatsapp_routes w JOIN erasure_barriers b ON b.user_id=w.user_id WHERE w.portfolio=${event.portfolio} AND w.bsuid=${event.bsuid}`;

    if (held.length !== 0) return noAction();

    const [known] =
      yield* sql`SELECT user_id FROM whatsapp_routes WHERE portfolio=${event.portfolio} AND bsuid=${event.bsuid} AND established=1`;

    return known === undefined
      ? Option.none<UserId>()
      : Option.some(yield* Schema.decodeUnknownEffect(UserId)(known.user_id));
  }).pipe(withStoreCapacity("required"));
});

const textCommand = Effect.fn(function* (
  event: typeof WhatsAppBootstrapMessage.Type,
  text: string,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  const approval =
    /^Aprueba el código de inicio de sesión ([BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4})$/u.exec(
      text.trim()
    );

  return approval?.[1] === undefined
    ? Option.none<Response>()
    : Option.some(yield* approveChannelPairing(event, approval[1], users));
});

export const whatsappBootstrap = Effect.fn(function* (
  request: Request,
  users: Pick<DurableObjectNamespace, "getByName">
) {
  const event = yield* Schema.decodeUnknownEffect(WhatsAppBootstrapMessage)(
    yield* Effect.tryPromise(() => request.json())
  );

  if (Predicate.isTagged(event.content, "Text")) {
    const command = yield* textCommand(event, event.content.text, users);

    if (Option.isSome(command)) return command.value;
  }

  const route = yield* knownCaller(event);

  if (isResponse(route)) return route;

  if (Option.isNone(route)) return yield* whatsappSignup(event, users);

  const body = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
    portfolio: event.portfolio,
    bsuid: event.bsuid,
  });

  const check = yield* Effect.tryPromise((signal) =>
    users.getByName(route.value).fetch(localCallerUrl, { method: "POST", body, signal })
  );

  if (!check.ok) return check;

  if (Predicate.isTagged(event.content, "ConsentChoice")) {
    return yield* welcomeOrRoute(route.value, event.message);
  }

  return Response.json(
    yield* Schema.encodeEffect(WhatsAppSignupReply)(
      WhatsAppSignupReply.cases.Routed.make({ userId: route.value })
    )
  );
});

export const whatsappOwner = Effect.fn(function* (request: Request) {
  const { portfolio, bsuid } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ portfolio: Schema.String, bsuid: Schema.String })
  )(yield* Effect.tryPromise(() => request.json()));

  const sql = yield* SqliteClient;

  const [row] =
    yield* sql`SELECT user_id AS userId FROM whatsapp_routes WHERE portfolio=${portfolio} AND bsuid=${bsuid} AND established=1`;

  return row === undefined ? new Response(null, { status: 404 }) : Response.json(row);
});
