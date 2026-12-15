import { Schema } from "effect";
import { ErasureReference } from "~/erasure/model.pure";
import { UserId } from "~/core/identity/contract";

export const RecoveryCase = Schema.Struct({
  reference: ErasureReference,
  userId: UserId,
  requestedAtMs: Schema.Int,
  sealed: Schema.Boolean,
});
