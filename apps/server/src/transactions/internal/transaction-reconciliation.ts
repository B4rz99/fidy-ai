import { TransactionPairInput } from "~/transactions/model.pure";
import { type Effect, type Option, Schema } from "effect";
import { RequestBodyPolicy } from "~/http/http-contract";
import { boundedJsonBody } from "~/http/http";
import { maximumTransactionInputBytes } from "~/canonical-work/canonical-work";

const Input = Schema.toCodecJson(TransactionPairInput);

const policy = Schema.decodeSync(RequestBodyPolicy)({
  maximumBytes: maximumTransactionInputBytes,
  deadlineMilliseconds: 2000,
});

export const transactionPairInput = (
  request: Request
): Effect.Effect<Option.Option<typeof Input.Type>> =>
  boundedJsonBody({ request, policy, schema: Input });
