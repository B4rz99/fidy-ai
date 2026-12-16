import { verifyHostedInferenceConformanceChecks } from "~/hosted-inference/operations";
import { Cause, Effect, Exit, Option } from "effect";
import { cloudflareHostedInference } from "./ai-runtime";
import type { OpenAiEnvironment } from "./ai-contract";

const jsonHeaders = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
} as const;

const handler = {
  fetch: (request: Request, environment: OpenAiEnvironment): Promise<Response> => {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/conformance") {
      return Promise.resolve(
        Response.json({ outcome: "not_found" }, { headers: jsonHeaders, status: 404 })
      );
    }

    return cloudflareHostedInference(environment).pipe(
      Effect.mapError(() => ({
        check: "configuration" as const,
        category: "ProviderUnavailable" as const,
      })),
      Effect.flatMap(verifyHostedInferenceConformanceChecks),
      Effect.exit,
      Effect.map((exit) => {
        if (Exit.isSuccess(exit)) {
          return Response.json(
            { modelApprovalRevision: "openai-gpt-6-luna-v1", outcome: "conforming" },
            { headers: jsonHeaders, status: 200 }
          );
        }

        const failure =
          Cause.hasDies(exit.cause) || Cause.hasInterrupts(exit.cause)
            ? { check: "internal", category: "UnexpectedFailure" }
            : exit.cause.pipe(
                Cause.findErrorOption,
                Option.getOrElse(() => ({
                  check: "internal" as const,
                  category: "UnexpectedFailure" as const,
                }))
              );

        return Response.json(
          {
            modelApprovalRevision: "openai-gpt-6-luna-v1",
            outcome: "non_conforming",
            ...failure,
          },
          { headers: jsonHeaders, status: 503 }
        );
      }),
      Effect.runPromise
    );
  },
} satisfies ExportedHandler<OpenAiEnvironment>;

export default handler;
