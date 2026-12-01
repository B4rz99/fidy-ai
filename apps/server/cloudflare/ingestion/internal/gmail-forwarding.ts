import { Effect, Result, Schema } from "effect";
import { Sha256Digest } from "../../../src/core/consent/contract";
import type { UserId } from "../../../src/core/identity/contract";
import { Notice } from "../../../src/core/notices/contract";
import { GmailForwardingHttp } from "../../../src/shell/outbound-http/operations";
import { withStoreCapacity } from "../../runtime/sqlite/operations";
import { admitNotice, stageNotice } from "../../whatsapp/operations";

type Confirmation = Readonly<{
  user: UserId;
  digest: string;
  confirmation: URL;
  storage: DurableObjectStorage;
}>;

export const confirmGmailForwarding = Effect.fn(function* ({
  user,
  digest,
  confirmation,
  storage,
}: Confirmation) {
  const notice = Notice.cases.GmailForwardingVerified.make({
    digest: yield* Schema.decodeEffect(Sha256Digest)(digest),
  });

  const admitted = yield* admitNotice(user, notice);

  if (admitted !== "staged") return admitted === "repeated" ? "accepted" : "refused";
  const gmail = yield* GmailForwardingHttp;
  const confirmed = yield* Effect.result(gmail.confirm(confirmation));

  if (Result.isFailure(confirmed)) return yield* confirmed.failure;

  if (!confirmed.success) return "refused";
  const staged = yield* withStoreCapacity("growth")(stageNotice(user, notice, storage));

  return staged === "limited" ? "refused" : "accepted";
});
