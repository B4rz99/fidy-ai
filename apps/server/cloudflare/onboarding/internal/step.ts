import { SqliteClient } from "@effect/sql-sqlite-do/SqliteClient";
import { Effect, Match, Option, Schema } from "effect";
import type { UserId } from "../../../src/core/identity/contract";
import { decideOnboardingStep } from "../../../src/core/onboarding/operations";
import {
  checkpointSuggestedOperations,
  freePatCaller,
  suggestOperation,
} from "../../../src/shell/canonical-operations/operations";
import { NextOperations } from "../../../src/shell/public-http/contract";

import { getForwardingStanding } from "./progress";

const encodeNext = Schema.encodeSync(Schema.toCodecJson(NextOperations));

const firstExpenseHint =
  'Invite the User to record a first expense in their own words, such as "almuerzo 25 mil", then record it.';

const emailCaptureHint =
  "Offer automatic capture of the expenses in the User's email, asking before changing any mail setting, and prove it with a Manual forward.";

const stepSuggestions = (
  step: "first-expense" | "email-capture" | "quiet" | "done"
): Schema.Json => {
  const candidates = Match.value(step).pipe(
    Match.when("first-expense", () => [
      suggestOperation({
        tool: "transactions.createTransaction",
        args: Option.none(),
        hint: firstExpenseHint,
      }),
    ]),
    Match.when("email-capture", () => [
      suggestOperation({ tool: "ingestion.getEmailForwarding", hint: emailCaptureHint }),
    ]),
    Match.orElse(() => [])
  );

  return encodeNext(
    checkpointSuggestedOperations({
      candidates,
      caller: freePatCaller(["read", "write"]),
    })
  );
};

export const readLocalOnboarding = Effect.fnUntraced(function* (
  user: UserId,
  input: Readonly<{ emailCaptureDeclined: boolean }>
) {
  const sql = yield* SqliteClient;

  const [activated] =
    yield* sql`SELECT activated_ms FROM onboarding_progress WHERE user_id=${user}`;

  const step = decideOnboardingStep({
    activated: activated !== undefined,
    forwardingEnabled: (yield* getForwardingStanding(user)).registered,
    emailCaptureDeclined: input.emailCaptureDeclined,
  });

  return {
    status: 200,
    outcome: "success",
    body: { data: { step }, next: stepSuggestions(step) },
  } as const;
});
