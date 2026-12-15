import { Effect } from "effect";
import type { HostedInferenceService, HostedInferenceStubBehavior } from "./declarations";
import type { HostedInferenceAdapter } from "~/hosted-inference/internal/adapter";
import { hostedInferenceInternal } from "~/hosted-inference/internal/inference";

type StubRequest = Parameters<HostedInferenceStubBehavior["generate"]>[0];

export const makeHostedInferenceFixture = (
  behavior: HostedInferenceStubBehavior
): HostedInferenceService => {
  const adapter: HostedInferenceAdapter<StubRequest, void> = {
    countText: behavior.countText,
    countTranscript: behavior.countTranscript,
    prepare: (input) =>
      behavior.validate().pipe(
        Effect.as(
          input.toolChoice === "none"
            ? { availableOperations: input.availableOperations, toolChoice: "none" as const }
            : {
                availableOperations: input.availableOperations,
                maximumToolCalls: input.maximumToolCalls,
                toolChoice: "auto" as const,
              }
        )
      ),
    execute: (request) =>
      behavior.generate(request).pipe(
        Effect.map((result) => ({
          continuation: undefined,
          result,
        }))
      ),
    structured: {
      prepare: ({ outputSchema }) =>
        Effect.succeed({ execute: behavior.generateStructured(outputSchema) }),
    },
  };

  return hostedInferenceInternal(adapter);
};
