import { CreateTransactionInput } from "~/transactions/model.pure";
import { type Effect, type Option, Schema } from "effect";
import { RequestBodyPolicy } from "../../../cloudflare/http/contract";
import { boundedJsonBody } from "../../../cloudflare/http/operations";
import {
  maximumTransactionInputBytes,
  transactionUnavailable,
} from "../../../cloudflare/canonical-work/operations";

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
