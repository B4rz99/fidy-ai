import { Option, Schema } from "effect";
import { localHostedCatalog } from "../../canonical-operations/operations";
import type { HostedConversationChannel } from "../../../src/shell/hosted-inference/contract";
import { UserId } from "../../../src/core/identity/contract";
import {
  HostedAgentSessionId,
  TranscriptText,
  TranscriptTurnId,
} from "../../../src/core/agent/contract";

export const Turn = Schema.Struct({
  id: TranscriptTurnId,
  user_id: UserId,
  session_id: HostedAgentSessionId,
  browser_id: Schema.OptionFromNullOr(Schema.String),
  start_ms: Schema.Int,
  deadline_ms: Schema.Int,
  request_text: TranscriptText,
});

export type LocalTurn = typeof Turn.Type;

export const turnChannel = (turn: LocalTurn): HostedConversationChannel =>
  Option.isNone(turn.browser_id) ? "whatsapp" : "web";

export const channelAuthority = (
  turn: LocalTurn
): "verified-whatsapp" | "no-verified-whatsapp-authority" =>
  turnChannel(turn) === "whatsapp" ? "verified-whatsapp" : "no-verified-whatsapp-authority";

export type HostedCatalog = ReturnType<typeof localHostedCatalog>;

export type ToolRound = Readonly<{
  turn: LocalTurn;
  iteration: number;
  storage: DurableObjectStorage;
  catalog: HostedCatalog;
}>;

export const hostedCatalog = (turn: LocalTurn): HostedCatalog =>
  localHostedCatalog(channelAuthority(turn));
