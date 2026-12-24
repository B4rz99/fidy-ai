import { Data, Option, Predicate, Schema } from "effect";
import { type CanonicalToolOutcome, TranscriptText } from "~/agent/model.pure";
import type { CanonicalOperationId } from "~/canonical-operations/model.pure";
import { ConnectInstitutionResult } from "~/connections/model.pure";
import { operationCatalog } from "~/api";
import type {
  HostedContinuationEvent,
  HostedConversationChannel,
} from "~/hosted-inference/declarations";
import { forwardingAddressPromise } from "~/agent/agent-contract";
import { transactionReceipt } from "./capture-reply";

type HostedToolEvent = Data.TaggedEnum.Value<HostedContinuationEvent, "ToolResult">;

export type HostedToolAction = Data.TaggedEnum<{
  Result: Readonly<{ event: HostedToolEvent; mutationSucceeded: boolean }>;
  Challenge: Readonly<{ text: TranscriptText }>;
}>;

export const HostedToolAction = Data.taggedEnum<HostedToolAction>();

const queryAbsence = Schema.Struct({ error: Schema.Struct({ code: Schema.Literal("not_found") }) });

const confirmedQueryResult = (outcome: CanonicalToolOutcome): boolean =>
  Predicate.isTagged(outcome, "Succeeded") ||
  (Predicate.isTagged(outcome, "CanonicalOperationFailed") &&
    Schema.is(queryAbsence)(outcome.failure));

export const failedQueryReply = (
  actions: ReadonlyArray<HostedToolAction>
): Option.Option<TranscriptText> =>
  actions.some(
    (action) =>
      HostedToolAction.$is("Result")(action) &&
      operationCatalog.byId.get(action.event.operation)?.policy.kind === "query" &&
      !confirmedQueryResult(action.event.outcome)
  )
    ? Option.some(
        TranscriptText.make(
          "No pude completar la consulta solicitada. No puedo confirmar sus resultados. Inténtalo de nuevo."
        )
      )
    : Option.none();

const ForwardingRead = Schema.Struct({
  data: Schema.Struct({ address: Schema.Struct({ address: Schema.String }) }),
});

const manualForwardInstruction =
  "Desde tu correo, reenvíale el correo de una compra reciente de tu banco y te aviso cuando la registre.";

const manualForwardRequest = TranscriptText.make(
  forwardingAddressPromise + " " + manualForwardInstruction
);

export const forwardingReadReply = (output: unknown): Option.Option<TranscriptText> =>
  Option.map(Schema.decodeUnknownOption(ForwardingRead)(output), ({ data }) =>
    TranscriptText.make(
      `Tu dirección de reenvío es ${data.address.address}. ${manualForwardInstruction}`
    )
  );

type ReplyContext = Readonly<{ timeZone: string; channel: HostedConversationChannel }>;

const toolReceipt = (
  action: HostedToolAction,
  { timeZone, channel }: ReplyContext
): Option.Option<TranscriptText> => {
  if (
    !HostedToolAction.$is("Result")(action) ||
    !Predicate.isTagged(action.event.outcome, "Succeeded")
  ) {
    return Option.none();
  }

  if (action.event.operation === "ingestion.enableEmailForwarding" && channel === "whatsapp") {
    return Option.some(manualForwardRequest);
  }

  if (action.event.operation === "connections.connectInstitution") {
    const result = Schema.decodeUnknownOption(Schema.Struct({ data: ConnectInstitutionResult }))(
      action.event.outcome.output
    );

    if (Option.isSome(result) && result.value.data.type === "continue_in_browser") {
      return Option.some(
        TranscriptText.make(
          "Para autorizar la conexión, abre " + result.value.data.continuation.url
        )
      );
    }
  }

  return transactionReceipt({
    operation: action.event.operation,
    output: action.event.outcome.output,
    timeZone,
  });
};

const uncommittedOutcomes: ReadonlyArray<string> = [
  "CanonicalOperationFailed",
  "ToolInputRejected",
] satisfies ReadonlyArray<CanonicalToolOutcome["_tag"]>;

export const unfinishedAnswer = ({
  calls,
  documentInProgress,
}: Readonly<{
  calls: ReadonlyArray<Readonly<{ operation: CanonicalOperationId; outcome: string }>>;
  documentInProgress: boolean;
}>): TranscriptText => {
  const mutationSettled = calls.some(
    ({ operation, outcome }) =>
      operationCatalog.byId.get(operation)?.policy.kind === "mutation" &&
      !uncommittedOutcomes.includes(outcome)
  );

  if (mutationSettled) {
    return TranscriptText.make(
      "Una operación se completó; el estado de las demás no está confirmado."
    );
  }

  return TranscriptText.make(
    documentInProgress
      ? "Sigo procesando el archivo. Las Transacciones aparecerán en Fidy cuando termine."
      : "No pude completar tu solicitud en este momento. Inténtalo más tarde."
  );
};

export const committedAnswer = ({
  actions,
  ...context
}: ReplyContext & {
  actions: ReadonlyArray<HostedToolAction>;
}): TranscriptText => {
  const partial = actions.some(
    (action) =>
      HostedToolAction.$is("Result")(action) &&
      !Predicate.isTagged(action.event.outcome, "Succeeded") &&
      !Predicate.isTagged(action.event.outcome, "CommittedOutputUnavailable")
  );

  if (!partial) {
    for (const action of actions) {
      const receipt = toolReceipt(action, context);

      if (Option.isSome(receipt)) return receipt.value;
    }
  }

  return TranscriptText.make(
    partial
      ? "Completé una parte de lo que pediste. Quedaron cambios sin hacer."
      : "Listo, apliqué los cambios."
  );
};
