import type { Miniflare } from "miniflare";
import { Effect, Schema } from "effect";
import { expect } from "vitest";
import { freshSubject, seed } from "~/test-support/financial-user-store.test-fixture";
import {
  native,
  nativeBillingPlatform,
  sharedNativeRuntime,
} from "~/test-support/user-store.test-fixture";
import type { DkimKey } from "./dkim-signing.test-fixture";

const emailProviderControl = "https://email-provider.invalid";

const noContent = 204;

const ProviderRequests = Schema.Array(
  Schema.Struct({ kind: Schema.String, detail: Schema.String })
);

const ForwardingAddress = Schema.Struct({
  data: Schema.Struct({ address: Schema.Struct({ address: Schema.String }) }),
});

const forwardBoundary = "fidy-forward";

export const manualForward = ({
  to,
  quotedSender,
  html,
}: Readonly<{ to: string; quotedSender: string; html: string }>): string =>
  [
    "From: Persona <persona@example.com>",
    "To: " + to,
    "Subject: Fwd: Aviso",
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${forwardBoundary}"`,
    "",
    "--" + forwardBoundary,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "---------- Forwarded message ---------",
    `From: Banco <${quotedSender}>`,
    "Date: Thu, 15 Jan 2026 at 10:15",
    "Subject: Aviso",
    "To: <persona@example.com>",
    "",
    "Aviso reenviado",
    "--" + forwardBoundary,
    "Content-Type: text/html; charset=utf-8",
    "",
    `<div dir="ltr"><div class="gmail_quote">---------- Forwarded message ---------<br>From: Banco &lt;${quotedSender}&gt;<br>Date: Thu, 15 Jan 2026 at 10:15<br>Subject: Aviso<br>To: &lt;persona@example.com&gt;<br><br>${html}</div></div>`,
    "--" + forwardBoundary + "--",
    "",
  ].join("\r\n");

const providerState = Effect.fn(function* (runtime: Miniflare) {
  const namespace = yield* native(() =>
    runtime.getDurableObjectNamespace("PROVIDER_STATE", "wompi-fixture")
  );

  return namespace.getByName("provider");
});

export const publishKey = Effect.fn(function* (runtime: Miniflare, name: string, key: DkimKey) {
  const provider = yield* providerState(runtime);

  const response = yield* native(() =>
    provider.fetch(emailProviderControl + "/dkim", {
      method: "PUT",
      body: JSON.stringify({ name, txt: key.record }),
    })
  );

  expect(response.status).toBe(noContent);
});

type Requests = Readonly<{ runtime: Miniflare; since: number }>;

export const providerRequests = Effect.fn(function* ({ runtime, since }: Requests) {
  const provider = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("wompi-fixture", "ProviderState", { name: "provider" })
  );

  return yield* Schema.decodeUnknownEffect(ProviderRequests)(
    yield* native(() =>
      provider.exec("SELECT kind,detail FROM email_provider_requests WHERE id>? ORDER BY id", since)
    )
  );
});

export const whatsAppMessages = Effect.fn(function* (journey: Requests) {
  return (yield* providerRequests(journey))
    .filter((request) => request.kind === "whatsapp")
    .map((request) => request.detail);
});

export type ForwardingOwner = Effect.Success<ReturnType<typeof seed>>;

type Contact = Readonly<{
  owner: ForwardingOwner;
  runtime: Miniflare;
  subject: ReturnType<typeof freshSubject>;
}>;

export const whatsAppContact = Effect.fn(function* ({ owner, runtime, subject }: Contact) {
  const bsuid = "CO." + subject.user.replaceAll("-", "");

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  yield* native(() =>
    directory.exec(
      "INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id,established) VALUES('123456789012345',?,?,'contact',1)",
      bsuid,
      subject.user
    )
  );
  yield* owner.exec(
    "UPDATE users SET whatsapp_portfolio_id='123456789012345',whatsapp_bsuid=?,whatsapp_verified_at_ms=? WHERE id=?",
    bsuid,
    owner.now,
    subject.user
  );
  yield* owner.exec(
    "INSERT INTO hosted_agent_sessions(id,user_id,basis_json,start_ms,active_ms) VALUES('session',?,'{}',?,?)",
    subject.user,
    owner.now,
    owner.now
  );
  yield* owner.exec(
    "INSERT INTO hosted_turns(id,user_id,session_id,start_ms,deadline_ms,request_text,state) VALUES('turn',?,'session',?,?,'hola','completed')",
    subject.user,
    owner.now,
    owner.now
  );
  yield* owner.exec(
    "INSERT INTO hosted_whatsapp_inbound(turn_id,user_id,portfolio,bsuid,message,endpoint,occurred_ms,correlation) VALUES('turn',?,'123456789012345',?,'wamid.hola','123456789012345',?,'correlation')",
    subject.user,
    bsuid,
    owner.now
  );
});

