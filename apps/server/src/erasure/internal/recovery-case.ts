import { Schema } from "effect";
import { ErasureReference } from "~/erasure/model.pure";
import { UserId } from "~/identity/model.pure";

export const RecoveryCase = Schema.Struct({
  reference: ErasureReference,
  userId: UserId,
  requestedAtMs: Schema.Int,
  sealed: Schema.Boolean,
});
