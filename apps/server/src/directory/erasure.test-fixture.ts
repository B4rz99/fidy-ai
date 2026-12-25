import { Effect } from "effect";
import type { Miniflare } from "miniflare";
import { erasureRegistryName } from "~/erasure/erasure-contract";
import { participantCleanupUrl } from "~/erasure-store/erasure-store-contract";
import { native } from "~/test-support/user-store.test-fixture";
import { directoryName } from "./directory-contract";

const reference = "20000000-0000-4000-8000-000000000902";

export const eraseFromDirectory = Effect.fn(function* (runtime: Miniflare, userId: string) {
  const erasure = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Erasure", { name: erasureRegistryName })
  );

  const directory = yield* native(() =>
    runtime.unsafeGetDurableObjectStorage("core", "Directory", { name: directoryName })
  );

  yield* native(() =>
    erasure.exec(
      "INSERT INTO erasure_cases(user_id,reference,requested_at_ms,state,next_check_ms) VALUES(?,?,1,'ExternalPending',4102444800000)",
      userId,
      reference
    )
  );
  yield* native(() =>
    directory.exec(
      "INSERT INTO erasure_barriers(user_id,reference,requested_at_ms) VALUES(?,?,1)",
      userId,
      reference
    )
  );

  const owner = (yield* native(() =>
    runtime.getDurableObjectNamespace("DIRECTORY", "core")
  )).getByName(directoryName);

  return yield* native(() =>
    owner.fetch(participantCleanupUrl, {
      method: "POST",
      body: JSON.stringify({ userId, reference, requestedAtMs: 1, action: "clean" }),
    })
  );
});
