import { Effect, Option, Schema } from "effect";
import { BudgetId, CreateBudgetInput, UpdateBudgetInput } from "~/budgets/model.pure";
import type { CatalogOperation } from "~/shell/canonical-catalog/contract";
import {
  canonicalAdmissionUnavailable,
  runLocalMutation,
} from "../../../cloudflare/canonical-admission/operations";
import { RequestBodyPolicy } from "../../../cloudflare/http/contract";
import { boundedJsonBody } from "../../../cloudflare/http/operations";
import { budgetParameters } from "./budget-queries";
import { deleteLocalBudget, missingBudget, saveLocalBudget } from "./sqlite-planning";
import { queryLocalBudget } from "./sqlite-workspace";

const policy = Schema.decodeSync(RequestBodyPolicy)({
  maximumBytes: 1024,
  deadlineMilliseconds: 2000,
});

export const isLocalBudgetOperation = (id: string): boolean =>
  [
    "budgets.listBudgets",
    "budgets.getBudget",
    "budgets.getBudgetStatus",
    "budgets.createBudget",
    "budgets.updateBudget",
    "budgets.deleteBudget",
  ].includes(id);

type Unit = Readonly<{
  request: Request;
  storage: DurableObjectStorage;
  owns: (user: string) => boolean;
  operation: CatalogOperation;
}>;

const queryOperation = Schema.Literals([
  "budgets.getBudget",
  "budgets.listBudgets",
  "budgets.getBudgetStatus",
]);

const dispatch = Effect.fn(function* (unit: Unit) {
  const { request, operation } = unit;
  const url = new URL(request.url);
  const id = Schema.decodeOption(BudgetId)(url.pathname.split("/").at(-1) ?? "");
  const target = Effect.fromOption(id, () => missingBudget());

  const update = (
    target: BudgetId
  ): Effect.Effect<Option.Option<{ id: Option.Option<BudgetId>; input: UpdateBudgetInput }>> =>
    boundedJsonBody({
      request,
      policy,
      schema: Schema.toCodecJson(UpdateBudgetInput),
    }).pipe(
      Effect.map((input) => Option.map(input, (input) => ({ id: Option.some(target), input })))
    );

  switch (operation.id) {
    case "budgets.createBudget":
      return yield* runLocalMutation({
        ...unit,
        input: boundedJsonBody({
          request,
          policy,
          schema: Schema.toCodecJson(CreateBudgetInput),
        }).pipe(Effect.map(Option.map((input) => ({ input, id: Option.none<BudgetId>() })))),
        work: saveLocalBudget,
      });
    case "budgets.updateBudget":
      return yield* runLocalMutation({
        ...unit,
        input: target.pipe(Effect.flatMap(update)),
        work: saveLocalBudget,
      });
    case "budgets.deleteBudget":
      return yield* runLocalMutation({
        ...unit,
        input: target.pipe(Effect.asSome),
        work: deleteLocalBudget,
      });
    default:
      return yield* runLocalMutation({
        ...unit,
        input: Effect.succeed(
          Option.flatMap(Schema.decodeUnknownOption(queryOperation)(operation.id), (operation) =>
            budgetParameters({ operation, url })
          )
        ),
        work: queryLocalBudget,
      });
  }
});

export const dispatchLocalBudget = (
  unit: Unit
): Effect.Effect<Response, never, Effect.Services<ReturnType<typeof runLocalMutation>>> =>
  dispatch(unit).pipe(
    Effect.tapCause(() =>
      Effect.logWarning({
        component: "budgets",
        operation: "dispatchLocalBudget",
        outcome: "unavailable",
      })
    ),
    Effect.catchCause(() => Effect.succeed(canonicalAdmissionUnavailable()))
  );
