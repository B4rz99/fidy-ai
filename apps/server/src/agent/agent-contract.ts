import { Data } from "effect";
import { HostedTurnRequest } from "./declarations";
import { type ProactiveTranscriptEntry, TranscriptText } from "./model.pure";
import { type UserId } from "~/identity/model.pure";

export type ProactiveReplyContext = Readonly<{ userId: UserId; entry: ProactiveTranscriptEntry }>;

export const deliveryAcknowledgmentWindowMs = 120_000;

export const hostedTranscriptRetentionMs = 2_592_000_000;

export const hostedTurnInput = HostedTurnRequest;

export class AgentUnavailable extends Data.TaggedError("AgentUnavailable")<{}> {}

export { pendingExecutionRecoveryMs } from "./declarations";

export const turnReplyReserveMs = 10_000;

export const forwardingAddressPromise = TranscriptText.make(
  "Te envié tu dirección de reenvío en un mensaje aparte."
);