export const forwardingDeployment = {
  OPENAI_API_KEY: "fixture-openai",
  HOSTED_AI_MODEL: "gpt-6-luna",
};

const RecordedRequests = Schema.Tuple([Schema.Struct({ n: Schema.Int })]);

const confidentPurchase: ReadonlyArray<unknown> = [
  { confidence: "confident", category: "Compras" },
];

const journeyOn = Effect.fn(function* (
  runtime: Miniflare,
  categoryReplies: ReadonlyArray<unknown>
) {
  const alice = freshSubject();

  const provider = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("wompi-fixture", "ProviderState", { name: "provider" })
  );

  yield* native(() =>
    provider.exec(
      "DROP TABLE IF EXISTS category_model_replies; DROP TABLE IF EXISTS category_model_requests; CREATE TABLE category_model_replies(content TEXT NOT NULL); CREATE TABLE IF NOT EXISTS email_provider_requests(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,detail TEXT NOT NULL)"
    )
  );

  const [recorded] = yield* Schema.decodeUnknownEffect(RecordedRequests)(
    yield* native(() =>
      provider.exec("SELECT coalesce(max(id),0) AS n FROM email_provider_requests")
    )
  );

  const since = recorded.n;
  yield* Effect.forEach(categoryReplies, (reply) =>
    native(() =>
      provider.exec("INSERT INTO category_model_replies VALUES(?)", JSON.stringify(reply))
    )
  );

  const owner = yield* seed(runtime, alice, false);
  yield* owner.exec(
    "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES('grant',?,'processing_grant',?)",
    alice.user,
    owner.now
  );

  const disclosed = yield* native(() =>
    runtime.dispatchFetch("https://api.fidyapp.com/ingestion/email-forwarding", {
      headers: {
        origin: "https://app.fidyapp.com",
        cookie: "__Host-fidy_session=" + alice.bearer,
        "Fidy-Session-Binding": alice.session,
      },
    })
  );

  const recipient = (yield* Schema.decodeUnknownEffect(ForwardingAddress)(
    yield* native(() => disclosed.json())
  )).data.address.address;

  const { PRIVATE_EMAIL: worker } = yield* native(() =>
    runtime.getBindings<{ PRIVATE_EMAIL: Pick<Fetcher, "fetch"> }>("core")
  );

  const send = (material: string): Effect.Effect<number> =>
    native(() =>
      worker.fetch("https://fixture.invalid/production", {
        method: "POST",
        headers: { "fidy-fixture-to": recipient },
        body: material,
      })
    ).pipe(Effect.map((response) => response.status));

  const categoryRequests = native(() =>
    provider.exec("SELECT count(*) AS n FROM category_model_requests")
  ).pipe(Effect.map((cursor) => Array.from(cursor, (row) => row.n)));

  return { runtime, subject: alice, owner, recipient, send, categoryRequests, since };
});

export const forwardingJourney = Effect.fn(function* (
  categoryReplies: ReadonlyArray<unknown> = confidentPurchase
) {
  const { runtime } = yield* sharedNativeRuntime(nativeBillingPlatform, forwardingDeployment);

  return yield* journeyOn(runtime, categoryReplies);
});

export const isolatedForwardingJourney = Effect.fn(function* (
  categoryReplies: ReadonlyArray<unknown> = confidentPurchase
) {
  const runtime = yield* (yield* nativeBillingPlatform)(undefined, [], forwardingDeployment);

  return yield* journeyOn(runtime, categoryReplies);
});
