import { Clock, Effect } from "effect";
import type { Miniflare } from "miniflare";
import { ownerCheckUrl } from "./maintenance/contract";
import { storeReadinessUrl } from "./runtime/sqlite/contract";
import { chatWith } from "./signed-whatsapp.test-fixture";
import { native } from "./user-store.test-fixture";

const secondMs = 1000;

const trialLengthMs = 604800000;

export type FixtureUser = Readonly<{ userId: string; caller: string }>;

export const appFixtureUsers = {
  alice: { userId: "24000000-0000-4000-8000-000000000501", caller: "CO.Alice" },
  bob: { userId: "24000000-0000-4000-8000-000000000502", caller: "CO.Bob" },
} as const satisfies Record<string, FixtureUser>;

export const appFixtureNames = ["alice", "bob"] as const satisfies ReadonlyArray<
  keyof typeof appFixtureUsers
>;

export const prepareFixtureUser = Effect.fn(function* (
  runtime: Miniflare,
  { userId, caller }: FixtureUser
) {
  const user = yield* native(() => runtime.getDurableObjectNamespace("USER_STORE", "core"));
  const directory = yield* native(() => runtime.getDurableObjectNamespace("DIRECTORY", "core"));
  const ready = yield* native(() => directory.getByName("directory-v1").fetch(storeReadinessUrl));

  if (!ready.ok) return yield* Effect.die("Native directory is unavailable");
  yield* native(() => user.getByName(userId).fetch(ownerCheckUrl, { method: "POST" }));

  const owner = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "UserStore", { name: userId })
  );

  const routes = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: "directory-v1" })
  );

  const now = yield* Clock.currentTimeMillis;
  yield* native(() =>
    owner.exec(
      "INSERT INTO users(id,service_market,locale,time_zone,created_at_ms,trial_started_at_ms,trial_ends_at_ms,whatsapp_portfolio_id,whatsapp_bsuid,whatsapp_verified_at_ms) VALUES(?,'CO','es-CO','America/Bogota',?,?,?,'portfolio',?,?)",
      userId,
      now,
      now,
      now + trialLengthMs,
      caller,
      now - secondMs
    )
  );
  yield* native(() =>
    owner.exec(
      "INSERT INTO consent_history(id,user_id,record_type,occurred_at_ms) VALUES('fixture-grant',?,'processing_grant',?)",
      userId,
      now
    )
  );
  yield* native(() =>
    routes.exec(
      "INSERT INTO whatsapp_routes(portfolio,bsuid,user_id,attempt_id,established) VALUES('portfolio',?,?,'dev-fixture',1)",
      caller,
      userId
    )
  );
});

export const approvePairingAs = Effect.fn(function* (
  runtime: Miniflare,
  caller: string,
  publicCode: string
) {
  return yield* chatWith(runtime, {
    text: "Aprueba el código de inicio de sesión " + publicCode,
    caller,
  });
});
