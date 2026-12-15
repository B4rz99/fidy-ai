import { Redacted } from "effect";
import { openAiHostedInference } from "~/hosted-inference/runtime";
import { openAiRun } from "./ai-runtime";
import { evaluationHandler } from "~/ai/internal/adversarial-evaluation";
import { evaluationBudget } from "~/ai/internal/evaluation-budget";

export const makeHostedEvaluationHandler = (): ReturnType<typeof evaluationHandler> =>
  evaluationHandler({
    makeInference: openAiHostedInference,
    makeBudget: (environment) =>
      evaluationBudget({
        environment,
        execute: openAiRun(Redacted.make(environment.OPENAI_API_KEY)),
      }),
  });

export default makeHostedEvaluationHandler();
