import { CreateTransactionInput } from "~/transactions/model.pure";
import { type Effect, type Option, Schema } from "effect";
import { RequestBodyPolicy } from "~/http/http-contract";
import { boundedJsonBody } from "~/http/http";
import {
  maximumTransactionInputBytes,
  transactionUnavailable,
} from "~/canonical-work/canonical-work";

const Input = Schema.toCodecJson(CreateTransactionInput);

const policy = Schema.decodeSync(RequestBodyPolicy)({
  maximumBytes: maximumTransactionInputBytes,
  deadlineMilliseconds: 2000,
});

export const transactionInput = (
  request: Request
): Effect.Effect<Option.Option<typeof Input.Type>> =>
  boundedJsonBody({ request, policy, schema: Input });

export { transactionUnavailable as unavailableTransaction };
