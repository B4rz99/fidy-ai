import { Option, Schema } from "effect";
import { NextOperations } from "~/public-http/declarations";
import {
  checkpointSuggestedOperations,
  freePatCaller,
  getCanonicalOperationInput,
  suggestOperation,
} from "~/canonical-operations/operations";

export const nextTransactionPage = ({
  cursor,
  filters,
  operation,
}: Readonly<{
  cursor: string;
  filters: Readonly<Record<string, string>>;
  operation: "transactions.listTransactions" | "transactions.searchTransactions";
}>): typeof NextOperations.Encoded =>
  Schema.encodeSync(NextOperations)(
    checkpointSuggestedOperations({
      candidates: [
        suggestOperation({
          tool: operation,
          hint: "Continue browsing the next page of your FinancialRecord.",
          args: Option.some(
            Schema.decodeSync(getCanonicalOperationInput(operation), { onExcessProperty: "error" })(
              {
                query: { ...filters, cursor },
              }
            )
          ),
        }),
      ],
      caller: freePatCaller(["read"]),
    })
  );
